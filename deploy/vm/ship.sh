#!/usr/bin/env bash
# Gửi một commit tới máy ảo rồi phát hành nó (Plan #52 QĐ-9) — bước của workflow Deploy, chạy trên runner. Mã
# nguồn đi bằng `git archive` qua SSH, host key đã GHIM trong known_hosts; máy ảo không cần quyền vào GitHub
# cho mã nguồn; image GHCR là package public (đổi một lần sau lượt đẩy đầu — README §2 bước 8) nên kéo
# cũng không cần xác thực.
#
#   UDP_VM_HOST=… UDP_VM_USER=… [UDP_IMAGES_FILE=<tệp digest>] bash deploy/vm/ship.sh <sha 40 ký tự>
#
# Khoá SSH ở ~/.ssh/udp_vm, host key ở ~/.ssh/known_hosts (workflow đặt từ secret). Tệp digest (bước build
# trên runner ghi, sổ nợ `vm-azure-real`) đi cùng chuyến SSH vào thư mục bản phát hành; không có nó thì máy
# build image tại chỗ. Giữ ba bản phát hành gần nhất.
set -euo pipefail

sha="${1:-}"
if [[ ! "$sha" =~ ^[0-9a-f]{40}$ ]]; then
  echo "cần SHA đầy đủ 40 ký tự hex của commit, nhận \"$sha\"" >&2
  exit 2
fi
: "${UDP_VM_HOST:?thiếu UDP_VM_HOST}"
: "${UDP_VM_USER:?thiếu UDP_VM_USER}"
images="${UDP_IMAGES_FILE:-}"
if [[ -n "$images" && ! -f "$images" ]]; then
  echo "UDP_IMAGES_FILE trỏ tới tệp không tồn tại: \"$images\"" >&2
  exit 2
fi

ssh_opts=(
  -i "$HOME/.ssh/udp_vm"
  -o BatchMode=yes
  -o StrictHostKeyChecking=yes
  -o UserKnownHostsFile="$HOME/.ssh/known_hosts"
  -o ServerAliveInterval=30
)
target="$UDP_VM_USER@$UDP_VM_HOST"
# Đường tương đối từ thư mục nhà của user trên máy ảo; `sha` đã kiểm là hex nên an toàn trong chuỗi lệnh
dir="udp/releases/$sha"

git archive --format=tar "$sha" |
  ssh "${ssh_opts[@]}" "$target" "rm -rf '$dir' && mkdir -p '$dir' && tar -x -C '$dir'"
if [[ -n "$images" ]]; then
  ssh "${ssh_opts[@]}" "$target" "cat > '$dir/images.json'" <"$images"
  ssh "${ssh_opts[@]}" "$target" \
    "bash '$dir/deploy/vm/release.sh' '$sha' '$dir/images.json' && ls -1dt udp/releases/*/ | tail -n +4 | xargs -r rm -rf"
else
  ssh "${ssh_opts[@]}" "$target" \
    "bash '$dir/deploy/vm/release.sh' '$sha' && ls -1dt udp/releases/*/ | tail -n +4 | xargs -r rm -rf"
fi
