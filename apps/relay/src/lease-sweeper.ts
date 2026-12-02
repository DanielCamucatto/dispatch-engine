import { setTimeout as sleep } from 'node:timers/promises';
import { sql } from 'kysely';
import type { Logger } from 'pino';
import type { Db } from '@dispatch/db';

export interface SweeperOptions {
  intervalMs: number;
  batchSize: number;
}

export const DEFAULT_SWEEPER_OPTIONS: SweeperOptions = { intervalMs: 5000, batchSize: 500 };

/**
 * Recovers messages whose worker died mid-send (docs/design.md, "Message lifecycle").
 *
 * In one statement: expired `sending` messages go back to `queued` and get a new outbox
 * row, so the relay publishes them again. If the first worker had in fact reached the
 * provider, the retry carries the same Idempotency-Key and is not sent twice.
 */
export class LeaseSweeper {
  private running = false;
  private loop: Promise<void> | undefined;

  constructor(
    private readonly db: Db,
    private readonly logger: Logger,
    private readonly options: SweeperOptions = DEFAULT_SWEEPER_OPTIONS,
  ) {}

  /** Requeues one batch of expired leases; returns how many messages it recovered. */
  async sweep(): Promise<number> {
    const { rows } = await sql<{ message_id: string }>`
      WITH expired AS (
        SELECT id FROM messages
        WHERE status = 'sending' AND lease_expires_at < now()
        ORDER BY lease_expires_at
        LIMIT ${this.options.batchSize}
        FOR UPDATE SKIP LOCKED
      ), requeued AS (
        UPDATE messages m
        SET status = 'queued', lease_expires_at = NULL, last_error = 'lease expired', updated_at = now()
        FROM expired
        WHERE m.id = expired.id
        RETURNING m.id, m.campaign_id, m.channel
      )
      INSERT INTO outbox (message_id, routing_key, payload)
      SELECT id, channel, jsonb_build_object('v', 1, 'messageId', id, 'campaignId', campaign_id, 'channel', channel)
      FROM requeued
      RETURNING message_id
    `.execute(this.db);
    return rows.length;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.loop = this.run();
  }

  async stop(): Promise<void> {
    this.running = false;
    await this.loop;
  }

  private async run(): Promise<void> {
    while (this.running) {
      try {
        const recovered = await this.sweep();
        if (recovered > 0) this.logger.warn({ recovered }, 'requeued messages with expired leases');
      } catch (error) {
        this.logger.error({ err: error }, 'lease sweep failed');
      }
      await sleep(this.options.intervalMs);
    }
  }
}
