#!/usr/bin/env bash
# End-to-end test on a real Kubernetes cluster (kind). See docs/deploy.md, "Proof".
#   deploy/e2e/run.sh            build images, create the cluster, test, delete the cluster
#   KEEP_CLUSTER=1 deploy/e2e/run.sh   leave the cluster running for inspection
set -euo pipefail

cd "$(dirname "$0")/../.."
CLUSTER=dispatch-e2e
NS=dispatch
RELEASE=e2e
KEDA_VERSION=2.21.1
here=deploy/e2e
pids=()

cleanup() {
  for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done
  if [[ "${KEEP_CLUSTER:-}" != 1 ]]; then kind delete cluster --name "$CLUSTER" >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT
step() { printf '\n› %s\n' "$*"; }

step "building images"
for target in api relay worker fake-provider migrate; do
  docker build -q --target "$target" -t "dispatch-engine/$target:e2e" . >/dev/null
done

step "creating the kind cluster"
kind create cluster --config "$here/kind.yaml" --wait 120s
for target in api relay worker fake-provider migrate; do
  kind load docker-image --name "$CLUSTER" "dispatch-engine/$target:e2e"
done

step "installing KEDA $KEDA_VERSION"
kubectl apply --server-side -f "https://github.com/kedacore/keda/releases/download/v$KEDA_VERSION/keda-$KEDA_VERSION.yaml" >/dev/null
kubectl -n keda rollout status deploy/keda-operator --timeout=180s
kubectl -n keda rollout status deploy/keda-metrics-apiserver --timeout=180s
kubectl -n keda rollout status deploy/keda-admission --timeout=180s

step "development Postgres and RabbitMQ"
kubectl create namespace "$NS"
kubectl -n "$NS" apply -k deploy/dev
kubectl -n "$NS" rollout status statefulset/postgres --timeout=180s
kubectl -n "$NS" rollout status statefulset/rabbitmq --timeout=240s

step "installing the chart"
helm install "$RELEASE" deploy/helm/dispatch-engine -n "$NS" -f "$here/values.yaml" --wait --timeout 5m
kubectl -n "$NS" get pods -o wide

step "sending campaigns"
kubectl -n "$NS" port-forward "svc/$RELEASE-dispatch-engine-api" 14400:4400 >/dev/null & pids+=($!)
kubectl -n "$NS" port-forward "svc/$RELEASE-dispatch-engine-fake-provider" 14410:4410 >/dev/null & pids+=($!)
sleep 3
node "$here/check.mjs" http://127.0.0.1:14400 http://127.0.0.1:14410 "$NS" "$RELEASE"

step "rolling upgrade with zero unavailability"
# A pod inside the cluster calls the API every 200 ms during the upgrade.
kubectl -n "$NS" run probe --image=curlimages/curl:8.17.0 --restart=Never --command -- sh -c \
  "while true; do curl -s -o /dev/null -w '%{http_code}\n' --max-time 2 http://$RELEASE-dispatch-engine-api:4400/health; sleep 0.2; done"
kubectl -n "$NS" wait --for=condition=Ready pod/probe --timeout=120s
for target in api relay worker fake-provider migrate; do
  docker tag "dispatch-engine/$target:e2e" "dispatch-engine/$target:e2e-next"
  kind load docker-image --name "$CLUSTER" "dispatch-engine/$target:e2e-next" >/dev/null
done
helm upgrade "$RELEASE" deploy/helm/dispatch-engine -n "$NS" -f "$here/values.yaml" --set image.tag=e2e-next --wait --timeout 5m
sleep 3
codes=$(kubectl -n "$NS" logs probe)
total=$(grep -c . <<<"$codes")
bad=$(grep -vc '^200$' <<<"$codes" || true)
echo "health calls during the upgrade: $total, not 200: $bad"
[[ "$bad" -eq 0 ]] || sort <<<"$codes" | uniq -c
[[ "$total" -gt 20 ]] || { echo "the probe made too few calls to judge"; exit 1; }
[[ "$bad" -eq 0 ]] || { echo "the API was unavailable during the rollout"; exit 1; }
kubectl -n "$NS" get deploy "$RELEASE-dispatch-engine-api" -o jsonpath='{.spec.template.spec.containers[0].image}{"\n"}'

step "network policies are enforced"
# The fake provider accepts traffic from workers only; the probe pod is not a worker.
if kubectl -n "$NS" exec probe -- curl -s --max-time 3 -o /dev/null "http://$RELEASE-dispatch-engine-fake-provider:4410/health"; then
  echo "the probe pod reached the fake provider: network policies are not enforced"; exit 1
fi
echo "blocked as expected: probe → fake-provider"
kubectl -n "$NS" exec probe -- curl -sf --max-time 3 -o /dev/null "http://$RELEASE-dispatch-engine-api:4400/health"
echo "allowed as expected: probe → api"

echo
echo "✓ end-to-end test passed"
