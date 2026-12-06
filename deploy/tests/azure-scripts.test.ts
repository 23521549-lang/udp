import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Script hạ tầng Azure (sổ nợ `vm-azure-real`) chạy trên máy người vận hành với Azure thật — CI không gọi
 * Azure. Ở đây kiểm những gì kiểm được tại chỗ: cú pháp, logic thuần của `lib.sh` chạy thật bằng bash,
 * thứ tự an toàn (kiểm SKU trước khi tạo, host key ghim, khóa riêng không in ra log), và teardown không
 * xóa khi chưa xác nhận.
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const azureDir = resolve(root, "deploy/azure");
const read = (name: string): string =>
  readFileSync(resolve(azureDir, name), "utf8");
const SCRIPTS = ["lib.sh", "provision.sh", "teardown.sh"];

const bash = (args: readonly string[], env: Record<string, string> = {}) =>
  spawnSync("bash", args, {
    encoding: "utf8",
    env: { ...process.env, ...env },
  });

const lib = (call: string) =>
  bash(["-c", `source ${resolve(azureDir, "lib.sh")} && ${call}`]);

describe("script hạ tầng Azure", () => {
  it("cú pháp bash hợp lệ; hai script chính dừng ở lỗi đầu tiên (set -euo pipefail)", () => {
    for (const name of SCRIPTS) {
      const result = bash(["-n", resolve(azureDir, name)]);
      expect(result.status, `${name}: ${result.stderr}`).toBe(0);
    }
    for (const name of ["provision.sh", "teardown.sh"]) {
      expect(read(name), name).toContain("set -euo pipefail");
    }
  });

  it("logic thuần: nhãn DNS và tên storage suy ổn định từ subscription, đúng khuôn Azure", () => {
    const sub = "ABCDEF12-3456-7890-abcd-ef1234567890";
    const dns = lib(`udp_dns_label "${sub}"`);
    expect(dns.status, dns.stderr).toBe(0);
    expect(dns.stdout).toMatch(/^udp-vm-[a-z0-9]{8}$/);
    const storage = lib(`udp_storage_name "${sub}"`);
    expect(storage.stdout).toMatch(/^[a-z0-9]{3,24}$/);
    expect(storage.stdout.startsWith("udpbackup")).toBe(true);
    // Chạy lại với cùng subscription cho cùng tên — nền của tính idempotent
    expect(lib(`udp_storage_name "${sub}"`).stdout).toBe(storage.stdout);
  });

  it("logic thuần: SAS hết hạn sau 6 ngày, URL đúng dạng azure-sas, budget bắt đầu ngày 1", () => {
    const epoch = Math.floor(Date.UTC(2026, 11, 6, 12, 0, 0) / 1000);
    expect(lib(`udp_sas_expiry ${String(epoch)}`).stdout.trim()).toBe(
      "2026-12-12T12:00Z",
    );
    expect(lib(`udp_budget_start ${String(epoch)}`).stdout.trim()).toBe(
      "2026-12-01",
    );
    expect(
      lib('udp_sas_url "udpbackupx" "udp-backup" "sp=cw&sig=abc"').stdout,
    ).toBe("https://udpbackupx.blob.core.windows.net/udp-backup?sp=cw&sig=abc");
  });

  it("logic thuần: SKU chỉ đạt khi list-skus trả đúng tên size sau khi lọc restriction", () => {
    expect(lib('udp_sku_ok "Standard_B2s_v2" "Standard_B2s_v2"').status).toBe(
      0,
    );
    expect(lib('udp_sku_ok "" "Standard_B2s_v2"').status).not.toBe(0);
    expect(lib('udp_sku_ok "Standard_B2s" "Standard_B2s_v2"').status).not.toBe(
      0,
    );
  });

  it("provision: kiểm SKU trước khi tạo máy, mặc định eastasia + B2s_v2, khóa riêng không in ra log", () => {
    const provision = read("provision.sh");
    expect(provision).toContain('location="eastasia"');
    expect(provision).toContain('size="Standard_B2s_v2"');
    expect(provision).toContain("--location");
    expect(provision).toContain("--size");
    expect(provision.indexOf("list-skus")).toBeLessThan(
      provision.indexOf("az vm create"),
    );
    expect(provision.indexOf("az provider register")).toBeLessThan(
      provision.indexOf("az group create"),
    );
    expect(provision).toContain("Storage Blob Data Contributor");
    expect(provision).toContain("--as-user");
    expect(provision).toContain("chmod 600");
    // Khóa riêng chỉ đi qua tệp 0600 và lệnh gh nạp secret — không cat/echo nội dung khóa
    expect(provision).not.toMatch(/cat\s+"\$ssh_key"/);
    expect(provision).not.toMatch(/echo[^#]*\$\(cat/);
    expect(provision).toContain(
      'gh secret set UDP_VM_SSH_KEY --env vm < \\"$ssh_key\\"',
    );
  });

  it("teardown: không có --yes thì không xóa; group không tồn tại là xong", () => {
    const teardown = read("teardown.sh");
    expect(teardown).toContain("az group exists");
    expect(teardown.indexOf("--yes")).toBeLessThan(
      teardown.indexOf("az group delete"),
    );
    expect(teardown).toContain('if [[ "$confirmed" != "yes" ]]');
  });
});
