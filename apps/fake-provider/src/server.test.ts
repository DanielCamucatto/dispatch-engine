import { afterEach, describe, expect, it } from 'vitest';
import { createFakeProvider } from './server.js';

let app = createFakeProvider();
afterEach(async () => {
  await app.close();
  app = createFakeProvider();
});

const send = (key: string, provider = 'sms-alpha') =>
  app.inject({
    method: 'POST',
    url: `/providers/${provider}/messages`,
    headers: { 'idempotency-key': key },
    payload: { to: '+5511999990001', content: { text: 'hi' } },
  });

const stats = async () => (await app.inject({ method: 'GET', url: '/admin/stats' })).json()['sms-alpha'];

describe('fake provider', () => {
  it('answers the health check', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.json()).toEqual({ status: 'ok' });
  });

  it('sends once per idempotency key and returns the same id on repeats', async () => {
    const first = await send('m-1');
    const second = await send('m-1');

    expect(first.statusCode).toBe(200);
    expect(second.json()).toEqual(first.json());
    expect(await stats()).toMatchObject({ requests: 2, sent: 1, duplicates: 1, uniqueSent: 1 });
  });

  it('records the send when it loses the response, so a retry is a duplicate', async () => {
    await app.inject({ method: 'PUT', url: '/admin/providers/sms-alpha', payload: { responseLossRate: 1 } });
    expect((await send('m-2')).statusCode).toBe(503);

    await app.inject({ method: 'PUT', url: '/admin/providers/sms-alpha', payload: { responseLossRate: 0 } });
    expect((await send('m-2')).statusCode).toBe(200);
    expect(await stats()).toMatchObject({ sent: 1, duplicates: 1 });
  });

  it('does not send while down or on errors', async () => {
    await app.inject({ method: 'PUT', url: '/admin/providers/sms-alpha', payload: { down: true } });
    expect((await send('m-3')).statusCode).toBe(503);
    await app.inject({
      method: 'PUT',
      url: '/admin/providers/sms-alpha',
      payload: { down: false, permanentErrorRate: 1 },
    });
    expect((await send('m-3')).statusCode).toBe(400);
    expect(await stats()).toMatchObject({ sent: 0, temporaryErrors: 1, permanentErrors: 1 });
  });

  it('rejects requests without an idempotency key and unknown providers', async () => {
    const noKey = await app.inject({ method: 'POST', url: '/providers/sms-alpha/messages', payload: {} });
    expect(noKey.statusCode).toBe(400);
    expect((await send('m-4', 'nope')).statusCode).toBe(404);
  });
});
