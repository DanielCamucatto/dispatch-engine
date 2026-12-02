import { z } from 'zod';

export const CHANNELS = ['sms', 'email', 'whatsapp'] as const;
export type Channel = (typeof CHANNELS)[number];
export const channelSchema = z.enum(CHANNELS);

/** Content shape per channel. Placeholders like `{{name}}` are filled from recipient variables. */
export const smsContentSchema = z.object({ text: z.string().min(1).max(1600) }).strict();
export const emailContentSchema = z
  .object({ subject: z.string().min(1).max(200), body: z.string().min(1).max(100_000) })
  .strict();
export const whatsappContentSchema = z
  .object({ template: z.string().min(1).max(512), language: z.string().min(2).max(10) })
  .strict();

export type SmsContent = z.infer<typeof smsContentSchema>;
export type EmailContent = z.infer<typeof emailContentSchema>;
export type WhatsappContent = z.infer<typeof whatsappContentSchema>;

export type ChannelContent = {
  sms: SmsContent;
  email: EmailContent;
  whatsapp: WhatsappContent;
};

/** Recipient address format per channel: E.164 phone for SMS and WhatsApp, e-mail otherwise. */
export const recipientAddressSchema = {
  sms: z.string().regex(/^\+[1-9]\d{7,14}$/, 'must be an E.164 phone number'),
  email: z.email(),
  whatsapp: z.string().regex(/^\+[1-9]\d{7,14}$/, 'must be an E.164 phone number'),
} satisfies Record<Channel, z.ZodType<string>>;
