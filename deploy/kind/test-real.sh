#!/usr/bin/env bash
# [Plan #68] `test:real` trên cụm kind của job `kind`: ClusterAccess, TokenRequest và RBAC §12.2 trên API server THẬT.
#
# Cụm phải dựng với UDP_KIND_AUDIT=1 (`pnpm deploy:up` kiểm điều đó fail-closed). Token quản trị là token của một
# ServiceAccount tạm trong kube-system (không ở namespace `udp` - ValidatingAdmissionPolicy `udp-internal-identity`
# canh nó), được `::add-mask::`, chỉ đi vào env của đúng lệnh test, và bị thu hồi ở bước dọn của workflow. Cuối bước:
# grep đúng token đó trong đầu ra của test và trong audit log - thấy là đỏ.
#
#   bash deploy/kind/test-real.sh          # chạy
#   bash deploy/kind/test-real.sh cleanup  # dọn quyền quản trị tạm (bước if: always())
set -euo pipefail

CONTEXT="kind-udp"
CONTAINER="udp-control-plane"
AUDIT_DIR="/var/log/kubernetes/audit"
SA="udp-real-admin"
k() { kubectl --context "$CONTEXT" "$@"; }

if [ "${1:-}" = "cleanup" ]; then
  k delete clusterrolebinding "$SA" --ignore-not-found
  k delete serviceaccount "$SA" -n kube-system --ignore-not-found
  exit 0
fi

echo "API server của cụm kind: $(k version -o json | jq -r .serverVersion.gitVersion)"

k create serviceaccount "$SA" -n kube-system
k create clusterrolebinding "$SA" --clusterrole=cluster-admin --serviceaccount="kube-system:$SA"
TOKEN="$(k create token "$SA" -n kube-system --duration=3600s)"
if [ -z "$TOKEN" ]; then
  echo "không xin được token quản trị tạm" >&2
  exit 1
fi
echo "::add-mask::$TOKEN"

API="$(k config view --raw --minify -o jsonpath='{.clusters[0].cluster.server}')"
CA="$(k config view --raw --minify -o jsonpath='{.clusters[0].cluster.certificate-authority-data}')"
OUT="$(mktemp)"
trap 'rm -f "$OUT"' EXIT

UDP_REAL_KUBE_API="$API" UDP_REAL_KUBE_CA="$CA" UDP_REAL_KUBE_TOKEN="$TOKEN" \
  UDP_REAL_KUBE_HAS_NODES=1 UDP_REAL_AUDIT="docker:$CONTAINER:$AUDIT_DIR" \
  pnpm --filter @udp/core-backend test:real 2>&1 | tee "$OUT"

# Token không lộ: grep ĐÚNG chuỗi token (không một tiền tố như "eyJ" - Secret kéo image rỗng cũng bắt đầu như vậy),
# chỉ đếm, không in dòng khớp
if [ "$(grep -cF -- "$TOKEN" "$OUT" || true)" != "0" ]; then
  echo "token quản trị lộ trong đầu ra của test:real" >&2
  exit 1
fi
if [ "$(docker exec "$CONTAINER" sh -c "cat $AUDIT_DIR/audit*.log" | grep -cF -- "$TOKEN" || true)" != "0" ]; then
  echo "token quản trị lộ trong audit log của API server" >&2
  exit 1
fi
echo "audit log: $(docker exec "$CONTAINER" sh -c "cat $AUDIT_DIR/audit*.log | wc -c") byte, không chứa token quản trị"
