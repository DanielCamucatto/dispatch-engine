import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { smsCampaign, startApi } from './support/api.js';
import { startPostgres, type TestPostgres } from './support/containers.js';

let pg: TestPostgres;
let app: NestFastifyApplication;

beforeAll(async () => {
  pg = await startPostgres();
  app = await startApi(pg.url);
});
afterAll(async () => {
  await app?.close();
  await pg?.stop();
});

/** `key: null` sends no Idempotency-Key header. */
function post(body: unknown, key: string | null = randomUUID()) {
  return app.inject({
    method: 'POST',
    url: '/campaigns',
    headers: key ? { 'idempotency-key': key } : {},
    payload: body as object,
  });
}

async function countRows(campaignId: string) {
  const [messages, outbox] = await Promise.all([
    pg.db
      .selectFrom('messages')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('campaign_id', '=', campaignId)
      .executeTakeFirstOrThrow(),
    pg.db
      .selectFrom('outbox')
      .innerJoin('messages', 'messages.id', 'outbox.message_id')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('messages.campaign_id', '=', campaignId)
      .executeTakeFirstOrThrow(),
  ]);
  return { messages: Number(messages.n), outbox: Number(outbox.n) };
}

describe('POST /campaigns', () => {
  it('stores the campaign, one message and one outbox row per recipient', async () => {
    const res = await post(smsCampaign(2500));

    expect(res.statusCode).toBe(201);
    const campaign = res.json();
    expect(campaign).toMatchObject({ name: 'Launch', channel: 'sms', recipientCount: 2500 });
    expect(await countRows(campaign.id)).toEqual({ messages: 2500, outbox: 2500 });

    const sample = await pg.db
      .selectFrom('messages')
      .select(['recipient', 'content', 'status'])
      .where('campaign_id', '=', campaign.id)
      .where('recipient', '=', '+5511900000007')
      .executeTakeFirstOrThrow();
    expect(sample).toEqual({
      recipient: '+5511900000007',
      content: { text: 'Hi User 7, your code is 1007' },
      status: 'queued',
    });
  });

  it('replays the stored campaign when the same key and body are sent again', async () => {
    const key = randomUUID();
    const body = smsCampaign(3);
    const first = await post(body, key);
    // Same content, different key order: still the same request.
    const reordered = { recipients: body.recipients, content: body.content, channel: body.channel, name: body.name };
    const second = await post(reordered, key);

    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(200);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.json()).toEqual(first.json());
    expect(await countRows(first.json().id)).toEqual({ messages: 3, outbox: 3 });
  });

  it('creates exactly one campaign when the same key arrives concurrently', async () => {
    const key = randomUUID();
    const body = smsCampaign(500, `concurrent-${key}`);

    const responses = await Promise.all(Array.from({ length: 10 }, () => post(body, key)));

    expect(responses.map((r) => r.statusCode).sort()).toEqual([200, 200, 200, 200, 200, 200, 200, 200, 200, 201]);
    expect(new Set(responses.map((r) => r.json().id)).size).toBe(1);
    const stored = await pg.db.selectFrom('campaigns').select('id').where('name', '=', `concurrent-${key}`).execute();
    expect(stored).toHaveLength(1);
    expect(await countRows(stored[0]!.id)).toEqual({ messages: 500, outbox: 500 });
  });

  it('rejects a reused key with a different body', async () => {
    const key = randomUUID();
    await post(smsCampaign(1), key);
    const res = await post(smsCampaign(2), key);
    expect(res.statusCode).toBe(422);
  });

  it('requires the Idempotency-Key header', async () => {
    const res = await post(smsCampaign(1), null);
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toBe('Validation failed');
  });

  it('lists every invalid field', async () => {
    const res = await post({ name: '', channel: 'sms', content: { text: 'x' }, recipients: [{ to: 'nope' }] });
    expect(res.statusCode).toBe(400);
    expect(
      res
        .json()
        .issues.map((i: { path: string }) => i.path)
        .sort(),
    ).toEqual(['name', 'recipients.0.to']);
  });
});

describe('GET /campaigns/:id', () => {
  it('returns message counts per status', async () => {
    const { id } = (await post(smsCampaign(4))).json();
    const res = await app.inject({ method: 'GET', url: `/campaigns/${id}` });
    expect(res.statusCode).toBe(200);
    expect(res.json().messages).toEqual({ queued: 4, sending: 0, sent: 0, delivered: 0, failed: 0 });
  });

  it('returns 404 for an unknown campaign', async () => {
    const res = await app.inject({ method: 'GET', url: `/campaigns/${randomUUID()}` });
    expect(res.statusCode).toBe(404);
  });

  it('pages through messages with a cursor, without repeats or gaps', async () => {
    const { id } = (await post(smsCampaign(25))).json();
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const url: string = `/campaigns/${id}/messages?limit=10${cursor ? `&after=${cursor}` : ''}`;
      const page = (await app.inject({ method: 'GET', url })).json();
      seen.push(...page.items.map((m: { id: string }) => m.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toHaveLength(25);
    expect(new Set(seen).size).toBe(25);
  });
});

describe('GET /health', () => {
  it('reports ok when the database answers', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.json()).toEqual({ status: 'ok' });
  });
});
