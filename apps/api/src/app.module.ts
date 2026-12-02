import { type DynamicModule, Module } from '@nestjs/common';
import { CampaignsController } from './campaigns/campaigns.controller.js';
import { CampaignsService } from './campaigns/campaigns.service.js';
import { API_CONFIG, type ApiConfig } from './config.js';
import { DatabaseModule } from './database.module.js';
import { HealthController } from './health/health.controller.js';

@Module({})
export class AppModule {
  /** Config is passed in rather than read from the environment, so tests can build the app freely. */
  static forRoot(config: ApiConfig): DynamicModule {
    return {
      module: AppModule,
      imports: [
        {
          module: class ConfigModule {},
          global: true,
          providers: [{ provide: API_CONFIG, useValue: config }],
          exports: [API_CONFIG],
        },
        DatabaseModule,
      ],
      controllers: [CampaignsController, HealthController],
      providers: [CampaignsService],
    };
  }
}
