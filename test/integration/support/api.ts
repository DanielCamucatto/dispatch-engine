import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { createApp } from '@dispatch/api';

export async function startApi(databaseUrl: string): Promise<NestFastifyApplication> {
  const app = await createApp({ databaseUrl, port: 0, host: '127.0.0.1', dbPoolSize: 20 }, { logger: false });
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  return app;
}

export function smsCampaign(recipients: number, name = 'Launch') {
  return {
    name,
    channel: 'sms' as const,
    content: { text: 'Hi {{name}}, your code is {{code}}' },
    recipients: Array.from({ length: recipients }, (_, i) => ({
      to: `+55119${String(i).padStart(8, '0')}`,
      variables: { name: `User ${i}`, code: String(1000 + i) },
    })),
  };
}
