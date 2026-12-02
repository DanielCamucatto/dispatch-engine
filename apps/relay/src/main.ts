import { connect } from 'amqplib';
import { pino } from 'pino';
import { createDb } from '@dispatch/db';
import { assertTopology } from '@dispatch/messaging';
import { loadConfig } from './config.js';
import { DEFAULT_SWEEPER_OPTIONS, LeaseSweeper } from './lease-sweeper.js';
import { DEFAULT_RELAY_OPTIONS, OutboxRelay } from './outbox-relay.js';

const config = loadConfig();
const logger = pino({ name: 'relay', level: config.LOG_LEVEL });

let shuttingDown = false;

const db = createDb({ connectionString: config.DATABASE_URL, maxConnections: 2 });
const connection = await connect(config.RABBITMQ_URL);
const channel = await connection.createConfirmChannel();
await assertTopology(channel);

// Losing the broker is fatal on purpose: the supervisor restarts the process, and the
// outbox guarantees nothing is lost in between.
connection.on('close', () => {
  if (!shuttingDown) {
    logger.fatal('broker connection closed');
    process.exit(1);
  }
});
channel.on('return', (message) => logger.error({ routingKey: message.fields.routingKey }, 'unroutable message'));

const relay = new OutboxRelay(db, channel, logger, {
  ...DEFAULT_RELAY_OPTIONS,
  batchSize: config.RELAY_BATCH_SIZE,
  idleDelayMs: config.RELAY_IDLE_DELAY_MS,
});
const sweeper = new LeaseSweeper(db, logger, DEFAULT_SWEEPER_OPTIONS);
relay.start();
sweeper.start();
logger.info('relay and lease sweeper started');

async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutting down');
  await Promise.all([relay.stop(), sweeper.stop()]);
  await channel.close();
  await connection.close();
  await db.destroy();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
