// Phép đo `stale-perf` (sổ nợ) — p95 end-to-end HTTP của HAI route ở 864 000 hàng:
//   - `GET /api/v1/projects/:id/flags/stale` (VIEWER)
//   - `GET /api/v1/projects/:id/flags?include=stats&envId=…` (VIEWER, trang 50)
// Dữ liệu: 200 flag × 3 env × 2 variant × 30 ngày × 24 giờ = 864 000 hàng
// `flag_evaluation_stats`, dựng bằng đúng câu INSERT của sổ nợ rồi
// `VACUUM (ANALYZE)`.
//
//   pnpm --filter @udp/core-backend measure:stale [--runs 200 --warmup 5]
//
// S1 trong tiến trình (supertest, không mạng), Service 2 tiến trình con thật,
// database ở biến DATABASE_URL (trên CI là database scratch do wrapper
// `scratch-measure` dựng — xem đề xuất). Số trên máy dev tới database ở
// Singapore là DEV-GEOMETRY (§14, §16): RTT database chiếm phần lớn.
// Ngưỡng của sổ nợ: p95 ≤ 500 ms cho CẢ HAI route.
//
// Script CHỈ ghi số, không tự kết luận Đạt/Không đạt (giống
// `measure-flag-list.ts` — ngưỡng chỉ ghi trong JSON): người review đối chiếu
// `rowsSeeded` (= 864 000) và p95 trước khi commit file raw. Một lần đo sai
// (sai dữ liệu, sai role) mà tự kết luận thì số sai thành "số chính thức".

import { performance } from "node:perf_hooks";
import { parseArgs } from "node:util";
import { env, RATE_LIMIT } from "@udp/config";
import { createPrismaClient } from "@udp/db";
import {
  measureGeometry,
  percentile,
  round,
  summarize,
  writeResult,
} from "@udp/experiments";
import { FakeMetricsProvider } from "@udp/metrics-provider/testing";
import { startFlagService } from "@udp/test-support/service";
import { createEgressFetch } from "../src/core/egress/egress.js";
import request from "supertest";
import { createApp } from "../src/app.js";
import { createFlagServiceClient } from "../src/core/clients/flag-service.client.js";
import { API, as, testWorld } from "../tests/helpers/api.js";
import {
  noRepoSource,
  inertCloudPlatform,
  inertProvisioning,
  noDomainAdapters,
  outsidePlatform,
  noExternalAuth,
} from "../tests/helpers/inert-deps.js";

const { values } = parseArgs({
  options: {
    runs: { type: "string", default: "200" },
    warmup: { type: "string", default: "5" },
    note: { type: "string" },
  },
});
const FLAGS = 200;
const DAYS = 30;
const HOURS = 24;
const VARIANTS = 2;
const EXPECTED_ROWS = FLAGS * 3 * DAYS * HOURS * VARIANTS;
const RUNS = Number(values.runs);
const WARMUP = Number(values.warmup);
const THRESHOLD_MS = 500;

const admin = createPrismaClient({
  connectionString: env.DATABASE_URL,
  max: 2,
  cacheKey: "__udp_prisma_measure_stale",
});

async function main(): Promise<void> {
  const s2 = await startFlagService();
  const app = createApp({
    metricsFor: () => new FakeMetricsProvider(),
    flagService: createFlagServiceClient({
      baseUrl: s2.baseUrl,
      secret: env.INTERNAL_SERVICE_SECRET,
    }),
    oidcIssuer: null,
    cloud: inertCloudPlatform,
    domainRegistry: noDomainAdapters,
    provisioning: inertProvisioning,
    repoSource: noRepoSource,
    egressFetch: createEgressFetch(),
    platform: outsidePlatform,
    auth: noExternalAuth,
  });
  const world = testWorld(app, admin);
  try {
    const owner = await world.newActor("measure-stale");
    const { projectId, envs } = await world.newProject(owner);
    // Sổ nợ đo với VIEWER — owner tạo project, viewer chỉ được đọc.
    const viewer = await world.newActor("measure-stale-viewer");
    await world.addMember(owner, projectId, viewer, "VIEWER");
    const dev = envs.dev?.id ?? "";
    for (let i = 0; i < FLAGS; i += 1) {
      await as(
        owner,
        request(app)
          .post(`${API}/projects/${projectId}/flags`)
          .send({
            key: `f-${String(i).padStart(4, "0")}`,
            flagType: "BOOLEAN",
          }),
      ).expect(201);
    }

    // Dựng dữ liệu bằng đúng câu INSERT của sổ nợ (mỗi câu một ngày), rồi
    // VACUUM (ANALYZE) — tổng ~75 giây theo sổ nợ (23/09/2026, máy dev).
    for (let d = 0; d < DAYS; d += 1) {
      await admin.$executeRaw`
        INSERT INTO flag_evaluation_stats
          (id, flag_id, environment_id, variant_key, eval_count, bucket_hour)
        SELECT gen_random_uuid(), f.id, e.id, v.k, 1 + (h % 7),
          date_trunc('hour', now()) - make_interval(days => ${d})
            + make_interval(hours => h)
        FROM feature_flags f
        JOIN environments e ON e.project_id = f.project_id
        CROSS JOIN (VALUES ('on'), ('off')) v(k)
        CROSS JOIN generate_series(0, 23) h
        WHERE f.project_id = ${projectId}::uuid`;
    }
    // INSERT trực tiếp đi vòng qua ingest nên bảng gộp theo ngày chưa có
    // hàng nào — chạy đúng câu backfill của migration để nó phản ánh điều
    // `upsertStatsSql` sẽ duy trì ở production. Không có bước này, câu đọc
    // stale đo trên dữ liệu thiếu và số p95 vô nghĩa.
    await admin.$executeRaw`
      INSERT INTO flag_evaluation_stats_daily
                  (id, flag_id, environment_id, variant_key, eval_count, bucket_day, last_bucket_hour)
      SELECT gen_random_uuid(), s.flag_id, s.environment_id, s.variant_key,
             sum(s.eval_count)::bigint,
             date_trunc('day', s.bucket_hour, 'UTC'),
             max(s.bucket_hour) FILTER (WHERE s.eval_count > 0)
        FROM flag_evaluation_stats s
        JOIN feature_flags f ON f.id = s.flag_id
       WHERE f.project_id = ${projectId}::uuid
       GROUP BY s.flag_id, s.environment_id, s.variant_key,
                date_trunc('day', s.bucket_hour, 'UTC')`;
    await admin.$executeRaw`VACUUM (ANALYZE) flag_evaluation_stats`;
    await admin.$executeRaw`VACUUM (ANALYZE) flag_evaluation_stats_daily`;
    const counted = await admin.$queryRaw<{ count: bigint }[]>`
      SELECT count(*) AS count
      FROM flag_evaluation_stats s
      JOIN feature_flags f ON f.id = s.flag_id
      WHERE f.project_id = ${projectId}::uuid`;
    const rowsSeeded = Number(counted[0]?.count ?? 0);
    console.log(
      `dựng dữ liệu: ${String(rowsSeeded)} hàng (đợi ${String(EXPECTED_ROWS)})`,
    );
    if (rowsSeeded !== EXPECTED_ROWS) {
      throw new Error(
        `dựng dữ liệu sai: có ${String(rowsSeeded)} hàng, đợi ${String(EXPECTED_ROWS)} — dừng, không đo trên dữ liệu sai.`,
      );
    }

    const url = `${API}/projects/${projectId}/flags`;
    const shapes: Record<string, () => Promise<unknown>> = {
      // Mọi field của staleFlagsQuerySchema đều optional có default nên gọi
      // không query là hợp lệ (packages/shared-types/src/flag-stats.ts).
      stale: () => as(viewer, request(app).get(`${url}/stale`)).expect(200),
      listStats: () =>
        as(
          viewer,
          request(app).get(url).query({
            envId: dev,
            include: "stats",
            tz: "UTC",
            limit: 50,
            offset: 0,
          }),
        ).expect(200),
    };
    const data: Record<string, unknown> = {
      flags: FLAGS,
      environments: Object.keys(envs).length,
      rowsSeeded,
      expectedRows: EXPECTED_ROWS,
      runs: RUNS,
      warmup: WARMUP,
      thresholdMs: THRESHOLD_MS,
    };
    let firstShape = true;
    for (const [name, call] of Object.entries(shapes)) {
      if (!firstShape) {
        // Limiter chung của app là RATE_LIMIT.general (300 request/60 s): mỗi
        // phép đo 205 request, hai phép đo nối nhau trong cùng một cửa sổ sẽ
        // vượt trần và route thứ hai nhận 429 thay vì số đo. Route càng
        // nhanh, request càng dồn trong một cửa sổ — lỗi này chỉ lộ khi
        // stale xuống ~100 ms (dispatch 46806584528). Chờ hết một cửa sổ để
        // mỗi phép đo bắt đầu ở bucket trống; khoảng chờ nằm ngoài mọi mẫu.
        const waitMs = RATE_LIMIT.general.windowMs + 1_000;
        console.log(
          `chờ ${String(waitMs)} ms cho cửa sổ rate-limit trống trước phép đo ${name}`,
        );
        await new Promise((resolve) => setTimeout(resolve, waitMs));
      }
      firstShape = false;
      for (let i = 0; i < WARMUP; i += 1) await call();
      const samples: number[] = [];
      for (let i = 0; i < RUNS; i += 1) {
        const t0 = performance.now();
        await call();
        samples.push(performance.now() - t0);
      }
      const sorted = [...samples].sort((a, b) => a - b);
      const summary = summarize(samples);
      data[name] = {
        p95Ms: round(percentile(sorted, 0.95), 1),
        p50Ms: round(summary.p50, 1),
        p99Ms: round(summary.p99, 1),
        maxMs: round(summary.max, 1),
        samplesMs: samples.map((v) => round(v, 1)),
      };
      console.log(
        `${name}: p50 ${String(round(summary.p50, 1))} ms, p95 ${String(round(percentile(sorted, 0.95), 1))} ms`,
      );
    }
    const file = writeResult(
      "stale-perf",
      measureGeometry(),
      data,
      values.note,
    );
    console.log(`đã ghi ${file}`);
  } finally {
    await world.cleanup();
    await s2.stop();
    await admin.$disconnect();
  }
}

await main();
