import { parseArgs } from "node:util";
import { OpenFeature } from "@openfeature/server-sdk";
import { Registry } from "prom-client";
import {
  buildE14Flags,
  countE14Series,
  createE14App,
  createE14Client,
  createResultWriter,
  E14_B,
  E14_M,
  E14_R,
  E14_S,
  E14_TS,
  E14_VS,
  e14DeviationPercent,
  e14Predicted,
  round,
} from "../src/index.js";
import {
  promScalar,
  prometheusJson,
  sleep,
  startPrometheus,
  stopPrometheus,
} from "./measure-infra.js";

/**
 * **E14-prometheus** (§14) — phía Prometheus của E14 mà raw phía app
 * (`raw/E14-20260922-1542.json`) chưa đo: một ô (T, V) cố định, app E14 thật
 * (provider + hook) chạy tải ổn định ≥ 1 giờ dưới một Prometheus riêng, đo
 * `prometheus_tsdb_head_series`, `prometheus_tsdb_storage_blocks_bytes` và
 * `scrape_duration_seconds{job="sample-app"}` (sổ nợ E14-prometheus).
 *
 *   pnpm --filter @udp/experiments e14-prom --t 3 --v 2 [--minutes 60]
 *
 * Đạt (sổ nợ): số series của họ metric request-duration phía Prometheus khớp
 * công thức R·S·M·(B+3)·(1+T·V); lệch > 1% ⇒ điều tra nhãn Prometheus gắn
 * thêm. Raw ghi cả số phía app (`/metrics` đếm tại chỗ) để tách lệch do phủ
 * tổ hợp tải chưa đủ khỏi lệch do phía Prometheus.
 *
 * Tải: vòng mở, bộ sinh tất định (LCG seed 42 như nhánh thực tế của e14.ts),
 * user hash thật trên 1000 user, 5% lỗi — 20 rps × 60 phút cho mỗi tổ hợp
 * (route, status, flag, variant) hàng trăm cơ hội xuất hiện, nên trần công
 * thức phải đạt được; thiếu tổ hợp nào thì số phía app cũng thiếu đúng tổ
 * hợp đó và raw phân biệt được.
 */

const { values } = parseArgs({
  options: {
    t: { type: "string" },
    v: { type: "string" },
    minutes: { type: "string", default: "60" },
    rps: { type: "string", default: "20" },
    port: { type: "string", default: "3010" },
    note: { type: "string" },
  },
});
const t = Number(values.t);
const v = Number(values.v);
const minutes = Number(values.minutes);
const rps = Number(values.rps);
const port = Number(values.port);
if (
  !(E14_TS as readonly number[]).includes(t) ||
  !(E14_VS as readonly number[]).includes(v)
) {
  console.error(
    `--t phải thuộc {${E14_TS.join(",")}} và --v thuộc {${E14_VS.join(",")}} (lưới E14)`,
  );
  process.exit(1);
}
if (!(minutes > 0) || !(rps > 0)) {
  console.error("--minutes và --rps phải dương");
  process.exit(1);
}

const prometheusUrl = process.env["PROMETHEUS_URL"] ?? "http://127.0.0.1:9090";
const instance = `host.docker.internal:${String(port)}`;
const appBase = `http://127.0.0.1:${String(port)}`;
const predicted = e14Predicted(t, v);
const geometry =
  process.env["GITHUB_ACTIONS"] === "true"
    ? "CI runner (ubuntu-24.04) → Prometheus compose cùng runner, app E14 trong tiến trình harness"
    : "dev-box → Prometheus compose cùng máy, app E14 trong tiến trình harness";

const writer = createResultWriter(
  `E14-prom-T${String(t)}V${String(v)}`,
  geometry,
  values.note,
);

interface Sample {
  at: string;
  elapsedSeconds: number;
  headSeries: number | undefined;
  appSeriesProm: number | undefined;
  scrapeDurationSeconds: number | undefined;
  requestsSent: number;
}

const samples: Sample[] = [];
let harnessError: string | undefined;
let requestsSent = 0;
let requestsFailed = 0;
let loadStartedAt = 0;
let loadStoppedAt = 0;
let final: Record<string, unknown> | undefined;

const snapshot = (complete: boolean): unknown => ({
  cell: { T: t, V: v },
  method: {
    formula: "R·S·M·(B+3)·(1+T·V)",
    R: E14_R,
    S: E14_S,
    M: E14_M,
    B: E14_B,
    predicted,
    minutes,
    rps,
    loadSeed: 42,
    loadUsers: 1000,
    loadErrorRate: 0.05,
    scrapeJob: "sample-app",
    scrapeInstance: instance,
    verdictRule:
      "lệch series phía Prometheus so với công thức > 1% ⇒ điều tra nhãn gắn thêm (sổ nợ E14-prometheus)",
  },
  load: {
    startedAt:
      loadStartedAt === 0 ? undefined : new Date(loadStartedAt).toISOString(),
    stoppedAt:
      loadStoppedAt === 0 ? undefined : new Date(loadStoppedAt).toISOString(),
    durationSeconds:
      loadStoppedAt === 0
        ? undefined
        : round((loadStoppedAt - loadStartedAt) / 1000, 1),
    requestsSent,
    requestsFailed,
  },
  samples,
  ...(final === undefined ? {} : { final }),
  ...(harnessError === undefined ? {} : { harnessError }),
  ...(complete ? {} : { note: "raw từng phần — lượt đo chưa xong" }),
});

const APP_SERIES_QUERY =
  'sum(count by (__name__) ({__name__=~"http_server_request_duration_seconds_.*",job="sample-app"}))';

async function takeSample(): Promise<void> {
  const [headSeries, appSeriesProm, scrapeDurationSeconds] = await Promise.all([
    promScalar(prometheusUrl, "prometheus_tsdb_head_series"),
    promScalar(prometheusUrl, APP_SERIES_QUERY),
    promScalar(
      prometheusUrl,
      `scrape_duration_seconds{job="sample-app",instance="${instance}"}`,
    ),
  ]);
  samples.push({
    at: new Date().toISOString(),
    elapsedSeconds: round((Date.now() - loadStartedAt) / 1000, 1),
    headSeries,
    appSeriesProm,
    scrapeDurationSeconds,
    requestsSent,
  });
  writer.writePartial(snapshot(false));
}

let exitCode = 0;
let server: ReturnType<ReturnType<typeof createE14App>["listen"]> | undefined;
let loadTimer: NodeJS.Timeout | undefined;

try {
  await startPrometheus(prometheusUrl);
  console.log("Prometheus sẵn sàng");

  const flags = buildE14Flags(t, v);
  const client = await createE14Client(
    `e14-prom-${String(t)}-${String(v)}`,
    flags,
  );
  const registry = new Registry();
  const app = createE14App(client, flags, registry);
  server = app.listen(port);
  await new Promise<void>((done, reject) => {
    server?.once("listening", done);
    server?.once("error", reject);
  });
  console.log(`app E14 (T=${String(t)}, V=${String(v)}) nghe ở ${appBase}`);

  // Tải vòng mở tất định: LCG seed 42 như nhánh thực tế của e14.ts
  let seed = 42;
  const random = (): number => {
    seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
    return seed / 2 ** 31;
  };
  const perTick = Math.max(1, Math.round(rps / 10));
  loadStartedAt = Date.now();
  loadTimer = setInterval(() => {
    for (let i = 0; i < perTick; i += 1) {
      const user = `user-${String(Math.floor(random() * 1_000))}`;
      const route = Math.floor(random() * E14_R);
      const fail = random() < 0.05;
      requestsSent += 1;
      fetch(`${appBase}/r${String(route)}?fail=${fail ? "1" : "0"}&u=${user}`, {
        signal: AbortSignal.timeout(10_000),
      }).catch(() => {
        requestsFailed += 1;
      });
    }
  }, 100);

  // Cổng sức khỏe: Prometheus thấy lưu lượng của app qua job sample-app
  const gateDeadline = Date.now() + 240_000;
  for (;;) {
    const rate = await promScalar(
      prometheusUrl,
      'sum(rate(http_server_request_duration_seconds_count{job="sample-app"}[1m]))',
    );
    if (rate !== undefined && rate > 0) break;
    if (Date.now() > gateDeadline)
      throw new Error("Prometheus không thấy series sample-app trong 240s");
    await sleep(5_000);
  }
  console.log("cổng sức khỏe đạt: Prometheus thấy lưu lượng app E14");

  const loadMs = minutes * 60_000;
  let nextSampleAt = loadStartedAt + 60_000;
  while (Date.now() - loadStartedAt < loadMs) {
    await sleep(1_000);
    if (Date.now() >= nextSampleAt) {
      await takeSample();
      const last = samples[samples.length - 1];
      console.log(
        `mẫu ${String(samples.length)}: ${String(last?.elapsedSeconds)}s head=${String(last?.headSeries)} appProm=${String(last?.appSeriesProm)} scrape=${String(last?.scrapeDurationSeconds)}s req=${String(requestsSent)}`,
      );
      nextSampleAt += 60_000;
    }
  }
  clearInterval(loadTimer);
  loadTimer = undefined;
  loadStoppedAt = Date.now();
  // Chờ ≥ một vòng scrape sau khi tải dừng để số cuối gồm mọi series đã sinh
  await sleep(20_000);

  const range = `${String(minutes + 5)}m`;
  const [
    headSeries,
    headChunks,
    blocksBytes,
    appSeriesProm,
    scrapeDurationLast,
    scrapeDurationAvg,
    scrapeDurationMax,
    scrapeSamples,
  ] = await Promise.all([
    promScalar(prometheusUrl, "prometheus_tsdb_head_series"),
    promScalar(prometheusUrl, "prometheus_tsdb_head_chunks"),
    promScalar(prometheusUrl, "prometheus_tsdb_storage_blocks_bytes"),
    promScalar(prometheusUrl, APP_SERIES_QUERY),
    promScalar(
      prometheusUrl,
      `scrape_duration_seconds{job="sample-app",instance="${instance}"}`,
    ),
    promScalar(
      prometheusUrl,
      `avg_over_time(scrape_duration_seconds{job="sample-app",instance="${instance}"}[${range}])`,
    ),
    promScalar(
      prometheusUrl,
      `max_over_time(scrape_duration_seconds{job="sample-app",instance="${instance}"}[${range}])`,
    ),
    promScalar(
      prometheusUrl,
      `scrape_samples_scraped{job="sample-app",instance="${instance}"}`,
    ),
  ]);
  const byName = (await prometheusJson(
    prometheusUrl,
    `/api/v1/query?query=${encodeURIComponent('count by (__name__) ({__name__=~"http_server_request_duration_seconds_.*",job="sample-app"})')}`,
  )) as {
    data: {
      result: { metric: Record<string, string>; value: [number, string] }[];
    };
  };
  const byJob = (await prometheusJson(
    prometheusUrl,
    `/api/v1/query?query=${encodeURIComponent('count by (job) ({__name__!=""})')}`,
  )) as {
    data: {
      result: { metric: Record<string, string>; value: [number, string] }[];
    };
  };
  const targets = (await prometheusJson(prometheusUrl, "/api/v1/targets")) as {
    data: {
      activeTargets: {
        labels: Record<string, string>;
        health: string;
        lastScrape: string;
        lastError: string;
      }[];
    };
  };
  const tsdb = (await prometheusJson(prometheusUrl, "/api/v1/status/tsdb")) as {
    data: { headStats?: unknown };
  };
  const build = (await prometheusJson(
    prometheusUrl,
    "/api/v1/status/buildinfo",
  )) as { data: { version?: string } };

  const exposition = await (await fetch(`${appBase}/metrics`)).text();
  const appCounted = countE14Series(exposition);
  const deviation =
    appSeriesProm === undefined
      ? undefined
      : round(e14DeviationPercent(appSeriesProm, predicted.total), 4);
  const durationSeconds = (loadStoppedAt - loadStartedAt) / 1000;
  const valid =
    durationSeconds >= minutes * 60 - 30 &&
    appSeriesProm !== undefined &&
    headSeries !== undefined &&
    scrapeDurationLast !== undefined;

  final = {
    valid,
    prometheus: {
      version: build.data.version,
      headSeries,
      headChunks,
      storageBlocksBytes: blocksBytes,
      headStats: tsdb.data.headStats,
      appSeries: appSeriesProm,
      appSeriesByName: Object.fromEntries(
        byName.data.result.map((r) => [
          r.metric["__name__"],
          Number(r.value[1]),
        ]),
      ),
      seriesByJob: Object.fromEntries(
        byJob.data.result.map((r) => [r.metric["job"], Number(r.value[1])]),
      ),
      scrapeDurationSeconds: {
        last: scrapeDurationLast,
        avgOverWindow: scrapeDurationAvg,
        maxOverWindow: scrapeDurationMax,
      },
      scrapeSamplesScraped: scrapeSamples,
      sampleAppTargets: targets.data.activeTargets
        .filter((x) => x.labels["job"] === "sample-app")
        .map((x) => ({
          instance: x.labels["instance"],
          health: x.health,
          lastScrape: x.lastScrape,
          lastError: x.lastError,
        })),
    },
    app: {
      series: appCounted,
      expositionBytes: Buffer.byteLength(exposition),
    },
    verdict: {
      predictedTotal: predicted.total,
      deviationPercent: deviation,
      withinOnePercent:
        deviation === undefined ? undefined : Math.abs(deviation) <= 1,
      promMatchesApp:
        appSeriesProm === undefined
          ? undefined
          : appSeriesProm === appCounted.total,
      headSeriesExcess:
        headSeries === undefined || appSeriesProm === undefined
          ? undefined
          : headSeries - appSeriesProm,
    },
  };
  console.log(
    `kết quả ô T=${String(t)} V=${String(v)}: ${JSON.stringify(final.verdict)}`,
  );
  if (!valid) exitCode = 1;
} catch (err: unknown) {
  harnessError = err instanceof Error ? err.message : String(err);
  console.error("E14-prom hỏng:", err);
  exitCode = 1;
} finally {
  if (loadTimer !== undefined) clearInterval(loadTimer);
  if (loadStoppedAt === 0 && loadStartedAt !== 0) loadStoppedAt = Date.now();
  writer.writeFinal(snapshot(true));
  console.log(`Đã ghi ${writer.file}`);
  server?.close();
  await OpenFeature.clearProviders().catch(() => undefined);
  await stopPrometheus();
}
process.exit(exitCode);
