# Deployment design

Written before the Dockerfiles and the chart. It answers: how does each process ship, how does it run on Kubernetes, and how do we prove it works there?

## Goals

1. **One image per process**, small, non-root, with no shell or package manager, scanned for known vulnerabilities on every build.
2. **A Helm chart that runs the four processes** with health probes, safe rollouts, least privilege and network isolation, against Postgres and RabbitMQ that the chart does not own.
3. **Workers scale with the queue**, not with CPU: a backlog of 50,000 SMS should add workers; an idle queue should drop to the minimum.
4. **Proof in CI**: a real cluster (kind) installs the chart, sends a campaign, sees every message sent and sees the worker scale out.

## Images

```
Dockerfile (one file, one target per process)

  deps     node:22-trixie-slim + pnpm   pnpm fetch (cached by lockfile only)
  build    deps + sources               pnpm install --offline, tsc -b, pnpm deploy --prod per app
  api      distroless nodejs22 :nonroot   /app = deployed api,      CMD dist/main.js
  relay    distroless nodejs22 :nonroot   /app = deployed relay,    CMD dist/main.js
  worker   distroless nodejs22 :nonroot   /app = deployed worker,   CMD dist/main.js
  fake-provider ...
  migrate  distroless nodejs22 :nonroot   /app = deployed db,       CMD dist/cli.js
```

- `pnpm deploy --prod` copies one app with only its production dependencies, workspace packages included, so each image carries what that process needs and nothing else.
- The runtime base is distroless (ADR 0005): no shell means nothing to exec into and a much smaller attack surface; the price is debugging with ephemeral containers (`kubectl debug`).
- Tags: the git SHA (immutable, used by deployments) and `latest` on `main`. Images go to GitHub Container Registry with a provenance attestation and an SBOM.
- CI builds every target, scans with Trivy and fails on fixable critical or high vulnerabilities.

## Kubernetes

```
                 ┌──────────── namespace: dispatch ─────────────┐
 Ingress/port ──▶│ Service api ─▶ Deployment api (2+, PDB)       │
                 │                    │                          │
                 │ Job migrate (Helm pre-install/pre-upgrade hook)│
                 │                    ▼                          │
                 │ Deployment relay (2, SKIP LOCKED makes it safe)│──▶ Postgres (outside the chart)
                 │ Deployment worker (1..N, KEDA on queue depth) │──▶ RabbitMQ (outside the chart)
                 │ Deployment fake-provider + Service            │
                 │ NetworkPolicy: default deny, explicit allows  │
                 └───────────────────────────────────────────────┘
```

| Concern      | Decision                                                                                                                                                                                                     |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Config       | Non-secret settings in a ConfigMap; `DATABASE_URL` and `RABBITMQ_URL` from an existing Secret named in values (the chart never renders credentials).                                                         |
| Migrations   | A Job run as a Helm `pre-install,pre-upgrade` hook, so new code never starts against an old schema. Migrations must stay backwards compatible with the previous release (expand, then contract).             |
| Probes       | api: readiness `/health` (includes Postgres), liveness on the process port. relay and worker serve no HTTP: they exit on a lost connection and Kubernetes restarts them; no probe is better than a fake one. |
| Shutdown     | All processes already drain on SIGTERM. `terminationGracePeriodSeconds` is longer than the worker's provider timeout, so in-flight sends finish.                                                             |
| Availability | api and worker get a PodDisruptionBudget (`maxUnavailable: 1`), topology spread across nodes, and rolling updates with `maxUnavailable: 0`.                                                                  |
| Security     | `runAsNonRoot`, read-only root filesystem, all capabilities dropped, `seccompProfile: RuntimeDefault`, no service account token mounted.                                                                     |
| Network      | Default deny in the namespace; allow api ← anywhere on its port, everything → Postgres and RabbitMQ, worker → fake-provider, DNS.                                                                            |
| Scaling      | KEDA `ScaledObject` per channel queue (ADR 0007). Without KEDA installed the worker runs a fixed replica count.                                                                                              |

Postgres and RabbitMQ are **not** part of the chart (ADR 0006). For the kind test, `deploy/dev` holds minimal single-replica StatefulSets that are clearly marked as not for production.

## Proof

`deploy/e2e.sh`, run locally and in CI:

1. Create a kind cluster, load the images built from the current commit.
2. Install KEDA, the dev Postgres and RabbitMQ, then the chart (`helm install --wait`).
3. Send a campaign of 5,000 SMS through the API.
4. Assert: every message ends `sent`, the fake provider saw each message once, and the worker deployment scaled above one replica while the backlog existed.
5. Upgrade the release to a new image tag and assert the API answered throughout (rolling update with zero unavailable).

Static checks on every push: `helm lint`, the rendered manifests validated with kubeconform against the Kubernetes 1.37 schemas.

## Out of scope

- Postgres and RabbitMQ operators or managed services: the chart takes their URLs.
- Ingress controller and TLS: the chart exposes a Service; ingress is per cluster.
- Metrics, tracing and dashboards: phase 3 of the project plan.
