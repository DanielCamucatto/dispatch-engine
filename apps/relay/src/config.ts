import { z } from 'zod';

const envSchema = z.object({
  DATABASE_URL: z.url(),
  RABBITMQ_URL: z.string().startsWith('amqp'),
  RELAY_BATCH_SIZE: z.coerce.number().int().min(1).max(5000).default(500),
  RELAY_IDLE_DELAY_MS: z.coerce.number().int().min(1).default(100),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
});

export type RelayConfig = z.infer<typeof envSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): RelayConfig {
  return envSchema.parse(env);
}
