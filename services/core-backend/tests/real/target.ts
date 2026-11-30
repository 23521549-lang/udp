import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import {
  adminTokenSource,
  caPinnedTransport,
  createDirectClusterAccess,
  tokenRequestSource,
  type KubeTransport,
  type TokenSource,
} from "@udp/cluster-access";
import type { ClusterAccess } from "@udp/adapter-core";

/**
 * [Plan #68] Đích của bộ test trên API server Kubernetes THẬT. Ba biến bắt buộc - thiếu một thì NÉM, không bỏ qua:
 * một bộ test tự bỏ qua khi thiếu cấu hình là một bộ test xanh mãi ở CI.
 *
 *  - `UDP_REAL_KUBE_API`: `https://host:port` của API server;
 *  - `UDP_REAL_KUBE_CA`: CA của API server, PEM mã base64;
 *  - `UDP_REAL_KUBE_TOKEN`: Bearer có quyền bootstrap (cluster-admin) - không bao giờ in ra.
 *
 * Hai biến khai cái gì đo được ở đích này, cũng bắt buộc:
 *
 *  - `UDP_REAL_KUBE_HAS_NODES`: `1` khi cụm chạy pod (kind), `0` khi chỉ có API server (envtest);
 *  - `UDP_REAL_AUDIT`: `file:<đường>` (envtest), `docker:<container>:<đường>` (kind), hay `off`.
 */

export interface RealTarget {
  apiServer: string;
  transport: KubeTransport;
  /** Token quản trị - CHỈ để bootstrap và xin TokenRequest, đúng vai `adminTokenSource` của sản phẩm */
  adminToken: string;
  hasNodes: boolean;
  /** Mọi dòng audit log hiện có, hay `null` khi đích không bật audit */
  readAudit: (() => string[]) | null;
}

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") {
    throw new Error(
      `${name} chưa đặt - test:real chạy trên một API server thật (deploy/envtest/up.sh hay bước test:real của CI)`,
    );
  }
  return value;
}

function auditReader(spec: string): (() => string[]) | null {
  if (spec === "off") return null;
  if (spec.startsWith("file:")) {
    const path = spec.slice("file:".length);
    return () => readFileSync(path, "utf8").split("\n").filter(Boolean);
  }
  if (spec.startsWith("docker:")) {
    // `docker:<container>:<thư mục>` - mọi `audit*.log` trong thư mục: log bị xoay theo `maxsize`, sự kiện của lượt có
    // thể nằm ở tệp đã xoay (`deploy/src/kind-audit.ts`)
    const [container, ...rest] = spec.slice("docker:".length).split(":");
    const dir = rest.join(":");
    return () =>
      execFileSync(
        "docker",
        ["exec", container ?? "", "sh", "-c", `cat ${dir}/audit*.log`],
        { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
      )
        .split("\n")
        .filter(Boolean);
  }
  throw new Error(
    `UDP_REAL_AUDIT phải là file:<đường>, docker:<container>:<đường> hay off - nhận "${spec}"`,
  );
}

export function realTarget(): RealTarget {
  const hasNodes = required("UDP_REAL_KUBE_HAS_NODES");
  if (hasNodes !== "0" && hasNodes !== "1") {
    throw new Error("UDP_REAL_KUBE_HAS_NODES phải là 0 hay 1");
  }
  return {
    apiServer: required("UDP_REAL_KUBE_API").replace(/\/+$/, ""),
    transport: caPinnedTransport(required("UDP_REAL_KUBE_CA")),
    adminToken: required("UDP_REAL_KUBE_TOKEN"),
    hasNodes: hasNodes === "1",
    readAudit: auditReader(required("UDP_REAL_AUDIT")),
  };
}

/** `ClusterAccess` của bootstrap: mọi identity cầm token quản trị - đúng pha CLUSTER_ACCESS của sản phẩm */
export function adminAccess(target: RealTarget): ClusterAccess {
  return createDirectClusterAccess({
    clusterId: "real",
    apiEndpoint: target.apiServer,
    transport: target.transport,
    tokens: adminTokenSource(
      target.adminToken,
      new Date(Date.now() + 3_600_000),
    ),
  });
}

/** Một lời gọi thô (SSAR, SSRR, kiểm thân 403) - `ClusterAccess.write` trả `void` nên không đọc được câu trả lời */
export async function rawCall(
  target: RealTarget,
  token: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await target.transport.request(`${target.apiServer}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const parsed: unknown = await res.json().catch(() => ({}));
  return {
    status: res.status,
    body:
      typeof parsed === "object" && parsed !== null
        ? (parsed as Record<string, unknown>)
        : {},
  };
}

/** Tên project và namespace mà `global-setup.ts` dựng cho lượt này */
export interface RealRun {
  projectId: string;
  namespaces: string[];
}

declare module "vitest" {
  export interface ProvidedContext {
    realRun: RealRun;
  }
}

/**
 * `ClusterAccess` sau bootstrap - đúng đường của sản phẩm: mỗi identity cầm bound token 1 giờ của ĐÚNG ServiceAccount,
 * xin qua `TokenRequest` bằng token quản trị. `tokens` và `now` tiêm được để đếm và dời đồng hồ (I24).
 */
export function serviceAccountAccess(
  target: RealTarget,
  options: { tokens?: TokenSource; now?: () => number } = {},
): ClusterAccess {
  return createDirectClusterAccess({
    clusterId: "real",
    apiEndpoint: target.apiServer,
    transport: target.transport,
    tokens: options.tokens ?? boundTokens(target),
    ...(options.now === undefined ? {} : { now: options.now }),
  });
}

export function boundTokens(target: RealTarget): TokenSource {
  return tokenRequestSource({
    apiEndpoint: target.apiServer,
    transport: target.transport,
    authority: () => Promise.resolve(target.adminToken),
  });
}

/** Payload của một JWT - KHÔNG kiểm chữ ký (việc của API server khi token được dùng) */
export function jwtPayload(token: string): Record<string, unknown> {
  const part = token.split(".")[1] ?? "";
  return JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as Record<
    string,
    unknown
  >;
}
