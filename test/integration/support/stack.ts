import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { ChannelModel } from 'amqplib';
import type { FastifyInstance } from 'fastify';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { pino } from 'pino';
import { CHANNELS } from '@dispatch/domain';
import { createFakeProvider } from '@dispatch/fake-provider';
import { DEFAULT_RELAY_OPTIONS, LeaseSweeper, OutboxRelay } from '@dispatch/relay';
import { DispatchWorker, HttpProviderClient, type ProviderClient } from '@dispatch/worker';
import { startApi } from './api.js';
import { connectBroker } from './broker.js';
import { startPostgres, startRabbit, type TestPostgres } from './containers.js';

export const LEASE_MS = 1500;
const logger = pino({ level: 'silent' });

/** Every component of the system, in-process, against real Postgres and RabbitMQ. */
export interface Stack {
  pg: TestPostgres;
  api: NestFastifyApplication;
  provider: FastifyInstance;
  providerUrl: string;
  connection: ChannelModel;
  relay: OutboxRelay;
  sweeper: LeaseSweeper;
  workers: DispatchWorker[];
  newWorker(client?: ProviderClient): Promise<DispatchWorker>;
  stop(): Promise<void>;
}

export async function startStack({ workers = 2 } = {}): Promise<Stack> {
  const [pg, rabbit] = await Promise.all([startPostgres(), startRabbit()]);
  const { connection } = await connectBroker(rabbit.url);
  const api = await startApi(pg.url);

  const provider = createFakeProvider();
  await provider.listen({ port: 0, host: '127.0.0.1' });
  const providerUrl = `http://127.0.0.1:${(provider.server.address() as AddressInfo).port}`;

  const relay = new OutboxRelay(pg.db, await connection.createConfirmChannel(), logger, {
    ...DEFAULT_RELAY_OPTIONS,
    idleDelayMs: 20,
  });
  const sweeper = new LeaseSweeper(pg.db, logger, { intervalMs: 200, batchSize: 500 });

  const newWorker = async (client: ProviderClient = new HttpProviderClient(providerUrl, 1000)) =>
    new DispatchWorker(pg.db, await connection.createChannel(), client, logger, {
      channels: CHANNELS,
      prefetch: 20,
      leaseMs: LEASE_MS,
    });

  const started = await Promise.all(Array.from({ length: workers }, () => newWorker()));
  relay.start();
  sweeper.start();
  await Promise.all(started.map((w) => w.start()));

  return {
    pg,
    api,
    provider,
    providerUrl,
    connection,
    relay,
    sweeper,
    workers: started,
    newWorker,
    async stop() {
      await Promise.all(started.map((w) => w.stop()));
      await Promise.all([relay.stop(), sweeper.stop()]);
      await connection.close();
      await api.close();
      await provider.close();
      await Promise.all([pg.stop(), rabbit.container.stop()]);
    },
  };
}

export async function createCampaign(stack: Stack, body: object): Promise<string> {
  const res = await stack.api.inject({
    method: 'POST',
    url: '/campaigns',
    headers: { 'idempotency-key': randomUUID() },
    payload: body,
  });
  if (res.statusCode !== 201) throw new Error(`campaign not created: ${res.statusCode} ${res.body}`);
  return res.json().id;
}

type Counts = Record<'queued' | 'sending' | 'sent' | 'delivered' | 'failed', number>;

/** Polls the API until no message of the campaign is queued or sending. */
export async function waitUntilSettled(stack: Stack, campaignId: string, timeoutMs = 45_000): Promise<Counts> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const counts: Counts = (await stack.api.inject({ method: 'GET', url: `/campaigns/${campaignId}` })).json().messages;
    if (counts.queued === 0 && counts.sending === 0) return counts;
    if (Date.now() > deadline) throw new Error(`campaign ${campaignId} did not settle: ${JSON.stringify(counts)}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

export async function providerStats(stack: Stack, provider: string) {
  const res = await stack.provider.inject({ method: 'GET', url: '/admin/stats' });
  return res.json()[provider] as {
    requests: number;
    sent: number;
    duplicates: number;
    temporaryErrors: number;
    permanentErrors: number;
    uniqueSent: number;
  };
}

export async function setBehavior(stack: Stack, provider: string, behavior: object): Promise<void> {
  await stack.provider.inject({ method: 'PUT', url: `/admin/providers/${provider}`, payload: behavior });
}
