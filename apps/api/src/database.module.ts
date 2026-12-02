import { Global, Inject, Module, type OnApplicationShutdown } from '@nestjs/common';
import { createDb, type Db } from '@dispatch/db';
import { API_CONFIG, type ApiConfig } from './config.js';

export const DB = Symbol('DB');

@Global()
@Module({
  providers: [
    {
      provide: DB,
      inject: [API_CONFIG],
      useFactory: (config: ApiConfig): Db =>
        createDb({ connectionString: config.databaseUrl, maxConnections: config.dbPoolSize }),
    },
  ],
  exports: [DB],
})
export class DatabaseModule implements OnApplicationShutdown {
  constructor(@Inject(DB) private readonly db: Db) {}

  async onApplicationShutdown(): Promise<void> {
    await this.db.destroy();
  }
}
