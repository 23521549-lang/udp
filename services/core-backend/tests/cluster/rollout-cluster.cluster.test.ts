import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { env } from "@udp/config";
import { k8sNamespaceFor } from "@udp/config/constants";
import { createPrismaClient } from "@udp/db";
import {
  SEED_CHECKOUT_FLAG_KEY,
  SEED_DEV_PASSWORD,
  SEED_IDS,
  SEED_OWNER_EMAIL,
  SEED_PROJECT_NAME,
} from "@udp/db/seed-constants";
import { internalTokenFrom } from "@udp/http";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import { createFlagServiceClient } from "../../src/core/clients/flag-service.client.js";
import { createMetricsFor } from "../../src/core/metrics-source.js";
import {
  bootstrapManifests,
  type Manifest,
} from "../../src/modules/cluster/bootstrap.js";
import { createClusterAccessCache } from "../../src/modules/cluster/cluster-access-cache.js";
import {
  createRegistry,
  type DomainAdapterRegistry,
} from "../../src/modules/domain/domain-adapter.registry.js";
import {
  inertCloudPlatform,
  inertProvisioning,
  noEgress,
  noExternalAuth,
  noRepoSource,
  outsidePlatform,
} from "../helpers/inert-deps.js";
import {
  adminAccess,
  realTarget,
  serviceAccountAccess,
  type RealTarget,
} from "../real/target.js";

/**
 * **Mảnh 2 — portal-rollout-create** của chương trình cụm kind + Prometheus thật: tạo rollout
 * FLAG_LEVEL trên cụm Calico với Prometheus của domain Monitoring — probe hai pha qua được,
 * rollout lên `IN_PROGRESS` (mục nợ `portal-rollout-create`, Đạt: "probe hai pha qua được,
 * rollout lên IN_PROGRESS").
 *
 * Đường đo là mã sản phẩm thật qua HTTP: Service 1 chạy trong tiến trình test với đúng deps
 * sản phẩm, chỉ thay phần dựng `ClusterAccess` từ credential cloud bằng harness kind (cùng
 * phạm vi G1 đã ghi ở Mảnh 1: kind không có đăng ký cụm cho project seed). Mọi thứ còn lại là
 * thật: đăng nhập seed owner (cookie + CSRF), `POST /rollouts/probe` (pha 1: workload có lưu
 * lượng), `POST /rollouts` (probe pha 1 trong create + INSERT PENDING + `track` sang Service 2
 * pod thật qua port-forward cổng nội bộ 3102 bằng token chiếu của SA `core-backend`), Service 3 chạy tiến trình
 * thật (`tsx src/index.ts`) với token chiếu của SA `pd-controller` — claim session, cổng nhãn
 * pha 2 đọc series `ff="checkout-v2=…"` từ Prometheus domain qua endpoint metrics nội bộ của
 * Service 1 trong tiến trình test, PATCH trọng số sang Service 2, ghi `IN_PROGRESS`. SDK trong
 * pod sample-app nhận `trackedFlags` từ Service 2 và gắn nhãn `ff` lên metric thật; Prometheus
 * domain scrape mỗi 15 giây. Pod pd-controller trong cụm được scale về 0 trong lúc đo để chỉ
 * một reconciler claim (lease/fence vẫn chống PATCH trùng, nhưng hai reconciler cùng probe
 * pha 2 làm verdict nhiễu); khôi phục ở cleanup.
 *
 * Cổng ra đăng ký trước (hồ sơ chương trình, 03/12/2026): Đạt khi đồng thời (1) probe pha 1
 * `hasSeries=true`, `scrapeIntervalSec > 0`; đối chứng âm workload không tồn tại trả
 * `hasSeries=false`; (2) tạo rollout 201, trạng thái PENDING, baseline 0; (3) series
 * `ff=~"^checkout-v2=.*"` xuất hiện trên Prometheus trong 600 giây sau create; (4) session lên
 * IN_PROGRESS trong 600 giây sau create với `currentTrafficPercentage = 20`; (5) trọng số
 * `serve` của rule seed trong database là on 20000 / off 80000 bucket (20%); (6) intent
 * ROLLBACK đưa trọng số về on 0 / off 100000, session đóng FAILED, flag hết tracked. Tải 20 rps chạy liên tục
 * từ trước probe tới sau rollback (cửa sổ probe 300 giây). Không đạt phép nào thì ghi đúng
 * không đạt kèm chẩn đoán trong raw (mốc từng giai đoạn, series ff, đuôi log Service 3).
 * Raw ghi vào `docs/measurements/raw/cluster-m2-*.json` và lên artifact của job
 * `cluster-metrics`.
 */

const CONTEXT = process.env["UDP_CLUSTER_KUBE_CONTEXT"] ?? "kind-udp-calico";
const ROOT = resolve(import.meta.dirname, "../../../..");
const WORKLOAD = "sample-app";
const STEP_PERCENT = 20;
const QUOTA = {
  maxNodes: 3,
  maxNodeSize: "small",
  maxDatabases: 1,
  maxStorageGb: 10,
  maxLoadBalancers: 1,
} as const;

const admin = createPrismaClient({
  connectionString: env.DATABASE_URL,
  max: 2,
  cacheKey: "__udp_prisma_cluster_m2",
  tlsMode: env.UDP_DB_TLS_MODE,
});

const raw: Record<string, unknown> = {};
const children: ChildProcess[] = [];
let target: RealTarget;
let registry: DomainAdapterRegistry;
let devEnv: { id: string; k8sNamespace: string };
let flagEnvConfigId = "";
let applied: Manifest[] = [];
let fixture: { domainConfigId: string; bindingId: string } | undefined;
let server: Server | undefined;
let s1Base = "";
let actor: { cookies: string[]; csrfToken: string } | undefined;
let sessionId = "";
let loadOutFile = "";
let loadChild: ChildProcess | undefined;
let s3LogFile = "";
let pdReplicas = 1;
let tokenDirs: string[] = [];

const sleep = (ms: number): Promise<void> =>
  new Promise((r) => setTimeout(r, ms));

function kube(args: string[]): string {
  return execFileSync("kubectl", ["--context", CONTEXT, ...args], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
}

async function eventually<T>(
  check: () => Promise<T | undefined>,
  timeoutMs: number,
  what: string,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value !== undefined) return value;
    if (Date.now() > deadline) {
      throw new Error(`${what}: chưa thấy sau ${String(timeoutMs)} ms`);
    }
    await sleep(3_000);
  }
}

function portForward(args: string[]): ChildProcess {
  const child = spawn("kubectl", ["--context", CONTEXT, ...args], {
    stdio: "ignore",
  });
  children.push(child);
  return child;
}

/** Token chiếu ngắn hạn cho một ServiceAccount trong ns udp, đúng audience của bên nhận */
function mintToken(sa: string, audience: string): string {
  return kube([
    "create",
    "token",
    sa,
    "-n",
    "udp",
    `--audience=${audience}`,
    "--duration=3600s",
  ]).trim();
}

function tokenDir(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "udp-m2-tokens-"));
  for (const [name, token] of Object.entries(files)) {
    writeFileSync(join(dir, name), `${token}\n`, { mode: 0o600 });
  }
  tokenDirs.push(dir);
  return dir;
}

function promInstant(query: string): { value: [number, string] }[] {
  const text = kube([
    "get",
    "--raw",
    `/api/v1/namespaces/udp-system/services/udp-prometheus-prometheus:9090/proxy/api/v1/query?query=${encodeURIComponent(query)}`,
  ]);
  const body = JSON.parse(text) as {
    data?: { result?: { value: [number, string] }[] };
  };
  return body.data?.result ?? [];
}

const ffQuery = (): string =>
  `count(increase(http_server_request_duration_seconds_count{service_name="${WORKLOAD}", namespace="${devEnv.k8sNamespace}", ff=~"^${SEED_CHECKOUT_FLAG_KEY}=.*"}[300s]) > 0)`;

const trafficQuery = (): string =>
  `count(increase(http_server_request_duration_seconds_count{service_name="${WORKLOAD}", namespace="${devEnv.k8sNamespace}"}[300s]) > 0)`;

function sessionRow(): Promise<{
  status: string;
  currentTrafficPercentage: unknown;
  baselinePercentage: unknown;
  lastDecision: unknown;
} | null> {
  return admin.rolloutSession.findUnique({
    where: { id: sessionId },
    select: {
      status: true,
      currentTrafficPercentage: true,
      baselinePercentage: true,
      lastDecision: true,
    },
  });
}

async function ruleWeights(): Promise<Record<string, number>> {
  const rule = await admin.flagTargetingRule.findUniqueOrThrow({
    where: { id: SEED_IDS.ruleCheckoutV2 },
    select: { serve: true },
  });
  const serve = rule.serve as {
    weights?: { variantId: string; weight: number }[];
  };
  const out: Record<string, number> = {};
  for (const w of serve.weights ?? []) out[w.variantId] = w.weight;
  return out;
}

beforeAll(async () => {
  target = realTarget();
  registry = await createRegistry({
    root: resolve(import.meta.dirname, "../../src/modules"),
  });
  const envs = await admin.environment.findMany({
    where: { projectId: SEED_IDS.project },
    orderBy: { rank: "asc" },
    select: { id: true, name: true, k8sNamespace: true },
  });
  const dev = envs.find((e) => e.name === "dev");
  expect(dev, "env dev của project seed").toBeDefined();
  devEnv = dev as { id: string; k8sNamespace: string };
  expect(devEnv.k8sNamespace).toBe(
    k8sNamespaceFor(SEED_PROJECT_NAME, SEED_IDS.project, "dev"),
  );
  const config = await admin.flagEnvConfig.findFirstOrThrow({
    where: {
      environmentId: devEnv.id,
      flag: { key: SEED_CHECKOUT_FLAG_KEY, projectId: SEED_IDS.project },
    },
    select: { id: true },
  });
  flagEnvConfigId = config.id;

  applied = bootstrapManifests({
    projectId: SEED_IDS.project,
    environments: envs.map((e) => ({
      name: e.name,
      k8sNamespace: e.k8sNamespace,
    })),
    quota: QUOTA,
  });
  const tooling = await adminAccess(target).getClient("tooling");
  for (const m of applied) await tooling.write("apply", m.ref, m.body);

  const domain = await admin.domainConfig.create({
    data: {
      projectId: SEED_IDS.project,
      domainType: "MONITORING",
      isEnabled: true,
      selectedTool: "prometheus-grafana",
      toolConfig: { retentionDays: 15, dashboards: true, storageGb: 20 },
      domainStatus: "ACTIVE",
      adapterVersion: "1.0.0",
    },
    select: { id: true },
  });
  const binding = await admin.capabilityBinding.create({
    data: {
      domainConfigId: domain.id,
      capabilityId: "metrics.query",
      providedBy: "monitoring:prometheus-grafana",
      schemaVersion: "2.0.0",
      endpoint: "http://udp-prometheus-prometheus.udp-system:9090",
    },
    select: { id: true },
  });
  fixture = { domainConfigId: domain.id, bindingId: binding.id };

  portForward([
    "-n",
    devEnv.k8sNamespace,
    "port-forward",
    "svc/sample-app",
    "3010:3010",
  ]);
  // Cổng nội bộ của Service 2 (Plan #66): /internal/* chỉ phục vụ ở 3102 qua Service
  // internal-flag-service; cổng công khai 3002 trả 404 cho /internal. Port-forward không
  // đi qua NetworkPolicy, nhưng TokenReview của Service 2 vẫn kiểm danh tính bên gọi.
  portForward([
    "-n",
    "udp",
    "port-forward",
    "svc/internal-flag-service",
    "3102:3102",
  ]);
  await eventually(
    async () => {
      try {
        const res = await fetch("http://127.0.0.1:3010/healthz");
        return res.ok ? true : undefined;
      } catch {
        return undefined;
      }
    },
    60_000,
    "port-forward tới sample-app",
  );

  // Chỉ một reconciler: pod pd-controller scale về 0, tiến trình Service 3 của bộ đo claim.
  const pd = JSON.parse(
    kube(["get", "deployment", "pd-controller", "-n", "udp", "-o", "json"]),
  ) as { spec: { replicas?: number } };
  pdReplicas = pd.spec.replicas ?? 1;
  kube(["scale", "deployment/pd-controller", "-n", "udp", "--replicas=0"]);
  await eventually(
    async () => {
      const pods = kube([
        "get",
        "pods",
        "-n",
        "udp",
        "-l",
        "app.kubernetes.io/name=pd-controller",
        "-o",
        "jsonpath={.items[*].metadata.name}",
      ]).trim();
      return pods === "" ? true : undefined;
    },
    120_000,
    "pod pd-controller dừng hẳn",
  );

  // Service 1 trong tiến trình test: deps sản phẩm, ClusterAccess harness (phạm vi G1).
  const s1Dir = tokenDir({
    "flag-service": mintToken("core-backend", "udp:internal:flag-service"),
  });
  const app = createApp({
    metricsFor: createMetricsFor(
      createClusterAccessCache({
        resolve: () =>
          Promise.resolve({
            access: serviceAccountAccess(target),
            expiresAt: new Date(Date.now() + 3_600_000),
          }),
      }),
    ),
    oidcIssuer: null,
    cloud: inertCloudPlatform,
    repoSource: noRepoSource,
    egressFetch: noEgress,
    platform: outsidePlatform,
    auth: noExternalAuth,
    domainRegistry: () => Promise.resolve(registry),
    provisioning: inertProvisioning,
    flagService: createFlagServiceClient({
      baseUrl: "http://127.0.0.1:3102",
      secret: env.INTERNAL_SERVICE_SECRET,
      token: internalTokenFrom(s1Dir, "flag-service"),
    }),
  });
  await new Promise<void>((resolveListen) => {
    server = app.listen(0, "127.0.0.1", () => {
      const addr = server?.address();
      const port = typeof addr === "object" && addr !== null ? addr.port : 0;
      s1Base = `http://127.0.0.1:${String(port)}`;
      resolveListen();
    });
  });

  // Service 3 tiến trình thật, token chiếu của SA pd-controller.
  const s3Dir = tokenDir({
    "core-backend": mintToken("pd-controller", "udp:internal:core-backend"),
    "flag-service": mintToken("pd-controller", "udp:internal:flag-service"),
  });
  s3LogFile = join(tmpdir(), `udp-m2-s3-${randomUUID()}.log`);
  const s3 = spawn(
    "pnpm",
    ["--filter", "@udp/pd-controller", "exec", "tsx", "src/index.ts"],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        CORE_BACKEND_URL: s1Base,
        FLAG_SERVICE_URL: "http://127.0.0.1:3102",
        PD_CONTROLLER_PORT: "3003",
        INTERNAL_AUTH_MODE: "token-review",
        INTERNAL_TOKEN_DIR: s3Dir,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  children.push(s3);
  // Ghi log theo luồng: afterAll đọc được đuôi log kể cả khi tiến trình vừa bị kill
  writeFileSync(s3LogFile, "");
  s3.stdout.on("data", (d: Buffer) => appendFileSync(s3LogFile, d));
  s3.stderr.on("data", (d: Buffer) => appendFileSync(s3LogFile, d));
  await eventually(
    async () => {
      try {
        const res = await fetch("http://127.0.0.1:3003/readyz");
        return res.ok ? true : undefined;
      } catch {
        return undefined;
      }
    },
    120_000,
    "Service 3 của bộ đo sẵn sàng",
  );

  // Đăng nhập seed owner qua HTTP thật (cookie + CSRF), đúng đường Portal dùng.
  const login = await request(app)
    .post("/api/v1/auth/login")
    .send({ email: SEED_OWNER_EMAIL, password: SEED_DEV_PASSWORD })
    .expect(200);
  const rawCookies: unknown = login.get("set-cookie");
  actor = {
    cookies: Array.isArray(rawCookies)
      ? (rawCookies as string[])
      : typeof rawCookies === "string"
        ? [rawCookies]
        : [],
    csrfToken: login.body.csrfToken as string,
  };

  // Tải liên tục 20 rps trong nền: cửa sổ probe 300 giây cần lưu lượng trước probe,
  // và pha 2 cần lưu lượng mang nhãn ff sau khi track.
  loadOutFile = join(tmpdir(), `udp-m2-load-${randomUUID()}.json`);
  loadChild = spawn(
    "pnpm",
    [
      "--filter",
      "@udp/sample-app",
      "load",
      "--base",
      "http://127.0.0.1:3010",
      "--rps",
      "20",
      "--duration",
      "1500",
      "--out",
      loadOutFile,
    ],
    { cwd: ROOT, stdio: "ignore" },
  );
  children.push(loadChild);
  raw["loadStartedAt"] = new Date().toISOString();
  await eventually(
    async () => {
      const rows = promInstant(trafficQuery());
      const v = rows[0]?.value[1];
      return v !== undefined && Number(v) > 0 ? true : undefined;
    },
    300_000,
    "Prometheus thấy lưu lượng sample-app (series ff rỗng)",
  );
  raw["trafficSeenAt"] = new Date().toISOString();
});

afterAll(async () => {
  const cleanupErrors: string[] = [];
  const attempt = async (
    label: string,
    run: () => Promise<void>,
  ): Promise<void> => {
    try {
      await run();
    } catch (e) {
      cleanupErrors.push(
        `${label}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  };
  // Trả trạng thái seed: đóng session sống, gỡ tracked, trọng số về baseline bằng owner
  // (dọn dữ liệu test, không phải hành vi đang kiểm — như rollout.integration.test.ts).
  await attempt("đóng session + gỡ tracked + trả trọng số", async () => {
    await admin.$executeRaw`UPDATE rollout_sessions SET status = 'DONE' WHERE project_id = ${SEED_IDS.project}::uuid AND status IN ('PENDING','IN_PROGRESS','PAUSED')`;
    await admin.$executeRaw`UPDATE flag_env_configs SET is_tracked = false WHERE environment_id = ${devEnv.id}::uuid`;
    await admin.$executeRaw`UPDATE targeting_rules SET serve = ${JSON.stringify(
      {
        kind: "distribution",
        weights: [
          { variantId: SEED_IDS.variantCheckoutV2On, weight: 0 },
          { variantId: SEED_IDS.variantCheckoutV2Off, weight: 100_000 },
        ],
      },
    )}::jsonb WHERE id = ${SEED_IDS.ruleCheckoutV2}::uuid`;
  });
  const created = fixture;
  if (created !== undefined) {
    await attempt("xoá binding", async () => {
      await admin.capabilityBinding.delete({
        where: { id: created.bindingId },
      });
    });
    await attempt("xoá domain config", async () => {
      await admin.domainConfig.delete({
        where: { id: created.domainConfigId },
      });
    });
  }
  await attempt("gỡ bootstrap", async () => {
    const tooling = await adminAccess(target).getClient("tooling");
    for (const m of [...applied].reverse()) {
      if (m.ref.kind !== "Namespace") await tooling.write("delete", m.ref);
    }
  });
  await attempt("khôi phục pd-controller", async () => {
    kube([
      "scale",
      "deployment/pd-controller",
      "-n",
      "udp",
      `--replicas=${String(pdReplicas)}`,
    ]);
  });
  loadChild?.kill();
  for (const child of children) child.kill();
  await new Promise<void>((r) => {
    if (server === undefined) r();
    else server.close(() => r());
  });
  for (const dir of tokenDirs) rmSync(dir, { recursive: true, force: true });
  await admin.$disconnect();
  raw["cleanupErrors"] = cleanupErrors;
  try {
    raw["s3LogTail"] = readFileSync(s3LogFile, "utf8").slice(-4000);
  } catch {
    raw["s3LogTail"] = null;
  }
  rmSync(s3LogFile, { force: true });
  rmSync(loadOutFile, { force: true });

  // Verdict bằng máy từ các mốc đã ghi trong raw (cổng đăng ký 03/12/2026)
  const probe1 = raw["probePhase1"] as
    { hasSeries?: boolean; scrapeIntervalSec?: number } | undefined;
  const probeNeg = raw["probeNegative"] as { hasSeries?: boolean } | undefined;
  const create = raw["create"] as { status?: string } | undefined;
  const wIn = raw["weightsAtInProgress"] as Record<string, number> | undefined;
  const wRb = raw["weightsAfterRollback"] as Record<string, number> | undefined;
  raw["verdict"] = {
    probePhase1:
      probe1?.hasSeries === true && (probe1.scrapeIntervalSec ?? 0) > 0,
    probeNegative: probeNeg?.hasSeries === false,
    create201: create?.status === "PENDING",
    labelGate: typeof raw["ffSeenAfterCreateMs"] === "number",
    inProgress:
      typeof raw["inProgressAfterCreateMs"] === "number" &&
      raw["inProgressAfterCreateMs"] <= 600_000,
    weightsApplied:
      wIn !== undefined &&
      wIn[SEED_IDS.variantCheckoutV2On] === 20_000 &&
      wIn[SEED_IDS.variantCheckoutV2Off] === 80_000,
    rollbackRestored:
      raw["terminalStatus"] === "FAILED" &&
      wRb !== undefined &&
      wRb[SEED_IDS.variantCheckoutV2On] === 0 &&
      wRb[SEED_IDS.variantCheckoutV2Off] === 100_000 &&
      raw["trackedAfterRollback"] === false,
  };

  const stamp = new Date()
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\..+$/, "")
    .replace("T", "-");
  const dir = resolve(ROOT, "docs/measurements/raw");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    resolve(dir, `cluster-m2-${stamp}.json`),
    `${JSON.stringify(
      {
        experiment: "cluster-m2",
        at: new Date().toISOString(),
        environment: {
          commit: process.env["GITHUB_SHA"] ?? null,
          geometry: "kind-calico",
          context: CONTEXT,
        },
        data: raw,
      },
      null,
      2,
    )}\n`,
  );
});

const asActor = (req: request.Test): request.Test => {
  if (actor === undefined) throw new Error("chưa đăng nhập");
  return req.set("Cookie", actor.cookies).set("X-CSRF-Token", actor.csrfToken);
};

describe("Mảnh 2 — portal-rollout-create", () => {
  it("probe pha 1 thấy workload, đối chứng âm không thấy", async () => {
    const app = request(s1Base);
    const probe = await asActor(
      app
        .post(`/api/v1/projects/${SEED_IDS.project}/rollouts/probe`)
        .send({ envId: devEnv.id, workloadName: WORKLOAD }),
    ).expect(200);
    raw["probePhase1"] = probe.body.probe;
    expect(probe.body.probe.hasSeries).toBe(true);
    expect(probe.body.probe.scrapeIntervalSec).toBeGreaterThan(0);

    const negative = await asActor(
      app
        .post(`/api/v1/projects/${SEED_IDS.project}/rollouts/probe`)
        .send({ envId: devEnv.id, workloadName: "workload-khong-ton-tai" }),
    ).expect(200);
    raw["probeNegative"] = negative.body.probe;
    expect(negative.body.probe.hasSeries).toBe(false);
  });

  it("tạo rollout: 201 PENDING, pha 2 qua, lên IN_PROGRESS ở bậc 20%", async () => {
    const app = request(s1Base);
    const created = await asActor(
      app.post(`/api/v1/projects/${SEED_IDS.project}/rollouts`).send({
        scope: "FLAG_LEVEL",
        strategy: "CANARY",
        envId: devEnv.id,
        flagEnvConfigId,
        targetingRuleId: SEED_IDS.ruleCheckoutV2,
        targetVariantId: SEED_IDS.variantCheckoutV2On,
        workloadName: WORKLOAD,
        thresholds: {
          errorRate: 0.05,
          relativeErrorRate: 1.5,
          latencyP99Ms: 500,
          minErrors: 5,
          maxConsecutiveBreaches: 2,
        },
        stepPercent: STEP_PERCENT,
        stepIntervalSeconds: 3600,
        analysisIntervalSeconds: 30,
        warmUpRequests: 100,
      }),
    ).expect(201);
    sessionId = created.body.rollout.id as string;
    raw["create"] = {
      at: new Date().toISOString(),
      status: created.body.rollout.status,
      sessionId,
    };
    expect(created.body.rollout.status).toBe("PENDING");
    const createMs = Date.now();

    // Pha 2: series ff của flag xuất hiện sau track + SDK nhận trackedFlags.
    // Cổng đăng ký tính cả hai mốc từ lúc create: ff ≤600 giây, IN_PROGRESS ≤600 giây.
    await eventually(
      async () => {
        const rows = promInstant(ffQuery());
        const v = rows[0]?.value[1];
        return v !== undefined && Number(v) > 0 ? true : undefined;
      },
      600_000 - (Date.now() - createMs),
      "series ff checkout-v2 trên Prometheus trong 600 giây sau create",
    );
    raw["ffSeenAfterCreateMs"] = Date.now() - createMs;

    const inProgress = await eventually(
      async () => {
        const row = await sessionRow();
        if (row === null) return undefined;
        raw["lastSession"] = {
          status: row.status,
          currentTrafficPercentage: String(row.currentTrafficPercentage),
          lastDecision: row.lastDecision,
        };
        return row.status === "IN_PROGRESS" ? row : undefined;
      },
      600_000 - (Date.now() - createMs),
      "rollout lên IN_PROGRESS trong 600 giây sau create",
    );
    raw["inProgressAfterCreateMs"] = Date.now() - createMs;
    expect(Number(inProgress.currentTrafficPercentage)).toBe(STEP_PERCENT);
    expect(Number(inProgress.baselinePercentage)).toBe(0);

    // Trọng số serve tính theo bucket (TOTAL_BUCKETS = 100000), không phải phần trăm:
    // bậc 20% là on 20000 / off 80000.
    const weights = await ruleWeights();
    raw["weightsAtInProgress"] = weights;
    expect(weights[SEED_IDS.variantCheckoutV2On]).toBe(20_000);
    expect(weights[SEED_IDS.variantCheckoutV2Off]).toBe(80_000);

    const events = await admin.rolloutEvent.findMany({
      where: { sessionId },
      orderBy: { createdAt: "asc" },
      select: { action: true, trafficPercentage: true, reason: true },
    });
    raw["events"] = events.map((e) => ({
      action: e.action,
      trafficPercentage: String(e.trafficPercentage),
      reason: e.reason,
    }));
    expect(events.some((e) => e.action === "PROMOTE")).toBe(true);
  });

  it("rollback: trọng số về baseline, session kết thúc, flag hết tracked", async () => {
    const app = request(s1Base);
    await asActor(
      app
        .post(
          `/api/v1/projects/${SEED_IDS.project}/rollouts/${sessionId}/actions`,
        )
        .send({ action: "ROLLBACK" }),
    ).expect(202);

    // Rollback tay đóng session FAILED (closeFailed) sau khi PATCH trọng số về baseline.
    const terminal = await eventually(
      async () => {
        const row = await sessionRow();
        if (row === null) return undefined;
        return row.status === "FAILED" ? row : undefined;
      },
      600_000,
      "session kết thúc sau rollback",
    );
    raw["terminalStatus"] = terminal.status;

    const weights = await ruleWeights();
    raw["weightsAfterRollback"] = weights;
    expect(weights[SEED_IDS.variantCheckoutV2On]).toBe(0);
    expect(weights[SEED_IDS.variantCheckoutV2Off]).toBe(100_000);

    // Gỡ tracked là việc bất đồng bộ của untracker (afterTerminal + lưới quét của S3)
    const tracked = await eventually(
      async () => {
        const row = await admin.flagEnvConfig.findUniqueOrThrow({
          where: { id: flagEnvConfigId },
          select: { isTracked: true },
        });
        return row.isTracked === false ? row : undefined;
      },
      180_000,
      "flag hết tracked sau rollback",
    );
    raw["trackedAfterRollback"] = tracked.isTracked;
    expect(tracked.isTracked).toBe(false);
    // Verdict từng phép tính ở afterAll từ các mốc đã ghi — phép chết giữa chừng vẫn
    // để lại verdict đúng phần đã đạt, không ghi ĐẠT giả.
  });
});
