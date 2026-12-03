import { randomBytes } from "node:crypto";
import { env, INTERNAL_SECRET_HEADER } from "@udp/config";
import { internalClusterTokenResponseWire } from "@udp/shared-types/wire";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { jwtPayload } from "../real/target.js";
import { setupRealDb, writeRaw, type RealDbHarness } from "./harness.js";

/**
 * [I24-cluster] Token vắng mặt: sau luồng PROVISION thật + cấp token cả ba identity, không token
 * nào (bound token ba identity + token quản trị) xuất hiện trong `audit_logs`,
 * `cloud_credentials`, `provisioning_jobs`, bất kỳ cột text/json nào của schema `public`, hay
 * log của Service 1 (spec I24(a): grep toàn bộ dump sau luồng §8.3 — ở đây quét qua
 * `information_schema`, tương đương về nội dung, không phụ thuộc `pg_dump`).
 *
 * Ba tiền điều kiện chống xanh giả, hỏng một là test ĐỎ chứ không xanh:
 * 1. `tapServiceLog().settle()` thấy dấu mốc (tap còn sống, log đã xả hết đệm);
 * 2. `audit_logs` có hàng thật của project lượt này (phép quét có gì để quét);
 * 3. một canary giả trồng vào bảng tạm bị chính phép quét tìm thấy (phép quét hoạt động).
 *
 * Khẳng định chỉ trên số đếm: token không bao giờ vào `expect(...)` hay thông điệp lỗi.
 */

interface Needle {
  label: string;
  value: string;
}

interface PlaceCounts {
  audit_logs: number;
  cloud_credentials: number;
  provisioning_jobs: number;
  publicSchema: number;
}

let h: RealDbHarness;
let projectId: string;
let needles: Needle[] = [];
let expMinusIatSeconds = 0;
let expiresAtDeltaMs = 0;
let tokenCount = 0;

const quoteIdent = (name: string): string => `"${name.replaceAll('"', '""')}"`;

async function scanColumn(
  table: string,
  column: string,
  value: string,
): Promise<number> {
  const rows = await h.admin.$queryRawUnsafe<{ n: number }[]>(
    `SELECT count(*)::int AS n FROM ${quoteIdent(table)} WHERE strpos(${quoteIdent(column)}::text, $1) > 0`,
    value,
  );
  return rows[0]?.n ?? 0;
}

async function scanAll(needle: Needle): Promise<PlaceCounts> {
  const columns = await h.admin.$queryRaw<
    { table_name: string; column_name: string }[]
  >`
    SELECT c.table_name, c.column_name
    FROM information_schema.columns c
    JOIN information_schema.tables t
      ON t.table_schema = c.table_schema AND t.table_name = c.table_name
    WHERE c.table_schema = 'public'
      AND t.table_type = 'BASE TABLE'
      AND c.data_type IN ('text', 'character varying', 'character', 'json', 'jsonb')
    ORDER BY c.table_name, c.column_name`;
  const counts: PlaceCounts = {
    audit_logs: 0,
    cloud_credentials: 0,
    provisioning_jobs: 0,
    publicSchema: 0,
  };
  for (const col of columns) {
    const n = await scanColumn(col.table_name, col.column_name, needle.value);
    if (n === 0) continue;
    counts.publicSchema += n;
    if (col.table_name === "audit_logs") counts.audit_logs += n;
    if (col.table_name === "cloud_credentials") counts.cloud_credentials += n;
    if (col.table_name === "provisioning_jobs") counts.provisioning_jobs += n;
  }
  return counts;
}

beforeAll(async () => {
  h = await setupRealDb();
  projectId = await h.readyProject();
  await h.provision(projectId);

  // Cấp token cả ba identity trên đường thật: traffic qua route, workload/tooling qua kit
  // (route cố ý chỉ cấp traffic — §12.2 T12 — nhưng phép quét phải phủ cả ba identity đã cấp).
  const before = Date.now();
  const res = await request(h.app)
    .post(`/internal/clusters/${projectId}/token`)
    .set(INTERNAL_SECRET_HEADER, env.INTERNAL_SERVICE_SECRET)
    .send({ serviceAccount: "traffic" })
    .expect(200);
  const body = internalClusterTokenResponseWire.parse(res.body);
  const claims = jwtPayload(body.token);
  expMinusIatSeconds = Number(claims["exp"]) - Number(claims["iat"]);
  expiresAtDeltaMs = Date.parse(body.expiresAt) - Number(claims["exp"]) * 1000;
  expect(Date.parse(body.expiresAt) - before).toBeLessThanOrEqual(3_601_000);

  await h.kit.projectClusterToken(projectId, "workload");
  await h.kit.projectClusterToken(projectId, "tooling");

  // Tập token đã cấp: thu ở transport (mọi TokenRequest) + token quản trị, khử trùng theo giá trị.
  const byValue = new Map<string, string>();
  for (const captured of h.issued) {
    if (!byValue.has(captured.token))
      byValue.set(captured.token, captured.identity);
  }
  tokenCount = byValue.size;
  needles = [...byValue.entries()].flatMap(([token, identity]) => [
    { label: `${identity}:full`, value: token },
    { label: `${identity}:prefix24`, value: token.slice(0, 24) },
  ]);
});

afterAll(async () => {
  await h.cleanup();
});

describe("I24-cluster: token vắng mặt trong database và log Service 1", () => {
  it("tiền điều kiện: tap log sống, audit có hàng thật, canary bị phép quét tìm thấy", async () => {
    await h.logTap.settle();

    const auditRows = await h.admin.auditLog.count({
      where: { projectId },
    });
    expect(
      auditRows,
      "audit_logs phải có hàng của project lượt này",
    ).toBeGreaterThan(0);

    const canary = `eyJ${randomBytes(45).toString("base64url")}`;
    const found = await h.admin.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(
        `CREATE TEMP TABLE i24_canary (v text) ON COMMIT DROP`,
      );
      await tx.$executeRawUnsafe(
        `INSERT INTO i24_canary (v) VALUES ($1)`,
        `prefix ${canary} suffix`,
      );
      const hit = await tx.$queryRawUnsafe<{ n: number }[]>(
        `SELECT count(*)::int AS n FROM i24_canary WHERE strpos(v, $1) > 0`,
        canary,
      );
      const miss = await tx.$queryRawUnsafe<{ n: number }[]>(
        `SELECT count(*)::int AS n FROM i24_canary WHERE strpos(v, $1) > 0`,
        canary.slice(0, 24) + "ZZZZ",
      );
      return { hit: hit[0]?.n ?? 0, miss: miss[0]?.n ?? 0 };
    });
    expect(found.hit, "phép quét phải tìm thấy canary đã trồng").toBe(1);
    expect(found.miss, "phép quét không được khớp chuỗi không tồn tại").toBe(0);
    expect(
      tokenCount,
      "phải có token thật đã cấp để quét",
    ).toBeGreaterThanOrEqual(4);
  });

  it("0 khớp trong audit_logs, cloud_credentials, provisioning_jobs và toàn schema public", async () => {
    const totals: PlaceCounts = {
      audit_logs: 0,
      cloud_credentials: 0,
      provisioning_jobs: 0,
      publicSchema: 0,
    };
    for (const needle of needles) {
      const counts = await scanAll(needle);
      expect(counts.audit_logs, `${needle.label} trong audit_logs`).toBe(0);
      expect(
        counts.cloud_credentials,
        `${needle.label} trong cloud_credentials`,
      ).toBe(0);
      expect(
        counts.provisioning_jobs,
        `${needle.label} trong provisioning_jobs`,
      ).toBe(0);
      expect(counts.publicSchema, `${needle.label} trong schema public`).toBe(
        0,
      );
      totals.audit_logs += counts.audit_logs;
      totals.cloud_credentials += counts.cloud_credentials;
      totals.provisioning_jobs += counts.provisioning_jobs;
      totals.publicSchema += counts.publicSchema;
    }

    const columns = await h.admin.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n
      FROM information_schema.columns c
      JOIN information_schema.tables t
        ON t.table_schema = c.table_schema AND t.table_name = c.table_name
      WHERE c.table_schema = 'public'
        AND t.table_type = 'BASE TABLE'
        AND c.data_type IN ('text', 'character varying', 'character', 'json', 'jsonb')`;

    writeRaw({
      suite: "I24-cluster token absence (real-db)",
      runId: process.env["GITHUB_RUN_ID"] ?? "local",
      measuredAt: new Date().toISOString(),
      tokensIssued: tokenCount,
      needlesScanned: needles.length,
      columnsScanned: columns[0]?.n ?? 0,
      auditRowsForProject: await h.admin.auditLog.count({
        where: { projectId },
      }),
      canaryFound: true,
      expMinusIatSeconds,
      expiresAtDeltaMs,
      counts: totals,
    });
  });

  it("0 khớp trong log của Service 1", async () => {
    await h.logTap.settle();
    const text = h.logTap.text();
    expect(text.length, "log thu được phải không rỗng").toBeGreaterThan(0);
    for (const needle of needles) {
      expect(
        text.includes(needle.value),
        `${needle.label} trong log Service 1`,
      ).toBe(false);
    }
  });
});
