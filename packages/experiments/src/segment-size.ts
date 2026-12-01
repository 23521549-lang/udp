import { CONDITION_LIMITS } from "@udp/config/constants";

/**
 * [E4-segment] Phần thuần của đường ghi segment: dựng `userIds` đúng byte theo
 * thước `octet_length(conditions::text)` của jsonb (thước của trần
 * `SEGMENT.maxProjectBytes`, V21) và phân loại đường đi của một lô delta.
 *
 * Thước jsonb::text của `{all: [], userIds: [...]}`:
 * `{"all": [], "userIds": ["...", "..."]}` — vỏ cố định 24 byte
 * (`{"all": [], "userIds": [`), mỗi id đóng góp byte UTF-8 của nó + 4
 * (hai dấu nháy, dấu phẩy, khoảng trắng Postgres in sau dấu phẩy), id cuối
 * bớt 2, đuôi `]}` cộng 2. Tổng = 24 + Σ byte(id) + 4 × số id. Công thức này
 * khớp đúng phép dựng đã đo của `segment-cap-perf` (5 432 id 768 B + 2 id
 * 384 B ⇒ 24 + 4 172 544 + 21 736 = 4 194 304). Harness vẫn kiểm lại bằng SQL
 * trước khi đo — công thức ở đây để dựng, SQL mới là thước quyết định.
 *
 * Trần từng id: `userIdMaxLength` = 256 đơn vị UTF-16. Ký tự BMP 3 byte
 * (U+4E2D) tốn 1 đơn vị nên một id chứa tối đa 768 − 2 × (độ dài tiền tố
 * ASCII) byte. ASCII thuần chỉ tới ~2,6 MB ở trần 10 000 id — cỡ 4 MiB bắt
 * buộc ký tự 3 byte, đúng cách `segment-cap-perf` đã dựng.
 */

const BMP = "中"; // U+4E2D: 3 byte UTF-8, 1 đơn vị UTF-16, jsonb in nguyên văn
const PROBE_PREFIX = (variant: string): string => `probe-${variant}-`;
const bulkPrefix = (i: number): string => `u${String(i).padStart(5, "0")}-`;

/** Số byte UTF-8 tối đa của một id mang tiền tố ASCII cho trước */
const maxIdBytes = (prefix: string): number =>
  prefix.length + 3 * (CONDITION_LIMITS.userIdMaxLength - prefix.length);

/** Id = tiền tố + đệm BMP/ASCII để đạt ĐÚNG `totalBytes` byte UTF-8 */
function padToBytes(prefix: string, totalBytes: number): string {
  const rest = totalBytes - prefix.length;
  if (rest < 1 || totalBytes > maxIdBytes(prefix)) {
    throw new Error(
      `không dựng được id ${String(totalBytes)} B với tiền tố "${prefix}"`,
    );
  }
  const bmp = Math.floor(rest / 3);
  const ascii = rest - bmp * 3;
  return prefix + BMP.repeat(bmp) + "x".repeat(ascii);
}

/** `octet_length(conditions::text)` của `{all: [], userIds}` theo công thức trên */
export function jsonbTextBytes(userIds: readonly string[]): number {
  let sum = 24 + 4 * userIds.length;
  for (const id of userIds) sum += Buffer.byteLength(id, "utf8");
  return sum;
}

/**
 * `userIds` có `jsonbTextBytes` ĐÚNG `targetBytes`. Id đầu là probe: các biến
 * thể khác nhau ở đúng id đó, cùng số byte — harness PUT luân phiên các biến
 * thể để lần ghi nào cũng là thay đổi thật mà cỡ không đổi. Biến thể thứ ba
 * (`c`) dành cho phép đo burst: hai PUT trong lúc replica đóng băng phải kết
 * thúc ở nội dung KHÁC điểm bắt đầu, vì lô hai dòng triệt tiêu nhau (a→b→a)
 * không sinh sự kiện `CONFIGURATION_CHANGED` nào ở provider (đã đo tại chỗ
 * 01/12/2026) — burst sẽ chờ hết giờ dù đường đi đúng.
 */
export function buildSegmentUserIds(
  targetBytes: number,
  variant: string,
): string[] {
  if (!/^[a-z0-9]$/.test(variant)) {
    throw new Error(`biến thể phải là một ký tự [a-z0-9], nhận "${variant}"`);
  }
  const probeCap = maxIdBytes(PROBE_PREFIX(variant));
  const bulkCap = maxIdBytes(bulkPrefix(0));
  // n nhỏ nhất chứa nổi target: 24 + 4n + probeCap + bulkCap×(n−1) ≥ target
  const perId = bulkCap + 4;
  const n = Math.max(
    1,
    Math.ceil((targetBytes - 24 - (probeCap - bulkCap)) / perId),
  );
  if (n > CONDITION_LIMITS.userIdsMax) {
    throw new Error(
      `target ${String(targetBytes)} B cần ${String(n)} id, quá trần ${String(CONDITION_LIMITS.userIdsMax)}`,
    );
  }
  let remaining = targetBytes - 24 - 4 * n;
  const ids: string[] = [];
  for (let i = 0; i < n; i += 1) {
    const prefix = i === 0 ? PROBE_PREFIX(variant) : bulkPrefix(i);
    const cap = i === 0 ? probeCap : bulkCap;
    const left = n - i - 1;
    // Chừa ít nhất (tiền tố + 1 ký tự) byte cho mỗi id còn lại
    const reserve = left * (bulkPrefix(0).length + 1);
    const bytes = Math.min(cap, remaining - reserve);
    ids.push(padToBytes(prefix, bytes));
    remaining -= bytes;
  }
  if (remaining !== 0 || jsonbTextBytes(ids) !== targetBytes) {
    throw new Error(
      `dựng segment ${String(targetBytes)} B hỏng: còn ${String(remaining)} B chưa phân bổ`,
    );
  }
  return ids;
}

export type PropagationPath = "delta" | "snapshot";

/**
 * Đường đi PHẢI xảy ra theo luật ngân sách: mode `snapshot` luôn lấy snapshot;
 * mode `delta` lấy snapshot đúng khi byte của lô vượt `maxDeltaBytes` (V22 —
 * SQL cưỡng chế trong `deltasSince`, trước mọi kiểm tra nội dung khác).
 */
export function expectedPath(
  mode: "snapshot" | "delta",
  batchBytes: number,
  maxDeltaBytes: number,
): PropagationPath {
  if (mode === "snapshot") return "snapshot";
  return batchBytes > maxDeltaBytes ? "snapshot" : "delta";
}

/**
 * Đường đi QUAN SÁT ĐƯỢC từ metric SSE của một lần chạy: byte `snapshot` tăng
 * ⇒ hub đã gửi snapshot; chỉ byte `flag_changed` tăng ⇒ delta. Cả hai đứng
 * yên là bất thường (sự kiện tới provider mà không byte nào qua hai bộ đếm).
 */
export function observedPath(
  snapshotBytesDelta: number,
  flagChangedBytesDelta: number,
): PropagationPath | "none" {
  if (snapshotBytesDelta > 0) return "snapshot";
  if (flagChangedBytesDelta > 0) return "delta";
  return "none";
}
