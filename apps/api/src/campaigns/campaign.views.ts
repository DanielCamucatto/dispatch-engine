import type { Campaign, Message } from '@dispatch/db';
import { type MessageStatus, MESSAGE_STATUSES } from '@dispatch/domain';

export interface CampaignView {
  id: string;
  name: string;
  channel: Campaign['channel'];
  recipientCount: number;
  createdAt: string;
}

export interface CampaignDetailView extends CampaignView {
  messages: Record<MessageStatus, number>;
}

export interface MessageView {
  id: string;
  recipient: string;
  status: MessageStatus;
  attempts: number;
  provider: string | null;
  providerMessageId: string | null;
  lastError: string | null;
  sentAt: string | null;
  updatedAt: string;
}

export function toCampaignView(c: Campaign): CampaignView {
  return {
    id: c.id,
    name: c.name,
    channel: c.channel,
    recipientCount: c.recipient_count,
    createdAt: c.created_at.toISOString(),
  };
}

export function emptyStatusCounts(): Record<MessageStatus, number> {
  return Object.fromEntries(MESSAGE_STATUSES.map((s) => [s, 0])) as Record<MessageStatus, number>;
}

export function toMessageView(m: Message): MessageView {
  return {
    id: m.id,
    recipient: m.recipient,
    status: m.status,
    attempts: m.attempts,
    provider: m.provider,
    providerMessageId: m.provider_message_id,
    lastError: m.last_error,
    sentAt: m.sent_at?.toISOString() ?? null,
    updatedAt: m.updated_at.toISOString(),
  };
}
