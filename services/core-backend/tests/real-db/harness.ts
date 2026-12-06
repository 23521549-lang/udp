import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { cpus, freemem, platform, release, totalmem } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  IDENTITY_SERVICE_ACCOUNTS,
  type CloudAdapter,
  type ControlPlaneIdentity,
  type DomainAdapter,
} from "@udp/adapter-core";
import { env } from "@udp/config";
import { caPinnedTransport, type KubeTransport } from "@udp/cluster-access";
import { createPrismaClient, type PrismaClient } from "@udp/db";
import { FakeMetricsProvider } from "@udp/metrics-provider/testing";
import type { CapabilityBinding } from "@udp/shared-types";
import request from "supertest";
import { z } from "zod";
import { createApp } from "../../src/app.js";
import { createFlagServiceClient } from "../../src/core/clients/flag-service.client.js";
import { prisma as s1 } from "../../src/core/db.js";
import { createJobKit, type JobKitDeps } from "../../src/jobs/job-kit.js";
import { createJobWorker } from "../../src/jobs/job-worker.js";
import {
  createClusterRuntime,
  type ClusterRuntime,
} from "../../src/modules/cluster/cluster-runtime.js";
import type { CloudPlatform } from "../../src/modules/cloud/cloud.platform.js";
import type { DomainAdapterRegistry } from "../../src/modules/domain/domain-adapter.registry.js";
import { payloadOf } from "../../src/modules/provisioning/provision-plan.js";
import {
  API,
  as,
  testWorld,
  type Actor,
  type TestWorld,
} from "../helpers/api.js";
import {
  simCloudPlatform,
  type SimCloudPlatform,
} from "../helpers/cloud-platform.js";
import {
  inertProvisioning,
  noEgress,
  noExternalAuth,
  noRepoSource,
  outsidePlatform,
} from "../helpers/inert-deps.js";
import { tapServiceLog, type LogTap } from "../helpers/log-tap.js";
import { realTarget, type RealTarget } from "../real/target.js";

/**
 * [I24-cluster] Khung của bộ `test:real-db`: luồng PROVISION thật trên database scratch, cluster là
 * API server envtest thật. Ba seam được mượn nguyên, không sửa mã sản phẩm:
 *
 * 1. `CloudPlatform` mô phỏng (`simCloudPlatform`) nhưng adapter ghi đè HAI phương thức —
 *    `getClusterStatus` trả cluster envtest READY, `getKubeAuthToken` trả token quản trị của
 *    envtest. Mọi pha khác (network/cluster steps, ledger, bù trừ) chạy đường thật như
 *    `provision-job.integration.test.ts`.
 * 2. `createClusterRuntime` thật với transport ghim CA của cluster (đúng `caData` adapter trả về),
 *    bọc thêm một lớp THU token ở tầng transport: mọi `TokenRequest` thành công đều được ghi lại
 *    (identity suy từ đường dẫn) để phép quét vắng mặt có đủ tập token đã cấp — gồm cả token mà
 *    `accessFor` xin lặng lẽ trong các pha domain. Lớp thu chỉ đọc bản sao response, không đổi
 *    hành vi.
 * 3. App thật với `provisioning.clusterToken` nối vào `kit.projectClusterToken` — route
 *    `POST /internal/clusters/:id/token` chạy đúng đường sản phẩm.
 *
 * Token thu được KHÔNG bao giờ đi vào `expect(...)` trực tiếp hay thông điệp lỗi: test chỉ khẳng
 * định trên số đếm/boolean (cùng luật với `token-request.real.test.ts`).
 */

export const REGION = "ap-southeast-1";
export const QUOTA = {
  maxNodes: 3,
  maxNodeSize: "medium" as const,
  maxDatabases: 1,
  maxStorageGb: 50,
  maxLoadBalancers: 2,
};
const PROM_ENDPOINT = "http://prometheus.udp-system:9090";

export interface CapturedToken {
  /** Identity của token (`traffic`/`workload`/`tooling`), hoặc `admin` cho token quản trị envtest */
  identity: string;
  token: string;
}

export interface RealDbHarness {
  target: RealTarget;
  app: ReturnType<typeof createApp>;
  admin: PrismaClient;
  world: TestWorld;
  owner: Actor;
  logTap: LogTap;
  /** Mọi bound token đã cấp trong lượt (thu ở transport) + token quản trị */
  issued: CapturedToken[];
  kit: ReturnType<typeof createJobKit>;
  readyProject(): Promise<string>;
  provision(projectId: string): Promise<string>;
  cleanup(): Promise<void>;
}

// ---------------------------------------------------------------- domain giả (mẫu provision-job)

function fakeDomain(spec: {
  domainType: DomainAdapter["domainType"];
  toolId: string;
  scope: "cluster" | "namespace";
  provides?: CapabilityBinding[];
  requires?: { id: "metrics.query"; constraint: string }[];
}): DomainAdapter {
  return {
    domainType: spec.domainType,
    toolId: spec.toolId,
    version: "1.0.0",
    scope: spec.scope,
    capabilities: {
      provides: (spec.provides ?? []).map((b) => ({
        id: b.id,
        version: b.version,
      })),
      requires: spec.requires ?? [],
    },
    configSchema: z.object({}).strict(),
    deploy: () =>
      Promise.resolve({ status: "SUCCESS", data: spec.provides ?? [] }),
    configure: () => Promise.resolve({ status: "SUCCESS", data: [] }),
    upgrade: () => Promise.resolve({ status: "SUCCESS", data: [] }),
    detectDrift: () =>
      Promise.resolve({ status: "SUCCESS", data: { drifted: false } }),
    onDependencyChanged: () => Promise.resolve({ status: "SUCCESS" }),
    healthcheck: () =>
      Promise.resolve({ status: "SUCCESS", data: { healthy: true } }),
    teardown: () => Promise.resolve({ status: "SUCCESS" }),
  };
}

function registry(): DomainAdapterRegistry {
  const adapters = [
    fakeDomain({
      domainType: "MONITORING",
      toolId: "fake-metrics",
      scope: "cluster",
      provides: [
        {
          id: "metrics.query",
          version: "2.0.0",
          providedBy: "monitoring:fake-metrics",
          endpoint: PROM_ENDPOINT,
        },
      ],
    }),
    fakeDomain({
      domainType: "PROGRESSIVE_DELIVERY",
      toolId: "fake-rollouts",
      scope: "namespace",
      requires: [{ id: "metrics.query", constraint: "^2" }],
    }),
  ];
  return {
    get: (domainType, toolId) =>
      adapters.find((a) => a.domainType === domainType && a.toolId === toolId),
    all: () => [],
  };
}

// ---------------------------------------------------------------- seam cluster thật

const IDENTITY_BY_SA: Readonly<Record<string, ControlPlaneIdentity>> =
  Object.fromEntries(
    (
      Object.entries(IDENTITY_SERVICE_ACCOUNTS) as [
        ControlPlaneIdentity,
        string,
      ][]
    ).map(([identity, sa]) => [sa, identity]),
  );

/** Transport thu token: đọc bản sao của response TokenRequest, không chạm response gốc */
function capturingTransport(
  inner: KubeTransport,
  issued: CapturedToken[],
): KubeTransport {
  return {
    async request(url, init) {
      const res = await inner.request(url, init);
      const match =
        /\/namespaces\/([^/]+)\/serviceaccounts\/([^/]+)\/token$/.exec(
          new URL(url).pathname,
        );
      if (match !== null && init.method === "POST" && res.ok) {
        const body = (await res
          .clone()
          .json()
          .catch(() => null)) as {
          status?: { token?: string };
        } | null;
        const token = body?.status?.token;
        if (typeof token === "string" && token !== "") {
          const sa = `${match[1] ?? ""}/${match[2] ?? ""}`;
          issued.push({ identity: IDENTITY_BY_SA[sa] ?? sa, token });
        }
      }
      return res;
    },
  };
}

/** Adapter mô phỏng trỏ cluster vào envtest: chỉ hai phương thức đổi, còn lại nguyên đường thật */
function envtestAdapter(base: CloudAdapter, target: RealTarget): CloudAdapter {
  const caData = process.env["UDP_REAL_KUBE_CA"] ?? "";
  return {
    ...base,
    getClusterStatus: (_credential, clusterId) =>
      Promise.resolve({
        status: "SUCCESS",
        data: {
          clusterId,
          clusterName: "envtest",
          apiEndpoint: target.apiServer,
          caData,
          status: "READY" as const,
        },
      }),
    getKubeAuthToken: () =>
      Promise.resolve({
        status: "SUCCESS",
        data: {
          token: target.adminToken,
          expiresAt: new Date(Date.now() + 3_600_000),
        },
      }),
  };
}

function envtestPlatform(
  sim: SimCloudPlatform,
  target: RealTarget,
): CloudPlatform {
  return {
    capabilities: sim.capabilities,
    exchange: (request) => sim.exchange(request),
    adapterFor: (provider, region) => {
      const base = sim.adapterFor(provider, region);
      return base === null ? null : envtestAdapter(base, target);
    },
  };
}

// ---------------------------------------------------------------- dựng harness

export async function setupRealDb(): Promise<RealDbHarness> {
  const target = realTarget();
  const logTap = tapServiceLog();
  const issued: CapturedToken[] = [
    { identity: "admin", token: target.adminToken },
  ];

  const runtime: ClusterRuntime = createClusterRuntime((info) =>
    capturingTransport(caPinnedTransport(info.caData), issued),
  );
  const platform = envtestPlatform(simCloudPlatform(), target);
  const reg = registry();

  const deps: JobKitDeps = {
    prisma: s1,
    platform,
    domainRegistry: () => Promise.resolve(reg),
    clusters: runtime,
    egressFetch: () => Promise.reject(new Error("không có mạng trong test")),
    workerId: `w-${randomUUID().slice(0, 8)}`,
    lease: { leaseMs: 60_000, renewIntervalMs: 30_000, errorRetryMs: 1_000 },
    sleep: () => Promise.resolve(),
  };
  const kit = createJobKit(deps);
  const worker = createJobWorker(deps);

  const app = createApp({
    metricsFor: () => new FakeMetricsProvider(),
    flagService: createFlagServiceClient({
      baseUrl: "http://127.0.0.1:9",
      secret: "test-flag-secret",
    }),
    oidcIssuer: null,
    cloud: platform,
    repoSource: noRepoSource,
    egressFetch: noEgress,
    platform: outsidePlatform,
    auth: noExternalAuth,
    domainRegistry: () => Promise.resolve(reg),
    provisioning: {
      ...inertProvisioning,
      clusterToken: (projectId, identity) =>
        kit.projectClusterToken(projectId, identity),
    },
  });

  const admin = createPrismaClient({
    connectionString: env.DATABASE_URL,
    max: 2,
    tlsMode: env.UDP_DB_TLS_MODE,
    cacheKey: "__udp_prisma_real_db_test_admin",
  });
  const world = testWorld(app, admin);
  const owner = await world.newActor("i24-owner");
  const projects: string[] = [];

  return {
    target,
    app,
    admin,
    world,
    owner,
    logTap,
    issued,
    kit,

    async readyProject() {
      const { projectId } = await world.newProject(owner);
      projects.push(projectId);
      await as(
        owner,
        request(app)
          .put(`${API}/projects/${projectId}/cloud`)
          .send({
            mode: "BYOC",
            provider: "AWS",
            region: REGION,
            credential: {
              authKind: "AWS_KEY",
              accessKeyId: "AKIAIOSFODNN7EXAMPLE",
              secretAccessKey: "bi-mat-cua-khach-trong-test-i24",
            },
          }),
      ).expect(200);
      await admin.domainConfig.createMany({
        data: [
          { domainType: "MONITORING", selectedTool: "fake-metrics" },
          {
            domainType: "PROGRESSIVE_DELIVERY",
            selectedTool: "fake-rollouts",
          },
        ].map((d) => ({
          ...d,
          projectId,
          isEnabled: true,
          domainStatus: "PENDING" as const,
          toolConfig: {},
        })),
      });
      return projectId;
    },

    async provision(projectId) {
      const job = await admin.provisioningJob.create({
        data: {
          projectId,
          jobType: "PROVISION",
          payload: payloadOf({
            provider: "aws",
            region: REGION,
            quota: QUOTA,
            owner: owner.email,
            expiresAt: null,
            controlPlaneCidrs: ["203.0.113.0/24"],
          }),
        },
        select: { id: true },
      });
      await worker.run(job.id, { final: false });
      const done = await admin.provisioningJob.findUniqueOrThrow({
        where: { id: job.id },
        select: { state: true, lastError: true },
      });
      if (done.state !== "DONE") {
        throw new Error(
          `PROVISION không DONE (state=${done.state}): ${JSON.stringify(done.lastError)}`,
        );
      }
      return job.id;
    },

    async cleanup() {
      logTap.stop();
      await admin.provisionedResource.deleteMany({
        where: { projectId: { in: projects } },
      });
      await admin.deploymentEvent.deleteMany({
        where: { projectId: { in: projects } },
      });
      await world.cleanup();
      await admin.$disconnect();
    },
  };
}

/**
 * Ghi raw bằng chứng (chỉ số đếm/số đo, không token) khi `UDP_I24_RAW_OUT` được đặt — đúng vỏ
 * chuẩn của mọi tệp `docs/measurements/raw/*.json` (`measurementEnvelopeSchema`): `experiment`,
 * `at`, `environment` (commit + trạng thái nguồn + máy đo + hình học, cùng cách tính với
 * `writeResult` của `@udp/experiments`), `complete`, `data`. Tệp thiếu vỏ bị cổng
 * `measurements`/`evidence` từ chối — raw của lượt verdict phải qua được chính các cổng đó.
 */
export function writeRaw(data: Record<string, unknown>): void {
  const out = process.env["UDP_I24_RAW_OUT"];
  if (out === undefined || out === "") return;
  const onCi = process.env["GITHUB_ACTIONS"] === "true";
  const runId = process.env["GITHUB_RUN_ID"];
  const body = {
    experiment: "I24",
    at: new Date().toISOString(),
    environment: {
      ...sourceState(),
      node: process.version,
      os: `${platform()} ${release()}`,
      cpu: cpus()[0]?.model ?? "unknown",
      cpuCount: cpus().length,
      memoryGiB: gib(totalmem()),
      freeMemoryGiB: gib(freemem()),
      geometry: onCi
        ? "CI runner (ubuntu-24.04) → API server envtest cùng máy + database scratch cùng vùng"
        : "dev-box → API server envtest cùng máy + Postgres local",
      ...(runId === undefined ? {} : { note: `CI-run-${runId}` }),
    },
    complete: true,
    data,
  };
  writeFileSync(out, `${JSON.stringify(body, null, 2)}\n`, "utf8");
}

const gib = (bytes: number): number =>
  Math.round((bytes / 1024 ** 3) * 10) / 10;

function sourceState(): {
  commit: string;
  sourceDirty: boolean;
  sourceDiffSha256: string;
} {
  const notSource = [":(exclude)docs", ":(exclude,glob)**/*.md"];
  const git = (args: string[]): string =>
    execFileSync("git", args, {
      cwd: resolve(dirname(fileURLToPath(import.meta.url)), "../../../.."),
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
    });
  const diff = git(["diff", "HEAD", "--binary", "--", ".", ...notSource]);
  const untracked = git([
    "ls-files",
    "--others",
    "--exclude-standard",
    "--",
    ".",
    ...notSource,
  ])
    .split("\n")
    .filter((f) => f.length > 0)
    .sort();
  const hash = createHash("sha256").update(diff);
  for (const file of untracked) {
    hash.update(`\0${file}\0`);
    hash.update(
      readFileSync(
        join(
          resolve(dirname(fileURLToPath(import.meta.url)), "../../../.."),
          file,
        ),
      ),
    );
  }
  return {
    commit: git(["rev-parse", "HEAD"]).trim(),
    sourceDirty: diff.length > 0 || untracked.length > 0,
    sourceDiffSha256: hash.digest("hex"),
  };
}
