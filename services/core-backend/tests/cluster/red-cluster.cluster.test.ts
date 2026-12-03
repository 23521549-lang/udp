import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { env } from "@udp/config";
import { k8sNamespaceFor } from "@udp/config/constants";
import { createPrismaClient } from "@udp/db";
import { SEED_IDS, SEED_PROJECT_NAME } from "@udp/db/seed-constants";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMetricsFor } from "../../src/core/metrics-source.js";
import {
  bootstrapManifests,
  type Manifest,
} from "../../src/modules/cluster/bootstrap.js";
import { createClusterAccessCache } from "../../src/modules/cluster/cluster-access-cache.js";
import {
  createRegistry,
  type DomainAdapterRegistry,
} from "../../src/modules/domain/domain-adapter.registry.js";
import { redMetrics } from "../../src/modules/monitoring/monitoring.service.js";
import {
  adminAccess,
  realTarget,
  serviceAccountAccess,
  type RealTarget,
} from "../real/target.js";

/**
 * **Mảnh 1 — monitoring-real-cluster** của chương trình cụm kind + Prometheus thật: chuỗi RED
 * của trang Giám sát đọc số từ Prometheus của domain Monitoring trên cụm Calico, so từng điểm
 * với PromQL tay, trên workload §7.4 có tải thật.
 *
 * Đường đo là mã sản phẩm thật: `redMetrics()` (binding `metrics.query` trong database thật,
 * `createMetricsFor` nhánh trong cluster, `serviceProxyFetch`, `ClusterAccess.proxyService`
 * bằng bound token `traffic` xin qua `TokenRequest`, `PrometheusMetricsProvider.series`
 * query_range khuôn §7.4). Chỉ phần dựng `ClusterAccess` từ credential cloud được thay bằng
 * harness kind (`tests/real/target.ts`, cùng mẫu `test:real` của Plan #68): kind không có
 * cloud credential hay đăng ký cụm cho project seed (chẩn đoán G1 ở Mảnh 0), và phạm vi đó
 * được ghi ở sổ nợ khi ghi verdict. Phần `proxyService` truy vấn thật của `I32-cluster` cũng
 * được đo ở đây (phép dương qua RED, phép âm 403 ngoài `udp-system`).
 *
 * Cổng ra đăng ký trước (hồ sơ chương trình, 02/12/2026 22:13 EST): ba chuỗi khớp PromQL tay
 * từng điểm (dung sai theo chuỗi, lệch ≤ 1 bước), điểm trống là `null` không phải 0, lệnh
 * port-forward của `console` mở đúng Grafana. Tải ba pha: nền 180 giây, lỗi + trễ 180 giây
 * (chaos của sample-app), nghỉ 300 giây — đuôi nghỉ là nơi gap phải hiện thành đường đứt.
 * Độ dài pha (sửa vòng 6 sau CI vòng 5, run 47043248497): mỗi điểm RED là rate trên cửa sổ
 * [t−60, t] nên điểm "thuần" của một pha phải có cả cửa sổ nằm trong pha; pha 120 giây chỉ
 * bảo đảm 1 điểm thuần và cửa sổ chọn điểm cũ ([start+60, end+60]) nuốt điểm đầu pha lỗi
 * vào pha nền (errorRatio 0,139 > 0,05). Nghỉ 180 giây cũng không thể có 2 điểm tại
 * t ≥ nghỉ+150 giây với bước 60 giây. Pha dài hơn giữ nguyên mọi ngưỡng đã đăng ký.
 * Raw ghi vào `docs/measurements/raw/cluster-m1-*.json` và lên artifact của job
 * `cluster-metrics`.
 */

const CONTEXT = process.env["UDP_CLUSTER_KUBE_CONTEXT"] ?? "kind-udp-calico";
const ROOT = resolve(import.meta.dirname, "../../../..");
const PROM_SERVICE = "udp-prometheus-prometheus:9090";
const WORKLOAD = "sample-app";
const RPS = 20;
const QUOTA = {
  maxNodes: 3,
  maxNodeSize: "small",
  maxDatabases: 1,
  maxStorageGb: 10,
  maxLoadBalancers: 1,
} as const;

const admin = createPrismaClient({
  connectionString: env.DATABASE_URL,
  max: 2,
  cacheKey: "__udp_prisma_cluster_m1",
  // PostgreSQL kèm cụm không có SSL: chế độ TLS phải đi từ env như mã sản phẩm
  // (`core/db.ts`), thiếu nó adapter mặc định verify-full và kết nối chết P1011.
  tlsMode: env.UDP_DB_TLS_MODE,
});

const raw: Record<string, unknown> = {};
const portForwards: ChildProcess[] = [];
let target: RealTarget;
let registry: DomainAdapterRegistry;
let devEnv: { id: string; k8sNamespace: string };
let applied: Manifest[] = [];
let fixture:
  { domainConfigId: string; bindingId: string; eventId: string } | undefined;
let consoleCommand = "";

const sleep = (ms: number): Promise<void> =>
  new Promise((r) => setTimeout(r, ms));

function kube(args: string[]): string {
  return execFileSync("kubectl", ["--context", CONTEXT, ...args], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
}

/** Một lời gọi Prometheus của domain qua proxy dịch vụ của API server (đường tay của người vận hành) */
function promProxy(path: string): Record<string, unknown> {
  const text = kube([
    "get",
    "--raw",
    `/api/v1/namespaces/udp-system/services/${PROM_SERVICE}/proxy${path}`,
  ]);
  return JSON.parse(text) as Record<string, unknown>;
}

interface InstantRow {
  metric: Record<string, string>;
  value: [number, string];
}

function promInstant(query: string): InstantRow[] {
  const body = promProxy(`/api/v1/query?query=${encodeURIComponent(query)}`);
  const data = body["data"] as { result?: InstantRow[] } | undefined;
  return data?.result ?? [];
}

/** query_range tay: mốc giây → giá trị; `NaN`/thiếu mẫu là `null` (không có dữ liệu, I7) */
function promRange(
  query: string,
  startSec: number,
  endSec: number,
  stepSec: number,
): Map<number, number | null> {
  const body = promProxy(
    `/api/v1/query_range?query=${encodeURIComponent(query)}` +
      `&start=${String(startSec)}&end=${String(endSec)}&step=${String(stepSec)}s`,
  );
  const data = body["data"] as
    { result?: { values?: [number, string][] }[] } | undefined;
  const out = new Map<number, number | null>();
  for (const [t, v] of data?.result?.[0]?.values ?? []) {
    const n = Number(v);
    out.set(t, Number.isFinite(n) ? n : null);
  }
  return out;
}

async function eventually<T>(
  check: () => Promise<T | undefined>,
  timeoutMs: number,
  what: string,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value !== undefined) return value;
    if (Date.now() > deadline) {
      throw new Error(`${what}: chưa thấy sau ${String(timeoutMs)} ms`);
    }
    await sleep(2_000);
  }
}

function portForward(args: string[]): ChildProcess {
  const child = spawn("kubectl", ["--context", CONTEXT, ...args], {
    stdio: "ignore",
  });
  portForwards.push(child);
  return child;
}

/** Một pha tải vòng mở của sample-app; tóm tắt JSON của script tải đi vào raw */
function load(seconds: number): Record<string, unknown> {
  // pnpm in banner "> @udp/sample-app..." trước JSON của script tải nên stdout
  // không parse trực tiếp được (CI vòng 3, run 47036404247): tóm tắt lấy qua
  // --out, tệp do chính script ghi, không phụ thuộc định dạng stdout của pnpm.
  const outFile = join(tmpdir(), `udp-cluster-m1-load-${randomUUID()}.json`);
  try {
    const out = execFileSync(
      "pnpm",
      [
        "--filter",
        "@udp/sample-app",
        "load",
        "--base",
        "http://127.0.0.1:3010",
        "--rps",
        String(RPS),
        "--duration",
        String(seconds),
        "--out",
        outFile,
      ],
      { cwd: ROOT, encoding: "utf8", timeout: (seconds + 90) * 1000 },
    );
    try {
      return JSON.parse(readFileSync(outFile, "utf8")) as Record<
        string,
        unknown
      >;
    } catch (err) {
      throw new Error(
        `tóm tắt tải không đọc được từ ${outFile}: ${String(err)}; stdout cuối: ${out.slice(-500)}`,
      );
    }
  } finally {
    rmSync(outFile, { force: true });
  }
}

const chaosAttempts: Record<string, number> = {};

async function chaos(path: string): Promise<void> {
  // Sau một pha tải 180 giây, socket keep-alive trong pool của fetch có thể đã bị
  // phía kia đóng qua port-forward: lời gọi kế tiếp tái dùng socket chết và vỡ
  // UND_ERR_SOCKET "other side closed" (CI vòng 4, run 47040018391, chaos /reset
  // sau pha lỗi; pod sample-app không restart, scrape vẫn up). Mỗi lời gọi chaos
  // dùng kết nối mới (connection: close) và thử lại có hạn — ba POST chaos đều
  // idempotent (đặt lại cùng trạng thái), số lần thử ghi vào raw.
  let lastErr: unknown;
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    chaosAttempts[path] = attempt;
    try {
      const res = await fetch(`http://127.0.0.1:3010/chaos${path}`, {
        method: "POST",
        headers: { connection: "close" },
      });
      expect(res.status, `chaos ${path}`).toBe(200);
      await res.arrayBuffer();
      return;
    } catch (err) {
      lastErr = err;
      if (attempt < 5) await sleep(1_000);
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

interface Comparison {
  matched: number;
  shifted: number;
  unexplained: number[];
  maxAbsDiff: number;
  nonNullRed: number;
  points: number;
}

/**
 * So một chuỗi RED với chuỗi tay trên cùng lưới: khớp tại chỗ trong dung sai, hoặc lệch đúng
 * một bước (mốc kề giải thích được), ngoài ra là lệch không giải thích được. `null` phải
 * khớp `null` theo cùng luật — điểm trống thành 0 là lệch, không phải khớp.
 */
function compareSeries(
  red: readonly (number | null)[],
  hand: Map<number, number | null>,
  startSec: number,
  stepSec: number,
  tolAbs: number,
  tolRel: number,
): Comparison {
  const handAt = (t: number): number | null => hand.get(t) ?? null;
  const within = (v: number, h: number): boolean =>
    Math.abs(v - h) <= Math.max(tolAbs, tolRel * Math.abs(h));
  let matched = 0;
  let shifted = 0;
  let maxAbsDiff = 0;
  let nonNullRed = 0;
  const unexplained: number[] = [];
  red.forEach((v, i) => {
    const t = startSec + i * stepSec;
    const h = handAt(t);
    if (v !== null) nonNullRed += 1;
    if (v !== null && h !== null) {
      if (within(v, h)) {
        matched += 1;
        maxAbsDiff = Math.max(maxAbsDiff, Math.abs(v - h));
        return;
      }
      const alt = [handAt(t - stepSec), handAt(t + stepSec)].find(
        (a) => a !== null && within(v, a),
      );
      if (alt !== undefined) shifted += 1;
      else unexplained.push(i);
      return;
    }
    if (v === null && h === null) {
      matched += 1;
      return;
    }
    const neighbours = [handAt(t - stepSec), handAt(t + stepSec)];
    const explained =
      v === null
        ? neighbours.some((n) => n === null)
        : neighbours.some((n) => n !== null && within(v, n));
    if (explained) shifted += 1;
    else unexplained.push(i);
  });
  return {
    matched,
    shifted,
    unexplained,
    maxAbsDiff,
    nonNullRed,
    points: red.length,
  };
}

beforeAll(async () => {
  target = realTarget();
  registry = await createRegistry({
    root: resolve(import.meta.dirname, "../../src/modules"),
  });
  const envs = await admin.environment.findMany({
    where: { projectId: SEED_IDS.project },
    orderBy: { rank: "asc" },
    select: { id: true, name: true, k8sNamespace: true },
  });
  const dev = envs.find((e) => e.name === "dev");
  expect(dev, "env dev của project seed").toBeDefined();
  devEnv = dev as { id: string; k8sNamespace: string };
  expect(devEnv.k8sNamespace).toBe(
    k8sNamespaceFor(SEED_PROJECT_NAME, SEED_IDS.project, "dev"),
  );

  // Bootstrap tenant đầy đủ cho project seed (ADR-06, §12.2) — cùng tập manifest mà pha
  // CLUSTER_ACCESS áp trên cụm thật, gồm NetworkPolicy của namespace environment.
  applied = bootstrapManifests({
    projectId: SEED_IDS.project,
    environments: envs.map((e) => ({
      name: e.name,
      k8sNamespace: e.k8sNamespace,
    })),
    quota: QUOTA,
  });
  const tooling = await adminAccess(target).getClient("tooling");
  for (const m of applied) await tooling.write("apply", m.ref, m.body);

  // Fixture dữ liệu của đường RED: domain Monitoring đang bật, binding metrics.query trỏ
  // Prometheus của domain ở udp-system, và một deployment của workload mẫu ở env dev.
  const domain = await admin.domainConfig.create({
    data: {
      projectId: SEED_IDS.project,
      domainType: "MONITORING",
      isEnabled: true,
      selectedTool: "prometheus-grafana",
      toolConfig: {
        retentionDays: 15,
        dashboards: true,
        storageGb: 20,
      },
      domainStatus: "ACTIVE",
      adapterVersion: "1.0.0",
    },
    select: { id: true },
  });
  const binding = await admin.capabilityBinding.create({
    data: {
      domainConfigId: domain.id,
      capabilityId: "metrics.query",
      providedBy: "monitoring:prometheus-grafana",
      schemaVersion: "2.0.0",
      endpoint: "http://udp-prometheus-prometheus.udp-system:9090",
    },
    select: { id: true },
  });
  const event = await admin.deploymentEvent.create({
    data: {
      projectId: SEED_IDS.project,
      environmentId: devEnv.id,
      deploymentId: randomUUID(),
      eventType: "DEPLOY_SUCCESS",
      workloadName: WORKLOAD,
      imageTag: "local",
      commitSha: randomUUID().replaceAll("-", "").slice(0, 40),
      triggeredBy: "WEBHOOK",
      occurredAt: new Date(),
    },
    select: { id: true },
  });
  fixture = {
    domainConfigId: domain.id,
    bindingId: binding.id,
    eventId: event.id,
  };

  const pods = JSON.parse(
    kube(["get", "pods", "-n", "udp-system", "-o", "json"]),
  ) as {
    items: { metadata: { name: string; labels?: Record<string, string> } }[];
  };
  raw["prometheusPodLabels"] = pods.items
    .filter((p) => p.metadata.name.startsWith("prometheus-"))
    .map((p) => ({ name: p.metadata.name, labels: p.metadata.labels ?? {} }));

  portForward([
    "-n",
    devEnv.k8sNamespace,
    "port-forward",
    "svc/sample-app",
    "3010:3010",
  ]);
  await eventually(
    async () => {
      try {
        const res = await fetch("http://127.0.0.1:3010/healthz");
        return res.ok ? true : undefined;
      } catch {
        return undefined;
      }
    },
    60_000,
    "port-forward tới sample-app",
  );

  // Chẩn đoán scrape sau bootstrap: NetworkPolicy env vừa áp có chặn Prometheus không —
  // ghi vào raw trước khi đo, để một lượt đỏ nói được nguyên nhân thay vì chỉ nói rỗng.
  await sleep(45_000);
  const upRows = promInstant(`up{namespace="${devEnv.k8sNamespace}"}`);
  const targets = promProxy("/api/v1/targets?state=active");
  const active = (
    targets["data"] as
      | {
          activeTargets?: {
            labels?: Record<string, string>;
            health?: string;
            lastError?: string;
          }[];
        }
      | undefined
  )?.activeTargets;
  const sample = active?.find(
    (t) => t.labels?.["namespace"] === devEnv.k8sNamespace,
  );
  raw["scrapeAfterBootstrap"] = {
    up: upRows.map((r) => ({ metric: r.metric, value: r.value })),
    sampleTarget: sample ?? null,
  };
});

afterAll(async () => {
  for (const child of portForwards) child.kill();
  const cleanupErrors: string[] = [];
  const attempt = async (
    label: string,
    run: () => Promise<void>,
  ): Promise<void> => {
    try {
      await run();
    } catch (e) {
      cleanupErrors.push(
        `${label}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  };
  const created = fixture;
  if (created !== undefined) {
    await attempt("xoá binding", async () => {
      await admin.capabilityBinding.delete({
        where: { id: created.bindingId },
      });
    });
    await attempt("xoá domain config", async () => {
      await admin.domainConfig.delete({
        where: { id: created.domainConfigId },
      });
    });
    await attempt("xoá deployment event", async () => {
      await admin.deploymentEvent.delete({ where: { id: created.eventId } });
    });
  }
  await attempt("gỡ bootstrap", async () => {
    const tooling = await adminAccess(target).getClient("tooling");
    for (const m of [...applied].reverse()) {
      if (m.ref.kind !== "Namespace") await tooling.write("delete", m.ref);
    }
  });
  await admin.$disconnect();
  raw["cleanupErrors"] = cleanupErrors;

  const stamp = new Date()
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\..+$/, "")
    .replace("T", "-");
  const dir = resolve(ROOT, "docs/measurements/raw");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    resolve(dir, `cluster-m1-${stamp}.json`),
    `${JSON.stringify(
      {
        experiment: "cluster-m1",
        at: new Date().toISOString(),
        environment: {
          commit: process.env["GITHUB_SHA"] ?? null,
          geometry: "kind-calico",
          context: CONTEXT,
        },
        data: raw,
      },
      null,
      2,
    )}\n`,
  );
});

describe("Mảnh 1 — monitoring-real-cluster", () => {
  it("RED qua proxy traffic trả workload mẫu và lệnh mở Grafana", async () => {
    const metricsFor = createMetricsFor(
      createClusterAccessCache({
        resolve: () =>
          Promise.resolve({
            access: serviceAccountAccess(target),
            expiresAt: new Date(Date.now() + 3_600_000),
          }),
      }),
    );
    const red = await redMetrics({
      projectId: SEED_IDS.project,
      query: { envId: devEnv.id, range: "1h" },
      registry,
      metricsFor,
    });
    expect(red.stepSeconds).toBe(60);
    expect(red.points).toBe(61);
    expect(red.workloads.map((w) => w.workload)).toEqual([WORKLOAD]);
    expect(red.source.tool).toBe("monitoring:prometheus-grafana");
    expect(red.console).toEqual({
      kind: "portForward",
      app: "grafana",
      command:
        "kubectl -n udp-system port-forward svc/udp-prometheus-grafana 3000:80",
      localUrl: "http://localhost:3000",
    });
    consoleCommand =
      red.console?.kind === "portForward" ? red.console.command : "";
    raw["redPreLoad"] = {
      start: red.start,
      points: red.points,
      nonNull: red.workloads.map((w) => ({
        workload: w.workload,
        requestRate: w.requestRate.filter((v) => v !== null).length,
        errorRatio: w.errorRatio.filter((v) => v !== null).length,
        latencyP99Ms: w.latencyP99Ms.filter((v) => v !== null).length,
      })),
    };
  });

  it("ba pha tải: ba chuỗi khớp PromQL tay từng điểm, đuôi nghỉ là gap", async () => {
    const phases: Record<string, { startMs: number; endMs: number }> = {};
    const summaries: Record<string, unknown> = {};
    // Gắn tham chiếu vào raw ngay từ đầu: phép chết giữa chừng vẫn để lại
    // mốc pha + tóm tắt tải đã xong trong raw afterAll ghi (CI vòng 4 mất
    // cả hai vì chỉ gắn sau pha nghỉ).
    raw["phases"] = phases;
    raw["loadSummaries"] = summaries;
    raw["chaosAttempts"] = chaosAttempts;

    phases["baseline"] = { startMs: Date.now(), endMs: 0 };
    summaries["baseline"] = load(180);
    phases["baseline"].endMs = Date.now();

    await chaos("/error-rate?p=0.5&scope=shared");
    await chaos("/latency?ms=300&rampSeconds=0&scope=shared");
    phases["fault"] = { startMs: Date.now(), endMs: 0 };
    summaries["fault"] = load(180);
    phases["fault"].endMs = Date.now();
    await chaos("/reset");

    const idleStartMs = Date.now();
    raw["idleStartMs"] = idleStartMs;
    await sleep(300_000);

    const upRows = promInstant(`up{namespace="${devEnv.k8sNamespace}"}`);
    raw["upAtQuery"] = upRows.map((r) => ({
      metric: r.metric,
      value: r.value,
    }));
    expect(
      upRows.find((r) => r.value[1] === "1"),
      "Prometheus domain còn scrape được workload lúc truy vấn",
    ).toBeDefined();

    const metricsFor = createMetricsFor(
      createClusterAccessCache({
        resolve: () =>
          Promise.resolve({
            access: serviceAccountAccess(target),
            expiresAt: new Date(Date.now() + 3_600_000),
          }),
      }),
    );
    const red = await redMetrics({
      projectId: SEED_IDS.project,
      query: { envId: devEnv.id, range: "1h" },
      registry,
      metricsFor,
    });
    raw["red"] = red;
    const workload = red.workloads[0];
    expect(workload?.workload).toBe(WORKLOAD);
    const series = workload as NonNullable<typeof workload>;
    const startSec = Math.floor(Date.parse(red.start) / 1000);
    const stepSec = red.stepSeconds;
    const endSec = startSec + (red.points - 1) * stepSec;

    // PromQL tay viết từ §7.4 của thiết kế, độc lập với query-templates của sản phẩm:
    // cùng nhãn service_name/namespace/ff="", cửa sổ rate 60 giây của bước 60 giây.
    const ns = devEnv.k8sNamespace;
    const total = `sum(rate(http_server_request_duration_seconds_count{service_name="${WORKLOAD}", namespace="${ns}", ff=""}[60s]))`;
    const errors = `sum(rate(http_server_request_duration_seconds_count{service_name="${WORKLOAD}", namespace="${ns}", ff="", http_response_status_code=~"5.."}[60s]))`;
    const handQueries = {
      requestRate: total,
      errorRatio: `(${errors} or 0 * ${total}) / ${total}`,
      latencyP99Ms: `histogram_quantile(0.99, sum by (le) (rate(http_server_request_duration_seconds_bucket{service_name="${WORKLOAD}", namespace="${ns}", ff=""}[60s]))) * 1000`,
    };
    const hand = {
      requestRate: promRange(
        handQueries.requestRate,
        startSec,
        endSec,
        stepSec,
      ),
      errorRatio: promRange(handQueries.errorRatio, startSec, endSec, stepSec),
      latencyP99Ms: promRange(
        handQueries.latencyP99Ms,
        startSec,
        endSec,
        stepSec,
      ),
    };
    raw["hand"] = {
      queries: handQueries,
      series: Object.fromEntries(
        Object.entries(hand).map(([k, m]) => [k, [...m.entries()]]),
      ),
    };

    const comparison = {
      requestRate: compareSeries(
        series.requestRate,
        hand.requestRate,
        startSec,
        stepSec,
        0.5,
        0.05,
      ),
      errorRatio: compareSeries(
        series.errorRatio,
        hand.errorRatio,
        startSec,
        stepSec,
        0.02,
        0.05,
      ),
      latencyP99Ms: compareSeries(
        series.latencyP99Ms,
        hand.latencyP99Ms,
        startSec,
        stepSec,
        25,
        0.05,
      ),
    };
    raw["comparison"] = comparison;
    for (const [name, c] of Object.entries(comparison)) {
      expect(c.unexplained, `${name}: điểm lệch không giải thích được`).toEqual(
        [],
      );
      expect(c.shifted, `${name}: điểm lệch một bước`).toBeLessThanOrEqual(3);
      expect(c.nonNullRed, `${name}: phải có điểm có số`).toBeGreaterThan(0);
    }

    const at = (i: number): number => startSec + i * stepSec;
    const inWindow = (
      values: readonly (number | null)[],
      fromMs: number,
      toMs: number,
    ): (number | null)[] =>
      values.filter((_, i) => at(i) >= fromMs / 1000 && at(i) <= toMs / 1000);
    const nums = (values: readonly (number | null)[]): number[] =>
      values.filter((v): v is number => v !== null);

    const base = phases["baseline"];
    const fault = phases["fault"];
    // Điểm tại t là rate trên [t−60, t]: điểm thuần của pha có t trong
    // [start+60, end] (cả cửa sổ rate nằm trong pha). Biên end+60 cũ kéo
    // điểm đầu pha lỗi vào pha nền (CI vòng 5: errorRatio 0,139 > 0,05).
    const baseRate = nums(
      inWindow(series.requestRate, base.startMs + 60_000, base.endMs),
    );
    expect(
      baseRate.length,
      "pha nền có điểm requestRate",
    ).toBeGreaterThanOrEqual(2);
    expect(Math.max(...baseRate)).toBeGreaterThanOrEqual(8);
    expect(Math.max(...baseRate)).toBeLessThanOrEqual(32);
    const baseErr = nums(
      inWindow(series.errorRatio, base.startMs + 60_000, base.endMs),
    );
    expect(baseErr.length, "pha nền có điểm errorRatio").toBeGreaterThanOrEqual(
      2,
    );
    expect(Math.max(...baseErr)).toBeLessThanOrEqual(0.05);

    const faultErr = nums(
      inWindow(series.errorRatio, fault.startMs + 60_000, fault.endMs),
    );
    expect(
      Math.max(...faultErr),
      "pha lỗi: tỉ lệ lỗi vọt",
    ).toBeGreaterThanOrEqual(0.15);
    const faultP99 = nums(
      inWindow(series.latencyP99Ms, fault.startMs + 60_000, fault.endMs),
    );
    expect(Math.max(...faultP99), "pha lỗi: p99 vọt").toBeGreaterThanOrEqual(
      200,
    );

    const tailIdx = series.requestRate
      .map((_, i) => i)
      .filter((i) => at(i) >= idleStartMs / 1000 + 150);
    const gapPoints = tailIdx.filter(
      (i) =>
        series.errorRatio[i] === null &&
        series.latencyP99Ms[i] === null &&
        series.requestRate[i] === 0,
    );
    expect(
      gapPoints.length,
      "đuôi nghỉ: gap là null, requestRate là 0 thật",
    ).toBeGreaterThanOrEqual(2);

    const leadingNulls = series.requestRate.filter(
      (v, i) => v === null && at(i) < base.startMs / 1000 - 300,
    ).length;
    expect(
      leadingNulls,
      "đầu cửa sổ trước khi có dữ liệu là null",
    ).toBeGreaterThanOrEqual(5);

    raw["verdict"] = {
      ...(raw["verdict"] as Record<string, unknown> | undefined),
      pointMatch: true,
      trafficTruth: true,
      gapIsNull: true,
    };
  }, 900_000);

  it("lệnh port-forward của console mở đúng Grafana", async () => {
    expect(consoleCommand).toContain("svc/udp-prometheus-grafana 3000:80");
    portForward([
      "-n",
      "udp-system",
      "port-forward",
      "svc/udp-prometheus-grafana",
      "3000:80",
    ]);
    const health = await eventually(
      async () => {
        try {
          const res = await fetch("http://127.0.0.1:3000/api/health");
          if (!res.ok) return undefined;
          return (await res.json()) as { database?: string };
        } catch {
          return undefined;
        }
      },
      60_000,
      "Grafana qua port-forward của console",
    );
    expect(health.database).toBe("ok");
    const root = await fetch("http://127.0.0.1:3000/");
    expect(root.status).toBe(200);
    expect(await root.text()).toContain("Grafana");
    raw["grafana"] = { command: consoleCommand, health };
    raw["verdict"] = {
      ...(raw["verdict"] as Record<string, unknown> | undefined),
      grafanaPortForward: true,
    };
  });

  it("proxyService: traffic tới được Prometheus ở udp-system, bị chặn ngoài đó", async () => {
    const access = serviceAccountAccess(target);
    const ok = await access.proxyService(
      {
        namespace: "udp-system",
        service: "udp-prometheus-prometheus",
        port: 9090,
        scheme: "http",
      },
      "/-/ready",
    );
    expect(ok.status).toBe(200);
    await ok.arrayBuffer();
    const denied = await access.proxyService(
      { namespace: "udp", service: "prometheus", port: 9090, scheme: "http" },
      "/-/ready",
    );
    expect(denied.status).toBe(403);
    await denied.arrayBuffer();
    raw["proxyService"] = { udpSystem: ok.status, outside: denied.status };
    raw["verdict"] = {
      ...(raw["verdict"] as Record<string, unknown> | undefined),
      proxyServiceReal: true,
    };
  });
});
