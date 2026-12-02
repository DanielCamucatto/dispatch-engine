import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProviderClient } from '@dispatch/worker';
import { smsCampaign } from './support/api.js';
import {
  createCampaign,
  providerStats,
  setBehavior,
  type Stack,
  startStack,
  waitUntilSettled,
} from './support/stack.js';

let stack: Stack;

beforeAll(async () => {
  stack = await startStack({ workers: 2 });
});
afterAll(async () => {
  await stack?.stop();
});
beforeEach(async () => {
  await stack.provider.inject({ method: 'POST', url: '/admin/reset' });
});

async function messagesOf(campaignId: string) {
  return stack.pg.db.selectFrom('messages').selectAll().where('campaign_id', '=', campaignId).execute();
}

describe('end-to-end dispatch', () => {
  it('sends every message of every channel exactly once', async () => {
    const sms = await createCampaign(stack, smsCampaign(1000));
    const email = await createCampaign(stack, {
      name: 'news',
      channel: 'email',
      content: { subject: 'Hi {{name}}', body: 'News' },
      recipients: Array.from({ length: 200 }, (_, i) => ({ to: `user${i}@example.com`, variables: { name: `U${i}` } })),
    });
    const whatsapp = await createCampaign(stack, {
      name: 'promo',
      channel: 'whatsapp',
      content: { template: 'promo_v1', language: 'pt_BR' },
      recipients: Array.from({ length: 100 }, (_, i) => ({ to: `+55119${String(i).padStart(8, '0')}` })),
    });

    expect(await waitUntilSettled(stack, sms)).toMatchObject({ sent: 1000, failed: 0 });
    expect(await waitUntilSettled(stack, email)).toMatchObject({ sent: 200, failed: 0 });
    expect(await waitUntilSettled(stack, whatsapp)).toMatchObject({ sent: 100, failed: 0 });

    expect(await providerStats(stack, 'sms-alpha')).toMatchObject({ sent: 1000, uniqueSent: 1000 });
    expect(await providerStats(stack, 'email-alpha')).toMatchObject({ sent: 200, uniqueSent: 200 });
    expect(await providerStats(stack, 'whatsapp-alpha')).toMatchObject({ sent: 100, uniqueSent: 100 });

    // The id stored on each message is the one the provider issued for that message's key.
    const [message] = await messagesOf(sms);
    expect(message?.provider).toBe('sms-alpha');
    expect(message?.provider_message_id).toMatch(/^fp_/);
  });

  it('delivers everything through temporary errors and lost responses, without sending twice', async () => {
    await setBehavior(stack, 'sms-alpha', { errorRate: 0.3, responseLossRate: 0.1 });
    const id = await createCampaign(stack, smsCampaign(1000));

    expect(await waitUntilSettled(stack, id)).toMatchObject({ sent: 1000, failed: 0 });
    const stats = await providerStats(stack, 'sms-alpha');
    expect(stats.temporaryErrors).toBeGreaterThan(0);
    // Lost responses were retried and recognised by the provider, never sent again.
    expect(stats.duplicates).toBeGreaterThan(0);
    expect(stats.sent).toBe(1000);
    expect(stats.uniqueSent).toBe(1000);

    const retried = (await messagesOf(id)).filter((m) => m.attempts > 1);
    expect(retried.length).toBeGreaterThan(0);
  });

  it('marks messages failed on permanent errors and keeps the reason', async () => {
    await setBehavior(stack, 'email-alpha', { permanentErrorRate: 1 });
    const id = await createCampaign(stack, {
      name: 'bounce',
      channel: 'email',
      content: { subject: 's', body: 'b' },
      recipients: [{ to: 'a@example.com' }, { to: 'b@example.com' }],
    });

    expect(await waitUntilSettled(stack, id)).toMatchObject({ failed: 2, sent: 0 });
    const messages = await messagesOf(id);
    expect(messages.every((m) => m.attempts === 1 && m.last_error?.startsWith('HTTP 400'))).toBe(true);
  });
});

describe('duplicate protection', () => {
  it('drops a redelivered queue message for a message already sent', async () => {
    const id = await createCampaign(stack, smsCampaign(1));
    await waitUntilSettled(stack, id);
    const [message] = await messagesOf(id);

    const worker = await stack.newWorker();
    const outcome = await worker.process(
      Buffer.from(JSON.stringify({ v: 1, messageId: message!.id, campaignId: id, channel: 'sms' })),
    );

    expect(outcome).toBe('skipped');
    expect((await providerStats(stack, 'sms-alpha')).requests).toBe(1);
  });

  it('recovers a message whose worker died after the provider accepted it, without a second send', async () => {
    // Pause delivery for this campaign by creating it while sms-alpha is down, then fake the crash.
    await setBehavior(stack, 'sms-alpha', { down: true });
    const id = await createCampaign(stack, smsCampaign(1, `crash-${randomUUID()}`));
    await waitForAttempt(id);
    const [message] = await messagesOf(id);

    // The provider got the message (same Idempotency-Key the worker uses)…
    await setBehavior(stack, 'sms-alpha', { down: false });
    const accepted = await stack.provider.inject({
      method: 'POST',
      url: '/providers/sms-alpha/messages',
      headers: { 'idempotency-key': message!.id },
      payload: { to: message!.recipient, content: message!.content },
    });
    const providerMessageId = accepted.json().providerMessageId;
    // …and the worker died before recording it: the message is stuck in 'sending' with an expired lease.
    await sql`UPDATE messages SET status = 'sending', lease_expires_at = now() - interval '1 second' WHERE id = ${message!.id}`.execute(
      stack.pg.db,
    );

    expect(await waitUntilSettled(stack, id)).toMatchObject({ sent: 1 });
    const [recovered] = await messagesOf(id);
    expect(recovered?.provider_message_id).toBe(providerMessageId);
    expect(recovered?.last_error).toBeNull();
    expect((await providerStats(stack, 'sms-alpha')).sent).toBe(1);
  });

  it('does not let a worker whose lease expired overwrite the newer attempt', async () => {
    const id = await createCampaign(stack, smsCampaign(1, `fencing-${randomUUID()}`));
    await waitUntilSettled(stack, id);
    const [message] = await messagesOf(id);
    await sql`UPDATE messages SET status = 'queued', provider_message_id = NULL WHERE id = ${message!.id}`.execute(
      stack.pg.db,
    );

    // While this slow worker is at the provider, its lease expires and another attempt finishes first.
    const slow: ProviderClient = {
      async send() {
        await sql`UPDATE messages SET attempts = attempts + 1, status = 'sent', provider_message_id = 'newer-attempt'
                  WHERE id = ${message!.id}`.execute(stack.pg.db);
        return { kind: 'sent', providerMessageId: 'stale-attempt' };
      },
    };
    const worker = await stack.newWorker(slow);
    await worker.process(Buffer.from(JSON.stringify({ v: 1, messageId: message!.id, campaignId: id, channel: 'sms' })));

    const [after] = await messagesOf(id);
    expect(after?.provider_message_id).toBe('newer-attempt');
  });
});

describe('malformed input', () => {
  it('drops a queue message that does not match the contract', async () => {
    const worker = await stack.newWorker();
    expect(await worker.process(Buffer.from('{"v":2}'))).toBe('invalid');
    expect(await worker.process(Buffer.from('not json'))).toBe('invalid');
  });
});

/** Waits until a worker has tried the campaign's message at least once. */
async function waitForAttempt(campaignId: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const [m] = await messagesOf(campaignId);
    if (m && m.attempts > 0) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('message was never attempted');
}
