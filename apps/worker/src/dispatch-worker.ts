import type { Channel as AmqpChannel, ConsumeMessage } from 'amqplib';
import { sql } from 'kysely';
import type { Logger } from 'pino';
import type { Db } from '@dispatch/db';
import { type Channel, dispatchMessageSchema, PROVIDERS, queueFor } from '@dispatch/domain';
import type { ProviderClient, SendResult } from './provider-client.js';

export interface WorkerOptions {
  channels: readonly Channel[];
  /** Unacknowledged messages per consumer: bounds concurrency and memory. */
  prefetch: number;
  /** How long a claim is valid. Must be longer than the provider timeout. */
  leaseMs: number;
}

export type Outcome = 'sent' | 'failed' | 'retry' | 'skipped' | 'invalid';

/**
 * Consumes channel queues and sends each message through its provider (docs/design.md).
 *
 * 1. Claim: `queued → sending` with a lease, in one conditional UPDATE. Losing the claim means
 *    another worker has it or it is already done, so the delivery is acknowledged and dropped.
 * 2. Send with `Idempotency-Key = messageId`, so a repeated send is deduplicated by the provider.
 * 3. Record the result fenced by the attempt number taken in the claim, then ack.
 *
 * Crashing anywhere leaves the message `sending` with a lease; the lease sweeper puts it back.
 */
export class DispatchWorker {
  private readonly consumerTags: string[] = [];
  private readonly inFlight = new Set<Promise<void>>();

  constructor(
    private readonly db: Db,
    private readonly channel: AmqpChannel,
    private readonly providers: ProviderClient,
    private readonly logger: Logger,
    private readonly options: WorkerOptions,
  ) {}

  async start(): Promise<void> {
    await this.channel.prefetch(this.options.prefetch);
    for (const name of this.options.channels) {
      const { consumerTag } = await this.channel.consume(queueFor(name), (msg) => {
        if (!msg) return; // consumer cancelled by the broker
        const task = this.handle(msg).finally(() => this.inFlight.delete(task));
        this.inFlight.add(task);
      });
      this.consumerTags.push(consumerTag);
    }
  }

  /** Stops taking new messages and waits for the ones in flight to finish. */
  async stop(): Promise<void> {
    await Promise.all(this.consumerTags.splice(0).map((tag) => this.channel.cancel(tag)));
    await Promise.allSettled([...this.inFlight]);
  }

  private async handle(msg: ConsumeMessage): Promise<void> {
    try {
      const outcome = await this.process(msg.content);
      if (outcome === 'retry') this.channel.nack(msg, false, true);
      else this.channel.ack(msg);
    } catch (error) {
      // Database or broker trouble: hand the message back and let another attempt deal with it.
      this.logger.error({ err: error }, 'message handling failed');
      this.channel.nack(msg, false, true);
    }
  }

  /** Processes one queue message body. Public for tests: the queue plumbing is in `handle`. */
  async process(body: Buffer): Promise<Outcome> {
    const parsed = dispatchMessageSchema.safeParse(safeJson(body));
    if (!parsed.success) {
      this.logger.error({ body: body.toString().slice(0, 200) }, 'invalid queue message dropped');
      return 'invalid';
    }
    const { messageId, channel } = parsed.data;

    const claimed = await this.db
      .updateTable('messages')
      .set({
        status: 'sending',
        attempts: sql<number>`attempts + 1`,
        lease_expires_at: sql<Date>`now() + make_interval(secs => ${this.options.leaseMs / 1000})`,
        updated_at: sql<Date>`now()`,
      })
      .where('id', '=', messageId)
      .where('status', '=', 'queued')
      .returning(['id', 'recipient', 'content', 'attempts'])
      .executeTakeFirst();
    if (!claimed) return 'skipped';

    const provider = PROVIDERS[channel][0];
    const result = await this.providers.send(provider, messageId, { to: claimed.recipient, content: claimed.content });
    return this.record(messageId, claimed.attempts, provider, result);
  }

  private async record(messageId: string, attempt: number, provider: string, result: SendResult): Promise<Outcome> {
    // Fencing: only the holder of this attempt may write. If the lease expired and the
    // message was claimed again, this update matches nothing and the newer attempt wins.
    const fenced = this.db
      .updateTable('messages')
      .where('id', '=', messageId)
      .where('status', '=', 'sending')
      .where('attempts', '=', attempt);

    switch (result.kind) {
      case 'sent':
        await fenced
          .set({
            status: 'sent',
            provider,
            provider_message_id: result.providerMessageId,
            sent_at: sql<Date>`now()`,
            lease_expires_at: null,
            last_error: null,
            updated_at: sql<Date>`now()`,
          })
          .execute();
        return 'sent';
      case 'permanent-error':
        await fenced
          .set({
            status: 'failed',
            provider,
            last_error: result.error,
            lease_expires_at: null,
            updated_at: sql<Date>`now()`,
          })
          .execute();
        return 'failed';
      case 'temporary-error':
        // Phase 1 requeues immediately; phase 2 replaces this with delayed retries and a DLQ.
        await fenced
          .set({ status: 'queued', last_error: result.error, lease_expires_at: null, updated_at: sql<Date>`now()` })
          .execute();
        return 'retry';
    }
  }
}

function safeJson(body: Buffer): unknown {
  try {
    return JSON.parse(body.toString());
  } catch {
    return undefined;
  }
}
