# ADR 0006: The Helm chart deploys the application, not Postgres or RabbitMQ

- Status: accepted
- Date: 2026-12-02

## Context

The system needs Postgres and RabbitMQ. A chart could bundle them as subcharts, or expect them to exist.

## Options

| Option                                                                      | Install effort           | Production fit                                                                       | Lifecycle                                                       |
| --------------------------------------------------------------------------- | ------------------------ | ------------------------------------------------------------------------------------ | --------------------------------------------------------------- |
| Subcharts for Postgres and RabbitMQ                                         | one command              | poor: backups, upgrades and failover of databases are not an application chart's job | tied to the app release; `helm uninstall` can take data with it |
| Operators (CloudNativePG, RabbitMQ Cluster Operator) installed by the chart | heavy                    | good, but cluster-wide CRDs inside an app chart                                      | mixed                                                           |
| **Chart takes connection URLs from an existing Secret**                     | needs the services first | matches managed databases and operator-run clusters alike                            | independent                                                     |

## Decision

The chart reads `DATABASE_URL` and `RABBITMQ_URL` from a Secret named in `values.yaml`. It never creates stateful services. For local and CI testing, `deploy/dev` provides single-replica Postgres and RabbitMQ StatefulSets, marked as not for production.

## Consequences

- `helm uninstall` never deletes data.
- The same chart serves a managed Postgres (RDS, Cloud SQL) or an in-cluster operator without changes.
- Getting started takes one extra step (`kubectl apply -k deploy/dev`), documented in the README.
