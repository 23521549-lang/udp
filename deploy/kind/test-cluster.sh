#!/usr/bin/env bash
# Bộ đo cụm Calico của chương trình cụm kind + Prometheus thật (Mảnh 1: RED khớp PromQL tay;
# Mảnh 2: rollout FLAG_LEVEL lên IN_PROGRESS qua probe hai pha, Service 3 chạy tiến trình thật
# bằng chuỗi kết nối S3/S3_DIRECT dưới đây; Mảnh 3: I34 mất mạng trong cluster thật — bước CI
# riêng sau mảnh 1+2 vì nó ngắt mạng và tắt Service 2).
#
# Cùng kỷ luật token quản trị tạm như `test-real.sh` (Plan #68): ServiceAccount tạm trong
# kube-system, `::add-mask::`, chỉ đi vào env của đúng lệnh test, thu hồi ở bước `always()`,
# và grep đúng chuỗi token trong đầu ra của test — thấy là đỏ. Khác `test-real.sh`: cụm Calico
# (`kind-udp-calico`) không bật audit log (cluster-calico.yaml không có audit policy) nên
# không grep audit; database là PostgreSQL trong cụm, tới qua port-forward với chuỗi kết nối
# đọc từ Secret `udp-secrets` của chính cụm (đã mask, chỉ đổi host sang 127.0.0.1).
#
#   bash deploy/kind/test-cluster.sh          # chạy mảnh 1+2
#   bash deploy/kind/test-cluster.sh i34      # chạy mảnh 3 (I34-cluster)
#   bash deploy/kind/test-cluster.sh cleanup  # dọn quyền quản trị tạm (bước if: always())
set -euo pipefail

CONTEXT="kind-udp-calico"
SA="udp-cluster-admin"
PG_PORT=15432
k() { kubectl --context "$CONTEXT" "$@"; }

if [ "${1:-}" = "cleanup" ]; then
  k delete clusterrolebinding "$SA" --ignore-not-found
  k delete serviceaccount "$SA" -n kube-system --ignore-not-found
  exit 0
fi

# Mỗi mảnh một danh sách file tường minh: mảnh 3 ngắt mạng + tắt Service 2 nên
# không được chạy lẫn trong bước mảnh 1+2 (thứ tự file của vitest không bảo đảm).
if [ "${1:-}" = "i34" ]; then
  TEST_FILES=(tests/cluster/i34-cluster.cluster.test.ts)
else
  TEST_FILES=(tests/cluster/red-cluster.cluster.test.ts tests/cluster/rollout-cluster.cluster.test.ts)
fi

echo "API server của cụm Calico: $(k version -o json | jq -r .serverVersion.gitVersion)"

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

# PostgreSQL trong cụm qua port-forward; chuỗi kết nối lấy từ Secret của cụm, host đổi sang
# đầu port-forward. Mọi giá trị bí mật đều mask trước khi dùng.
k -n udp port-forward svc/postgres "$PG_PORT:5432" >/dev/null 2>&1 &
PF_PID=$!
OUT="$(mktemp)"
trap 'kill "$PF_PID" 2>/dev/null || true; rm -f "$OUT"' EXIT
for _ in $(seq 1 30); do
  if timeout 2 bash -c "</dev/tcp/127.0.0.1/$PG_PORT" 2>/dev/null; then break; fi
  sleep 2
done
timeout 2 bash -c "</dev/tcp/127.0.0.1/$PG_PORT" 2>/dev/null || {
  echo "port-forward tới PostgreSQL trong cụm không mở được" >&2
  exit 1
}

secret_value() { k -n udp get secret udp-secrets -o jsonpath="{.data.$1}" | base64 -d; }
# Mask phải ra stdout của script (runner chỉ xử lý workflow command ở đó), nên gán qua
# printf -v thay vì command substitution — substitution sẽ nuốt cả dòng mask vào biến.
db_url() {
  local url
  url="$(secret_value "$1")"
  echo "::add-mask::$url"
  url="${url/@postgres:5432/@127.0.0.1:$PG_PORT}"
  echo "::add-mask::$url"
  printf -v "$2" '%s' "$url"
}
db_url DATABASE_URL DATABASE_URL
db_url DATABASE_URL_DIRECT DATABASE_URL_DIRECT
db_url DATABASE_URL_S1 DATABASE_URL_S1
db_url DATABASE_URL_S2 DATABASE_URL_S2
db_url DATABASE_URL_S2_DIRECT DATABASE_URL_S2_DIRECT
db_url DATABASE_URL_S3 DATABASE_URL_S3
db_url DATABASE_URL_S3_DIRECT DATABASE_URL_S3_DIRECT
JWT_ACCESS_SECRET="$(secret_value JWT_ACCESS_SECRET)"
JWT_REFRESH_SECRET="$(secret_value JWT_REFRESH_SECRET)"
UDP_KEK_V1="$(secret_value UDP_KEK_V1)"
INTERNAL_SERVICE_SECRET="$(secret_value INTERNAL_SERVICE_SECRET)"
POSTGRES_PASSWORD="$(secret_value POSTGRES_PASSWORD)"
for v in "$JWT_ACCESS_SECRET" "$JWT_REFRESH_SECRET" "$UDP_KEK_V1" "$INTERNAL_SERVICE_SECRET" "$POSTGRES_PASSWORD" \
  "$(secret_value UDP_S1_DB_PASSWORD)" "$(secret_value UDP_S2_DB_PASSWORD)" "$(secret_value UDP_S3_DB_PASSWORD)"; do
  echo "::add-mask::$v"
done

set +e
# Không dấu phân cách `--`: pnpm chuyển nguyên văn nó vào vitest làm bộ lọc
# file mất tác dụng (run 47086751262: bước mảnh 1+2 chạy cả file mảnh 3).
# Comment phải nằm ngoài khối nối dòng dưới đây: comment chen giữa khối env
# và lệnh sẽ cắt lệnh tại đó, env không tới được pnpm (run 47092019365).
UDP_REAL_KUBE_API="$API" UDP_REAL_KUBE_CA="$CA" UDP_REAL_KUBE_TOKEN="$TOKEN" \
  UDP_REAL_KUBE_HAS_NODES=1 UDP_REAL_AUDIT=off UDP_CLUSTER_KUBE_CONTEXT="$CONTEXT" \
  NODE_ENV=test UDP_DB_TLS_MODE=disable \
  DATABASE_URL="$DATABASE_URL" DATABASE_URL_DIRECT="$DATABASE_URL_DIRECT" \
  DATABASE_URL_S1="$DATABASE_URL_S1" DATABASE_URL_S2="$DATABASE_URL_S2" \
  DATABASE_URL_S2_DIRECT="$DATABASE_URL_S2_DIRECT" \
  DATABASE_URL_S3="$DATABASE_URL_S3" DATABASE_URL_S3_DIRECT="$DATABASE_URL_S3_DIRECT" \
  JWT_ACCESS_SECRET="$JWT_ACCESS_SECRET" JWT_REFRESH_SECRET="$JWT_REFRESH_SECRET" \
  UDP_KEK_V1="$UDP_KEK_V1" INTERNAL_SERVICE_SECRET="$INTERNAL_SERVICE_SECRET" \
  FLAG_SERVICE_URL="http://127.0.0.1:3002" CORE_BACKEND_URL="http://127.0.0.1:3001" \
  PROMETHEUS_URL="http://127.0.0.1:9090" CORS_ORIGIN="http://127.0.0.1:5173" \
  pnpm --filter @udp/core-backend test:cluster "${TEST_FILES[@]}" 2>&1 | tee "$OUT"
STATUS="${PIPESTATUS[0]}"
set -e

# Bí mật không lộ: grep ĐÚNG chuỗi token quản trị và mật khẩu PostgreSQL, chỉ đếm
if [ "$(grep -cF -- "$TOKEN" "$OUT" || true)" != "0" ]; then
  echo "token quản trị lộ trong đầu ra của bộ đo cụm" >&2
  exit 1
fi
if [ "$(grep -cF -- "$POSTGRES_PASSWORD" "$OUT" || true)" != "0" ]; then
  echo "mật khẩu PostgreSQL lộ trong đầu ra của bộ đo cụm" >&2
  exit 1
fi
exit "$STATUS"
