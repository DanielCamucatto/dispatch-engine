import { z } from 'zod';
import { type Channel, channelSchema } from './channels.js';

export const DISPATCH_EXCHANGE = 'dispatch';

export function queueFor(channel: Channel): string {
  return `dispatch.${channel}`;
}

/**
 * Body of every queue message. It carries ids only: the worker loads the content
 * from Postgres, so personal data never sits in the broker.
 */
export const dispatchMessageSchema = z
  .object({
    v: z.literal(1),
    messageId: z.uuid(),
    campaignId: z.uuid(),
    channel: channelSchema,
  })
  .strict();

export type DispatchMessage = z.infer<typeof dispatchMessageSchema>;
