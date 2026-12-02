# ADR 0003: Kysely and plain SQL migrations for data access

- Status: accepted
- Date: 2026-12-02

## Context

The core of the system is a few precise SQL statements: a batch insert for the fan-out, `FOR UPDATE SKIP LOCKED` for the relay, and conditional `UPDATE … RETURNING` claims for the worker. The data layer must express them directly and keep them type-checked.

## Options

| Option     | `SKIP LOCKED`, conditional claims        | Type safety                           | Hidden behaviour                      |
| ---------- | ---------------------------------------- | ------------------------------------- | ------------------------------------- |
| Prisma     | raw SQL only                             | strong for CRUD, none in raw SQL      | query engine, generated client        |
| TypeORM    | query builder or raw SQL                 | weak (decorators, `any` in places)    | lazy relations, implicit transactions |
| **Kysely** | first-class (`forUpdate().skipLocked()`) | strong, including raw `sql` templates | none: it is a query builder           |

## Decision

Kysely over `pg`, with migrations written as Kysely migration files and run by a small CLI. Table types live next to the migrations and are written by hand.

## Consequences

- Every query in the repository reads as the SQL it runs, which makes review and `EXPLAIN` easy.
- No codegen step; the cost is keeping the table types in sync with migrations, checked by the integration tests.
