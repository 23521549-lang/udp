#!/usr/bin/env bash
# Xóa toàn bộ hạ tầng Azure của máy ảo UDP (sổ nợ `vm-azure-real`): một resource group chứa mọi thứ nên
# xóa group là hết chi phí. Chạy trong Azure Cloud Shell hay máy có Azure CLI đã đăng nhập:
#
#   bash deploy/azure/teardown.sh [--resource-group udp-vm-rg] --yes
#
# Không có --yes thì chỉ in ra sẽ xóa gì — xóa nhầm resource group là mất máy và bản sao lưu trong Blob.
set -euo pipefail

resource_group="udp-vm-rg"
confirmed=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --resource-group) resource_group="$2"; shift 2 ;;
    --yes) confirmed="yes"; shift ;;
    *) echo "tham số lạ: $1" >&2; exit 2 ;;
  esac
done

command -v az >/dev/null || { echo "thiếu Azure CLI (az) — chạy trong Azure Cloud Shell" >&2; exit 2; }
az account show >/dev/null || { echo "chưa đăng nhập Azure — chạy az login trước" >&2; exit 2; }

exists="$(az group exists --name "$resource_group")"
if [[ "$exists" != "true" ]]; then
  echo "resource group $resource_group không tồn tại — không có gì để xóa"
  exit 0
fi

echo "Sẽ xóa resource group $resource_group và mọi tài nguyên trong đó:"
az resource list --resource-group "$resource_group" --query '[].{name:name,type:type}' -o table
if [[ "$confirmed" != "yes" ]]; then
  echo "Chưa xóa gì. Chạy lại với --yes để xóa thật."
  exit 0
fi

az group delete --name "$resource_group" --yes
echo "đã xóa $resource_group — kiểm trang Credits để chắc chi phí đã dừng"
