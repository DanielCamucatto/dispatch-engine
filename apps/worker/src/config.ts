import { z } from 'zod';
import { CHANNELS } from '@dispatch/domain';

const envSchema = z.object({
  DATABASE_URL: z.url(),
  RABBITMQ_URL: z.string().startsWith('amqp'),
  FAKE_PROVIDER_URL: z.url(),
  WORKER_CHANNELS: z
    .string()
    .default(CHANNELS.join(','))
    .transform((s) => s.split(',').map((c) => c.trim()))
    .pipe(z.array(z.enum(CHANNELS)).min(1)),
  WORKER_PREFETCH: z.coerce.number().int().min(1).max(1000).default(50),
  WORKER_LEASE_MS: z.coerce.number().int().min(1000).default(60_000),
  PROVIDER_TIMEOUT_MS: z.coerce.number().int().min(100).default(10_000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
});

export type WorkerConfig = z.infer<typeof envSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): WorkerConfig {
  const config = envSchema.parse(env);
  if (config.PROVIDER_TIMEOUT_MS >= config.WORKER_LEASE_MS) {
    throw new Error('PROVIDER_TIMEOUT_MS must be shorter than WORKER_LEASE_MS, or a slow send could outlive its claim');
  }
  return config;
}
