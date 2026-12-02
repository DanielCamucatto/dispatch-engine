# ADR 0007: Scale workers on queue depth with KEDA

- Status: accepted
- Date: 2026-12-02

## Context

Workers spend most of their time waiting on provider HTTP calls. CPU stays low while a backlog of messages grows, so CPU-based autoscaling would not react to the one signal that matters: messages waiting in RabbitMQ.

## Options

| Option                                            | Signal                   | Extra components               | Scale to the minimum when idle                   |
| ------------------------------------------------- | ------------------------ | ------------------------------ | ------------------------------------------------ |
| HorizontalPodAutoscaler on CPU                    | CPU                      | none                           | yes, but scales late or never for I/O-bound work |
| HPA on an external metric (Prometheus Adapter)    | any metric               | Prometheus + adapter + queries | yes                                              |
| **KEDA `ScaledObject` with the RabbitMQ trigger** | ready messages per queue | KEDA operator                  | yes                                              |

## Decision

KEDA with the `rabbitmq` trigger on `dispatch.sms`, `dispatch.email` and `dispatch.whatsapp`, targeting a number of ready messages per replica (default 500), between `minReplicas` and `maxReplicas`. The chart renders the `ScaledObject` only when `autoscaling.enabled` is true, so it installs on clusters without KEDA.

## Consequences

- KEDA feeds the queue length to a HorizontalPodAutoscaler, so scaling follows the backlog within the HPA sync period (15 s by default) and scales down after its stabilization window (5 minutes by default).
- More workers mean more provider calls per second; phase 2 adds per-provider rate limits, which must cap throughput regardless of the replica count.
- The KEDA operator must be installed once per cluster; the end-to-end test installs it in kind.
