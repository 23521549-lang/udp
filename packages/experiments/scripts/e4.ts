import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import { OpenFeature, ProviderEvents } from "@openfeature/server-sdk";
import { env } from "@udp/config";
import { CHANGE_FEED } from "@udp/config/constants";
import { createPrismaClient } from "@udp/db";
import { UDPFeatureFlagProvider } from "@udp/openfeature-provider";
import {
  createActiveFlag,
  createScratchProject,
  internalCall,
  issueSdkKey,
  type ScratchProject,
} from "@udp/test-support/fixture";
import { startFlagService } from "@udp/test-support/service";
import request from "supertest";
import {
  buildSegmentUserIds,
  counterValue,
  createResultWriter,
  measureGeometry,
  expectedPath,
  observedPath,
  round,
  scrape,
  summarize,
} from "../src/index.js";

/**
 * **E4** (§14) [v4.8] — độ trễ lan truyền cấu hình, băng thông và số truy vấn mỗi
 * lần thay đổi, qua bốn ô `CHANGEFEED_MODE` × NOTIFY, và trục KÍCH THƯỚC env
 * (1/10/100 flag) — nơi delta bắt đầu đáng giá.
 *
 *   pnpm --filter @udp/experiments e4 [--runs 100 --baseline 120 --sizes 1,10,100]
 *
 * Mỗi ô: Service 2 tiến trình con với đúng cấu hình ô, MỘT provider thật (HTTP +
 * SSE). Mỗi lần: `PATCH /internal/flag-envs/:id` bật/tắt flag `f0` — t0 lúc gửi,
 * t1 lúc nhận trả lời (đã commit), t2 lúc provider phát CONFIGURATION_CHANGED chứa
 * `f0`. Điểm đầu là lần ghi vào Service 2 (Service 1 chỉ thêm một bước HTTP nội
 * bộ; Portal chưa có). Giữa hai lần chờ U(0, 1 s) — không lệch pha với chu kỳ poll
 * 500–700 ms của tầng không NOTIFY. Một lần hết giờ (15 s) được GHI là lần hỏng
 * của ô và phép đo đi tiếp — không mất cả lượt chạy.
 *
 * Truy vấn/lần = delta `udp_flag_db_queries_total` trong [t0, t2 + 300 ms] TRỪ tốc
 * độ nền × độ dài cửa sổ; tốc độ nền đo trong cửa sổ rỗi `--baseline` giây ngay
 * trước ô (provider đã nối). Đếm sự kiện truy vấn của client Prisma (COMMIT có,
 * BEGIN không phát); kênh LISTEN của NOTIFY là kết nối `pg` riêng — KHÔNG đếm.
 * Byte/lần = delta `udp_flag_sse_bytes_total` của khối `snapshot`/`flag_changed`
 * (phía server) và byte provider nhận (phía SDK).
 *
 * Số đo trên máy dev tới database ở Singapore là DEV-GEOMETRY: RTT database chiếm
 * phần lớn; hình học CI (cùng vùng với database) — sổ nợ.
 */

const { values } = parseArgs({
  options: {
    runs: { type: "string", default: "100" },
    baseline: { type: "string", default: "120" },
    sizes: { type: "string", default: "1,10,100" },
    note: { type: "string" },
    // [E4-segment] Đường ghi thứ hai (sổ nợ E4-segment): lần ghi là
    // `PUT /internal/segments/:id` thay vì `PATCH /internal/flag-envs/:id`,
    // trên project nhiều environment × segment nhiều cỡ byte.
    write: { type: "string", default: "flag" },
    "segment-bytes": { type: "string", default: "1024,1048576,4194304" },
    envs: { type: "string", default: "1,5,10" },
  },
});
const RUNS = Number(values.runs);
const BASELINE_SECONDS = Number(values.baseline);
const SIZES = values.sizes.split(",").map(Number);
const WRITE = values.write;
if (WRITE !== "flag" && WRITE !== "segment") {
  throw new Error(`--write phải là flag hay segment, nhận "${WRITE}"`);
}
const SEGMENT_BYTES = values["segment-bytes"].split(",").map(Number);
const ENVS = values.envs.split(",").map(Number);
const SETTLE_MS = 300;
const EVENT_TIMEOUT_MS = 15_000;
// PUT segment ở trần tự nó đã vài giây (segment-cap-perf: transaction 6 435 ms
// trung vị ở hình học dev) — hạn chờ sự kiện của đường flag sẽ biến độ trễ ghi
// thành "hết giờ" giả. 60 s vẫn bắt được một lần lan truyền thật sự tắc.
const SEGMENT_EVENT_TIMEOUT_MS = 60_000;
const eventTimeoutMs =
  WRITE === "segment" ? SEGMENT_EVENT_TIMEOUT_MS : EVENT_TIMEOUT_MS;

const admin = createPrismaClient({
  connectionString: env.DATABASE_URL_DIRECT,
  max: 2,
  cacheKey: `__udp_prisma_e4_${randomUUID()}`,
  // Người gọi truyền tường minh (quy tắc của @udp/db): thiếu dòng này thì
  // mặc định verify-full và E4 không chạy được trên postgres nội bộ
  // (kind/vm/local) — đúng hình học của phép kiểm chứng tại chỗ.
  tlsMode: env.UDP_DB_TLS_MODE,
});

interface Fixture {
  size: number;
  project: ScratchProject;
  configId: string;
  serverKey: string;
  // [E4-segment] Chỉ ở chế độ segment: `size` là cỡ segment (byte theo thước
  // jsonb::text); các trường dưới là trục environment và trạng thái ghi.
  segmentId?: string;
  segmentName?: string;
  segmentUpdatedAt?: string;
  segmentVariant?: string;
  envIds?: string[];
  envCount?: number;
}

const queriesOf = async (base: string): Promise<number> =>
  counterValue(await scrape(base), "udp_flag_db_queries_total");

async function sseBytesOf(base: string): Promise<number> {
  const text = await scrape(base);
  return (
    counterValue(text, "udp_flag_sse_bytes_total", '{event="snapshot"}') +
    counterValue(text, "udp_flag_sse_bytes_total", '{event="flag_changed"}')
  );
}

/** [E4-segment] Byte SSE tách theo loại sự kiện — đường đi của một lần chạy đọc từ đây */
async function sseSplitOf(
  base: string,
): Promise<{ snapshot: number; flagChanged: number }> {
  const text = await scrape(base);
  return {
    snapshot: counterValue(
      text,
      "udp_flag_sse_bytes_total",
      '{event="snapshot"}',
    ),
    flagChanged: counterValue(
      text,
      "udp_flag_sse_bytes_total",
      '{event="flag_changed"}',
    ),
  };
}

/** [E4-segment] Bộ đếm rơi tầng được tính vào breaker + bộ đếm lệch hash (phải đứng yên) */
async function fallbackCountersOf(
  base: string,
): Promise<{ fallback: number; hashMismatch: number }> {
  const text = await scrape(base);
  return {
    fallback: counterValue(text, "changefeed_fallback_total"),
    hashMismatch: counterValue(text, "changefeed_hash_mismatch_total"),
  };
}

const envVersionOf = async (environmentId: string): Promise<number> =>
  (
    await admin.environment.findUniqueOrThrow({
      where: { id: environmentId },
      select: { configVersion: true },
    })
  ).configVersion;

/** [E4-segment] Tổng `octet_length(payload::text)` của lô (from, to] — đúng thước của `deltasSince` */
async function batchBytesOf(
  environmentId: string,
  from: number,
  to: number,
): Promise<number> {
  const rows = await admin.$queryRaw<{ bytes: bigint | null }[]>`
    SELECT COALESCE(SUM(OCTET_LENGTH(payload::text)), 0) AS bytes
      FROM config_change_log
     WHERE environment_id = ${environmentId}::uuid
       AND config_version > ${from}
       AND config_version <= ${to}`;
  return Number(rows[0]?.bytes ?? 0);
}

/** [E4-segment] Xoá dòng log đã tiêu thụ của một fixture (sổ nợ: xoá theo ID ngay sau khi đo) */
async function pruneChangeLog(fixture: Fixture): Promise<void> {
  for (const environmentId of fixture.envIds ?? []) {
    await admin.configChangeLog.deleteMany({
      where: {
        environmentId,
        configVersion: { lte: await envVersionOf(environmentId) },
      },
    });
  }
}

/** [E4-segment] Một lần PUT segment sang biến thể kia (cùng cỡ byte) qua replica cho trước */
async function putSegment(
  baseUrl: string,
  fixture: Fixture,
  variant: string,
): Promise<void> {
  const res = await internalCall(
    request(baseUrl).put(
      `/internal/segments/${fixture.segmentId ?? ""}?projectId=${fixture.project.projectId}`,
    ),
    fixture.project.ownerId,
  )
    .send({
      name: fixture.segmentName,
      description: null,
      conditions: {
        all: [],
        userIds: buildSegmentUserIds(fixture.size, variant),
      },
      lastKnownUpdatedAt: fixture.segmentUpdatedAt,
    })
    .expect(200);
  fixture.segmentUpdatedAt = (
    res.body.segment as { updatedAt: string }
  ).updatedAt;
  fixture.segmentVariant = variant;
}

/** `fetch` đếm byte body mà provider nhận (phía SDK) */
function countingFetch(counter: { bytes: number }): typeof fetch {
  return async (input, init) => {
    const res = await fetch(input, init);
    if (res.body === null) return res;
    const counted = res.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          counter.bytes += chunk.byteLength;
          controller.enqueue(chunk);
        },
      }),
    );
    return new Response(counted, {
      status: res.status,
      statusText: res.statusText,
      headers: res.headers,
    });
  };
}

/** Dựng env mỗi kích thước — mỗi project vào `made` NGAY khi tạo để luôn được dọn */
async function fixtures(made: Fixture[]): Promise<void> {
  const s2 = await startFlagService();
  try {
    for (const size of SIZES) {
      const project = await createScratchProject(
        admin,
        `exp-e4-${String(size)}`,
      );
      const fixture: Fixture = { size, project, configId: "", serverKey: "" };
      made.push(fixture);
      let firstFlagId = "";
      for (let f = 0; f < size; f += 1) {
        const created = await createActiveFlag(s2.baseUrl, project.ownerId, {
          projectId: project.projectId,
          key: `f${String(f)}`,
          flagType: "BOOLEAN",
        });
        if (f === 0) firstFlagId = created.body.flag.id as string;
      }
      const config = await admin.flagEnvConfig.findFirstOrThrow({
        where: { flagId: firstFlagId, environmentId: project.environmentId },
        select: { id: true },
      });
      fixture.configId = config.id;
      fixture.serverKey = await issueSdkKey(admin, {
        environmentId: project.environmentId,
        keyType: "SERVER",
        createdById: project.ownerId,
      });
      console.log(`dựng env ${String(size)} flag`);
    }
  } finally {
    await s2.stop();
  }
}

/**
 * [E4-segment] Fixture cho đường ghi segment: mỗi cặp (số environment × cỡ
 * segment) một fixture — 3 × 3 = 9 fixture, × 4 ô mode/notify = 36 ô (R6).
 *
 * Environment phụ tạo thẳng bằng Prisma: chúng chỉ cần tồn tại để lần ghi
 * segment fan-out qua (snapshot của env không flag vẫn dựng được), và tạo qua
 * API sẽ sinh thêm dòng `environment.backfilled` không thuộc phép đo.
 * Segment dựng đúng byte rồi kiểm lại bằng SQL trên chính thước của trần —
 * công thức dựng ở `segment-size.ts`, SQL là thước quyết định.
 */
async function segmentFixtures(made: Fixture[]): Promise<void> {
  const s2 = await startFlagService();
  try {
    for (const envCount of ENVS) {
      for (const byteSize of SEGMENT_BYTES) {
        const project = await createScratchProject(
          admin,
          `exp-e4-seg-${String(envCount)}-${String(byteSize)}`,
        );
        const fixture: Fixture = {
          size: byteSize,
          project,
          configId: "",
          serverKey: "",
          envIds: [project.environmentId],
          envCount,
        };
        made.push(fixture);

        const firstEnv = await admin.environment.findUniqueOrThrow({
          where: { id: project.environmentId },
          select: { k8sNamespace: true },
        });
        for (let i = 1; i < envCount; i += 1) {
          const extra = await admin.environment.create({
            data: {
              projectId: project.projectId,
              name: `e${String(i)}`,
              rank: i,
              k8sNamespace: `${firstEnv.k8sNamespace}-${String(i)}`,
            },
            select: { id: true },
          });
          fixture.envIds?.push(extra.id);
        }

        const conditions = {
          all: [] as never[],
          userIds: buildSegmentUserIds(byteSize, "a"),
        };
        const measured = await admin.$queryRaw<{ bytes: number }[]>`
          SELECT OCTET_LENGTH(${JSON.stringify(conditions)}::jsonb::text) AS bytes`;
        if (Number(measured[0]?.bytes) !== byteSize) {
          throw new Error(
            `segment dựng ra ${String(measured[0]?.bytes)} B, cần đúng ${String(byteSize)} B`,
          );
        }
        fixture.segmentName = `e4-seg-${String(byteSize)}`;
        const created = await internalCall(
          request(s2.baseUrl).post("/internal/segments"),
          project.ownerId,
        )
          .send({
            projectId: project.projectId,
            name: fixture.segmentName,
            conditions,
          })
          .expect(201);
        const stamp = created.body.segment as {
          id: string;
          updatedAt: string;
        };
        fixture.segmentId = stamp.id;
        fixture.segmentUpdatedAt = stamp.updatedAt;
        fixture.segmentVariant = "a";
        const stored = await admin.$queryRaw<{ bytes: number }[]>`
          SELECT OCTET_LENGTH(conditions::text) AS bytes
            FROM segments WHERE id = ${stamp.id}::uuid`;
        if (Number(stored[0]?.bytes) !== byteSize) {
          throw new Error(
            `segment đã lưu ${String(stored[0]?.bytes)} B, cần đúng ${String(byteSize)} B`,
          );
        }

        const flag = await createActiveFlag(s2.baseUrl, project.ownerId, {
          projectId: project.projectId,
          key: "f0",
          flagType: "BOOLEAN",
        });
        const flagId = flag.body.flag.id as string;
        const variant = await admin.flagVariant.findFirstOrThrow({
          where: { flagId },
          select: { id: true },
        });
        const config = await admin.flagEnvConfig.findFirstOrThrow({
          where: { flagId, environmentId: project.environmentId },
          select: { id: true, updatedAt: true },
        });
        fixture.configId = config.id;
        await internalCall(
          request(s2.baseUrl).put(`/internal/flag-envs/${config.id}/rules`),
          project.ownerId,
        )
          .send({
            lastKnownUpdatedAt: config.updatedAt.toISOString(),
            rules: [
              {
                ruleType: "SEGMENT",
                condition: { segmentId: stamp.id },
                serve: { kind: "variant", variantId: variant.id },
                priority: 1,
              },
            ],
          })
          .expect(200);
        fixture.serverKey = await issueSdkKey(admin, {
          environmentId: project.environmentId,
          keyType: "SERVER",
          createdById: project.ownerId,
        });
        console.log(
          `dựng segment ${String(byteSize)} B × ${String(envCount)} env`,
        );
      }
    }
  } finally {
    await s2.stop();
  }
}

async function cell(
  fixture: Fixture,
  mode: "snapshot" | "delta",
  notify: boolean,
) {
  const s2 = await startFlagService({
    env: { CHANGEFEED_MODE: mode, CHANGEFEED_NOTIFY_ENABLED: String(notify) },
  });
  const received = { bytes: 0 };
  const domain = `e4-${String(fixture.size)}-${mode}-${String(notify)}`;
  try {
    await OpenFeature.setProviderAndWait(
      domain,
      new UDPFeatureFlagProvider({
        host: s2.baseUrl,
        sdkKey: fixture.serverKey,
        fetch: countingFetch(received),
        // Ghim TẮT: E4 đếm truy vấn và byte của MỖI lần lan truyền, nên một lượt
        // `POST /sdk/stats` nền (R22 (a)) sẽ trộn vào chính con số đang đo
        reportStats: false,
      }),
    );
    const client = OpenFeature.getClient(domain);
    let waiter: ((at: number) => void) | undefined;
    client.addHandler(ProviderEvents.ConfigurationChanged, (details) => {
      const changed: unknown = details?.flagsChanged;
      if (Array.isArray(changed) && changed.includes("f0"))
        waiter?.(performance.now());
    });

    // Nền rỗi: tốc độ truy vấn khi không có thay đổi nào (poll, nhịp tim, kiểm khoá)
    const q0 = await queriesOf(s2.baseUrl);
    const b0 = performance.now();
    await new Promise((r) => setTimeout(r, BASELINE_SECONDS * 1000));
    const idlePerMs =
      ((await queriesOf(s2.baseUrl)) - q0) / (performance.now() - b0);

    const total: number[] = [];
    const afterCommit: number[] = [];
    const queries: number[] = [];
    const serverBytes: number[] = [];
    const clientBytes: number[] = [];
    let timeouts = 0;
    // [E4-segment] Đường đi quan sát được của từng lần chạy + byte của lô
    const paths: string[] = [];
    const batchBytesList: number[] = [];
    const mismatches: {
      run: number;
      batchBytes: number;
      path: string;
      expected: string;
    }[] = [];
    let fallbackDeltaTotal = 0;
    let hashMismatchDeltaTotal = 0;
    const nextF0Event = (timeoutMs: number): Promise<number | undefined> =>
      new Promise<number | undefined>((resolve) => {
        const timer = setTimeout(() => {
          waiter = undefined;
          resolve(undefined);
        }, timeoutMs);
        waiter = (at) => {
          clearTimeout(timer);
          waiter = undefined;
          resolve(at);
        };
      });
    // Trạng thái THẬT trước vòng đo: PATCH giữ nguyên giá trị không đổi gì, không
    // có sự kiện nào để chờ
    let { isEnabled: enabled } = await admin.flagEnvConfig.findUniqueOrThrow({
      where: { id: fixture.configId },
      select: { isEnabled: true },
    });
    for (let run = 0; run < RUNS; run += 1) {
      await new Promise((r) => setTimeout(r, Math.random() * 1000));
      enabled = !enabled;
      const qBefore = await queriesOf(s2.baseUrl);
      const sBefore = await sseBytesOf(s2.baseUrl);
      const cBefore = received.bytes;
      const splitBefore =
        WRITE === "segment" ? await sseSplitOf(s2.baseUrl) : undefined;
      const fbBefore =
        WRITE === "segment" ? await fallbackCountersOf(s2.baseUrl) : undefined;
      const vBefore =
        WRITE === "segment"
          ? await envVersionOf(fixture.project.environmentId)
          : undefined;
      const arrived = nextF0Event(eventTimeoutMs);
      const t0 = performance.now();
      if (WRITE === "segment") {
        await putSegment(
          s2.baseUrl,
          fixture,
          fixture.segmentVariant === "a" ? "b" : "a",
        );
      } else {
        await internalCall(
          request(s2.baseUrl).patch(`/internal/flag-envs/${fixture.configId}`),
          fixture.project.ownerId,
        )
          .send({ isEnabled: enabled })
          .expect(200);
      }
      const t1 = performance.now();
      const t2 = await arrived;
      if (t2 === undefined) {
        timeouts += 1;
        if (WRITE === "segment") paths.push("none");
        continue;
      }
      await new Promise((r) => setTimeout(r, SETTLE_MS));
      const windowMs = performance.now() - t0;
      total.push(t2 - t0);
      afterCommit.push(t2 - t1);
      queries.push(
        (await queriesOf(s2.baseUrl)) - qBefore - idlePerMs * windowMs,
      );
      serverBytes.push((await sseBytesOf(s2.baseUrl)) - sBefore);
      clientBytes.push(received.bytes - cBefore);
      if (
        WRITE === "segment" &&
        splitBefore !== undefined &&
        fbBefore !== undefined &&
        vBefore !== undefined
      ) {
        const splitAfter = await sseSplitOf(s2.baseUrl);
        const fbAfter = await fallbackCountersOf(s2.baseUrl);
        const vAfter = await envVersionOf(fixture.project.environmentId);
        const batchBytes = await batchBytesOf(
          fixture.project.environmentId,
          vBefore,
          vAfter,
        );
        const path = observedPath(
          splitAfter.snapshot - splitBefore.snapshot,
          splitAfter.flagChanged - splitBefore.flagChanged,
        );
        const expected = expectedPath(
          mode,
          batchBytes,
          CHANGE_FEED.maxDeltaBytes,
        );
        paths.push(path);
        batchBytesList.push(batchBytes);
        fallbackDeltaTotal += fbAfter.fallback - fbBefore.fallback;
        hashMismatchDeltaTotal += fbAfter.hashMismatch - fbBefore.hashMismatch;
        if (path !== expected) {
          mismatches.push({ run, batchBytes, path, expected });
        }
      }
    }
    // [E4-segment] Phép đo phụ "burst" (chỉ mode delta): đóng băng replica giữ
    // stream (A) bằng SIGSTOP, ghi HAI lần qua replica B cùng cấu hình, mở băng
    // cho A đuổi kịp một lô hai dòng — kịch bản replica tụt lại mà V22 nói tới.
    // Lô tự nhiên luôn một dòng (một lần sửa segment ở trần = 4 MiB < ngân sách
    // 8 MiB) nên nhánh `too-large` chỉ lộ ra ở đây. Chi tiết + lý do loại các
    // phương án khác: docs/ban-giao/de-xuat-e4-segment-2026-12-01.md.
    let burst: Record<string, unknown> | null = null;
    if (WRITE === "segment" && mode === "delta") {
      if (process.platform !== "linux") {
        burst = { skipped: `nền tảng ${process.platform} không có SIGSTOP` };
      } else {
        const s2b = await startFlagService({
          env: {
            CHANGEFEED_MODE: mode,
            CHANGEFEED_NOTIFY_ENABLED: String(notify),
          },
        });
        try {
          const pidA = s2.pid();
          if (pidA === undefined) {
            throw new Error("replica A không có pid để đóng băng");
          }
          const splitBefore = await sseSplitOf(s2.baseUrl);
          const fbBefore = await fallbackCountersOf(s2.baseUrl);
          const v0 = await envVersionOf(fixture.project.environmentId);
          const logMark = s2.output().length;
          const arrived = nextF0Event(SEGMENT_EVENT_TIMEOUT_MS);
          const frozenAt = performance.now();
          process.kill(pidA, "SIGSTOP");
          let t0 = 0;
          try {
            // Hai PUT phải kết thúc ở nội dung KHÁC điểm bắt đầu: lô triệt
            // tiêu (a→b→a) không sinh sự kiện nào ở provider (đã đo tại chỗ
            // 01/12/2026), burst sẽ chờ hết giờ dù đường đi đúng.
            const initial = fixture.segmentVariant ?? "a";
            const first = initial === "a" ? "b" : "a";
            const second = initial === "c" ? "b" : "c";
            await putSegment(s2b.baseUrl, fixture, first);
            await putSegment(s2b.baseUrl, fixture, second);
            t0 = performance.now();
          } finally {
            process.kill(pidA, "SIGCONT");
          }
          const freezeMs = performance.now() - frozenAt;
          const t2 = await arrived;
          await new Promise((r) => setTimeout(r, SETTLE_MS));
          const splitAfter = await sseSplitOf(s2.baseUrl);
          const fbAfter = await fallbackCountersOf(s2.baseUrl);
          const v2 = await envVersionOf(fixture.project.environmentId);
          const batchBytes = await batchBytesOf(
            fixture.project.environmentId,
            v0,
            v2,
          );
          const snapshotDelta = splitAfter.snapshot - splitBefore.snapshot;
          const flagChangedDelta =
            splitAfter.flagChanged - splitBefore.flagChanged;
          const path = observedPath(snapshotDelta, flagChangedDelta);
          const expected = expectedPath(
            mode,
            batchBytes,
            CHANGE_FEED.maxDeltaBytes,
          );
          // Bằng chứng breaker không mở: một lần ghi flag nhỏ ngay sau phải đi
          // delta (snapshot không tăng, flag_changed tăng). Quá 40 s đóng băng
          // thì provider có thể đã reconnect (hạn nhịp tim 50 s) — snapshot lúc
          // đó không còn là bằng chứng của `too-large`, ghi cờ để loại khi đọc.
          let breakerClosed = false;
          if (t2 !== undefined) {
            const splitB = await sseSplitOf(s2.baseUrl);
            const arrived2 = nextF0Event(SEGMENT_EVENT_TIMEOUT_MS);
            const cfg = await admin.flagEnvConfig.findUniqueOrThrow({
              where: { id: fixture.configId },
              select: { isEnabled: true },
            });
            await internalCall(
              request(s2.baseUrl).patch(
                `/internal/flag-envs/${fixture.configId}`,
              ),
              fixture.project.ownerId,
            )
              .send({ isEnabled: !cfg.isEnabled })
              .expect(200);
            const t2b = await arrived2;
            await new Promise((r) => setTimeout(r, SETTLE_MS));
            const splitA = await sseSplitOf(s2.baseUrl);
            breakerClosed =
              t2b !== undefined &&
              splitA.snapshot - splitB.snapshot === 0 &&
              splitA.flagChanged - splitB.flagChanged > 0;
            await internalCall(
              request(s2.baseUrl).patch(
                `/internal/flag-envs/${fixture.configId}`,
              ),
              fixture.project.ownerId,
            )
              .send({ isEnabled: cfg.isEnabled })
              .expect(200);
            await nextF0Event(SEGMENT_EVENT_TIMEOUT_MS);
          }
          burst = {
            batchBytes,
            path,
            expected,
            pathMatches: path === expected,
            // Chuỗi `too-large` chỉ xuất hiện trong dòng warn "Change feed rơi
            // về snapshot" (pino JSON hay pretty đều chứa nó nguyên văn)
            logTooLarge: s2.output().slice(logMark).includes("too-large"),
            fallbackDelta: fbAfter.fallback - fbBefore.fallback,
            hashMismatchDelta: fbAfter.hashMismatch - fbBefore.hashMismatch,
            snapshotDelta,
            flagChangedDelta,
            catchUpMs: t2 === undefined ? null : round(t2 - t0, 1),
            timedOut: t2 === undefined,
            freezeMs: round(freezeMs, 1),
            freezeTooLong: freezeMs > 40_000,
            breakerClosed,
          };
        } finally {
          await s2b.stop();
        }
      }
    }
    if (WRITE === "segment") await pruneChangeLog(fixture);
    const ms = (xs: number[]) => {
      const s = summarize(xs);
      return {
        p50: round(s.p50, 1),
        p90: round(s.p90, 1),
        p99: round(s.p99, 1),
        max: round(s.max, 1),
      };
    };
    const med = (xs: number[]) => round(summarize(xs).p50, 1);
    const result = {
      flags: fixture.size,
      mode,
      notify,
      runs: RUNS,
      timeouts,
      latencyMs: ms(total),
      afterCommitMs: ms(afterCommit),
      idleQueriesPerSecond: round(idlePerMs * 1000, 3),
      queriesPerChange: {
        median: med(queries),
        iqr: round(summarize(queries).iqr, 1),
      },
      serverBytesPerChange: { median: med(serverBytes) },
      sdkBytesPerChange: { median: med(clientBytes) },
      ...(WRITE === "segment"
        ? {
            write: WRITE,
            envs: fixture.envCount,
            segmentBytes: fixture.size,
            pathCounts: {
              delta: paths.filter((p) => p === "delta").length,
              snapshot: paths.filter((p) => p === "snapshot").length,
              none: paths.filter((p) => p === "none").length,
            },
            pathMismatches: mismatches.length,
            pathMismatchDetails: mismatches.slice(0, 5),
            batchBytes:
              batchBytesList.length === 0
                ? null
                : {
                    min: Math.min(...batchBytesList),
                    max: Math.max(...batchBytesList),
                  },
            fallbackDeltaTotal,
            hashMismatchDeltaTotal,
            burst,
          }
        : {}),
    };
    console.log(
      WRITE === "segment"
        ? `seg ${String(fixture.size)} B × ${String(fixture.envCount)} env ${mode.padEnd(8)} notify=${String(notify).padEnd(5)} — p50 ${String(result.latencyMs.p50)} ms p99 ${String(result.latencyMs.p99)} ms | ${String(result.queriesPerChange.median)} truy vấn | ${String(result.serverBytesPerChange.median)} B | hết giờ ${String(timeouts)} | lệch đường ${String(mismatches.length)}`
        : `${String(fixture.size).padStart(3)} flag ${mode.padEnd(8)} notify=${String(notify).padEnd(5)} — p50 ${String(result.latencyMs.p50)} ms p99 ${String(result.latencyMs.p99)} ms | ${String(result.queriesPerChange.median)} truy vấn | ${String(result.serverBytesPerChange.median)} B | hết giờ ${String(timeouts)}`,
    );
    return result;
  } finally {
    await OpenFeature.clearProviders();
    await s2.stop();
  }
}

const method = {
  start:
    WRITE === "segment"
      ? "gửi PUT /internal/segments/:id (S2), luân phiên hai biến thể cùng cỡ byte"
      : "gửi PATCH /internal/flag-envs/:id (S2)",
  end: "provider phát CONFIGURATION_CHANGED chứa f0",
  runsPerCell: RUNS,
  eventTimeoutMs,
  jitter: "U(0, 1 s) giữa hai lần",
  idleBaselineSeconds: BASELINE_SECONDS,
  queries:
    "delta udp_flag_db_queries_total trong [t0, t2+300ms] trừ tốc độ nền × độ dài cửa sổ (sự kiện Prisma: COMMIT có, BEGIN không; kênh LISTEN không đếm)",
  serverBytes: "delta udp_flag_sse_bytes_total{event=snapshot|flag_changed}",
  sdkBytes: "byte body provider nhận qua fetch (SSE + /sdk/config)",
  ...(WRITE === "segment"
    ? {
        segmentBytes:
          "octet_length(conditions::text) đúng bằng cỡ ô (kiểm bằng SQL lúc dựng fixture)",
        path: "đường đi đọc từ delta hai bộ đếm SSE (snapshot tăng = snapshot; chỉ flag_changed tăng = delta); kỳ vọng theo luật ngân sách CHANGE_FEED.maxDeltaBytes trên byte lô đo bằng SQL (SUM octet_length(payload::text) của (vBefore, vAfter])",
        burst:
          "ô delta: SIGSTOP replica giữ stream, hai PUT qua replica thứ hai cùng cấu hình, SIGCONT; kỳ vọng too-large khi lô vượt ngân sách, changefeed_fallback_total đứng yên (V22), lần ghi flag nhỏ sau đó vẫn đi delta; freezeTooLong (>40 s) thì bằng chứng burst không dùng được",
      }
    : {}),
};
// Ghi từng phần sau mỗi ô: lượt đo bị giết giữa chừng (trần thời gian của CI)
// vẫn còn raw các ô đã xong với `complete: false` — run 46874274143 mất trắng
// 34/36 ô vì kết quả chỉ được ghi sau khi hết vòng lặp.
const writer = createResultWriter(
  WRITE === "segment" ? "E4-segment" : "E4",
  measureGeometry(),
  values.note,
);
const made: Fixture[] = [];
const cells: Awaited<ReturnType<typeof cell>>[] = [];
writer.writePartial({ method, cells });
try {
  if (WRITE === "segment") await segmentFixtures(made);
  else await fixtures(made);
  for (const fixture of made) {
    for (const mode of ["snapshot", "delta"] as const) {
      for (const notify of [true, false]) {
        cells.push(await cell(fixture, mode, notify));
        writer.writePartial({ method, cells });
      }
    }
  }
} finally {
  for (const f of made) await f.project.dispose();
  await admin.$disconnect();
}
const file = writer.writeFinal({ method, cells });
console.log(`Đã ghi ${file}`);
