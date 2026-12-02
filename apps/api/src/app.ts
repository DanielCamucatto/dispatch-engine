import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { AppModule } from './app.module.js';
import type { ApiConfig } from './config.js';

/** Recipients are capped at 10 000, which fits well inside 5 MB of JSON. */
const BODY_LIMIT_BYTES = 5 * 1024 * 1024;

export async function createApp(config: ApiConfig, options: { logger?: false } = {}): Promise<NestFastifyApplication> {
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule.forRoot(config),
    new FastifyAdapter({ bodyLimit: BODY_LIMIT_BYTES }),
    { logger: options.logger ?? ['error', 'warn', 'log'] },
  );
  app.enableShutdownHooks();
  return app;
}
