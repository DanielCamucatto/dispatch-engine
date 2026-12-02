# Development dependencies — not for production

Single-replica Postgres and RabbitMQ with throwaway storage, plus the Secret the chart reads. They exist so the chart can be tried on a laptop cluster and tested in CI. In production, point the Secret at managed services or operator-run clusters (ADR 0006).

```bash
kubectl create namespace dispatch
kubectl -n dispatch apply -k deploy/dev
```
