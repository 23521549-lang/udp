#!/usr/bin/env bash
# [Plan #68] API server Kubernetes THẬT ở máy dev cho `pnpm --filter @udp/core-backend test:real` - không cần Docker.
#
# `kube-apiserver` + etcd của envtest (setup-envtest), cùng phiên bản với node image của kind trong CI (in ở bước test:real
# của job kind). RBAC bật (mặc định của binary là AlwaysAllow - một bộ test RBAC chạy trên đó xanh vô nghĩa), khoá ký và
# issuer của ServiceAccount (TokenRequest cần), audit log theo deploy/envtest/audit-policy.yaml.
#
# Dùng:   bash deploy/envtest/up.sh [phiên-bản, mặc định 1.35.x]
# Rồi:    set -a; . "$UDP_ENVTEST_DIR/real.env"; set +a; pnpm --filter @udp/core-backend test:real
# Dừng:   bash deploy/envtest/up.sh stop
#
# Token quản trị KHÔNG ra màn hình: nó nằm trong real.env (thư mục chỉ của người chạy). Mỗi lần chạy dựng etcd mới -
# envtest không có controller namespace, nên namespace đã xoá kẹt Terminating tới khi dựng lại.
set -euo pipefail
# Git Bash trên Windows đổi đối số bắt đầu bằng "/" thành đường dẫn Windows, kể cả "-subj /CN=..." của openssl
export MSYS2_ARG_CONV_EXCL="/CN="

DIR="${UDP_ENVTEST_DIR:-$HOME/.udp-envtest}"
SETUP_ENVTEST="sigs.k8s.io/controller-runtime/tools/setup-envtest@v0.25.2"
HERE="$(cd "$(dirname "$0")" && pwd)"
PORT="${UDP_ENVTEST_PORT:-16443}"
ETCD_PORT=$((PORT + 1000))

stop() {
  for pidfile in "$DIR/apiserver.pid" "$DIR/etcd.pid"; do
    if [ -f "$pidfile" ]; then
      kill "$(cat "$pidfile")" 2>/dev/null || true
      rm -f "$pidfile"
    fi
  done
}

if [ "${1:-}" = "stop" ]; then
  stop
  exit 0
fi

VERSION="${1:-1.35.x}"
mkdir -p "$DIR"
chmod 700 "$DIR" 2>/dev/null || true
stop

# Trên Windows setup-envtest ghi một lỗi "không xoá được tệp tạm" (tệp đang bị khoá) và có thể thoát khác 0 dù đã tải
# xong - tin đường dẫn nó in ra khi thư mục đó có thật, không tin mã thoát
BIN="$(go run "$SETUP_ENVTEST" use "$VERSION" --bin-dir "$DIR/bin" -p path 2> "$DIR/setup-envtest.log" | tail -n 1 || true)"
if [ -z "$BIN" ] || [ ! -d "$BIN" ]; then
  echo "setup-envtest không trả thư mục binary - xem $DIR/setup-envtest.log" >&2
  exit 1
fi
EXE=""
case "$(uname -s)" in MINGW* | MSYS* | CYGWIN*) EXE=".exe" ;; esac

RUN="$DIR/run"
rm -rf "$RUN"
mkdir -p "$RUN/certs"

# CA riêng và chứng chỉ server có SAN 127.0.0.1 - transport của test ghim đúng CA này
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=udp-envtest-ca" \
  -keyout "$RUN/certs/ca.key" -out "$RUN/certs/ca.crt" 2>/dev/null
openssl req -newkey rsa:2048 -nodes -subj "/CN=127.0.0.1" \
  -keyout "$RUN/certs/server.key" -out "$RUN/certs/server.csr" 2>/dev/null
printf 'subjectAltName=IP:127.0.0.1,DNS:localhost\n' > "$RUN/certs/san.ext"
openssl x509 -req -in "$RUN/certs/server.csr" -CA "$RUN/certs/ca.crt" -CAkey "$RUN/certs/ca.key" \
  -CAcreateserial -days 2 -extfile "$RUN/certs/san.ext" -out "$RUN/certs/server.crt" 2>/dev/null
openssl genrsa -out "$RUN/sa.key" 2048 2>/dev/null
openssl rsa -in "$RUN/sa.key" -pubout -out "$RUN/sa.pub" 2>/dev/null

ADMIN_TOKEN="$(openssl rand -hex 32)"
printf '%s,udp-envtest-admin,udp-envtest-admin,system:masters\n' "$ADMIN_TOKEN" > "$RUN/tokens.csv"

"$BIN/etcd$EXE" --data-dir "$RUN/etcd" \
  --listen-client-urls "http://127.0.0.1:$ETCD_PORT" --advertise-client-urls "http://127.0.0.1:$ETCD_PORT" \
  --listen-peer-urls "http://127.0.0.1:$((ETCD_PORT + 1))" > "$RUN/etcd.log" 2>&1 &
echo $! > "$DIR/etcd.pid"

"$BIN/kube-apiserver$EXE" --etcd-servers="http://127.0.0.1:$ETCD_PORT" \
  --secure-port="$PORT" --bind-address=127.0.0.1 \
  --tls-cert-file="$RUN/certs/server.crt" --tls-private-key-file="$RUN/certs/server.key" \
  --service-account-key-file="$RUN/sa.pub" --service-account-signing-key-file="$RUN/sa.key" \
  --service-account-issuer=https://kubernetes.default.svc \
  --token-auth-file="$RUN/tokens.csv" --authorization-mode=RBAC \
  --service-cluster-ip-range=10.96.0.0/16 \
  --audit-policy-file="$HERE/audit-policy.yaml" --audit-log-path="$RUN/audit.log" --audit-log-maxsize=50 \
  > "$RUN/apiserver.log" 2>&1 &
echo $! > "$DIR/apiserver.pid"

for _ in $(seq 1 60); do
  if curl -fsS --cacert "$RUN/certs/ca.crt" -H "Authorization: Bearer $ADMIN_TOKEN" \
    "https://127.0.0.1:$PORT/readyz" > /dev/null 2>&1; then
    break
  fi
  sleep 1
done

# Node trên Windows không đọc được đường dẫn kiểu Git Bash (/c/...)
AUDIT_LOG="$RUN/audit.log"
if command -v cygpath > /dev/null 2>&1; then AUDIT_LOG="$(cygpath -m "$AUDIT_LOG")"; fi

{
  printf 'UDP_REAL_KUBE_API=https://127.0.0.1:%s\n' "$PORT"
  printf 'UDP_REAL_KUBE_CA=%s\n' "$(base64 < "$RUN/certs/ca.crt" | tr -d '\n')"
  printf 'UDP_REAL_KUBE_TOKEN=%s\n' "$ADMIN_TOKEN"
  printf 'UDP_REAL_KUBE_HAS_NODES=0\n'
  printf 'UDP_REAL_AUDIT=file:%s\n' "$AUDIT_LOG"
} > "$DIR/real.env"
chmod 600 "$DIR/real.env" 2>/dev/null || true

echo "kube-apiserver $VERSION sẵn sàng ở https://127.0.0.1:$PORT - biến của test:real ở $DIR/real.env"
