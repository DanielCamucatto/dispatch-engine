# ADR 0005: Distroless runtime images, one Dockerfile with a target per process

- Status: accepted
- Date: 2026-12-02

## Context

Four processes (and a migration runner) share one pnpm workspace. Each needs an image that is small, starts fast, runs as non-root and carries as few packages with known vulnerabilities as possible.

## Options

| Base                                              | Size (Node 22)         | Shell / package manager | Non-root by default    | Debugging                                   |
| ------------------------------------------------- | ---------------------- | ----------------------- | ---------------------- | ------------------------------------------- |
| `node:22-trixie-slim`                             | about 75 MB compressed | yes / apt               | no (needs `USER node`) | `kubectl exec`                              |
| `node:22-alpine`                                  | about 55 MB            | yes / apk               | no                     | `kubectl exec`; musl differences            |
| **`gcr.io/distroless/nodejs22-debian13:nonroot`** | about 45 MB            | no / no                 | yes                    | `kubectl debug` with an ephemeral container |

And for the layout: one Dockerfile per app (duplicated build stages) or **one Dockerfile with a target per app** (shared, cached build stage).

## Decision

One multi-stage Dockerfile. A shared stage fetches dependencies keyed on the lockfile only and builds everything once; `pnpm deploy --prod` extracts each app with its production dependencies; each target copies one app onto the distroless `nonroot` base.

## Consequences

- No shell in production images: nothing to exec into after a compromise, and fewer OS packages for scanners to flag. Debugging uses `kubectl debug -it <pod> --image=busybox --target=<container>`.
- Health checks cannot be shell commands; the API exposes HTTP, and the other processes rely on exiting when their dependencies fail (see `docs/deploy.md`).
- Changing a source file rebuilds the build stage once for all targets; dependency layers stay cached until the lockfile changes.
