# dispatch-engine

A multi-channel message dispatch engine (SMS, e-mail and WhatsApp) built to show how to send millions of messages **without losing or duplicating any**, even when processes crash and providers fail.

> Status: the core flow and its deployment (Docker images, Helm chart, autoscaling on Kubernetes) are done. Retries with backoff, DLQ, rate limiting, circuit breaking, observability and load numbers come next. See [the design](docs/design.md) and [the deployment design](docs/deploy.md).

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

## Runs on Kubernetes

Every push runs the whole system on a three-node [kind](https://kind.sigs.k8s.io) cluster ([`deploy/e2e/run.sh`](deploy/e2e/run.sh)) and fails unless all of this holds:

| Claim                                                                                                 | How the test checks it                                                                       | Last result                             |
| ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | --------------------------------------- |
| Every message is sent exactly once on Kubernetes                                                      | 4 campaigns, 20,000 SMS; the fake provider counts unique and repeated sends                  | 20,000 sent, 0 duplicates               |
| Workers scale with the queue, not CPU ([ADR 0007](docs/adr/0007-autoscale-workers-on-queue-depth.md)) | KEDA on RabbitMQ queue depth; the test records ready worker replicas                         | 1 → 4 workers within 5 s of the backlog |
| Upgrades do not drop requests                                                                         | a pod calls `/health` every 200 ms during `helm upgrade` to a new image                      | about 200 calls, 0 failures             |
| Network isolation is enforced, not just declared                                                      | default-deny NetworkPolicies; a pod outside the release must fail to reach the fake provider | blocked as expected                     |

What the [Helm chart](deploy/helm/dispatch-engine) sets up:

- **Images** ([ADR 0005](docs/adr/0005-distroless-images.md)): one Dockerfile, one target per process, distroless and non-root, about 55 MB compressed. CI scans them with Trivy (no fixable high or critical vulnerabilities allowed) and pushes them to GitHub Container Registry with provenance and an SBOM.
- **Schema first**: migrations run as a Helm pre-install/pre-upgrade Job, so new code never meets an old schema.
- **Safe rollouts**: readiness tied to Postgres, `maxUnavailable: 0`, a `preStop` delay so pods leave the Service before they stop, PodDisruptionBudgets and topology spread.
- **Least privilege**: non-root, read-only root filesystem, all capabilities dropped, seccomp `RuntimeDefault`, no service account token.
- **Bring your own Postgres and RabbitMQ** ([ADR 0006](docs/adr/0006-chart-without-stateful-dependencies.md)): the chart reads their URLs from an existing Secret and never deletes data on uninstall.

```bash
pnpm e2e:k8s    # needs Docker, kind, kubectl, helm; about 5 minutes
```

To install on a cluster:

```bash
kubectl create namespace dispatch
kubectl -n dispatch apply -k deploy/dev     # development Postgres and RabbitMQ only
helm install dispatch deploy/helm/dispatch-engine -n dispatch \
  --set image.tag=<git sha> --set worker.autoscaling.enabled=true   # autoscaling needs KEDA
```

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
deploy/helm         Helm chart
deploy/dev          development Postgres and RabbitMQ for local clusters
deploy/e2e          kind cluster, test values and the end-to-end script
Dockerfile          one target per process
```

## Author

Built by [Daniel Camuçatto](https://danielcamucatto.dev.br/?utm_source=github&utm_medium=readme&utm_campaign=dispatch-engine), who writes about software engineering and security with AI agents at [danielcamucatto.dev.br/artigos](https://danielcamucatto.dev.br/artigos/?utm_source=github&utm_medium=readme&utm_campaign=dispatch-engine) (pt-BR).

## License

MIT
