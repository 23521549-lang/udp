#!/usr/bin/env bash
# Dựng hạ tầng Azure cho máy ảo công khai của UDP (sổ nợ `vm-azure-real`) — chạy trong Azure Cloud Shell
# hay máy có Azure CLI đã đăng nhập:
#
#   bash deploy/azure/provision.sh [--location eastasia] [--size Standard_B2s_v2]
#
# Chạy lại được (idempotent): tài nguyên đã có thì giữ nguyên, chỉ SAS được cấp mới (user delegation SAS
# sống tối đa 7 ngày — chạy lại script này để gia hạn rồi cập nhật vm.env trên máy). Mặc định eastasia +
# Standard_B2s_v2: B2s gốc bị NotAvailableForSubscription ở southeastasia/centralindia/japaneast trên
# subscription Azure for Students, còn B2s_v2 trống restriction ở eastasia (kiểm bằng az vm list-skus
# 06/12/2026). Script tự kiểm SKU trống restriction trước khi tạo bất cứ thứ gì.
#
# Đầu ra: IP/FQDN in ra màn hình; bốn giá trị cho GitHub environment `vm` nạp bằng lệnh `gh` in ở cuối;
# khóa SSH riêng và URL SAS ghi vào tệp 0600, không bao giờ in ra log. Xóa toàn bộ: deploy/azure/teardown.sh.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "$here/lib.sh"

location="eastasia"
size="Standard_B2s_v2"
resource_group="udp-vm-rg"
vm_name="udp-vm"
admin_user="azureuser"
container="udp-backup"
ssh_key="$HOME/.ssh/udp_vm"
out_dir="$HOME/.udp-azure"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --location) location="$2"; shift 2 ;;
    --size) size="$2"; shift 2 ;;
    --resource-group) resource_group="$2"; shift 2 ;;
    --vm-name) vm_name="$2"; shift 2 ;;
    *) echo "tham số lạ: $1" >&2; exit 2 ;;
  esac
done

command -v az >/dev/null || { echo "thiếu Azure CLI (az) — chạy trong Azure Cloud Shell" >&2; exit 2; }
subscription_id="$(az account show --query id -o tsv)" || {
  echo "chưa đăng nhập Azure — chạy az login trước" >&2
  exit 2
}

# 1. Provider phải đăng ký trước khi tạo tài nguyên của chúng
for provider in Microsoft.Network Microsoft.Compute Microsoft.Storage; do
  state="$(az provider show --namespace "$provider" --query registrationState -o tsv)"
  if [[ "$state" != "Registered" ]]; then
    echo "đăng ký provider $provider…"
    az provider register --namespace "$provider" --wait >/dev/null
  fi
done

# 2. SKU phải trống restriction ở vùng này — không có thì dừng rõ ràng, không tạo nửa chừng
listed="$(az vm list-skus --location "$location" --size "$size" \
  --query "[?length(restrictions)==\`0\`].name" -o tsv)"
if ! udp_sku_ok "$listed" "$size"; then
  echo "size $size không dùng được ở $location cho subscription này (NotAvailableForSubscription)." >&2
  echo "Các size dòng B trống restriction ở $location:" >&2
  az vm list-skus --location "$location" \
    --query "[?starts_with(name,'Standard_B') && length(restrictions)==\`0\`].name" -o tsv >&2 || true
  echo "Chạy lại với --size/--location khác." >&2
  exit 1
fi

# 3. Khóa SSH sinh tại chỗ, tệp 0600 — khóa riêng không bao giờ in ra log
mkdir -p "$HOME/.ssh" "$out_dir"
chmod 700 "$HOME/.ssh" "$out_dir"
if [[ ! -f "$ssh_key" ]]; then
  ssh-keygen -t ed25519 -N "" -f "$ssh_key" -C "udp-vm" >/dev/null
fi
chmod 600 "$ssh_key"

# 4. Resource group + IP tĩnh có nhãn DNS + máy ảo + NSG 80/443 + auto-shutdown sau giờ sao lưu
az group create --name "$resource_group" --location "$location" >/dev/null
dns_label="$(udp_dns_label "$subscription_id")"
public_ip="$(az network public-ip show --resource-group "$resource_group" --name "$vm_name-ip" \
  --query ipAddress -o tsv 2>/dev/null || true)"
if [[ -z "$public_ip" ]]; then
  public_ip="$(az network public-ip create --resource-group "$resource_group" --name "$vm_name-ip" \
    --allocation-method Static --sku Standard --dns-name "$dns_label" \
    --query publicIp.ipAddress -o tsv)"
fi
fqdn="$dns_label.$location.cloudapp.azure.com"

if ! az vm show --resource-group "$resource_group" --name "$vm_name" >/dev/null 2>&1; then
  az vm create --resource-group "$resource_group" --name "$vm_name" \
    --image "Canonical:ubuntu-24_04-lts:server:latest" --size "$size" \
    --admin-username "$admin_user" --ssh-key-values "$ssh_key.pub" \
    --public-ip-address "$vm_name-ip" --os-disk-size-gb 64 --storage-sku StandardSSD_LRS \
    --nsg-rule SSH >/dev/null
fi
# NSG mặc định của az vm create đã mở 22; mở thêm 80/443 cho Let's Encrypt và HTTPS (chạy lại không lỗi)
az vm open-port --resource-group "$resource_group" --name "$vm_name" --port 80 --priority 100 >/dev/null
az vm open-port --resource-group "$resource_group" --name "$vm_name" --port 443 --priority 110 >/dev/null
az vm auto-shutdown --resource-group "$resource_group" --name "$vm_name" --time 2100 >/dev/null

# 5. Storage sao lưu: account + role data-plane cho chính người chạy + container + SAS chỉ tạo/ghi
storage_account="$(udp_storage_name "$subscription_id")"
if ! az storage account show --resource-group "$resource_group" --name "$storage_account" >/dev/null 2>&1; then
  az storage account create --resource-group "$resource_group" --name "$storage_account" \
    --location "$location" --sku Standard_LRS --https-only true --min-tls-version TLS1_2 >/dev/null
fi
storage_id="$(az storage account show --resource-group "$resource_group" --name "$storage_account" --query id -o tsv)"
assignee="$(az ad signed-in-user show --query id -o tsv)"
if [[ -z "$(az role assignment list --assignee "$assignee" --role "Storage Blob Data Contributor" --scope "$storage_id" --query '[].id' -o tsv)" ]]; then
  az role assignment create --assignee-object-id "$assignee" --assignee-principal-type User \
    --role "Storage Blob Data Contributor" --scope "$storage_id" >/dev/null
fi
az storage container create --name "$container" --account-name "$storage_account" --auth-mode login >/dev/null
# Role mới cấp cần ít phút để lan — thử lại vài lần thay vì chết ngay
sas=""
for _ in 1 2 3 4 5 6; do
  sas="$(az storage container generate-sas --name "$container" --account-name "$storage_account" \
    --as-user --auth-mode login --permissions cw --https-only \
    --expiry "$(udp_sas_expiry "$(date +%s)")" -o tsv 2>/dev/null || true)"
  [[ -n "$sas" ]] && break
  sleep 20
done
[[ -n "$sas" ]] || { echo "không cấp được SAS — role Storage Blob Data Contributor chưa lan, chạy lại sau vài phút" >&2; exit 1; }
backup_url="$(udp_sas_url "$storage_account" "$container" "$sas")"

# 6. Budget alert theo dõi tín dụng (best-effort: budget là cảnh báo, không chặn dựng máy)
now="$(date +%s)"
az consumption budget create --budget-name udp-vm-budget --amount 80 --time-grain Monthly \
  --start-date "$(udp_budget_start "$now")" --end-date "$(udp_budget_end "$now")" \
  --resource-group "$resource_group" >/dev/null 2>&1 \
  || echo "cảnh báo: không tạo được budget alert — đặt tay trong Cost Management (README §2)" >&2

# 7. Host key của máy (đợi SSH lên) — dòng này vào secret UDP_VM_KNOWN_HOSTS
known_hosts=""
for _ in $(seq 1 30); do
  known_hosts="$(ssh-keyscan -T 5 -t ed25519 "$public_ip" 2>/dev/null || true)"
  [[ -n "$known_hosts" ]] && break
  sleep 10
done
[[ -n "$known_hosts" ]] || { echo "máy chưa trả SSH ở $public_ip — kiểm NSG/máy rồi chạy lại" >&2; exit 1; }

# 8. Đầu ra: giá trị công khai in ra; bí mật (khóa riêng, URL SAS) chỉ nằm trong tệp 0600
outputs="$out_dir/provision-outputs.env"
umask 077
{
  printf 'UDP_VM_HOST=%s\n' "$public_ip"
  printf 'UDP_VM_USER=%s\n' "$admin_user"
  printf 'UDP_VM_KNOWN_HOSTS=%s\n' "$known_hosts"
  printf 'UDP_BACKUP_UPLOAD_URL=%s\n' "$backup_url"
} >"$outputs"
chmod 600 "$outputs"

echo "Máy ảo sẵn sàng:"
echo "  IP:   $public_ip"
echo "  FQDN: $fqdn (trỏ DuckDNS về IP này, hoặc dùng thẳng FQDN làm UDP_HOSTNAME)"
echo "  SAS sao lưu hết hạn: $(udp_sas_expiry "$now") — chạy lại script này để gia hạn, rồi cập nhật vm.env"
echo
echo "Nạp bốn secret của GitHub environment vm (chạy trong thư mục repo, cần gh đã đăng nhập):"
echo "  gh secret set UDP_VM_HOST --env vm --body \"$public_ip\""
echo "  gh secret set UDP_VM_USER --env vm --body \"$admin_user\""
echo "  gh secret set UDP_VM_KNOWN_HOSTS --env vm --body \"$known_hosts\""
echo "  gh secret set UDP_VM_SSH_KEY --env vm < \"$ssh_key\""
echo
echo "URL sao lưu (bí mật) ở $outputs — chép dòng UDP_BACKUP_UPLOAD_URL vào ~/udp/vm.env trên máy ảo."
echo "Tiếp theo: deploy/README.md §2 bước dựng máy (bootstrap + vm.env + phát hành)."
