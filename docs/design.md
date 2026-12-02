# Design

This document is written before the code it describes. When the code disagrees with it, one of them is wrong and gets fixed in the same pull request.

## Goal

Accept a campaign (one content, many recipients) over HTTP and deliver one message per recipient through a provider of the campaign's channel (SMS, e-mail or WhatsApp), with these guarantees:

1. **No lost messages.** Once the API answers `201`, every message of the campaign is eventually sent or ends in an explicit `failed` state.
2. **No duplicates.** Retried HTTP requests, queue redeliveries and worker crashes do not make a provider send the same message twice.
3. **Providers are protected** (phase 2): per-provider rate limit, retry with backoff, circuit breaker and failover.

Exactly-once _delivery_ over a network is impossible. The system gets **effectively-once** by combining at-least-once transport with idempotent steps at every hop (see "Duplicate protection").

## Components

```
client ──HTTP──▶ api ──one transaction──▶ Postgres (campaigns, messages, outbox)
                                              │
                                   relay polls the outbox
                                              ▼
                                  RabbitMQ  exchange "dispatch"
                                   ├─ dispatch.sms
                                   ├─ dispatch.email
                                   └─ dispatch.whatsapp
                                              │
                                           worker ──HTTP──▶ fake providers
                                              │
                                   updates message status in Postgres
```

| Component            | Responsibility                                                                            | State it owns                    |
| -------------------- | ----------------------------------------------------------------------------------------- | -------------------------------- |
| `apps/api`           | Validates campaigns, enforces idempotency keys, fans out messages, serves status          | none in memory                   |
| `apps/relay`         | Moves outbox rows to RabbitMQ in confirmed batches; requeues messages with expired leases | `outbox.published_at`            |
| `apps/worker`        | Consumes a channel queue, claims the message, calls the provider, records the result      | `messages.status` after `queued` |
| `apps/fake-provider` | Stands in for real providers: latency, error rate and idempotent sends                    | in-memory send log               |
| `packages/domain`    | Types, message states and queue contracts shared by all apps                              | none                             |

## Message lifecycle

```
            api (same tx as the campaign)
                     │
                     ▼
               ┌──────────┐   worker claims (lease)   ┌─────────┐
               │  queued  │ ─────────────────────────▶ │ sending │
               └──────────┘ ◀──── lease expired ────── └─────────┘
                                                        │      │
                                      provider accepted │      │ permanent error
                                                        ▼      ▼     (or attempts exhausted, phase 2)
                                                   ┌──────┐ ┌────────┐
                                                   │ sent │ │ failed │
                                                   └──────┘ └────────┘
                                                        │
                                   delivery webhook     ▼     (phase 2)
                                                  ┌───────────┐
                                                  │ delivered │
                                                  └───────────┘
```

Rules:

- A message is created as `queued`, together with its outbox row. "Queued" means "durably scheduled", even if the relay has not published it yet.
- A worker moves `queued → sending` with a conditional `UPDATE … SET attempts = attempts + 1 … WHERE status = 'queued'`. Only one worker can win the claim; a worker that loses it acknowledges the delivery and drops it.
- The claim sets a lease (default 60 s, always longer than the provider timeout). If the worker dies mid-send, the **lease sweeper** (running in the relay process) moves expired `sending` messages back to `queued` and writes a new outbox row in the same statement, so the relay publishes them again. There is one recovery path, and it also covers a queue message lost by the broker.
- **Fencing.** The worker records the result with `WHERE status = 'sending' AND attempts = <attempt it claimed>`. A worker that was slow enough to lose its lease cannot overwrite the result of the newer attempt.
- `sent`, `delivered` and `failed` are terminal for the worker. A redelivery of a terminal message is acknowledged and dropped.

## Contracts

### HTTP

`POST /campaigns` with header `Idempotency-Key: <1–200 chars>`:

```json
{
  "name": "Black Friday",
  "channel": "sms",
  "content": { "text": "Hi {{name}}, 30% off today" },
  "recipients": [{ "to": "+5511999990001", "variables": { "name": "Ana" } }]
}
```

- `content` depends on the channel: `sms { text }`, `email { subject, body }`, `whatsapp { template, language }`.
- Recipients are limited to 10 000 per request, so the fan-out fits in one transaction (larger campaigns are a phase 3 topic).
- `201` with the campaign. The same key with the same body returns the stored response with `200`. The same key with a different body returns `422`.

`GET /campaigns/:id` returns the campaign and message counts per status. `GET /campaigns/:id/messages?status=` lists messages (paginated by id).

### Queue

Exchange `dispatch` (type `direct`, durable). Routing key = channel. Queues `dispatch.<channel>`, durable, messages persistent.

Message body (JSON, versioned):

```json
{ "v": 1, "messageId": "uuid", "campaignId": "uuid", "channel": "sms" }
```

The body carries only ids. The worker reads the payload from Postgres, so the queue never holds personal data and a message's content cannot drift from the database.

### Provider (fake)

`POST /providers/:provider/messages` with header `Idempotency-Key: <messageId>`. `200 { providerMessageId }`, `4xx` = permanent error, `5xx` or timeout = temporary error. The same key returns the original `providerMessageId` and does not count as a second send.

## Duplicate protection, hop by hop

| Hop               | What can repeat                                                  | Protection                                                             |
| ----------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------------- |
| client → api      | network retry of `POST /campaigns`                               | `Idempotency-Key` row inserted in the same transaction as the campaign |
| api → relay       | —                                                                | the outbox row is written in the same transaction as the message       |
| relay → RabbitMQ  | relay dies after publishing, before marking the row              | at-least-once; consumers are idempotent                                |
| RabbitMQ → worker | redelivery after a crash or a missing ack                        | conditional claim + terminal states + fencing by attempt               |
| worker → provider | worker dies after the provider accepted, before recording `sent` | the provider call carries `Idempotency-Key = messageId`                |

## Failure handling (phase 1 scope)

- Temporary provider error: the message goes back to `queued` and the queue message is rejected with requeue. Phase 2 replaces this with delayed retry queues, a DLQ and a maximum attempt count.
- Permanent provider error: `failed`, with the error stored in `last_error`.
- Malformed queue message: logged and acknowledged (phase 2 sends it to the DLQ).
