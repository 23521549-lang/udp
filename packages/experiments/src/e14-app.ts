import { OpenFeature, type Client } from "@openfeature/server-sdk";
import type { SnapshotFlag } from "@udp/flag-evaluator";
import {
  REQUEST_DURATION_METRIC,
  udpMetricsMiddleware,
} from "@udp/openfeature-provider/metrics";
import {
  configBody,
  createProviderForTesting,
  InMemoryTransport,
  ScriptedStream,
} from "@udp/openfeature-provider/testing";
import express, { type Express } from "express";
import { Registry } from "prom-client";

/**
 * **E14** (§14) — app đo cardinality dùng chung cho hai phép đo: phía app
 * (`scripts/e14.ts`, số series/byte/render trong tiến trình) và phía
 * Prometheus (`scripts/e14-prom.ts`, TSDB + scrape duration sau ≥ 1 giờ).
 * Cùng một app, cùng công thức — hai phép đo chỉ khác nơi đếm series.
 *
 * Công thức CHÍNH XÁC (§6.6 v4.8): series = R·S·M·(B+3)·(1+T·V) — mỗi bộ nhãn
 * có B bucket hữu hạn + `+Inf` + `_sum` + `_count`; B = 10, R = 10 route,
 * S = 2 status, M = 1 method.
 */

export const E14_R = 10;
export const E14_S = 2;
export const E14_M = 1;
export const E14_B = 10;
export const E14_TS = [0, 1, 2, 3, 50] as const;
export const E14_VS = [2, 4] as const;

export interface E14Predicted {
  total: number;
  bucket: number;
}

export const e14Predicted = (t: number, v: number): E14Predicted => ({
  total: E14_R * E14_S * E14_M * (E14_B + 3) * (1 + t * v),
  bucket: E14_R * E14_S * E14_M * (E14_B + 1) * (1 + t * v),
});

/** Lệch % của số series quan sát so với công thức; sổ nợ E14: > 1% là điều tra */
export const e14DeviationPercent = (
  observed: number,
  predicted: number,
): number => ((observed - predicted) / predicted) * 100;

export interface E14SeriesCount {
  bucket: number;
  sum: number;
  count: number;
  total: number;
}

/** Đếm series của họ metric request-duration trong một exposition `/metrics` */
export function countE14Series(exposition: string): E14SeriesCount {
  const lines = exposition.split("\n");
  const count = (suffix: string): number =>
    lines.filter((l) => l.startsWith(`${REQUEST_DURATION_METRIC}${suffix}{`))
      .length;
  const bucket = count("_bucket");
  const sum = count("_sum");
  const countSeries = count("_count");
  return { bucket, sum, count: countSeries, total: bucket + sum + countSeries };
}

/** T flag tracked, mỗi flag V variant chia đều bằng rule phân phối */
export function buildE14Flags(t: number, v: number): SnapshotFlag[] {
  return Array.from({ length: t }, (_, f) => ({
    key: `flag-${String(f)}`,
    type: "STRING",
    isEnabled: true,
    stickinessAttribute: "targetingKey",
    variants: Object.fromEntries(
      Array.from({ length: v }, (_, k) => [`v${String(k)}`, `v${String(k)}`]),
    ),
    defaultVariantKey: "v0",
    rules: [
      {
        id: `r-${String(f)}`,
        type: "ALL",
        condition: {},
        serve: {
          kind: "distribution",
          weights: Array.from({ length: v }, (_, k) => ({
            variantKey: `v${String(k)}`,
            weight: 100_000 / v,
          })),
        },
        bucketSalt: `salt-${String(f)}`,
        priority: 0,
      },
    ],
  }));
}

/**
 * Provider + hook THẬT trên transport trong bộ nhớ: snapshot tổng hợp có T
 * flag tracked, user hash thật. Ghim `reportStats: false` — E14 đo số series
 * và chi phí scrape, không đo telemetry.
 */
export async function createE14Client(
  domain: string,
  flags: SnapshotFlag[],
): Promise<Client> {
  const transport = new InMemoryTransport();
  transport.configs.push({
    kind: "ok",
    body: configBody(
      1,
      flags,
      flags.map((f) => f.key),
    ),
    etag: '"1"',
  });
  transport.streams.push(new ScriptedStream());
  await OpenFeature.setProviderAndWait(
    domain,
    createProviderForTesting(
      { host: "http://unused", sdkKey: "k", reportStats: false },
      { transport },
    ),
  );
  return OpenFeature.getClient(domain);
}

/** Đánh giá cả T flag cho một user — đúng việc hook ghi nhãn `ff` cần */
export async function evaluateE14Flags(
  client: Client,
  flags: SnapshotFlag[],
  user: string,
): Promise<void> {
  for (const flag of flags) {
    await client.getStringDetails(flag.key, "default", {
      targetingKey: user,
    });
  }
}

/**
 * App HTTP của ô (T, V): 10 route `/r0`…`/r9`, mỗi request đánh giá cả T flag
 * cho user ở `?u=`, `?fail=1` trả 500. Middleware phát metric vào `registry`
 * riêng; `/metrics` phơi registry đó cho Prometheus scrape.
 */
export function createE14App(
  client: Client,
  flags: SnapshotFlag[],
  registry: Registry,
): Express {
  const app = express();
  // /metrics và /healthz đứng TRƯỚC middleware đo (như sample-app): request
  // scrape/sức khỏe không được sinh series route ngoài R route của công thức
  app.get("/metrics", (_req, res, next) => {
    registry
      .metrics()
      .then((text) => res.type("text/plain").send(text))
      .catch(next);
  });
  app.get("/healthz", (_req, res) => res.status(200).json({ ok: true }));
  app.use(
    udpMetricsMiddleware({ registry, serviceName: "e14", serviceVersion: "1" }),
  );
  for (let r = 0; r < E14_R; r += 1) {
    app.get(`/r${String(r)}`, (req, res, next) => {
      const fail = req.query["fail"] === "1";
      const user = String(req.query["u"] ?? "user-0");
      evaluateE14Flags(client, flags, user)
        .then(() => res.status(fail ? 500 : 200).end())
        .catch(next);
    });
  }
  return app;
}
