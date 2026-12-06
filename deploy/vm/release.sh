#!/usr/bin/env bash
# Một bản phát hành UDP trên máy ảo (Plan #52 QĐ-9) — chạy TỪ thư mục mã nguồn của đúng commit: thư mục mà
# ship.sh vừa giải nén (workflow Deploy), hay bản checkout của job `vm` trong CI.
#
#   bash deploy/vm/release.sh <sha 40 ký tự> [tệp digest image]
#
# Cài gói deploy rồi `vm-up`: có tệp digest thì kéo image GHCR theo digest (đường chính, sổ nợ
# `vm-azure-real`), GHCR không tới được hay không có tệp thì build tại chỗ với tag của commit; bổ sung
# Secret, áp bản phát hành sinh từ ~/udp/vm.env, migrate, chờ sẵn sàng.
set -euo pipefail

sha="${1:-}"
if [[ ! "$sha" =~ ^[0-9a-f]{40}$ ]]; then
  echo "cần SHA đầy đủ 40 ký tự hex của commit, nhận \"$sha\"" >&2
  exit 2
fi
images="${2:-}"

cd "$(dirname "${BASH_SOURCE[0]}")/../.."
# ship.sh truyền đường dẫn tương đối từ thư mục nhà của user trên máy ảo; CI truyền đường tuyệt đối
if [[ -n "$images" && ! -f "$images" && -f "$HOME/$images" ]]; then
  images="$HOME/$images"
fi
if [[ -n "$images" && ! -f "$images" ]]; then
  echo "không thấy tệp digest image \"$images\"" >&2
  exit 2
fi

pnpm install --frozen-lockfile --filter "@udp/deploy..."
if [[ -n "$images" ]]; then
  pnpm --filter @udp/deploy vm-up --release "$sha" --images "$images"
else
  pnpm --filter @udp/deploy vm-up --release "$sha"
fi
