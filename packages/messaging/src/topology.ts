import type { Channel } from 'amqplib';
import { CHANNELS, DISPATCH_EXCHANGE, queueFor } from '@dispatch/domain';

/**
 * Declares the broker layout (ADR 0002). Idempotent: every process asserts it on start,
 * so no deploy step or start order is needed.
 *
 *   exchange "dispatch" (direct) ──sms──────▶ dispatch.sms
 *                                ──email────▶ dispatch.email
 *                                ──whatsapp─▶ dispatch.whatsapp
 */
export async function assertTopology(channel: Channel): Promise<void> {
  await channel.assertExchange(DISPATCH_EXCHANGE, 'direct', { durable: true });
  for (const name of CHANNELS) {
    const queue = queueFor(name);
    // Quorum queues replicate and survive a broker restart; they are RabbitMQ's recommended durable queue.
    await channel.assertQueue(queue, { durable: true, arguments: { 'x-queue-type': 'quorum' } });
    await channel.bindQueue(queue, DISPATCH_EXCHANGE, name);
  }
}
