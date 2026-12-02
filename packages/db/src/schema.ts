import type { ColumnType, Generated, Insertable, Selectable } from 'kysely';
import type { Channel, MessageStatus } from '@dispatch/domain';

/**
 * Table types, written by hand next to the migrations (ADR 0003).
 * The integration tests insert and read every column, so drift shows up as a failing test.
 */

type CreatedAt = ColumnType<Date, never, never>;
type UpdatedAt = ColumnType<Date, never, Date>;

export interface CampaignsTable {
  id: Generated<string>;
  name: string;
  channel: Channel;
  content: ColumnType<Record<string, string>, string, never>;
  recipient_count: number;
  created_at: CreatedAt;
}

export interface MessagesTable {
  id: Generated<string>;
  campaign_id: string;
  channel: Channel;
  recipient: string;
  /** Content rendered for this recipient. Immutable once written. */
  content: ColumnType<Record<string, string>, string, never>;
  status: ColumnType<MessageStatus, MessageStatus | undefined, MessageStatus>;
  attempts: ColumnType<number, never, number>;
  lease_expires_at: ColumnType<Date | null, never, Date | null>;
  provider: ColumnType<string | null, never, string | null>;
  provider_message_id: ColumnType<string | null, never, string | null>;
  last_error: ColumnType<string | null, never, string | null>;
  sent_at: ColumnType<Date | null, never, Date | null>;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
}

export interface OutboxTable {
  id: ColumnType<string, never, never>;
  message_id: string;
  routing_key: string;
  payload: ColumnType<Record<string, unknown>, string, never>;
  created_at: CreatedAt;
  published_at: ColumnType<Date | null, never, Date>;
}

export interface IdempotencyKeysTable {
  key: string;
  request_hash: string;
  campaign_id: string;
  created_at: CreatedAt;
}

export interface Database {
  campaigns: CampaignsTable;
  messages: MessagesTable;
  outbox: OutboxTable;
  idempotency_keys: IdempotencyKeysTable;
}

export type Campaign = Selectable<CampaignsTable>;
export type Message = Selectable<MessagesTable>;
export type NewMessage = Insertable<MessagesTable>;
export type OutboxRow = Selectable<OutboxTable>;
