# Logic thuần của deploy/azure/provision.sh — tách ra để test được không cần Azure thật
# (deploy/tests/azure-scripts.test.ts chạy thẳng các hàm này bằng bash).

# Nhãn DNS của public IP: duy nhất theo vùng, suy từ subscription để chạy lại không đổi tên
udp_dns_label() {
  local subscription_id="$1"
  printf 'udp-vm-%s' "$(printf '%s' "$subscription_id" | tr -d '-' | cut -c1-8 | tr '[:upper:]' '[:lower:]')"
}

# Tên storage account: 3–24 ký tự chữ thường + số, duy nhất toàn cầu — suy từ subscription như nhãn DNS
udp_storage_name() {
  local subscription_id="$1"
  printf 'udpbackup%s' "$(printf '%s' "$subscription_id" | tr -d '-' | cut -c1-10 | tr '[:upper:]' '[:lower:]')"
}

# User delegation SAS sống tối đa 7 ngày (giới hạn Azure) — cấp 6 ngày cho chắc, gia hạn bằng cách chạy lại
# provision.sh. Nhận epoch giây để test ghim được ngày.
udp_sas_expiry() {
  local epoch="$1"
  date -u -d "@$((epoch + 6 * 86400))" +%Y-%m-%dT%H:%MZ
}

# URL sao lưu cho vm.env: container + SAS ở query (dạng azure-sas của deploy/src/vm.ts)
udp_sas_url() {
  local account="$1" container="$2" sas="$3"
  printf 'https://%s.blob.core.windows.net/%s?%s' "$account" "$container" "$sas"
}

# SKU dùng được khi `az vm list-skus` trả đúng tên size sau khi lọc restriction rỗng (đầu ra TSV của
# --query). Danh sách rỗng là size bị NotAvailableForSubscription ở vùng này — dừng trước khi tạo gì.
udp_sku_ok() {
  local listed="$1" size="$2"
  printf '%s\n' "$listed" | grep -qx "$size"
}

# Budget Azure đòi ngày bắt đầu là ngày 1 của tháng
udp_budget_start() {
  local epoch="$1"
  date -u -d "@$epoch" +%Y-%m-01
}

udp_budget_end() {
  local epoch="$1"
  date -u -d "@$((epoch + 365 * 86400))" +%Y-%m-%d
}
