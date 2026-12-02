import { z } from 'zod';
import {
  type Channel,
  emailContentSchema,
  recipientAddressSchema,
  smsContentSchema,
  whatsappContentSchema,
} from './channels.js';

export const MAX_RECIPIENTS_PER_CAMPAIGN = 10_000;

const variablesSchema = z.record(z.string().regex(/^\w{1,64}$/), z.string().max(1000)).optional();

function campaignVariant<C extends Channel, S extends z.ZodType>(channel: C, content: S) {
  return z
    .object({
      name: z.string().trim().min(1).max(200),
      channel: z.literal(channel),
      content,
      recipients: z
        .array(z.object({ to: recipientAddressSchema[channel], variables: variablesSchema }).strict())
        .min(1)
        .max(MAX_RECIPIENTS_PER_CAMPAIGN),
    })
    .strict();
}

/** Request body of `POST /campaigns`; the channel decides the content and address formats. */
export const createCampaignSchema = z.discriminatedUnion('channel', [
  campaignVariant('sms', smsContentSchema),
  campaignVariant('email', emailContentSchema),
  campaignVariant('whatsapp', whatsappContentSchema),
]);

export type CreateCampaign = z.infer<typeof createCampaignSchema>;

/** Fills `{{placeholder}}` tokens; unknown placeholders are left as they are. */
export function renderTemplate(template: string, variables: Record<string, string> = {}): string {
  return template.replace(/\{\{\s*(\w+)\s*\}\}/g, (match, key: string) => variables[key] ?? match);
}

/**
 * Content stored on each message and sent to the provider: placeholders already filled.
 * WhatsApp templates are rendered by the provider, so their variables travel as a JSON string.
 */
export function renderContent(
  campaign: CreateCampaign,
  variables: Record<string, string> = {},
): Record<string, string> {
  switch (campaign.channel) {
    case 'sms':
      return { text: renderTemplate(campaign.content.text, variables) };
    case 'email':
      return {
        subject: renderTemplate(campaign.content.subject, variables),
        body: renderTemplate(campaign.content.body, variables),
      };
    case 'whatsapp':
      return { ...campaign.content, variables: JSON.stringify(variables) };
  }
}
