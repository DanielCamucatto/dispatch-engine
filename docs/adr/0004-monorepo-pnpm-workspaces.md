# ADR 0004: pnpm workspaces, without a build orchestrator

- Status: accepted
- Date: 2026-12-02

## Context

Four apps share one domain package. We need shared types, one install and one test command. The repository is small and has a single maintainer.

## Options

| Option              | Fits the size | Extra concepts                       | Caching          |
| ------------------- | ------------- | ------------------------------------ | ---------------- |
| **pnpm workspaces** | yes           | none                                 | none             |
| pnpm + Turborepo    | yes           | pipeline config                      | local and remote |
| Nx                  | oversized     | project graph, executors, generators | local and remote |

## Decision

pnpm workspaces only. Packages are consumed as TypeScript source through `exports`, so there is no build order to manage during development and tests.

## Consequences

- `pnpm -r` runs scripts in every package; the full CI run takes about a minute, so caching is not worth its config yet.
- Turborepo can be added later without moving files.
- NestJS is used only where it adds value: the API (HTTP, validation, DI). The relay and the worker are plain TypeScript loops with an explicit composition root, since they serve no HTTP.
