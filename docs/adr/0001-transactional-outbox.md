# ADR 0001: Transactional outbox to publish messages

- Status: accepted
- Date: 2026-12-02

## Context

The API must store a campaign and its messages in Postgres and get each message to RabbitMQ. If it does both writes separately (a "dual write"), a crash between them either loses messages (saved, never published) or publishes messages that were never saved.

## Options

| Option                                    | Lost or phantom messages | Extra infrastructure     | Latency                 |
| ----------------------------------------- | ------------------------ | ------------------------ | ----------------------- |
| Dual write (save, then publish)           | possible on crash        | none                     | lowest                  |
| **Transactional outbox + polling relay**  | none: one transaction    | none                     | poll interval (~100 ms) |
| Change data capture (Debezium on the WAL) | none                     | Kafka Connect + Debezium | low                     |

## Decision

Transactional outbox with a polling relay. The API writes `campaigns`, `messages` and `outbox` in one transaction. The relay reads unpublished rows with `FOR UPDATE SKIP LOCKED` in batches, publishes them with publisher confirms, and marks them as published.

## Consequences

- Delivery to RabbitMQ is at-least-once: if the relay dies after publishing and before committing, the batch is published again. Consumers must be idempotent (see `docs/design.md`).
- `SKIP LOCKED` lets several relay instances run without coordination.
- Published rows must be pruned; a cleanup job deletes rows older than a retention window (phase 3).
- CDC remains the upgrade path if polling becomes a bottleneck; the table layout does not need to change.
