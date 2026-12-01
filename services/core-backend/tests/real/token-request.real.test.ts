import { IDENTITY_SERVICE_ACCOUNTS } from "@udp/adapter-core";
import type { ControlPlaneIdentity } from "@udp/adapter-core";
import {
  BOUND_TOKEN_SECONDS,
  DEFAULT_REFRESH_SKEW_MS,
  tokenRequestSource,
  type BoundToken,
} from "@udp/cluster-access";
import { describe, expect, inject, it } from "vitest";
import {
  boundTokens,
  jwtPayload,
  realTarget,
  serviceAccountAccess,
} from "./target.js";

/**
 * [Plan #68] `I24-cluster` (một phần) - `TokenRequest` THẬT.
 * Sổ nợ: `I24-cluster` (giữ 53 mục; mục này chỉ trả một phần).
 *
 * Đo được ở đây: hạn một giờ do API server cấp (không phải do UDP tự ghi), token gắn đúng ServiceAccount, và
 * `ClusterAccess` xin lại ĐÚNG ở mốc `expiresAt - refreshSkewMs` của hạn THẬT. Đo thêm: token đã cấp (và token
 * quản trị dùng để xin) không xuất hiện trong audit log của API server - policy `deploy/envtest/audit-policy.yaml`
 * ở mức Metadata, không thân request/response nào. VẪN nợ (cần Service 1 và database): không token nào trong
 * `audit_logs`, `cloud_credentials`, log của Service 1; `expiresAt` của route cấp token.
 *
 * So token bằng `===` rồi `toBe(false)`: `expect(a).not.toBe(b)` in cả hai token khi đỏ.
 */

const target = realTarget();
const run = inject("realRun");
const IDENTITIES = Object.keys(
  IDENTITY_SERVICE_ACCOUNTS,
) as ControlPlaneIdentity[];

describe("I24-cluster: TokenRequest thật (Plan #68)", () => {
  it("mỗi identity nhận token của ĐÚNG ServiceAccount, hạn 3600 giây do API server cấp, có jti", async () => {
    // API server mặc định 3600 khi request KHÔNG khai hạn (QA vòng C) - nên khẳng định cả thân request, không chỉ `exp`
    const asked: unknown[] = [];
    const source = tokenRequestSource({
      apiEndpoint: target.apiServer,
      authority: () => Promise.resolve(target.adminToken),
      transport: {
        request(url, init) {
          asked.push(JSON.parse(String(init.body)));
          return target.transport.request(url, init);
        },
      },
    });
    for (const identity of IDENTITIES) {
      const sa = IDENTITY_SERVICE_ACCOUNTS[identity];
      const issued = await source.requestBoundToken(sa);
      const claims = jwtPayload(issued.token);
      const [ns, name] = sa.split("/");
      expect(claims["sub"], identity).toBe(
        `system:serviceaccount:${String(ns)}:${String(name)}`,
      );
      expect(Number(claims["exp"]) - Number(claims["iat"]), identity).toBe(
        3600,
      );
      expect(typeof claims["jti"], identity).toBe("string");
      expect(issued.expiresAt.getTime(), identity).toBe(
        Number(claims["exp"]) * 1000,
      );
    }
    expect(asked).toHaveLength(IDENTITIES.length);
    for (const body of asked) {
      expect(
        (body as { spec?: { expirationSeconds?: number } }).spec
          ?.expirationSeconds,
      ).toBe(BOUND_TOKEN_SECONDS);
    }
  });

  it("ClusterAccess dùng lại token tới ĐÚNG mốc expiresAt - skew của hạn thật, rồi xin token mới mà API server nhận", async () => {
    const issued: BoundToken[] = [];
    const real = boundTokens(target);
    let clock = Date.now();
    const access = serviceAccountAccess(target, {
      now: () => clock,
      tokens: {
        async requestBoundToken(sa) {
          const t = await real.requestBoundToken(sa);
          issued.push(t);
          return t;
        },
      },
    });
    const client = await access.getClient("workload");
    const ref = {
      apiVersion: "v1",
      kind: "ConfigMap",
      namespace: run.namespaces[0] as string,
      name: "udp-real-absent",
    };

    expect(await client.read("get", ref)).toBeNull();
    // Chỉ assert trên con số, không đưa mảng token vào expect: khi assertion đỏ,
    // vitest in toàn bộ giá trị nhận được — mảng này mang JWT thật của SA.
    // (Sổ nợ: `I24-cluster`; Plan #68 tiêu chí 2: không token nào trong log CI.)
    expect(issued.length).toBe(1);
    const deadline =
      (issued[0] as BoundToken).expiresAt.getTime() - DEFAULT_REFRESH_SKEW_MS;

    clock = deadline - 1;
    expect(await client.read("get", ref)).toBeNull();
    expect(issued.length, "còn trước mốc ⇒ dùng lại").toBe(1);

    clock = deadline;
    // Đọc thành công bằng token MỚI = API server nhận token đó; một token bị từ chối thì `read` ném 401
    expect(await client.read("get", ref)).toBeNull();
    expect(issued.length, "tới mốc ⇒ xin token mới").toBe(2);
    expect(
      (issued[0] as BoundToken).token === (issued[1] as BoundToken).token,
    ).toBe(false);
  });

  it("token không lộ qua đối tượng ClusterAccess hay qua lỗi nó ném", async () => {
    const issued: string[] = [];
    const real = boundTokens(target);
    const access = serviceAccountAccess(target, {
      tokens: {
        async requestBoundToken(sa) {
          const t = await real.requestBoundToken(sa);
          issued.push(t.token);
          return t;
        },
      },
    });
    const client = await access.getClient("traffic");
    // `traffic` không được ghi Deployment (§12.2) ⇒ API server 403 ⇒ `write` ném
    const failure = await client
      .write(
        "patch",
        {
          apiVersion: "apps/v1",
          kind: "Deployment",
          namespace: run.namespaces[0] as string,
          name: "udp-real-absent",
        },
        { spec: { replicas: 0 } },
      )
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect(failure).not.toBeNull();
    const surfaces = [
      JSON.stringify(access),
      String(failure),
      failure instanceof Error ? (failure.stack ?? "") : "",
      JSON.stringify(failure),
    ].join("\n");
    expect(issued.length).toBeGreaterThan(0);
    for (const token of issued) {
      expect(surfaces.includes(token)).toBe(false);
    }
  });

  it("token đã cấp không xuất hiện trong audit log của API server", async () => {
    // Đích không bật audit thì test này không đo được gì: phải ĐỎ rõ ràng, không xanh lặng
    // (cùng luật "thiếu cấu hình thì ném" của target.ts).
    if (target.readAudit === null) {
      throw new Error(
        "UDP_REAL_AUDIT=off: đích không bật audit log - không kiểm được bề mặt audit của I24",
      );
    }
    const readAudit = target.readAudit;
    // Một lần cấp token = một sự kiện audit `create serviceaccounts/token` (stage RequestReceived bị policy bỏ).
    const tokenEvents = (lines: string[]): number =>
      lines.filter((l) => l.includes('"subresource":"token"')).length;
    const before = tokenEvents(readAudit());

    const issued: string[] = [];
    const real = boundTokens(target);
    const capturing = {
      async requestBoundToken(sa: string) {
        const t = await real.requestBoundToken(sa);
        issued.push(t.token);
        return t;
      },
    };
    for (const identity of IDENTITIES) {
      await capturing.requestBoundToken(IDENTITY_SERVICE_ACCOUNTS[identity]);
    }
    // Dùng một token thật qua ClusterAccess: audit log phải có cả sự kiện cấp lẫn sự kiện dùng token đó.
    const access = serviceAccountAccess(target, { tokens: capturing });
    const client = await access.getClient("workload");
    expect(
      await client.read("get", {
        apiVersion: "v1",
        kind: "ConfigMap",
        namespace: run.namespaces[0] as string,
        name: "udp-real-absent",
      }),
    ).toBeNull();

    // Audit log ghi theo lô: chờ tới khi mọi sự kiện cấp token của lượt này đã nằm trong log,
    // nếu không phép kiểm "không có token" sẽ xanh trên một log chưa ghi xong.
    const expected = before + issued.length;
    const deadline = Date.now() + 30_000;
    let lines = readAudit();
    while (tokenEvents(lines) < expected && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 500));
      lines = readAudit();
    }
    expect(
      tokenEvents(lines),
      "audit log phải ghi đủ sự kiện cấp token của lượt này",
    ).toBeGreaterThanOrEqual(expected);

    // Chỉ assert trên boolean: đưa token vào expect là in JWT thật vào log CI khi đỏ
    // (Plan #68 tiêu chí 2: không token nào trong log CI).
    for (const token of issued) {
      expect(lines.some((l) => l.includes(token))).toBe(false);
    }
    // Token quản trị xác thực mọi lời xin TokenRequest ở trên - cũng không được nằm trong log.
    expect(lines.some((l) => l.includes(target.adminToken))).toBe(false);
  });
});
