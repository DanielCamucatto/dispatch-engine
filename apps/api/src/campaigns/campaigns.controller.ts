import {
  Body,
  Controller,
  Get,
  Headers,
  HttpStatus,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { type CreateCampaign, createCampaignSchema, MESSAGE_STATUSES } from '@dispatch/domain';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import type { CampaignDetailView, CampaignView, MessageView } from './campaign.views.js';
import { CampaignsService } from './campaigns.service.js';

const idempotencyKeySchema = z
  .string({ error: 'Idempotency-Key header is required' })
  .min(1)
  .max(200)
  .regex(/^[\x21-\x7e]+$/, 'Idempotency-Key must be printable ASCII without spaces');

const listMessagesQuerySchema = z.object({
  status: z.enum(MESSAGE_STATUSES).optional(),
  after: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

@Controller('campaigns')
export class CampaignsController {
  constructor(@Inject(CampaignsService) private readonly campaigns: CampaignsService) {}

  /** 201 on first use of a key; 200 with `Idempotent-Replayed: true` when the same request is repeated. */
  @Post()
  async create(
    // @Headers() takes no pipes, so the key is validated in the handler.
    @Headers('idempotency-key') rawKey: string | undefined,
    @Body(new ZodValidationPipe(createCampaignSchema)) body: CreateCampaign,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<CampaignView> {
    const key = new ZodValidationPipe(idempotencyKeySchema).transform(rawKey);
    const { campaign, replayed } = await this.campaigns.create(key, body);
    reply.status(replayed ? HttpStatus.OK : HttpStatus.CREATED);
    if (replayed) reply.header('idempotent-replayed', 'true');
    return campaign;
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string): Promise<CampaignDetailView> {
    return this.campaigns.get(id);
  }

  @Get(':id/messages')
  listMessages(
    @Param('id', ParseUUIDPipe) id: string,
    @Query(new ZodValidationPipe(listMessagesQuerySchema)) query: z.infer<typeof listMessagesQuerySchema>,
  ): Promise<{ items: MessageView[]; nextCursor: string | null }> {
    return this.campaigns.listMessages(id, query);
  }
}
