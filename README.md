# dispatch-engine

A multi-channel message dispatch engine (SMS, e-mail and WhatsApp) built to show how to send millions of messages **without losing or duplicating any**, even when processes crash and providers fail.

> Status: phase 1 of 4 (core flow) is done. Retries with backoff, DLQ, rate limiting, circuit breaking, observability and load numbers come next. See [the design](docs/design.md).

## How it works

```
client ──▶ api ──one transaction──▶ Postgres (campaigns, messages, outbox)
                                        │ relay: FOR UPDATE SKIP LOCKED, publisher confirms
                                        ▼
                              RabbitMQ (one quorum queue per channel)
                                        │ worker: claim with lease, send, record fenced result
                                        ▼
                                 providers (fake, idempotent)
```

| Guarantee                                         | Mechanism                                                                                            | Proven by                                                                                                |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| A repeated `POST /campaigns` creates one campaign | `Idempotency-Key` stored in the same transaction; concurrent duplicates serialize on its primary key | [`api.test.ts`](test/integration/api.test.ts): 10 concurrent requests, 1 campaign                        |
| No message is lost between Postgres and RabbitMQ  | [Transactional outbox](docs/adr/0001-transactional-outbox.md)                                        | [`relay.test.ts`](test/integration/relay.test.ts)                                                        |
| Several relays never publish a row twice          | `FOR UPDATE SKIP LOCKED`                                                                             | 4 relays, 3 000 rows, 3 000 unique messages                                                              |
| No message is sent twice                          | claim + lease, `Idempotency-Key` at the provider, fencing by attempt                                 | [`flow.test.ts`](test/integration/flow.test.ts): 30% errors and lost responses, 1 000 sent, 0 duplicates |
| A worker crash does not strand a message          | lease sweeper requeues expired leases through the outbox                                             | `flow.test.ts`: crash after the provider accepted                                                        |

Decisions are recorded as ADRs in [`docs/adr`](docs/adr).

## Run it

Requirements: Node 22+, pnpm 11 and Docker.

```bash
pnpm install
pnpm infra:up                 # Postgres, RabbitMQ and Redis on shifted ports
cp .env.example .env && set -a && . ./.env && set +a
pnpm db:migrate
pnpm build

# one terminal each
node apps/fake-provider/dist/main.js
node apps/relay/dist/main.js
node apps/worker/dist/main.js
node apps/api/dist/main.js
```

```bash
curl -X POST localhost:4400/campaigns \
  -H 'content-type: application/json' -H 'idempotency-key: demo-1' \
  -d '{"name":"Demo","channel":"sms","content":{"text":"Hi {{name}}"},
       "recipients":[{"to":"+5511999990001","variables":{"name":"Ana"}}]}'

curl localhost:4400/campaigns/<id>            # counts per status
curl localhost:4410/admin/stats               # what the fake providers really sent
```

## Tests

```bash
pnpm test:unit          # fast, no Docker
pnpm test:integration   # Testcontainers: real Postgres and RabbitMQ
```

## Repository layout

```
apps/api            NestJS + Fastify: campaigns, idempotency, status
apps/relay          outbox → RabbitMQ, lease sweeper
apps/worker         consumes queues, sends through providers
apps/fake-provider  fake SMS, e-mail and WhatsApp providers with configurable failures
packages/domain     channels, message states, queue and provider contracts
packages/db         Kysely schema and migrations
packages/messaging  RabbitMQ topology
```

## License

MIT
