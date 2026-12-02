import { describe, expect, it } from 'vitest';
import { classify } from './provider-client.js';

describe('classify', () => {
  it('reads the provider message id from a 2xx', () => {
    expect(classify(200, '{"providerMessageId":"p-1"}')).toEqual({ kind: 'sent', providerMessageId: 'p-1' });
  });

  it('treats a 2xx without an id as temporary, never as sent', () => {
    expect(classify(200, 'ok').kind).toBe('temporary-error');
  });

  it.each([408, 429, 500, 503])('retries HTTP %i', (status) => {
    expect(classify(status, '').kind).toBe('temporary-error');
  });

  it.each([400, 404, 422])('gives up on HTTP %i', (status) => {
    expect(classify(status, '').kind).toBe('permanent-error');
  });
});
