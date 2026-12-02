import { z } from 'zod';
import type { Channel } from './channels.js';

/** Fake providers per channel. Two per channel so failover has somewhere to go (phase 2). */
export const PROVIDERS = {
  sms: ['sms-alpha', 'sms-beta'],
  email: ['email-alpha', 'email-beta'],
  whatsapp: ['whatsapp-alpha', 'whatsapp-beta'],
} as const satisfies Record<Channel, readonly string[]>;

export type ProviderName = (typeof PROVIDERS)[Channel][number];

export const providerSendRequestSchema = z.object({
  to: z.string().min(1),
  /** Rendered content, already specific to the channel. */
  content: z.record(z.string(), z.string()),
});
export type ProviderSendRequest = z.infer<typeof providerSendRequestSchema>;

export const providerSendResponseSchema = z.object({ providerMessageId: z.string().min(1) });
export type ProviderSendResponse = z.infer<typeof providerSendResponseSchema>;
