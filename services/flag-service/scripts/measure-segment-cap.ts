// Phép đo `segment-cap-perf` (sổ nợ) — đường ghi segment khi project ở TRẦN
// 4 MiB với 10 environment: transaction của một `PUT /internal/segments/:id`
// phải < 10 s VÀ transaction của một `POST /internal/flags` phải < 2 s
// (trung vị 10 mẫu), trên hình học triển khai (service cùng vùng database).
//
//   pnpm --filter @udp/flag-service measure:segment-cap [--note=...]
//
// Script này là bản DỰNG LẠI (Thuận duyệt 03/12/2026): script gốc của lần đo
// 23/09/2026 đã mất (bằng chứng tìm kiếm 02/12/2026 ghi trong đề xuất
// `de-xuat-segment-cap-perf-dung-lai-2026-12-02.md`). Cơ chế lấy nguyên văn
// từ trường **Lệnh** của mục nợ, không đổi ngưỡng:
//   - fixture: project 10 environment, một segment có
//     `octet_length(conditions::text)` đúng `SEGMENT.maxProjectBytes`
//     (4 194 304 B), dựng bằng `buildSegmentUserIds` của `@udp/experiments`
//     (công thức đã khớp phép dựng gốc 5 432 id × 768 B + 2 id × 384 B) và
//     khẳng định lại bằng SQL trước khi đo và sau khi lưu;
//   - app Service 2 TRONG TIẾN TRÌNH (`createApp()` + supertest) để
//     `monitorEventLoopDelay({resolution: 5})` đo đúng event loop của S2;
//   - 5 lần PUT luân phiên biến thể đổi đúng một ký tự (đi qua cả nhánh
//     kiểm rollout), 5 lần `snapshotOf`, 5 lần POST flag — hai lượt độc lập
//     (mỗi lượt một fixture riêng) cho 10 mẫu mỗi số như bảng SAU tháng 9;
//   - thời gian transaction bằng `max(now() - xact_start)` trên
//     `pg_stat_activity`, lấy mẫu mỗi 40 ms từ MỘT kết nối `pg` riêng
//     (xoá `sslmode`, `ssl: {rejectUnauthorized: false}`); tick bị bỏ khi
//     một mẫu đang chạy nên nhịp hiệu dụng là max(40 ms, RTT) — sửa
//     03/12/2026 sau lượt đo đầu (run 47094181309) chết ở trần 15 phút vì
//     bản đầu xếp hàng truy vấn chồng nhau khi RTT 56,6 ms > 40 ms, hàng
//     đợi phình vô hạn trên một kết nối; nhịp hiệu dụng + RTT mẫu ghi vào
//     raw để người đọc thấy mật độ lấy mẫu thật;
//   - khẳng định cơ học chạy kèm phép đo và ghi vào raw: byte SQL đúng trần,
//     5 PUT đều 200, mỗi PUT đúng 10 dòng outbox `segment.updated`, bộ lấy
//     mẫu thấy transaction trong cửa sổ mỗi PUT, histogram có mẫu,
//     transaction không vượt cả lần gọi. Khẳng định hỏng thì script ném và
//     bước CI đỏ — số của một lượt dựng sai không được thành số chính thức.
// Số trên máy dev là DEV-GEOMETRY; số chính thức là lượt dispatch trên
// database scratch cùng vùng của job `measure` (sổ nợ).

import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import { parseArgs } from "node:util";
import { env, SEGMENT } from "@udp/config";
import { createPrismaClient } from "@udp/db";
import {
  buildSegmentUserIds,
  jsonbTextBytes,
  measureGeometry,
  round,
  summarize,
  writeResult,
} from "@udp/experiments";
import { snapshotOf } from "@udp/flag-snapshot";
import {
  createScratchProject,
  disposeProject,
  internalCall,
  type ScratchProject,
} from "@udp/test-support/fixture";
import { Client } from "pg";
import request from "supertest";
import { createApp } from "../src/app.js";

const { values } = parseArgs({
  options: {
    note: { type: "string" },
  },
});

const ENVIRONMENTS = 10;
const ROUNDS = 2;
const PUTS_PER_ROUND = 5;
const SNAPSHOTS_PER_ROUND = 5;
const FLAGS_PER_ROUND = 5;
const SAMPLE_INTERVAL_MS = 40;
const PUT_TX_THRESHOLD_MS = 10_000;
const FLAG_TX_THRESHOLD_MS = 2_000;
/** Dung sai đối chiếu chéo transaction ≤ cả lần gọi (jitter của chính câu lấy mẫu) */
const TX_VS_CALL_TOLERANCE_MS = 100;

const admin = createPrismaClient({
  connectionString: env.DATABASE_URL,
  max: 2,
  cacheKey: "__udp_prisma_measure_segment_cap",
  tlsMode: env.UDP_DB_TLS_MODE,
});

interface PutSample {
  txMs: number;
  callMs: number;
  eventLoopMaxMs: number;
  eventLoopMeanMs: number;
  outboxRows: number;
  samplerSamples: number;
  /** Nhịp lấy mẫu hiệu dụng của cửa sổ (callMs / số mẫu hoàn thành) */
  samplerCadenceMs: number;
  /** Trung vị thời gian một truy vấn mẫu (RTT của kết nối lấy mẫu) */
  samplerRttMedianMs: number;
  status: number;
}

interface FlagSample {
  txMs: number;
  callMs: number;
  samplerSamples: number;
  samplerCadenceMs: number;
  samplerRttMedianMs: number;
  status: number;
}

interface RoundDetail {
  puts: PutSample[];
  snapshotsMs: number[];
  flags: FlagSample[];
}

interface Assertions {
  sqlBytesBeforeMeasure: number;
  sqlBytesAfterSave: number;
  allPuts200: boolean;
  outboxRowsPerPutAll10: boolean;
  samplerSawTxEveryPut: boolean;
  histogramHasSamples: boolean;
  txWithinCall: boolean;
}

/**
 * Bộ lấy mẫu transaction của công thức gốc: một kết nối `pg` riêng, mỗi
 * 40 ms đọc tuổi transaction già nhất đang mở trên chính database này.
 * Database scratch chỉ phục vụ lượt đo nên transaction già nhất trong cửa
 * sổ một lần gọi là transaction của lần gọi đó; thời gian cả lần gọi ghi
 * kèm làm chặn trên đối chiếu (hàng (a') của bảng gốc).
 *
 * Không bao giờ có quá một truy vấn mẫu đang chạy: tick đến khi một mẫu
 * chưa xong thì bỏ tick đó (nhịp hiệu dụng = max(40 ms, RTT)). Một `pg`
 * Client xếp hàng FIFO mọi truy vấn chồng nhau, nên bản đầu — tick không
 * chờ mẫu trước — phình hàng đợi vô hạn khi RTT > 40 ms và mẫu cuối sau
 * mỗi lần gọi phải xả hết hàng đợi trong lúc interval vẫn thêm truy vấn:
 * lượt đo đầu (run 47094181309, RTT 56,6 ms) chết ở trần 15 phút. Mật độ
 * lấy mẫu thật (nhịp hiệu dụng + RTT mẫu) ghi vào raw thay vì giả định
 * đúng 40 ms.
 */
class TxSampler {
  private client: Client | null = null;
  private timer: NodeJS.Timeout | null = null;
  private agesMs: number[] = [];
  private inFlight: Promise<void> | null = null;
  private completedSamples = 0;
  private sampleDurationsMs: number[] = [];

  async connect(): Promise<void> {
    const url = new URL(env.DATABASE_URL_S2);
    url.searchParams.delete("sslmode");
    this.client = new Client({
      connectionString: url.toString(),
      // Công thức gốc: ssl rejectUnauthorized false. Hình học local tắt TLS
      // hẳn (`UDP_DB_TLS_MODE=disable`) thì không mở ssl — Postgres local
      // không có chứng chỉ của Supabase để mà bỏ qua kiểm.
      ...(env.UDP_DB_TLS_MODE === "disable"
        ? {}
        : { ssl: { rejectUnauthorized: false } }),
    });
    await this.client.connect();
  }

  /**
   * Một mẫu. Đang có mẫu chạy thì trả chính promise đó thay vì xếp thêm
   * truy vấn vào hàng đợi của Client — đây là chốt chống phình hàng đợi.
   */
  private sampleOnce(): Promise<void> {
    if (this.inFlight !== null) return this.inFlight;
    const run = (async (): Promise<void> => {
      if (this.client === null) return;
      const t0 = performance.now();
      const res = await this.client.query<{ age: string | null }>(
        `SELECT max(extract(epoch from (now() - xact_start))) AS age
           FROM pg_stat_activity
          WHERE xact_start IS NOT NULL
            AND pid <> pg_backend_pid()
            AND datname = current_database()`,
      );
      this.completedSamples += 1;
      this.sampleDurationsMs.push(performance.now() - t0);
      const age = res.rows[0]?.age;
      if (age !== null && age !== undefined) {
        this.agesMs.push(Number(age) * 1000);
      }
    })();
    this.inFlight = run;
    void run.finally(() => {
      if (this.inFlight === run) this.inFlight = null;
    });
    return run;
  }

  /** Chạy `fn` trong cửa sổ lấy mẫu; trả thời gian cả lần gọi + tuổi transaction lớn nhất thấy được */
  async measure<T>(fn: () => Promise<T>): Promise<{
    value: T;
    callMs: number;
    txMs: number;
    samples: number;
    cadenceMs: number;
    sampleRttMedianMs: number;
  }> {
    // Mẫu sót từ cửa sổ trước (fn ném lỗi) phải xong trước khi xoá bộ đếm,
    // không thì nó ghi tuổi vào cửa sổ này.
    if (this.inFlight !== null) {
      await this.inFlight.catch(() => undefined);
    }
    this.agesMs = [];
    this.completedSamples = 0;
    this.sampleDurationsMs = [];
    const tick = (): void => {
      void this.sampleOnce().catch(() => {
        // Một mẫu hụt (kết nối bận) không được giết phép đo; số mẫu ghi vào
        // raw để người đọc thấy mật độ lấy mẫu thật.
      });
    };
    tick();
    const timer = setInterval(tick, SAMPLE_INTERVAL_MS);
    this.timer = timer;
    const t0 = performance.now();
    try {
      const value = await fn();
      const callMs = performance.now() - t0;
      clearInterval(timer);
      // Mẫu đang chạy dở bắt đầu trong cửa sổ: chờ nó xong rồi lấy một mẫu
      // cuối khép cửa sổ sát nhất có thể. Hàng đợi tối đa một truy vấn nên
      // đoạn chờ này bị chặn bởi ~2 RTT, không tăng dần theo số mẫu.
      if (this.inFlight !== null) {
        await this.inFlight.catch(() => undefined);
      }
      await this.sampleOnce().catch(() => undefined);
      const txMs = this.agesMs.length > 0 ? Math.max(...this.agesMs) : 0;
      const cadenceMs =
        this.completedSamples > 0 ? callMs / this.completedSamples : 0;
      const sampleRttMedianMs =
        this.sampleDurationsMs.length > 0
          ? summarize(this.sampleDurationsMs).p50
          : 0;
      return {
        value,
        callMs,
        txMs,
        samples: this.agesMs.length,
        cadenceMs,
        sampleRttMedianMs,
      };
    } finally {
      clearInterval(timer);
      this.timer = null;
    }
  }

  async end(): Promise<void> {
    await this.client?.end();
    this.client = null;
  }
}

const app = createApp();
const sampler = new TxSampler();
const histogram = monitorEventLoopDelay({ resolution: 5 });

async function octetLengthOf(segmentId: string): Promise<number> {
  const rows = await admin.$queryRaw<{ bytes: number }[]>`
    SELECT OCTET_LENGTH(conditions::text) AS bytes
      FROM segments WHERE id = ${segmentId}::uuid`;
  return Number(rows[0]?.bytes ?? -1);
}

async function maxOutboxId(envIds: string[]): Promise<bigint> {
  const rows = await admin.$queryRaw<{ id: bigint | null }[]>`
    SELECT max(id) AS id FROM config_change_log
     WHERE environment_id = ANY(${envIds}::uuid[])`;
  return rows[0]?.id ?? 0n;
}

async function outboxRowsSince(
  envIds: string[],
  sinceId: bigint,
): Promise<{ rows: number; maxId: bigint }> {
  const rows = await admin.$queryRaw<{ n: bigint; id: bigint | null }[]>`
    SELECT count(*) AS n, max(id) AS id FROM config_change_log
     WHERE environment_id = ANY(${envIds}::uuid[])
       AND change_type = 'segment.updated'
       AND id > ${sinceId}`;
  return { rows: Number(rows[0]?.n ?? 0), maxId: rows[0]?.id ?? sinceId };
}

interface Fixture {
  project: ScratchProject;
  envIds: string[];
  segmentId: string;
  segmentName: string;
  segmentUpdatedAt: string;
  variant: string;
  sqlBytesBefore: number;
  sqlBytesAfterSave: number;
}

/** Một fixture trọn vòng đời cho một lượt: project 10 env + segment ở đúng trần */
async function buildFixture(roundIndex: number): Promise<Fixture> {
  const project = await createScratchProject(admin, "segcap");
  const envIds = [project.environmentId];
  const firstEnv = await admin.environment.findUniqueOrThrow({
    where: { id: project.environmentId },
    select: { k8sNamespace: true },
  });
  for (let i = 1; i < ENVIRONMENTS; i += 1) {
    const extra = await admin.environment.create({
      data: {
        projectId: project.projectId,
        name: `e${String(i)}`,
        rank: i,
        k8sNamespace: `${firstEnv.k8sNamespace}-${String(i)}`,
      },
      select: { id: true },
    });
    envIds.push(extra.id);
  }

  const conditions = {
    all: [] as never[],
    userIds: buildSegmentUserIds(SEGMENT.maxProjectBytes, "a"),
  };
  if (jsonbTextBytes(conditions.userIds) !== SEGMENT.maxProjectBytes) {
    throw new Error("buildSegmentUserIds lệch công thức byte của trần");
  }
  const measured = await admin.$queryRaw<{ bytes: number }[]>`
    SELECT OCTET_LENGTH(${JSON.stringify(conditions)}::jsonb::text) AS bytes`;
  const sqlBytesBefore = Number(measured[0]?.bytes ?? -1);

  const segmentName = `segcap-r${String(roundIndex)}`;
  const created = await internalCall(
    request(app).post("/internal/segments"),
    project.ownerId,
  )
    .send({ projectId: project.projectId, name: segmentName, conditions })
    .expect(201);
  const stamp = created.body.segment as { id: string; updatedAt: string };
  const sqlBytesAfterSave = await octetLengthOf(stamp.id);
  console.log(
    `lượt ${String(roundIndex)}: fixture ${String(envIds.length)} env, segment SQL ${String(sqlBytesBefore)} B trước đo / ${String(sqlBytesAfterSave)} B sau lưu (trần ${String(SEGMENT.maxProjectBytes)})`,
  );
  return {
    project,
    envIds,
    segmentId: stamp.id,
    segmentName,
    segmentUpdatedAt: stamp.updatedAt,
    variant: "a",
    sqlBytesBefore,
    sqlBytesAfterSave,
  };
}

async function runRound(roundIndex: number): Promise<{
  detail: RoundDetail;
  fixture: Fixture;
}> {
  const fixture = await buildFixture(roundIndex);
  const detail: RoundDetail = { puts: [], snapshotsMs: [], flags: [] };
  let outboxCursor = await maxOutboxId(fixture.envIds);

  for (let i = 0; i < PUTS_PER_ROUND; i += 1) {
    const nextVariant = fixture.variant === "a" ? "b" : "a";
    histogram.reset();
    const measured = await sampler.measure(async () => {
      const res = await internalCall(
        request(app).put(
          `/internal/segments/${fixture.segmentId}?projectId=${fixture.project.projectId}`,
        ),
        fixture.project.ownerId,
      ).send({
        name: fixture.segmentName,
        description: null,
        conditions: {
          all: [],
          userIds: buildSegmentUserIds(SEGMENT.maxProjectBytes, nextVariant),
        },
        lastKnownUpdatedAt: fixture.segmentUpdatedAt,
      });
      return res;
    });
    const res = measured.value;
    if (res.status === 200) {
      fixture.segmentUpdatedAt = (
        res.body.segment as { updatedAt: string }
      ).updatedAt;
      fixture.variant = nextVariant;
    }
    const outbox = await outboxRowsSince(fixture.envIds, outboxCursor);
    outboxCursor = outbox.maxId;
    detail.puts.push({
      txMs: round(measured.txMs, 1),
      callMs: round(measured.callMs, 1),
      eventLoopMaxMs: round(histogram.max / 1e6, 1),
      eventLoopMeanMs: round(histogram.mean / 1e6, 1),
      outboxRows: outbox.rows,
      samplerSamples: measured.samples,
      samplerCadenceMs: round(measured.cadenceMs, 1),
      samplerRttMedianMs: round(measured.sampleRttMedianMs, 1),
      status: res.status,
    });
    console.log(
      `lượt ${String(roundIndex)} PUT ${String(i + 1)}: tx ${String(round(measured.txMs, 1))} ms, cả gọi ${String(round(measured.callMs, 1))} ms, outbox ${String(outbox.rows)} dòng, HTTP ${String(res.status)}`,
    );
  }

  for (let i = 0; i < SNAPSHOTS_PER_ROUND; i += 1) {
    const t0 = performance.now();
    await snapshotOf(admin, fixture.project.environmentId);
    detail.snapshotsMs.push(round(performance.now() - t0, 1));
  }
  console.log(
    `lượt ${String(roundIndex)} snapshotOf: ${detail.snapshotsMs.map(String).join(", ")} ms`,
  );

  for (let i = 0; i < FLAGS_PER_ROUND; i += 1) {
    const measured = await sampler.measure(async () =>
      internalCall(
        request(app).post("/internal/flags"),
        fixture.project.ownerId,
      ).send({
        projectId: fixture.project.projectId,
        key: `segcap-r${String(roundIndex)}-f${String(i)}`,
        flagType: "BOOLEAN",
      }),
    );
    detail.flags.push({
      txMs: round(measured.txMs, 1),
      callMs: round(measured.callMs, 1),
      samplerSamples: measured.samples,
      samplerCadenceMs: round(measured.cadenceMs, 1),
      samplerRttMedianMs: round(measured.sampleRttMedianMs, 1),
      status: measured.value.status,
    });
    console.log(
      `lượt ${String(roundIndex)} POST flag ${String(i + 1)}: tx ${String(round(measured.txMs, 1))} ms, cả gọi ${String(round(measured.callMs, 1))} ms, HTTP ${String(measured.value.status)}`,
    );
  }
  return { detail, fixture };
}

const row = (samples: number[]) => {
  const s = summarize(samples);
  return {
    medianMs: round(s.p50, 1),
    minMs: round(s.min, 1),
    maxMs: round(s.max, 1),
    samplesMs: samples.map((v) => round(v, 1)),
  };
};

async function main(): Promise<void> {
  await sampler.connect();
  histogram.enable();
  const rounds: RoundDetail[] = [];
  const fixtures: Fixture[] = [];
  try {
    for (let r = 1; r <= ROUNDS; r += 1) {
      const { detail, fixture } = await runRound(r);
      rounds.push(detail);
      fixtures.push(fixture);
      await disposeProject(admin, fixture.project.projectId);
    }
  } finally {
    histogram.disable();
    await sampler.end();
  }

  const puts = rounds.flatMap((r) => r.puts);
  const flags = rounds.flatMap((r) => r.flags);
  const assertions: Assertions = {
    sqlBytesBeforeMeasure: fixtures[0]?.sqlBytesBefore ?? -1,
    sqlBytesAfterSave: fixtures[0]?.sqlBytesAfterSave ?? -1,
    allPuts200: puts.every((p) => p.status === 200),
    outboxRowsPerPutAll10: puts.every((p) => p.outboxRows === ENVIRONMENTS),
    samplerSawTxEveryPut: puts.every((p) => p.txMs > 0 && p.samplerSamples > 0),
    histogramHasSamples: puts.every((p) => p.eventLoopMaxMs > 0),
    txWithinCall: [...puts, ...flags].every(
      (s) => s.txMs <= s.callMs + TX_VS_CALL_TOLERANCE_MS,
    ),
  };
  const assertionsPass =
    assertions.sqlBytesBeforeMeasure === SEGMENT.maxProjectBytes &&
    assertions.sqlBytesAfterSave === SEGMENT.maxProjectBytes &&
    fixtures.every(
      (f) =>
        f.sqlBytesBefore === SEGMENT.maxProjectBytes &&
        f.sqlBytesAfterSave === SEGMENT.maxProjectBytes,
    ) &&
    assertions.allPuts200 &&
    assertions.outboxRowsPerPutAll10 &&
    assertions.samplerSawTxEveryPut &&
    assertions.histogramHasSamples &&
    assertions.txWithinCall;

  const table = {
    a: row(puts.map((p) => p.txMs)),
    aPrime: row(puts.map((p) => p.callMs)),
    b: row(puts.map((p) => p.eventLoopMaxMs)),
    bPrime: row(puts.map((p) => p.eventLoopMeanMs)),
    c: row(rounds.flatMap((r) => r.snapshotsMs)),
    d: row(flags.map((f) => f.txMs)),
    dPrime: row(flags.map((f) => f.callMs)),
  };
  const verdict = {
    putTx: {
      medianMs: table.a.medianMs,
      thresholdMs: PUT_TX_THRESHOLD_MS,
      pass: table.a.medianMs < PUT_TX_THRESHOLD_MS,
    },
    flagTx: {
      medianMs: table.d.medianMs,
      thresholdMs: FLAG_TX_THRESHOLD_MS,
      pass: table.d.medianMs < FLAG_TX_THRESHOLD_MS,
    },
  };
  const data = {
    segmentBytes: SEGMENT.maxProjectBytes,
    environments: ENVIRONMENTS,
    rounds: ROUNDS,
    perRound: {
      puts: PUTS_PER_ROUND,
      snapshots: SNAPSHOTS_PER_ROUND,
      flags: FLAGS_PER_ROUND,
    },
    thresholds: {
      putTxMs: PUT_TX_THRESHOLD_MS,
      flagTxMs: FLAG_TX_THRESHOLD_MS,
    },
    assertions,
    assertionsPass,
    table,
    verdict: { ...verdict, pass: verdict.putTx.pass && verdict.flagTx.pass },
    roundsDetail: rounds,
    method: {
      rebuilt: true,
      originalScript:
        "mất (bằng chứng tìm kiếm 02/12/2026); dựng lại theo công thức trường Lệnh của sổ nợ",
      txSampling:
        "max(now() - xact_start) trên pg_stat_activity, kết nối pg riêng, đích 40 ms, bỏ tick khi một mẫu đang chạy (nhịp hiệu dụng max(40 ms, RTT) ghi ở samplerCadenceMs từng phép đo; sửa 03/12/2026 sau run 47094181309)",
      eventLoop:
        "monitorEventLoopDelay({resolution: 5}) trong tiến trình app S2, reset mỗi PUT",
      putVariant:
        "luân phiên biến thể đổi đúng một ký tự của probe id, cùng số byte",
    },
  };
  const file = writeResult(
    "segment-cap-perf",
    measureGeometry(),
    data,
    values.note,
  );
  console.log(`đã ghi ${file}`);
  console.log(
    `(a) PUT tx trung vị ${String(table.a.medianMs)} ms (ngưỡng ${String(PUT_TX_THRESHOLD_MS)}), (d) flag tx trung vị ${String(table.d.medianMs)} ms (ngưỡng ${String(FLAG_TX_THRESHOLD_MS)}), khẳng định cơ học: ${assertionsPass ? "ĐẠT" : "HỎNG"}`,
  );
  if (!assertionsPass) {
    throw new Error(
      `khẳng định cơ học hỏng: ${JSON.stringify(assertions)} — số của lượt này không được dùng làm verdict.`,
    );
  }
}

try {
  await main();
} finally {
  await admin.$disconnect();
}
