import { describe, expect, it } from 'vitest';
import { createCampaignSchema, MAX_RECIPIENTS_PER_CAMPAIGN, renderTemplate } from './campaign.js';

const sms = {
  name: 'Launch',
  channel: 'sms',
  content: { text: 'Hi {{name}}' },
  recipients: [{ to: '+5511999990001', variables: { name: 'Ana' } }],
};

describe('createCampaignSchema', () => {
  it('accepts a valid campaign for each channel', () => {
    expect(createCampaignSchema.safeParse(sms).success).toBe(true);
    expect(
      createCampaignSchema.safeParse({
        name: 'News',
        channel: 'email',
        content: { subject: 'Hello', body: 'Body' },
        recipients: [{ to: 'ana@example.com' }],
      }).success,
    ).toBe(true);
    expect(
      createCampaignSchema.safeParse({
        name: 'Promo',
        channel: 'whatsapp',
        content: { template: 'promo_v1', language: 'pt_BR' },
        recipients: [{ to: '+5511999990001' }],
      }).success,
    ).toBe(true);
  });

  it('rejects content that belongs to another channel', () => {
    const result = createCampaignSchema.safeParse({ ...sms, content: { subject: 'x', body: 'y' } });
    expect(result.success).toBe(false);
  });

  it('rejects an address in the wrong format for the channel', () => {
    const result = createCampaignSchema.safeParse({ ...sms, recipients: [{ to: 'ana@example.com' }] });
    expect(result.success).toBe(false);
  });

  it('caps the number of recipients', () => {
    const recipients = Array.from({ length: MAX_RECIPIENTS_PER_CAMPAIGN + 1 }, () => ({ to: '+5511999990001' }));
    expect(createCampaignSchema.safeParse({ ...sms, recipients }).success).toBe(false);
  });

  it('rejects unknown fields instead of silently dropping them', () => {
    expect(createCampaignSchema.safeParse({ ...sms, priority: 'high' }).success).toBe(false);
  });
});

describe('renderTemplate', () => {
  it('fills known placeholders and keeps unknown ones', () => {
    expect(renderTemplate('Hi {{ name }}, code {{code}}', { name: 'Ana' })).toBe('Hi Ana, code {{code}}');
  });
});
