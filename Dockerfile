# syntax=docker/dockerfile:1.14
# One Dockerfile, one target per process (ADR 0005):
#   docker build --target api -t dispatch-engine/api .
# Targets: api, relay, worker, fake-provider, migrate.

ARG NODE_IMAGE=node:22-trixie-slim
ARG RUNTIME_IMAGE=gcr.io/distroless/nodejs22-debian13:nonroot

# ── deps: dependency tarballs keyed on the lockfile only, so source edits keep this layer ──
FROM ${NODE_IMAGE} AS deps
ENV PNPM_HOME=/pnpm CI=true
RUN corepack enable
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store pnpm fetch

# ── build: compile every package once, then extract each app with its production deps ──
FROM deps AS build
COPY . .
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --offline --frozen-lockfile \
 && pnpm build \
 && for app in api relay worker fake-provider; do \
      pnpm --filter "@dispatch/$app" deploy --prod --legacy "/out/$app"; \
    done \
 && pnpm --filter @dispatch/db deploy --prod --legacy /out/migrate

# ── runtime targets: distroless, non-root (uid 65532), no shell ──
FROM ${RUNTIME_IMAGE} AS runtime
WORKDIR /app
ENV NODE_ENV=production
USER nonroot

FROM runtime AS api
COPY --from=build --chown=nonroot:nonroot /out/api ./
EXPOSE 4400
CMD ["dist/main.js"]

FROM runtime AS relay
COPY --from=build --chown=nonroot:nonroot /out/relay ./
CMD ["dist/main.js"]

FROM runtime AS worker
COPY --from=build --chown=nonroot:nonroot /out/worker ./
CMD ["dist/main.js"]

FROM runtime AS fake-provider
COPY --from=build --chown=nonroot:nonroot /out/fake-provider ./
EXPOSE 4410
CMD ["dist/main.js"]

FROM runtime AS migrate
COPY --from=build --chown=nonroot:nonroot /out/migrate ./
CMD ["dist/cli.js"]
