import { connect } from 'amqplib';
import { pino } from 'pino';
import { createDb } from '@dispatch/db';
import { assertTopology } from '@dispatch/messaging';
import { loadConfig } from './config.js';
import { DispatchWorker } from './dispatch-worker.js';
import { HttpProviderClient } from './provider-client.js';

const config = loadConfig();
const logger = pino({ name: 'worker', level: config.LOG_LEVEL });
let shuttingDown = false;

const db = createDb({ connectionString: config.DATABASE_URL, maxConnections: 10 });
const connection = await connect(config.RABBITMQ_URL);
const channel = await connection.createChannel();
await assertTopology(channel);

// Losing the broker is fatal on purpose: unacked messages go back to the queue and the
// supervisor restarts the process.
connection.on('close', () => {
  if (!shuttingDown) {
    logger.fatal('broker connection closed');
    process.exit(1);
  }
});

const worker = new DispatchWorker(
  db,
  channel,
  new HttpProviderClient(config.FAKE_PROVIDER_URL, config.PROVIDER_TIMEOUT_MS),
  logger,
  { channels: config.WORKER_CHANNELS, prefetch: config.WORKER_PREFETCH, leaseMs: config.WORKER_LEASE_MS },
);
await worker.start();
logger.info({ channels: config.WORKER_CHANNELS }, 'worker started');

async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutting down');
  await worker.stop();
  await channel.close();
  await connection.close();
  await db.destroy();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
