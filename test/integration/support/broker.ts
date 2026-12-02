import { type Channel, type ChannelModel, connect } from 'amqplib';
import { type Channel as MessageChannel, queueFor } from '@dispatch/domain';
import { assertTopology } from '@dispatch/messaging';

export async function connectBroker(url: string): Promise<{ connection: ChannelModel; channel: Channel }> {
  const connection = await connect(url);
  const channel = await connection.createChannel();
  await assertTopology(channel);
  return { connection, channel };
}

/** Drains a queue and returns the parsed bodies (acknowledging each one). */
export async function drainQueue(channel: Channel, name: MessageChannel): Promise<unknown[]> {
  const bodies: unknown[] = [];
  for (;;) {
    const message = await channel.get(queueFor(name), { noAck: true });
    if (!message) return bodies;
    bodies.push(JSON.parse(message.content.toString()));
  }
}
