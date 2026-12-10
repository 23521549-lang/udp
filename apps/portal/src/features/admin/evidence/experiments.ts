/**
 * [Plan #56 QĐ-7] Sổ thí nghiệm của trang Bằng chứng — MỖI phép đo của §14 (`UDP_design.md`), cộng hai phép đo bổ
 * sung đã có tệp thô (I34, danh sách flag của Portal).
 *
 * Sổ là mã, không phải chữ: tên và "chứng minh điều gì" ở `evidence.messages.tsx` (hai ngôn ngữ). Một phép kiểm
 * (`tests/evidence.test.tsx`) giữ sổ khỏi trôi: tập mã E* bằng đúng bảng §14, mọi tiền tố tệp thô có trong sổ, mọi
 * mã sổ nợ khai ở đây là một mục có thật của `docs/measurements/kiem-chung-con-no.md`.
 */

/** Nhóm trên trang — theo "bản đồ phép đo theo đóng góp" của §14 */
export type EvidenceGroup = "C1" | "C2" | "C3" | "base" | "people" | "extra";

export const EVIDENCE_GROUPS: readonly EvidenceGroup[] = [
  "C1",
  "C2",
  "C3",
  "base",
  "people",
  "extra",
];

export type ExperimentId =
  | "E1"
  | "E2"
  | "E3"
  | "E4"
  | "E5"
  | "E6"
  | "E7"
  | "E8"
  | "E9"
  | "E10"
  | "E11"
  | "E12"
  | "E13"
  | "E14"
  | "E15"
  | "E16"
  | "I34"
  | "I31-moto"
  | "I24"
  | "E4-segment"
  | "portal-pagination"
  | "stale-perf"
  | "segment-cap-perf"
  | "preflight-confidence"
  | "kyverno-crd"
  | "chart-values"
  | "cluster-m0"
  | "cluster-m1"
  | "cluster-m2"
  | "cluster-m3"
  | "cluster-m4"
  | "cluster-m5"
  | "vm-azure-real";

export interface Experiment {
  id: ExperimentId;
  /** Nhóm hiện thẻ */
  group: EvidenceGroup;
  /** Mọi đóng góp phép đo này làm bằng chứng — E1 là C2 và (bổ trợ) C3 */
  supports: readonly ("C1" | "C2" | "C3")[];
  /** Cách có số: tệp thô trong repo, tính sống từ dữ liệu vận hành, hay cần người thật */
  source: "raw" | "live" | "people";
  /** Mã mục sổ nợ còn mở của CHÍNH phép đo này */
  debts: readonly string[];
}

export const EXPERIMENTS: readonly Experiment[] = [
  {
    id: "E5",
    group: "C1",
    supports: ["C1"],
    source: "raw",
    debts: ["E5", "service-level-cluster"],
  },
  /** Gai lỗi thoáng qua 10 s không gây rollback ở maxConsecutiveBreaches = 2 (sổ nợ E6, đã đóng 04/12/2026) */
  { id: "E6", group: "C1", supports: ["C1"], source: "raw", debts: [] },
  /** TSDB + scrape duration phía Prometheus, 10 ô khớp công thức lệch 0% (sổ nợ E14-prometheus, đã đóng 10/12/2026) */
  { id: "E14", group: "C1", supports: ["C1"], source: "raw", debts: [] },
  { id: "E1", group: "C2", supports: ["C2", "C3"], source: "raw", debts: [] },
  { id: "E8", group: "C2", supports: ["C2"], source: "raw", debts: [] },
  { id: "E15", group: "C3", supports: ["C3"], source: "raw", debts: ["E15"] },
  /**
   * Lưới khôi phục K1..K10 trên emulator AWS độc lập (Moto) — bằng chứng I31
   * cho C3, tệp thô riêng tiền tố I31-moto nên có thẻ riêng. Sổ nợ
   * I31-localstack đã trả 04/12/2026.
   */
  { id: "I31-moto", group: "C3", supports: ["C3"], source: "raw", debts: [] },
  { id: "E16", group: "C3", supports: ["C3"], source: "raw", debts: ["E16"] },
  { id: "E2", group: "base", supports: [], source: "raw", debts: ["E2"] },
  {
    id: "E3",
    group: "base",
    supports: [],
    source: "raw",
    debts: [],
  },
  {
    id: "E4",
    group: "base",
    supports: [],
    source: "raw",
    debts: [],
  },
  /**
   * Phần segment của E4 (sổ nợ E4-segment): delta mang payload segment đầy
   * đủ tới mọi environment, gồm phép đo phụ burst cho ngưỡng too-large và
   * bảo đảm V22. Tệp thô riêng tiền tố E4-segment nên có thẻ riêng.
   */
  {
    id: "E4-segment",
    group: "base",
    supports: [],
    source: "raw",
    debts: [],
  },
  { id: "E7", group: "base", supports: [], source: "raw", debts: [] },
  { id: "E9", group: "base", supports: [], source: "raw", debts: ["E9"] },
  {
    id: "E10",
    group: "base",
    supports: [],
    source: "live",
    debts: ["cicd-webhook-real"],
  },
  {
    id: "E11",
    group: "people",
    supports: [],
    source: "people",
    debts: ["portal-dx"],
  },
  {
    id: "E12",
    group: "people",
    supports: [],
    source: "people",
    debts: ["portal-dx"],
  },
  {
    id: "E13",
    group: "people",
    supports: [],
    source: "people",
    debts: ["portal-dx"],
  },
  {
    id: "I34",
    group: "extra",
    supports: [],
    source: "raw",
    debts: [],
  },
  {
    id: "I24",
    group: "extra",
    supports: [],
    source: "raw",
    debts: ["I24-cluster"],
  },
  {
    id: "portal-pagination",
    group: "extra",
    supports: [],
    source: "raw",
    debts: [],
  },
  {
    id: "stale-perf",
    group: "extra",
    supports: [],
    source: "raw",
    debts: [],
  },
  /** Đường ghi segment khi project ở trần 4 MiB (sổ nợ segment-cap-perf, đã đóng 03/12/2026) */
  {
    id: "segment-cap-perf",
    group: "extra",
    supports: [],
    source: "raw",
    debts: [],
  },
  {
    id: "preflight-confidence",
    group: "extra",
    supports: [],
    source: "raw",
    debts: [],
  },
  /**
   * [Plan #61 61d-3b] Policy admission sinh ra có hợp lệ theo CRD THẬT của Kyverno không — bằng chứng của C2 (lớp
   * nền adapter sinh ra đối tượng đúng hình), và nửa "hành vi lúc chạy" là một món nợ có tên.
   */
  {
    id: "kyverno-crd",
    group: "C2",
    supports: ["C2"],
    source: "raw",
    debts: [],
  },
  /**
   * [Plan #61 61d-3c] Khoá `values` mà adapter đặt có tồn tại trong chart không. Không có mục sổ nợ: phép đo ĐÃ
   * chạy, chỉ phủ 29% vì cấu hình hợp lệ của từng adapter nằm trong `contract.test.ts` và không export — giới hạn
   * đó ghi ở §16, không phải một món nợ hạ tầng.
   */
  {
    id: "chart-values",
    group: "C2",
    supports: ["C2"],
    source: "raw",
    debts: [],
  },
  /**
   * Chương trình cụm kind + Prometheus thật: Mảnh 0 là nền cụm đo (Calico,
   * metrics-server, Prometheus của domain scrape được workload), không mang
   * mục sổ nợ riêng. Mảnh 1 đo `monitoring-real-cluster`, Mảnh 2 đo
   * `portal-rollout-create`, Mảnh 3 đo `I34-cluster`, Mảnh 4 dựng nền Kyverno
   * và Mảnh 5 đo `kyverno-admission-real` — cả bốn mục đã đóng ở mảnh ghi sổ
   * cuối chương trình (03–06/12/2026) nên các thẻ ở trạng thái đã đo.
   */
  {
    id: "cluster-m0",
    group: "extra",
    supports: [],
    source: "raw",
    debts: [],
  },
  {
    id: "cluster-m1",
    group: "extra",
    supports: [],
    source: "raw",
    debts: [],
  },
  {
    id: "cluster-m2",
    group: "extra",
    supports: [],
    source: "raw",
    debts: [],
  },
  {
    id: "cluster-m3",
    group: "extra",
    supports: [],
    source: "raw",
    debts: [],
  },
  {
    id: "cluster-m4",
    group: "extra",
    supports: [],
    source: "raw",
    debts: [],
  },
  {
    id: "cluster-m5",
    group: "extra",
    supports: [],
    source: "raw",
    debts: [],
  },
  /** Máy công khai trên Azure B2s_v2 thật (sổ nợ vm-azure-real, đã đóng 07/12/2026) */
  {
    id: "vm-azure-real",
    group: "extra",
    supports: [],
    source: "raw",
    debts: [],
  },
];

/** Trạng thái hiện trên thẻ (QĐ-1) — suy từ sổ và từ việc CÓ tệp thô hay không, không khai tay */
export type EvidenceStatus =
  "measured" | "partial" | "live" | "pending" | "people";

export function statusOf(
  experiment: Experiment,
  hasRawFile: boolean,
): EvidenceStatus {
  if (experiment.source === "live") return "live";
  if (experiment.source === "people") return "people";
  if (!hasRawFile) return "pending";
  return experiment.debts.length > 0 ? "partial" : "measured";
}

/** Phép đo của §14 (không tính hai phép đo bổ sung) */
export const isDesignExperiment = (e: Experiment): boolean =>
  /^E\d+$/.test(e.id);
