import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import type { ConfirmChannel } from 'amqplib';
import type { Logger } from 'pino';
import type { Db } from '@dispatch/db';
import { DISPATCH_EXCHANGE } from '@dispatch/domain';

export interface RelayOptions {
  /** Rows claimed per transaction. */
  batchSize: number;
  /** Wait between polls when the outbox is drained. */
  idleDelayMs: number;
  /** Wait before polling again after an error. */
  errorDelayMs: number;
}

export const DEFAULT_RELAY_OPTIONS: RelayOptions = { batchSize: 500, idleDelayMs: 100, errorDelayMs: 1000 };

/**
 * Moves outbox rows to RabbitMQ (ADR 0001).
 *
 * Each batch runs in one transaction: claim unpublished rows with FOR UPDATE SKIP LOCKED,
 * publish them, wait for the broker's confirms, then mark them published and commit.
 * If the process dies before the commit, the locks are released and the rows are
 * published again: delivery is at-least-once and consumers are idempotent.
 */
export class OutboxRelay {
  private running = false;
  private loop: Promise<void> | undefined;

  constructor(
    private readonly db: Db,
    private readonly channel: ConfirmChannel,
    private readonly logger: Logger,
    private readonly options: RelayOptions = DEFAULT_RELAY_OPTIONS,
  ) {}

  /** Publishes one batch; returns how many rows it published. */
  async publishBatch(): Promise<number> {
    return this.db.transaction().execute(async (trx) => {
      const rows = await trx
        .selectFrom('outbox')
        .select(['id', 'routing_key', 'payload'])
        .where('published_at', 'is', null)
        .orderBy('id')
        .limit(this.options.batchSize)
        .forUpdate()
        .skipLocked()
        .execute();
      if (rows.length === 0) return 0;

      for (const row of rows) {
        const accepted = this.channel.publish(
          DISPATCH_EXCHANGE,
          row.routing_key,
          Buffer.from(JSON.stringify(row.payload)),
          {
            persistent: true,
            contentType: 'application/json',
            messageId: String(row.id),
            // Unroutable messages come back as 'return' instead of vanishing.
            mandatory: true,
          },
        );
        // Respect the socket's back-pressure instead of buffering a whole batch in memory.
        if (!accepted) await once(this.channel, 'drain');
      }
      await this.channel.waitForConfirms();

      await trx
        .updateTable('outbox')
        .set({ published_at: new Date() })
        .where(
          'id',
          'in',
          rows.map((r) => r.id),
        )
        .execute();
      return rows.length;
    });
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.loop = this.run();
  }

  /** Stops polling and waits for the batch in flight, so a deploy never leaves a half-published batch. */
  async stop(): Promise<void> {
    this.running = false;
    await this.loop;
  }

  private async run(): Promise<void> {
    while (this.running) {
      try {
        const published = await this.publishBatch();
        if (published > 0) this.logger.debug({ published }, 'outbox batch published');
        // A full batch means there is probably more waiting: poll again right away.
        if (published < this.options.batchSize) await sleep(this.options.idleDelayMs);
      } catch (error) {
        this.logger.error({ err: error }, 'outbox relay batch failed');
        await sleep(this.options.errorDelayMs);
      }
    }
  }
}
