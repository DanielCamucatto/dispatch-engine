import { type Kysely, sql } from 'kysely';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyDb = Kysely<any>;

export async function up(db: AnyDb): Promise<void> {
  await sql`
    CREATE TABLE campaigns (
      id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      name            text NOT NULL,
      channel         text NOT NULL CHECK (channel IN ('sms', 'email', 'whatsapp')),
      content         jsonb NOT NULL,
      recipient_count integer NOT NULL CHECK (recipient_count > 0),
      created_at      timestamptz NOT NULL DEFAULT now()
    )
  `.execute(db);

  await sql`
    CREATE TABLE messages (
      id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      campaign_id         uuid NOT NULL REFERENCES campaigns (id),
      channel             text NOT NULL CHECK (channel IN ('sms', 'email', 'whatsapp')),
      recipient           text NOT NULL,
      content             jsonb NOT NULL,
      status              text NOT NULL DEFAULT 'queued'
                          CHECK (status IN ('queued', 'sending', 'sent', 'delivered', 'failed')),
      attempts            integer NOT NULL DEFAULT 0,
      lease_expires_at    timestamptz,
      provider            text,
      provider_message_id text,
      last_error          text,
      sent_at             timestamptz,
      created_at          timestamptz NOT NULL DEFAULT now(),
      updated_at          timestamptz NOT NULL DEFAULT now(),
      CHECK (status <> 'sending' OR lease_expires_at IS NOT NULL)
    )
  `.execute(db);
  // Status counts per campaign and keyset pagination of a campaign's messages.
  await sql`CREATE INDEX messages_campaign_status_idx ON messages (campaign_id, status)`.execute(db);
  await sql`CREATE INDEX messages_campaign_id_idx ON messages (campaign_id, id)`.execute(db);

  await sql`
    CREATE TABLE outbox (
      id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      message_id   uuid NOT NULL REFERENCES messages (id),
      routing_key  text NOT NULL,
      payload      jsonb NOT NULL,
      created_at   timestamptz NOT NULL DEFAULT now(),
      published_at timestamptz
    )
  `.execute(db);
  // The relay only ever scans unpublished rows, oldest first; keep that index tiny.
  await sql`CREATE INDEX outbox_unpublished_idx ON outbox (id) WHERE published_at IS NULL`.execute(db);

  await sql`
    CREATE TABLE idempotency_keys (
      key          text PRIMARY KEY,
      request_hash text NOT NULL,
      campaign_id  uuid NOT NULL REFERENCES campaigns (id),
      created_at   timestamptz NOT NULL DEFAULT now()
    )
  `.execute(db);
}

export async function down(db: AnyDb): Promise<void> {
  await sql`DROP TABLE idempotency_keys, outbox, messages, campaigns`.execute(db);
}
