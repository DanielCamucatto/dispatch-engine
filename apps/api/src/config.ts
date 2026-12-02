import { z } from 'zod';

const envSchema = z.object({
  DATABASE_URL: z.url(),
  API_PORT: z.coerce.number().int().positive().default(4400),
  API_HOST: z.string().default('0.0.0.0'),
  DB_POOL_SIZE: z.coerce.number().int().positive().default(10),
});

export type ApiConfig = {
  databaseUrl: string;
  port: number;
  host: string;
  dbPoolSize: number;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const parsed = envSchema.parse(env);
  return {
    databaseUrl: parsed.DATABASE_URL,
    port: parsed.API_PORT,
    host: parsed.API_HOST,
    dbPoolSize: parsed.DB_POOL_SIZE,
  };
}

export const API_CONFIG = Symbol('API_CONFIG');
