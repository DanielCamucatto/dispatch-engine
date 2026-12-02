import type { ChannelModel, Channel } from 'amqplib';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { pino } from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_RELAY_OPTIONS, OutboxRelay } from '@dispatch/relay';
import { smsCampaign, startApi } from './support/api.js';
import { connectBroker, drainQueue } from './support/broker.js';
import { startPostgres, startRabbit, type TestPostgres } from './support/containers.js';
import { randomUUID } from 'node:crypto';

const logger = pino({ level: 'silent' });
let pg: TestPostgres;
let rabbit: Awaited<ReturnType<typeof startRabbit>>;
let broker: { connection: ChannelModel; channel: Channel };
let app: NestFastifyApplication;

beforeAll(async () => {
  [pg, rabbit] = await Promise.all([startPostgres(), startRabbit()]);
  broker = await connectBroker(rabbit.url);
  app = await startApi(pg.url);
});
afterAll(async () => {
  await app?.close();
  await broker?.connection.close();
  await Promise.all([pg?.stop(), rabbit?.container.stop()]);
});
beforeEach(async () => {
  // Each test starts from an empty outbox and empty queues.
  await pg.db.updateTable('outbox').set({ published_at: new Date() }).where('published_at', 'is', null).execute();
  for (const ch of ['sms', 'email', 'whatsapp'] as const) await drainQueue(broker.channel, ch);
});

async function createCampaign(body: object) {
  const res = await app.inject({
    method: 'POST',
    url: '/campaigns',
    headers: { 'idempotency-key': randomUUID() },
    payload: body,
  });
  expect(res.statusCode).toBe(201);
  return res.json() as { id: string };
}

async function newRelay(batchSize = 500) {
  const channel = await broker.connection.createConfirmChannel();
  return new OutboxRelay(pg.db, channel, logger, { ...DEFAULT_RELAY_OPTIONS, batchSize, idleDelayMs: 10 });
}

async function unpublishedCount() {
  const row = await pg.db
    .selectFrom('outbox')
    .select((eb) => eb.fn.countAll<string>().as('n'))
    .where('published_at', 'is', null)
    .executeTakeFirstOrThrow();
  return Number(row.n);
}

describe('OutboxRelay', () => {
  it('publishes every outbox row in batches and marks it published', async () => {
    const campaign = await createCampaign(smsCampaign(1200));
    const relay = await newRelay(500);

    const batches: number[] = [];
    for (let n = await relay.publishBatch(); n > 0; n = await relay.publishBatch()) batches.push(n);

    expect(batches).toEqual([500, 500, 200]);
    expect(await unpublishedCount()).toBe(0);
    const bodies = (await drainQueue(broker.channel, 'sms')) as { campaignId: string; v: number }[];
    expect(bodies).toHaveLength(1200);
    expect(bodies.every((b) => b.v === 1 && b.campaignId === campaign.id)).toBe(true);
  });

  it('routes each message to the queue of its channel', async () => {
    await createCampaign({
      name: 'mail',
      channel: 'email',
      content: { subject: 's', body: 'b' },
      recipients: [{ to: 'a@example.com' }, { to: 'b@example.com' }],
    });
    await createCampaign({
      name: 'wa',
      channel: 'whatsapp',
      content: { template: 't', language: 'pt_BR' },
      recipients: [{ to: '+5511999990001' }],
    });
    const relay = await newRelay();
    while ((await relay.publishBatch()) > 0);

    expect(await drainQueue(broker.channel, 'email')).toHaveLength(2);
    expect(await drainQueue(broker.channel, 'whatsapp')).toHaveLength(1);
    expect(await drainQueue(broker.channel, 'sms')).toHaveLength(0);
  });

  it('lets several relays run side by side without publishing a row twice', async () => {
    await createCampaign(smsCampaign(3000));
    const relays = await Promise.all([newRelay(100), newRelay(100), newRelay(100), newRelay(100)]);

    relays.forEach((r) => r.start());
    while ((await unpublishedCount()) > 0) await new Promise((r) => setTimeout(r, 20));
    await Promise.all(relays.map((r) => r.stop()));

    const ids = ((await drainQueue(broker.channel, 'sms')) as { messageId: string }[]).map((b) => b.messageId);
    expect(ids).toHaveLength(3000);
    expect(new Set(ids).size).toBe(3000);
  });
});
