# ADR 0002: RabbitMQ as the message broker

- Status: accepted
- Date: 2026-12-02

## Context

Messages need per-channel work queues, per-message acknowledgement, delayed retries and a dead-letter queue. Order between messages does not matter. Volume target is thousands of messages per second on one machine, not millions.

## Options

| Option                                | Per-message ack and redelivery                              | Retry and DLQ                      | Operational cost                                |
| ------------------------------------- | ----------------------------------------------------------- | ---------------------------------- | ----------------------------------------------- |
| **RabbitMQ**                          | native                                                      | dead-letter exchanges + TTL queues | one container                                   |
| Kafka                                 | offset per partition: one slow message blocks the partition | built by hand (retry topics)       | brokers + KRaft, partition planning             |
| Postgres as the queue (`SKIP LOCKED`) | native via row locks                                        | built by hand                      | none extra, but load stays on the main database |

## Decision

RabbitMQ: a durable `direct` exchange `dispatch`, one durable queue per channel, persistent messages, manual acks and a prefetch limit per worker.

## Consequences

- Retries use TTL wait queues that dead-letter back to the work queue (phase 2), so no plugin is required.
- RabbitMQ does not keep history; Postgres stays the source of truth for message status.
- Kafka would fit if we needed replay or event sourcing, which this system does not.
