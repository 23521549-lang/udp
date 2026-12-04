import {
  isChartedMeasurement,
  MEASUREMENT_DATA_SCHEMAS,
  measurementEnvelopeSchema,
  measurementFileName,
  type MeasurementEnvelope,
} from "@udp/shared-types/measurements";

/**
 * [Plan #56 QĐ-2] Tệp kết quả đo đã đọc: số chính thức của mỗi phép đo là tệp MỚI NHẤT theo tên
 * (`<EXP>-<YYYYMMDD-HHmm>.json`) — quy ước của `docs/measurements/README.md`; các lần đo bị loại đều cũ hơn.
 */
export interface LoadedMeasurement {
  experiment: string;
  file: string;
  /** Nguyên văn — nút "Tải tệp thô" trả đúng tệp đã commit */
  text: string;
  /** Tên các lần đo cũ hơn của cùng phép đo, mới trước */
  earlier: string[];
  /** Vỏ (truy nguồn) — `null` khi tệp không đọc được */
  envelope: MeasurementEnvelope | null;
  /** `data` đã qua schema của phép đo; phép đo chưa có schema riêng ⇒ `undefined` */
  data: unknown;
  /** Câu mô tả chỗ sai khi tệp không qua schema — trang hiện thẻ lỗi thay vì trắng */
  problem: string | null;
}

function load(file: string, text: string): Omit<LoadedMeasurement, "earlier"> {
  const name = measurementFileName(file);
  const experiment = name?.experiment ?? file;
  const failed = (problem: string) => ({
    experiment,
    file,
    text,
    envelope: null,
    data: undefined,
    problem,
  });
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    return failed(e instanceof Error ? e.message : String(e));
  }
  const envelope = measurementEnvelopeSchema.safeParse(json);
  if (!envelope.success) {
    return failed(
      envelope.error.issues
        .map((i) => `${i.path.join(".")}: ${i.message}`)
        .join("; "),
    );
  }
  if (!isChartedMeasurement(experiment)) {
    return {
      experiment,
      file,
      text,
      envelope: envelope.data,
      data: undefined,
      problem: null,
    };
  }
  const data = MEASUREMENT_DATA_SCHEMAS[experiment].safeParse(
    envelope.data.data,
  );
  return data.success
    ? {
        experiment,
        file,
        text,
        envelope: envelope.data,
        data: data.data,
        problem: null,
      }
    : {
        ...failed(
          data.error.issues
            .map((i) => `data.${i.path.join(".")}: ${i.message}`)
            .join("; "),
        ),
        envelope: envelope.data,
      };
}

/**
 * Hạng của một tệp trong cùng phép đo khi chọn tệp chính thức. Tệp thường và
 * nhánh E3-quiet là lần đo chính thức; hai nhánh E3-stats là số so sánh cho
 * ngưỡng R21, không phải số E3 chính thức, nên chúng chỉ đứng sau dù mốc
 * phút của chúng muộn hơn trong cùng một phiên đo. E6 cùng khuôn: tay 2
 * (arm2) là tệp verdict chính thức, tay 1 (arm1) là đối chứng đứng sau.
 */
function officialRank(file: string): number {
  const variant = measurementFileName(file)?.variant;
  if (variant === undefined || variant === "quiet" || variant === "arm2")
    return 0;
  return variant === "stats-off" || variant === "arm1" ? 1 : 2;
}

/** Mỗi phép đo một tệp chính thức (mới nhất), từ nội dung tệp theo đường dẫn */
export function measurementsFrom(
  files: Readonly<Record<string, string>>,
): Map<string, LoadedMeasurement> {
  const byExperiment = new Map<string, { file: string; text: string }[]>();
  for (const [path, text] of Object.entries(files)) {
    const file = path.split("/").pop() ?? path;
    const experiment = measurementFileName(file)?.experiment ?? file;
    const list = byExperiment.get(experiment) ?? [];
    list.push({ file, text });
    byExperiment.set(experiment, list);
  }
  const out = new Map<string, LoadedMeasurement>();
  for (const [experiment, list] of byExperiment) {
    const byNewest = (a: { file: string }, b: { file: string }): number => {
      const stampA = measurementFileName(a.file)?.stamp ?? "";
      const stampB = measurementFileName(b.file)?.stamp ?? "";
      return stampB.localeCompare(stampA) || b.file.localeCompare(a.file);
    };
    const sorted = [...list].sort(
      (a, b) => officialRank(a.file) - officialRank(b.file) || byNewest(a, b),
    );
    const [latest, ...rest] = sorted;
    if (latest === undefined) continue;
    const older = [...rest].sort(byNewest);
    out.set(experiment, {
      ...load(latest.file, latest.text),
      earlier: older.map((f) => f.file),
    });
  }
  return out;
}

/** Nạp chunk tệp thô (chỉ khi mở trang) rồi đọc */
export async function loadMeasurements(): Promise<
  Map<string, LoadedMeasurement>
> {
  const { MEASUREMENT_FILES } = await import("./measurement-files");
  return measurementsFrom(MEASUREMENT_FILES);
}
