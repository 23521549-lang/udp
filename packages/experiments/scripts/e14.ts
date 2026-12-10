import { parseArgs } from "node:util";
import { OpenFeature } from "@openfeature/server-sdk";
import { requestStore } from "@udp/openfeature-provider";
import { udpMetricsMiddleware } from "@udp/openfeature-provider/metrics";
import express from "express";
import { Registry } from "prom-client";
import request from "supertest";
import {
  buildE14Flags,
  countE14Series,
  createE14App,
  createE14Client,
  E14_B,
  E14_M,
  E14_R,
  E14_S,
  E14_TS,
  E14_VS,
  e14Predicted,
  IN_PROCESS,
  round,
  summarize,
  writeResult,
} from "../src/index.js";

/**
 * **E14** (§14) [v4.8] — chi phí cardinality của nhãn `ff`, phần đo được KHÔNG
 * cần Prometheus: số series, byte exposition, thời gian dựng `/metrics` phía app.
 * (Dung lượng TSDB sau 1 giờ và scrape duration phía Prometheus:
 * `scripts/e14-prom.ts`, sổ nợ E14-prometheus.)
 *
 *   pnpm --filter @udp/experiments e14 [--note "..."]
 *
 * App đo và công thức dùng chung với `e14-prom` ở `src/e14-app.ts` — hai phép
 * đo chỉ khác nơi đếm series.
 *
 * Hai nhánh:
 *   (i) ĐỦ TỔ HỢP — mọi (route, status, flag, variant) xuất hiện: kiểm công thức
 *       là trần ĐÚNG (không phải ước lượng).
 *  (ii) THỰC TẾ — provider + hook THẬT, snapshot tổng hợp có T flag tracked, mỗi
 *       flag V variant chia đều bằng rule phân phối, user hash thật, 5% lỗi; mỗi
 *       request đánh giá cả T flag. Báo số series QUAN SÁT được so với trần.
 * T = 50 là đối chứng "gắn nhãn mọi flag" (bản v3) — vì sao trần 3 không tuỳ tiện.
 */

const { values } = parseArgs({ options: { note: { type: "string" } } });

const RENDERS = 20;
const REALISTIC_REQUESTS = 2_000;

async function measure(registry: Registry) {
  const text = await registry.metrics();
  const renders: number[] = [];
  for (let i = 0; i < RENDERS; i += 1) {
    const t = performance.now();
    await registry.metrics();
    renders.push(performance.now() - t);
  }
  const counted = countE14Series(text);
  return {
    series: { bucket: counted.bucket, total: counted.total },
    expositionBytes: Buffer.byteLength(text),
    renderMs: {
      p50: round(summarize(renders).p50, 2),
      max: round(summarize(renders).max, 2),
    },
  };
}

/**
 * (i) Đủ tổ hợp: handler ghi nhãn thẳng vào store của request — đúng thứ hook ghi
 * — mọi flag cùng variant `v`, lặp đủ V variant cho mỗi (route, status)
 */
async function complete(t: number, v: number) {
  const registry = new Registry();
  const app = express();
  app.use(
    udpMetricsMiddleware({ registry, serviceName: "e14", serviceVersion: "1" }),
  );
  for (let r = 0; r < E14_R; r += 1) {
    app.get(`/r${String(r)}`, (req, res) => {
      const variant = String(req.query["v"]);
      const store = requestStore.getStore();
      for (let f = 0; f < t; f += 1)
        store?.flags.set(`flag-${String(f)}`, variant);
      res.status(req.query["fail"] === "1" ? 500 : 200).end();
    });
  }
  for (let r = 0; r < E14_R; r += 1) {
    for (const fail of [false, true]) {
      for (let k = 0; k < v; k += 1) {
        await request(app).get(
          `/r${String(r)}?fail=${fail ? "1" : "0"}&v=v${String(k)}`,
        );
      }
    }
  }
  return measure(registry);
}

/** (ii) Thực tế: provider + hook thật, phân phối hash thật */
async function realistic(t: number, v: number) {
  const flags = buildE14Flags(t, v);
  const client = await createE14Client(`e14-${String(t)}-${String(v)}`, flags);
  const registry = new Registry();
  const app = createE14App(client, flags, registry);
  let seed = 42;
  const random = (): number => {
    seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
    return seed / 2 ** 31;
  };
  for (let i = 0; i < REALISTIC_REQUESTS; i += 1) {
    const user = `user-${String(Math.floor(random() * 1_000))}`;
    const route = Math.floor(random() * E14_R);
    const fail = random() < 0.05;
    await request(app).get(
      `/r${String(route)}?fail=${fail ? "1" : "0"}&u=${user}`,
    );
  }
  await OpenFeature.clearProviders();
  return measure(registry);
}

const cells = [];
for (const v of E14_VS) {
  for (const t of E14_TS) {
    const expected = e14Predicted(t, v);
    const full = await complete(t, v);
    const real = await realistic(t, v);
    const cell = {
      T: t,
      V: v,
      predicted: expected,
      complete: full,
      completeMatchesFormula: full.series.total === expected.total,
      realistic: real,
      realisticShareOfCeiling: round(real.series.total / expected.total, 3),
    };
    console.log(
      `T=${String(t).padStart(2)} V=${String(v)} — dự đoán ${String(expected.total)} | đủ tổ hợp ${String(full.series.total)} (${cell.completeMatchesFormula ? "khớp" : "LỆCH"}) ${String(full.expositionBytes)} B, render ${String(full.renderMs.p50)} ms | thực tế ${String(real.series.total)} (${String(cell.realisticShareOfCeiling)} trần)`,
    );
    cells.push(cell);
  }
}
const file = writeResult(
  "E14",
  IN_PROCESS,
  {
    method: {
      formula: "R·S·M·(B+3)·(1+T·V)",
      R: E14_R,
      S: E14_S,
      M: E14_M,
      B: E14_B,
      rendersPerCell: RENDERS,
      realisticRequests: REALISTIC_REQUESTS,
      realisticErrorRate: 0.05,
      notMeasuredHere:
        "dung lượng TSDB sau 1 giờ, scrape duration phía Prometheus — sổ nợ E14-prometheus",
    },
    cells,
  },
  values.note,
);
console.log(`Đã ghi ${file}`);
