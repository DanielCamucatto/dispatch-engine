import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { RabbitMQContainer, type StartedRabbitMQContainer } from '@testcontainers/rabbitmq';
import { createDb, type Db, migrateToLatest } from '@dispatch/db';

/** Same major versions as infra/docker-compose.yml. */
const POSTGRES_IMAGE = 'postgres:17-alpine';
const RABBITMQ_IMAGE = 'rabbitmq:4.1-management-alpine';

export interface TestPostgres {
  container: StartedPostgreSqlContainer;
  url: string;
  db: Db;
  stop(): Promise<void>;
}

export async function startPostgres(): Promise<TestPostgres> {
  const container = await new PostgreSqlContainer(POSTGRES_IMAGE).start();
  const url = container.getConnectionUri();
  const db = createDb({ connectionString: url });
  await migrateToLatest(db);
  return {
    container,
    url,
    db,
    async stop() {
      await db.destroy();
      await container.stop();
    },
  };
}

export async function startRabbit(): Promise<{ container: StartedRabbitMQContainer; url: string }> {
  const container = await new RabbitMQContainer(RABBITMQ_IMAGE).start();
  return { container, url: container.getAmqpUrl() };
}
