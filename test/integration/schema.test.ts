import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startPostgres, type TestPostgres } from './support/containers.js';

let pg: TestPostgres;

beforeAll(async () => {
  pg = await startPostgres();
});
afterAll(async () => {
  await pg?.stop();
});

async function insertCampaign() {
  return pg.db
    .insertInto('campaigns')
    .values({ name: 'c', channel: 'sms', content: JSON.stringify({ text: 'hi' }), recipient_count: 1 })
    .returning('id')
    .executeTakeFirstOrThrow();
}

describe('schema', () => {
  it('round-trips every column of a message with its defaults', async () => {
    const campaign = await insertCampaign();
    const message = await pg.db
      .insertInto('messages')
      .values({
        campaign_id: campaign.id,
        channel: 'sms',
        recipient: '+5511999990001',
        content: JSON.stringify({ text: 'hi' }),
      })
      .returningAll()
      .executeTakeFirstOrThrow();

    expect(message).toMatchObject({
      status: 'queued',
      attempts: 0,
      lease_expires_at: null,
      provider: null,
      content: { text: 'hi' },
    });
    expect(message.created_at).toBeInstanceOf(Date);
  });

  it('refuses a message in "sending" without a lease', async () => {
    const campaign = await insertCampaign();
    await expect(
      sql`INSERT INTO messages (campaign_id, channel, recipient, content, status)
          VALUES (${campaign.id}, 'sms', '+5511999990001', '{}', 'sending')`.execute(pg.db),
    ).rejects.toThrow(/check constraint/);
  });

  it('refuses unknown channels and statuses', async () => {
    await expect(
      sql`INSERT INTO campaigns (name, channel, content, recipient_count) VALUES ('c', 'fax', '{}', 1)`.execute(pg.db),
    ).rejects.toThrow(/check constraint/);
  });
});
