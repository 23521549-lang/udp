import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus, freemem, platform, release, totalmem } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Nơi ghi kết quả đo [v4.8] — `docs/measurements/raw/<EXP>-<YYYYMMDD-HHmm>.json`,
 * COMMIT vào repo cùng code đã đo ra chúng. Mỗi file tự mô tả đủ để đọc lại mà
 * không cần phiên làm việc: nguồn code, Node, hệ điều hành, CPU, RAM, và HÌNH HỌC
 * mạng — con số đo trên máy dev tới database ở Singapore là số dev-geometry, không
 * phải số chính thức (§14, §16).
 *
 * Nguồn code: `commit` (HEAD) + `sourceDirty` + `sourceDiffSha256` — sha256 của
 * `git diff HEAD` cộng mọi file chưa theo dõi, CHỈ phần mã: bỏ qua `docs/` (thiết kế,
 * chính các file kết quả) và mọi `*.md` — tài liệu không đổi hành vi, và được sửa
 * sau khi đo. Đo trên cây chưa commit rồi commit đúng mã đó ⇒ hash tái tạo được từ
 * commit cha của nó: kết quả truy về đúng code đã sinh ra nó.
 */

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
export const RAW_DIR = join(repoRoot, "docs", "measurements", "raw");
/** Phần KHÔNG tính vào nguồn: tài liệu và kết quả đo */
const NOT_SOURCE = [":(exclude)docs", ":(exclude,glob)**/*.md"];

/** RAM trống lúc tiến trình đo BẮT ĐẦU — trước khi chính phép đo chiếm bộ nhớ */
const FREE_MEMORY_AT_START = freemem();

export interface Environment {
  commit: string;
  /** Có thay đổi mã nguồn chưa commit (không tính tài liệu và kết quả) */
  sourceDirty: boolean;
  /** sha256 của diff so với HEAD + nội dung file mã chưa theo dõi */
  sourceDiffSha256: string;
  node: string;
  os: string;
  cpu: string;
  cpuCount: number;
  memoryGiB: number;
  /**
   * RAM trống lúc bắt đầu đo — máy dev dùng chung (trình duyệt, IDE): dưới ~2 GiB
   * là máy đang phân trang, micro-benchmark (E3) nhiễu theo.
   */
  freeMemoryGiB: number;
  geometry: string;
  note?: string;
}

function git(args: string[]): string {
  return execFileSync("git", args, {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
}

function sourceState(): { dirty: boolean; diffSha256: string } {
  const diff = git(["diff", "HEAD", "--binary", "--", ".", ...NOT_SOURCE]);
  const untracked = git([
    "ls-files",
    "--others",
    "--exclude-standard",
    "--",
    ".",
    ...NOT_SOURCE,
  ])
    .split("\n")
    .filter((f) => f.length > 0)
    .sort();
  const hash = createHash("sha256").update(diff);
  for (const file of untracked) {
    hash.update(`\0${file}\0`);
    hash.update(readFileSync(join(repoRoot, file)));
  }
  return {
    dirty: diff.length > 0 || untracked.length > 0,
    diffSha256: hash.digest("hex"),
  };
}

const gib = (bytes: number): number =>
  Math.round((bytes / 1024 ** 3) * 10) / 10;

export function environment(geometry: string, note?: string): Environment {
  const source = sourceState();
  return {
    commit: git(["rev-parse", "HEAD"]).trim(),
    sourceDirty: source.dirty,
    sourceDiffSha256: source.diffSha256,
    node: process.version,
    os: `${platform()} ${release()}`,
    cpu: cpus()[0]?.model ?? "unknown",
    cpuCount: cpus().length,
    memoryGiB: gib(totalmem()),
    freeMemoryGiB: gib(FREE_MEMORY_AT_START),
    geometry,
    ...(note === undefined ? {} : { note }),
  };
}

const stamp = (d: Date): string => {
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${String(d.getFullYear())}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
};

export interface ResultWriter {
  /** Đường dẫn tệp kết quả — cố định từ lúc tạo, mọi lần ghi đều ghi đè đúng tệp này */
  file: string;
  /** Ghi trạng thái dở dang (`complete: false`); trả đường dẫn file */
  writePartial(data: unknown): string;
  /** Ghi kết quả cuối (`complete: true`); trả đường dẫn file */
  writeFinal(data: unknown): string;
}

/**
 * Người ghi kết quả có ghi TỪNG PHẦN: tệp được chốt tên và môi trường một lần
 * lúc tạo; mỗi lần ghi từng phần ghi đè cùng tệp với `complete: false`, lần ghi
 * cuối đặt `complete: true`. Lượt đo dài bị giết giữa chừng (run 46874274143:
 * trần 150 phút của bước segment) vẫn còn raw các ô đã xong trong artifact,
 * thay vì mất trắng vì kết quả chỉ nằm trong bộ nhớ tới cuối vòng lặp. Chỉ
 * tệp `complete: true` mới là bằng chứng verdict; tệp dở dang đọc được số ô
 * đã xong nhưng không bao giờ được tính là lượt đo hoàn chỉnh.
 *
 * `dir` chỉ để test ghi vào thư mục tạm; mặc định là `RAW_DIR`.
 */
export function createResultWriter(
  experiment: string,
  geometry: string,
  note?: string,
  dir: string = RAW_DIR,
): ResultWriter {
  mkdirSync(dir, { recursive: true });
  const at = new Date();
  const file = join(dir, `${experiment}-${stamp(at)}.json`);
  const env = environment(geometry, note);
  const write = (data: unknown, complete: boolean): string => {
    const body = {
      experiment,
      at: at.toISOString(),
      environment: env,
      complete,
      data,
    };
    writeFileSync(file, `${JSON.stringify(body, null, 2)}\n`);
    return file;
  };
  return {
    file,
    writePartial: (data) => write(data, false),
    writeFinal: (data) => write(data, true),
  };
}

/** Ghi kết quả; trả đường dẫn file. `note`: ghi chú của người đo (cờ `--note`) */
export function writeResult(
  experiment: string,
  geometry: string,
  data: unknown,
  note?: string,
): string {
  return createResultWriter(experiment, geometry, note).writeFinal(data);
}

/**
 * Mốc tên tệp raw theo UTC (`YYYYMMDD-HHmm`) — khớp trường `at` ISO của chính tệp.
 * Họ cổng cụm CI ghi raw ở cuối bộ đo bằng mốc của lúc ghi, nên mốc phải suy từ cùng
 * một `Date` với `at` và không mang giây: quy ước tên tệp của §14 chỉ nhận HHmm.
 */
export function rawStamp(at: Date): string {
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${String(at.getUTCFullYear())}${pad(at.getUTCMonth() + 1)}${pad(at.getUTCDate())}-${pad(at.getUTCHours())}${pad(at.getUTCMinutes())}`;
}

/**
 * Vỏ truy nguồn của họ cổng cụm CI (`cluster-*`): đủ trường như họ thí nghiệm,
 * cộng context kubectl của cụm đo. `commit` lấy HEAD thật của cây đang đo thay
 * cho `GITHUB_SHA` (trên sự kiện pull_request đó là merge commit tổng hợp của
 * GitHub, không phải head của PR); lượt CI ghi vào `note` để truy về run.
 */
export function clusterRawEnvironment(
  geometry: string,
  context: string,
): Environment & { context: string } {
  const runId = process.env["GITHUB_RUN_ID"];
  return {
    ...environment(
      geometry,
      runId === undefined ? undefined : `CI-run-${runId}`,
    ),
    context,
  };
}

/** Hình học của mọi phép đo chạy trên máy dev này */
export const DEV_GEOMETRY =
  "dev-box (Windows, cùng máy) → Supabase ap-southeast-1";
/** Hình học của phép đo chạy trên runner CI (job measure, database scratch cùng vùng) */
export const CI_GEOMETRY =
  "CI runner (ubuntu-24.04) → database scratch cùng vùng";
/**
 * Hình học của LẦN CHẠY này: trên GitHub Actions là CI, ngoài ra là máy dev.
 * Raw của dispatch 46710386629 mang nhãn dev-box dù đo trên CI — nhãn sai làm
 * người đọc sổ nợ phải suy từ `note`; từ nay nhãn tự đúng theo môi trường.
 */
export const measureGeometry = (): string =>
  process.env["GITHUB_ACTIONS"] === "true" ? CI_GEOMETRY : DEV_GEOMETRY;
export const IN_PROCESS = "in-process (không mạng)";
