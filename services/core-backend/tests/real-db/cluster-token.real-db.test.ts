import { env, INTERNAL_SECRET_HEADER } from "@udp/config";
import { internalClusterTokenResponseWire } from "@udp/shared-types/wire";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { jwtPayload } from "../real/target.js";
import { setupRealDb, type RealDbHarness } from "./harness.js";

/**
 * [I24-cluster] `expiresAt` của `POST /internal/clusters/:id/token` trên đường THẬT: luồng
 * PROVISION đầy đủ trên database scratch với cluster là API server envtest, route cấp token qua
 * `projectClusterToken` → `boundToken` → `TokenRequest` thật.
 *
 * Khẳng định chỉ trên số/boolean: token không bao giờ vào `expect(...)` trực tiếp (vitest in giá
 * trị nhận được khi đỏ — in JWT thật vào log CI là chính vi phạm I24 ở bề mặt log).
 */

const HOUR_MS = 3_600_000;

let h: RealDbHarness;
let projectId: string;

const callToken = (serviceAccount: string) =>
  request(h.app)
    .post(`/internal/clusters/${projectId}/token`)
    .set(INTERNAL_SECRET_HEADER, env.INTERNAL_SERVICE_SECRET)
    .send({ serviceAccount });

beforeAll(async () => {
  h = await setupRealDb();
  projectId = await h.readyProject();
  await h.provision(projectId);
});

afterAll(async () => {
  await h.cleanup();
});

describe("I24-cluster: expiresAt của route cấp token trên đường thật", () => {
  it("khói: route trả token dùng được (API server nhận, đúng sub udp-traffic)", async () => {
    const res = await callToken("traffic").expect(200);
    const body = internalClusterTokenResponseWire.parse(res.body);
    expect(body.apiEndpoint).toBe(h.target.apiServer);
    expect(body.caData.length).toBeGreaterThan(0);

    const review = await h.target.transport.request(
      `${h.target.apiServer}/apis/authentication.k8s.io/v1/selfsubjectreviews`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${body.token}`,
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({
          apiVersion: "authentication.k8s.io/v1",
          kind: "SelfSubjectReview",
        }),
      },
    );
    expect(review.status).toBe(201);
    const reviewBody = (await review.json()) as {
      status?: { userInfo?: { username?: string } };
    };
    expect(reviewBody.status?.userInfo?.username).toBe(
      "system:serviceaccount:udp-system:udp-traffic",
    );
  });

  it("expiresAt bằng exp của JWT, exp - iat = 3600 giây, không quá 1 giờ từ lúc cấp", async () => {
    const before = Date.now();
    const res = await callToken("traffic").expect(200);
    const body = internalClusterTokenResponseWire.parse(res.body);
    const claims = jwtPayload(body.token);
    const expMs = Number(claims["exp"]) * 1000;
    const iatMs = Number(claims["iat"]) * 1000;
    const expiresAtMs = Date.parse(body.expiresAt);

    expect(expMs - iatMs).toBe(HOUR_MS);
    // clampExpiry chỉ CẮT khi hạn vượt trần now+1h; hạn thật của TokenRequest là iat+3600s
    // với iat ≤ now, nên expiresAt phải bằng đúng exp — lệch là đường thật không giữ hạn của cluster.
    expect(expiresAtMs - expMs).toBe(0);
    expect(expiresAtMs - before).toBeLessThanOrEqual(HOUR_MS + 1_000);
    expect(expiresAtMs - before).toBeGreaterThan(0);
    expect(claims["sub"]).toBe("system:serviceaccount:udp-system:udp-traffic");
  });

  it("workload và tooling bị route từ chối 403 trên đường thật", async () => {
    await callToken("workload").expect(403);
    await callToken("tooling").expect(403);
  });
});
