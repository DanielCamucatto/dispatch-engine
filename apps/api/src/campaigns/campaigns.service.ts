import { randomUUID } from 'node:crypto';
import { Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import type { Db } from '@dispatch/db';
import { type CreateCampaign, type DispatchMessage, type MessageStatus, renderContent } from '@dispatch/domain';
import { requestHash } from '../common/request-hash.js';
import { DB } from '../database.module.js';
import {
  type CampaignDetailView,
  type CampaignView,
  emptyStatusCounts,
  type MessageView,
  toCampaignView,
  toMessageView,
} from './campaign.views.js';

/** Rows per INSERT: keeps every statement well under Postgres' 65 535 bind-parameter limit. */
const FAN_OUT_CHUNK = 1000;
const UNIQUE_VIOLATION = '23505';

export interface CreateResult {
  campaign: CampaignView;
  /** True when the key was seen before and the stored campaign is returned. */
  replayed: boolean;
}

@Injectable()
export class CampaignsService {
  constructor(@Inject(DB) private readonly db: Db) {}

  /**
   * Creates the campaign, its idempotency key, one message per recipient and one outbox row
   * per message in a single transaction (ADR 0001). A concurrent request with the same key
   * blocks on the key's primary key, fails with a unique violation once the first commits,
   * and is answered from the stored key.
   */
  async create(idempotencyKey: string, input: CreateCampaign): Promise<CreateResult> {
    const hash = requestHash(input);
    try {
      return await this.db.transaction().execute(async (trx) => {
        const existing = await trx
          .selectFrom('idempotency_keys')
          .selectAll()
          .where('key', '=', idempotencyKey)
          .executeTakeFirst();
        if (existing) return this.replay(existing.request_hash, hash, existing.campaign_id);

        const campaign = await trx
          .insertInto('campaigns')
          .values({
            name: input.name,
            channel: input.channel,
            content: JSON.stringify(input.content),
            recipient_count: input.recipients.length,
          })
          .returningAll()
          .executeTakeFirstOrThrow();

        // Inserted right after the campaign so a concurrent duplicate blocks here, before the fan-out.
        await trx
          .insertInto('idempotency_keys')
          .values({ key: idempotencyKey, request_hash: hash, campaign_id: campaign.id })
          .execute();

        for (let start = 0; start < input.recipients.length; start += FAN_OUT_CHUNK) {
          const chunk = input.recipients.slice(start, start + FAN_OUT_CHUNK).map((recipient) => ({
            id: randomUUID(),
            campaign_id: campaign.id,
            channel: input.channel,
            recipient: recipient.to,
            content: JSON.stringify(renderContent(input, recipient.variables)),
          }));
          await trx.insertInto('messages').values(chunk).execute();
          await trx
            .insertInto('outbox')
            .values(
              chunk.map((m) => {
                const payload: DispatchMessage = {
                  v: 1,
                  messageId: m.id,
                  campaignId: campaign.id,
                  channel: input.channel,
                };
                return { message_id: m.id, routing_key: input.channel, payload: JSON.stringify(payload) };
              }),
            )
            .execute();
        }

        return { campaign: toCampaignView(campaign), replayed: false };
      });
    } catch (error) {
      if (isUniqueViolation(error, 'idempotency_keys_pkey')) {
        const stored = await this.db
          .selectFrom('idempotency_keys')
          .selectAll()
          .where('key', '=', idempotencyKey)
          .executeTakeFirstOrThrow();
        return this.replay(stored.request_hash, hash, stored.campaign_id);
      }
      throw error;
    }
  }

  async get(id: string): Promise<CampaignDetailView> {
    const campaign = await this.db.selectFrom('campaigns').selectAll().where('id', '=', id).executeTakeFirst();
    if (!campaign) throw new NotFoundException(`Campaign ${id} not found`);

    const rows = await this.db
      .selectFrom('messages')
      .select(['status', (eb) => eb.fn.countAll<string>().as('count')])
      .where('campaign_id', '=', id)
      .groupBy('status')
      .execute();
    const messages = emptyStatusCounts();
    for (const row of rows) messages[row.status] = Number(row.count);

    return { ...toCampaignView(campaign), messages };
  }

  /** Keyset pagination by message id: stable under concurrent status updates. */
  async listMessages(
    campaignId: string,
    opts: { status?: MessageStatus; after?: string; limit: number },
  ): Promise<{ items: MessageView[]; nextCursor: string | null }> {
    await this.get(campaignId);
    let query = this.db
      .selectFrom('messages')
      .selectAll()
      .where('campaign_id', '=', campaignId)
      .orderBy('id')
      .limit(opts.limit + 1);
    if (opts.status) query = query.where('status', '=', opts.status);
    if (opts.after) query = query.where('id', '>', opts.after);

    const rows = await query.execute();
    const page = rows.slice(0, opts.limit);
    return {
      items: page.map(toMessageView),
      nextCursor: rows.length > opts.limit ? (page.at(-1)?.id ?? null) : null,
    };
  }

  private async replay(storedHash: string, hash: string, campaignId: string): Promise<CreateResult> {
    if (storedHash !== hash) {
      throw new UnprocessableEntityException('Idempotency-Key was already used with a different request body');
    }
    const campaign = await this.db
      .selectFrom('campaigns')
      .selectAll()
      .where('id', '=', campaignId)
      .executeTakeFirstOrThrow();
    return { campaign: toCampaignView(campaign), replayed: true };
  }
}

function isUniqueViolation(error: unknown, constraint: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: string }).code === UNIQUE_VIOLATION &&
    (error as { constraint?: string }).constraint === constraint
  );
}
