import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { env, PROVIDER, SSE } from "@udp/config";
import { createPrismaClient } from "@udp/db";
import { clusterRawEnvironment, rawStamp } from "@udp/experiments";
import {
  createActiveFlag,
  createScratchProject,
  internalCall,
  issueSdkKey,
  type ScratchProject,
} from "@udp/test-support/fixture";
import {
  startFlagService,
  type RunningService,
} from "@udp/test-support/service";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * **Mảnh 3 — I34-cluster** của chương trình cụm kind + Prometheus thật: mất mạng
 * trong cluster thật (mục nợ `I34-cluster`, Đạt: "`pass = true` ở cả hai pha";
 * Không đạt: "bất kỳ lần đánh giá sai/lỗi trong lúc ngắt, hoặc không hội tụ
 * trong ngưỡng").
 *
 * Hình học đo: provider chạy trong pod (`packages/experiments/scripts/i34-pod.ts`
 * trên image `udp/sample-app:local`, mount qua ConfigMap) ở namespace env dev của
 * seed, host trỏ qua Service trong cluster
 * (`flag-service.udp.svc.cluster.local:3002`) — có DNS và kube-proxy như sổ nợ
 * đòi. Đánh giá 20 lần/giây suốt thời gian đo, mỗi lần một dòng JSON trong log
 * pod. Thay đổi giữa lúc ngắt ghi qua Service 2 writer là tiến trình cục bộ
 * trên runner (`startFlagService`, database trong cụm qua port-forward) — ngoài
 * vùng policy, đúng vai writer của harness `i34.ts` cục bộ. Hai pha, mỗi pha
 * ngắt 300 giây, thay đổi ghi sau 1/5 thời gian ngắt:
 *   - Pha 1: NetworkPolicy chặn toàn bộ egress của pod provider (Calico thả gói
 *     — thay hố đen proxy cục bộ bằng mất mạng thật), kèm xoá pod flag-service
 *     ngay sau khi áp policy để phá luồng SSE đã thiết lập: policy mới không cắt
 *     kết nối conntrack ESTABLISHED, mà provider giữ một luồng SSE dài hạn nên
 *     nhịp tim + delta vẫn qua được nếu chỉ áp policy (run 47096894356: probe
 *     xác nhận cắt nhưng provider vẫn nhận CONFIGURATION_CHANGED ở giây 60,2).
 *     Xoá pod phá luồng cũ; Deployment tự tạo pod mới nên Service 2 vẫn sống
 *     ngoài vùng policy, còn mọi kết nối lại của provider là kết nối mới và bị
 *     policy chặn — đúng mất mạng thật cho cả luồng cũ lẫn luồng mới;
 *   - Pha 2: Service 2 trong cụm chết (scale `flag-service` về 0 — Service còn
 *     DNS nhưng không còn endpoint).
 *
 * Cổng ra đăng ký trước (hồ sơ chương trình, 03/12/2026): một pha Đạt khi đồng
 * thời (1) probe trong pod xác nhận cắt mạng thật (fetch tới Service 2 thất bại
 * trong lúc ngắt, thành công trước khi ngắt và sau khi thông lại); (2) không
 * một lần đánh giá sai/lỗi nào trong lúc ngắt (lỗi, hoặc value/reason khác lần
 * đánh giá khoẻ cuối trước khi ngắt); (3) `stale` bật trong [95, 122] giây kể
 * từ mốc ngắt đã xác nhận bằng probe (đồng hồ "còn tươi" của provider được làm
 * mới mỗi nhịp tim 20 giây nên lúc ngắt đã già tới một nhịp — cửa sổ [100, 122]
 * của harness cục bộ, nới cận dưới 5 giây cho độ trễ xác nhận của probe: mốc
 * probe trễ hơn mốc thả gói thật tối đa một lần fetch hết hạn 3 giây cộng vòng
 * poll, nên stale đo từ mốc probe có thể sớm hơn tối đa 5 giây); (4) hội tụ về thay đổi đã lỡ trong
 * `pollingFallback + heartbeat × heartbeatTimeoutFactor` = 80 giây kể từ mốc
 * thông lại: lúc khôi phục hoàn tất theo cụm (pha 1: policy đã xoá khỏi API;
 * pha 2: pod Service 2 Ready trở lại theo lastTransitionTime), và probe trong
 * pod phải xác nhận mạng đã thông thật sau mốc đó. Mốc khôi phục không bao
 * giờ trễ hơn lần lật giá trị đầu tiên của provider — lật giá trị đòi đường
 * mạng đã mở, mà đường chỉ mở sau khi khôi phục hoàn tất — nên mẫu hội tụ
 * không bị tính oan là sai trong lúc ngắt (run 47104060110: mốc lấy bằng
 * probe sau vòng poll 3 giây trễ hơn lần lật 0,3 giây, 6 mẫu bị tính sai).
 * Mốc ngắt lấy theo đồng hồ của pod (`kubectl exec date`) để khớp mốc mẫu
 * trong log pod; mốc thông lại cùng đồng hồ máy chủ (pod và kubelet chung
 * đồng hồ của node kind). Không đạt phép nào thì ghi đúng không đạt kèm chẩn đoán
 * trong raw (mẫu sai đầu tiên, mốc stale/hội tụ, sự kiện provider, probe, đuôi
 * log pod) và test đỏ. Raw ghi vào `docs/measurements/raw/cluster-m3-*.json`,
 * lên artifact của job `cluster-metrics`. Mảnh này chạy bước CI riêng sau mảnh
 * 1+2 vì nó ngắt mạng và tắt Service 2.
 */

const CONTEXT = process.env["UDP_CLUSTER_KUBE_CONTEXT"] ?? "kind-udp-calico";
const ROOT = resolve(import.meta.dirname, "../../../..");
const POD_NS = "udp-demo-service-000000-dev";
const POD_NAME = "i34-harness";
const CM_NAME = "i34-harness-script";
const SECRET_NAME = "i34-harness-key";
const POLICY_NAME = "i34-cut";
const FLAG_HOST = "http://flag-service.udp.svc.cluster.local:3002";
const FLAG_KEY = "f0";
const OUTAGE_MS = 300_000;
const STALE_AFTER_SECONDS = 120;
const EVALUATE_EVERY_MS = 50;
const CONVERGE_LIMIT_MS =
  SSE.pollingFallbackMs + SSE.heartbeatMs * PROVIDER.heartbeatTimeoutFactor;
/**
 * Cửa sổ `stale` hợp lệ từ mốc ngắt xác nhận bằng probe: cận dưới của harness
 * cục bộ (`staleAfter − nhịp tim`) trừ 5 giây độ trễ xác nhận của probe (fetch
 * hết hạn 3 giây + vòng poll 0,5 giây + lập trình policy), cận trên giữ nguyên
 * vì độ trễ chỉ làm stale đo được sớm hơn, không muộn hơn. Pha 1 mốc probe nằm
 * sau lúc pod flag-service chết tối đa một lần fetch hết hạn cộng vòng poll
 * (probe chỉ chạy sau khi pod đã xoá xong) nên vẫn trong khoản 5 giây này.
 */
const STALE_MIN_SECONDS = STALE_AFTER_SECONDS - SSE.heartbeatMs / 1000 - 5;
const STALE_MAX_SECONDS = STALE_AFTER_SECONDS + 2;

const admin = createPrismaClient({
  connectionString: env.DATABASE_URL_DIRECT,
  max: 2,
  cacheKey: `__udp_prisma_cluster_m3_${randomUUID()}`,
  tlsMode: env.UDP_DB_TLS_MODE,
});

interface Sample {
  at: number;
  value: boolean;
  reason: string | null;
  stale: boolean;
  error: string | null;
}

interface PodLog {
  samples: Sample[];
  events: { at: number; event: string }[];
  tail: string;
}

const raw: Record<string, unknown> = {};
const phases: Record<string, unknown>[] = [];
let scratch: ScratchProject | undefined;
let writer: RunningService | undefined;
let configId = "";
let flagServiceReplicas = 1;
let serverKey = "";

const sleep = (ms: number): Promise<void> =>
  new Promise((r) => setTimeout(r, ms));

function kube(args: string[], input?: string): string {
  return execFileSync("kubectl", ["--context", CONTEXT, ...args], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    ...(input === undefined ? {} : { input }),
  });
}

function kubeOk(args: string[], input?: string): boolean {
  try {
    kube(args, input);
    return true;
  } catch {
    return false;
  }
}

async function eventually<T>(
  check: () => Promise<T | undefined> | T | undefined,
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

/** Đồng hồ của pod — mốc ngắt/thông lại phải cùng đồng hồ với mẫu trong log pod */
function podNow(): number {
  try {
    const out = kube([
      "exec",
      POD_NAME,
      "-n",
      POD_NS,
      "--",
      "node",
      "-e",
      "process.stdout.write(String(Date.now()))",
    ]);
    const parsed = Number(out.trim());
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  } catch {
    // exec hỏng thì dùng đồng hồ runner (cùng máy chủ với node kind)
  }
  return Date.now();
}

/**
 * Probe cắt mạng thật: fetch `/healthz` của Service 2 từ trong pod provider.
 * `kubectl exec` đi qua API server nên vẫn chạy được khi policy đang chặn —
 * chính fetch bên trong mới là thứ chịu policy/kube-proxy.
 */
function probeReachable(): boolean {
  try {
    const out = kube([
      "exec",
      POD_NAME,
      "-n",
      POD_NS,
      "--",
      "node",
      "-e",
      `fetch(${JSON.stringify(`${FLAG_HOST}/healthz`)},{signal:AbortSignal.timeout(3000)}).then(r=>{process.stdout.write("OK "+r.status)}).catch(e=>{process.stdout.write("FAIL "+String(e))})`,
    ]);
    return out.startsWith("OK");
  } catch {
    return false;
  }
}

function readPodLog(): PodLog {
  let text = "";
  try {
    text = kube(["logs", POD_NAME, "-n", POD_NS]);
  } catch {
    text = "";
  }
  const samples: Sample[] = [];
  const events: { at: number; event: string }[] = [];
  for (const line of text.split("\n")) {
    if (!line.startsWith('{"type":')) continue;
    try {
      const parsed = JSON.parse(line) as Record<string, unknown>;
      if (parsed["type"] === "sample") {
        samples.push({
          at: Number(parsed["at"]),
          value: parsed["value"] === true,
          reason:
            typeof parsed["reason"] === "string" ? parsed["reason"] : null,
          stale: parsed["stale"] === true,
          error: typeof parsed["error"] === "string" ? parsed["error"] : null,
        });
      } else if (parsed["type"] === "event") {
        events.push({
          at: Number(parsed["at"]),
          event: String(parsed["event"]),
        });
      }
    } catch {
      // dòng log của provider lẫn vào — không phải mẫu, bỏ qua
    }
  }
  samples.sort((a, b) => a.at - b.at);
  return { samples, events, tail: text.slice(-4000) };
}

const healthy = (s: Sample): boolean => s.error === null;

async function setEnabled(isEnabled: boolean): Promise<void> {
  if (writer === undefined || scratch === undefined) {
    throw new Error("writer chưa sẵn sàng");
  }
  await internalCall(
    request(writer.baseUrl).patch(`/internal/flag-envs/${configId}`),
    scratch.ownerId,
  )
    .send({ isEnabled })
    .expect(200);
}

function applyPolicy(): void {
  kube(
    ["apply", "-f", "-"],
    `apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: ${POLICY_NAME}
  namespace: ${POD_NS}
spec:
  podSelector:
    matchLabels:
      app.kubernetes.io/name: ${POD_NAME}
  policyTypes:
    - Egress
  egress: []
`,
  );
}

function deletePolicy(): void {
  kubeOk([
    "delete",
    "networkpolicy",
    POLICY_NAME,
    "-n",
    POD_NS,
    "--ignore-not-found",
  ]);
}

/**
 * Phá luồng đã thiết lập tới Service 2: xoá pod flag-service để luồng SSE dài
 * hạn của provider chết theo pod. NetworkPolicy mới không cắt kết nối
 * conntrack ESTABLISHED nên nếu không phá, nhịp tim + delta vẫn qua được
 * policy (run 47096894356). Deployment tự tạo pod mới — Service 2 vẫn sống,
 * chỉ đường từ pod provider tới nó bị policy chặn.
 */
function severEstablishedFlows(): void {
  kube([
    "delete",
    "pod",
    "-l",
    "app.kubernetes.io/name=flag-service",
    "-n",
    "udp",
    "--wait=true",
    "--timeout=120s",
  ]);
}

function scaleFlagService(replicas: number): void {
  kube([
    "scale",
    "deployment/flag-service",
    "-n",
    "udp",
    `--replicas=${String(replicas)}`,
  ]);
}

/**
 * Một pha: ngắt → probe xác nhận cắt → sau 1/5 thời gian ghi thay đổi qua writer
 * → hết giờ thông lại → probe xác nhận thông → chờ hội tụ. Mốc ngắt là lúc
 * probe xác nhận, theo đồng hồ pod; mốc thông lại là lúc khôi phục hoàn tất
 * theo cụm do heal trả về, probe xác nhận mạng đã thông sau mốc đó.
 */
async function phase(
  name: string,
  cut: () => Promise<void>,
  // heal trả mốc thông lại theo đồng hồ pod: lúc khôi phục hoàn tất theo cụm
  // (pha 1: policy đã xoá khỏi API; pha 2: pod Service 2 Ready trở lại). Mốc
  // này không bao giờ trễ hơn lần lật giá trị đầu tiên của provider, vì lật
  // giá trị đòi đường mạng đã mở thật, mà đường chỉ mở sau mốc khôi phục —
  // lấy mốc bằng probe xác nhận sau vòng poll thì mốc trễ hơn lúc mạng thông
  // thật và mẫu đã hội tụ bị tính oan là sai trong lúc ngắt (run 47104060110:
  // provider lật ở giây 306,6, mốc probe ở ~306,9, 6 mẫu bị tính sai).
  heal: () => Promise<number>,
  enableTo: boolean,
): Promise<Record<string, unknown>> {
  await sleep(10_000);
  const beforeLog = readPodLog();
  const before = beforeLog.samples.at(-1);
  if (before === undefined || !healthy(before)) {
    throw new Error(
      `${name}: chưa có đánh giá khoẻ trước khi ngắt (mẫu cuối: ${JSON.stringify(before ?? null)})`,
    );
  }
  const probeBefore = probeReachable();

  await cut();
  // Vòng poll chặt (0,5 giây) để mốc ngắt xác nhận sát mốc thả gói thật nhất có thể
  const cutDeadline = Date.now() + 60_000;
  while (probeReachable()) {
    if (Date.now() > cutDeadline) {
      throw new Error(
        `${name}: probe trong pod vẫn tới được Service 2 sau 60 giây ngắt`,
      );
    }
    await sleep(500);
  }
  const cutAt = podNow();

  await sleep(OUTAGE_MS / 5);
  const flipAt = podNow();
  await setEnabled(enableTo);
  const elapsed = podNow() - cutAt;
  await sleep(Math.max(0, OUTAGE_MS - elapsed));

  const healAt = await heal();
  // Probe vẫn phải xác nhận mạng đã thông thật sau mốc khôi phục; probe là
  // bằng chứng khôi phục, không còn là mốc thời gian (xem chú thích ở heal).
  await eventually(
    () => (probeReachable() ? true : undefined),
    120_000,
    `${name}: probe trong pod chưa tới lại được Service 2 sau khi thông`,
  );

  const converged = (s: Sample): boolean =>
    healthy(s) &&
    (enableTo ? s.reason !== "DISABLED" : s.reason === "DISABLED");
  const deadline = Date.now() + CONVERGE_LIMIT_MS * 2;
  for (;;) {
    const { samples } = readPodLog();
    if (samples.some((s) => s.at >= healAt && converged(s))) break;
    if (Date.now() > deadline) break;
    await sleep(3_000);
  }

  const { samples, events } = readPodLog();
  const during = samples.filter((s) => s.at >= cutAt && s.at < healAt);
  const wrong = during.filter(
    (s) =>
      !healthy(s) || s.value !== before.value || s.reason !== before.reason,
  );
  const firstStale = during.find((s) => s.stale);
  const convergedAt = samples.find((s) => s.at >= healAt && converged(s))?.at;
  const staleSeconds =
    firstStale === undefined ? undefined : (firstStale.at - cutAt) / 1000;
  const convergedSeconds =
    convergedAt === undefined ? undefined : (convergedAt - healAt) / 1000;
  const round1 = (v: number | undefined): number | null =>
    v === undefined ? null : Math.round(v * 10) / 10;

  const result: Record<string, unknown> = {
    phase: name,
    pass:
      probeBefore &&
      wrong.length === 0 &&
      staleSeconds !== undefined &&
      staleSeconds >= STALE_MIN_SECONDS &&
      staleSeconds <= STALE_MAX_SECONDS &&
      convergedSeconds !== undefined &&
      convergedSeconds * 1000 <= CONVERGE_LIMIT_MS,
    outageSeconds: OUTAGE_MS / 1000,
    probeBeforeCut: probeBefore,
    cutVerifiedByProbe: true,
    restoreVerifiedByProbe: true,
    flipAfterCutSeconds: round1((flipAt - cutAt) / 1000),
    evaluationsDuringOutage: during.length,
    wrongOrErrorDuringOutage: wrong.length,
    firstWrong: wrong[0] ?? null,
    staleAfterSeconds: round1(staleSeconds),
    convergedAfterRestoreSeconds: round1(convergedSeconds),
    convergeLimitSeconds: CONVERGE_LIMIT_MS / 1000,
    events: events
      .filter((e) => e.at >= cutAt)
      .map((e) => ({ t: round1((e.at - cutAt) / 1000), event: e.event })),
  };
  console.log(JSON.stringify(result));
  phases.push(result);
  return result;
}

beforeAll(async () => {
  scratch = await createScratchProject(admin, "exp-i34c");
  writer = await startFlagService();
  const flag = await createActiveFlag(writer.baseUrl, scratch.ownerId, {
    projectId: scratch.projectId,
    key: FLAG_KEY,
    flagType: "BOOLEAN",
  });
  const config = await admin.flagEnvConfig.findFirstOrThrow({
    where: {
      flagId: flag.body.flag.id as string,
      environmentId: scratch.environmentId,
    },
    select: { id: true },
  });
  configId = config.id;
  await setEnabled(true);
  serverKey = await issueSdkKey(admin, {
    environmentId: scratch.environmentId,
    keyType: "SERVER",
    createdById: scratch.ownerId,
  });

  flagServiceReplicas = Number(
    kube([
      "get",
      "deployment/flag-service",
      "-n",
      "udp",
      "-o",
      "jsonpath={.spec.replicas}",
    ]).trim(),
  );
  if (!Number.isFinite(flagServiceReplicas) || flagServiceReplicas < 1) {
    flagServiceReplicas = 1;
  }

  deletePolicy();
  kubeOk(["delete", "pod", POD_NAME, "-n", POD_NS, "--ignore-not-found"]);
  kubeOk(["delete", "configmap", CM_NAME, "-n", POD_NS, "--ignore-not-found"]);
  kubeOk(["delete", "secret", SECRET_NAME, "-n", POD_NS, "--ignore-not-found"]);

  const scriptPath = join(ROOT, "packages/experiments/scripts/i34-pod.ts");
  readFileSync(scriptPath, "utf8");
  kube([
    "create",
    "configmap",
    CM_NAME,
    "-n",
    POD_NS,
    `--from-file=i34-pod.ts=${scriptPath}`,
  ]);
  kube(
    ["apply", "-f", "-"],
    `apiVersion: v1
kind: Secret
metadata:
  name: ${SECRET_NAME}
  namespace: ${POD_NS}
stringData:
  UDP_SDK_KEY: ${JSON.stringify(serverKey)}
`,
  );
  kube(
    ["apply", "-f", "-"],
    `apiVersion: v1
kind: Pod
metadata:
  name: ${POD_NAME}
  namespace: ${POD_NS}
  labels:
    app.kubernetes.io/name: ${POD_NAME}
spec:
  restartPolicy: Never
  enableServiceLinks: false
  securityContext:
    runAsNonRoot: true
    runAsUser: 1000
  containers:
    - name: ${POD_NAME}
      # Tag local là image kind load vào node (IMAGE_TAG ở deploy/src/cluster.ts);
      # thiếu tag sẽ thành docker.io/...:latest và bị từ chối kéo (run 47086751262).
      image: udp/sample-app:local
      imagePullPolicy: Never
      command:
        - node
        - --import
        - tsx
        - /repo/apps/sample-app/i34-harness/i34-pod.ts
      env:
        - name: UDP_FLAG_HOST
          value: ${FLAG_HOST}
        - name: UDP_SDK_KEY
          valueFrom:
            secretKeyRef:
              name: ${SECRET_NAME}
              key: UDP_SDK_KEY
        - name: I34_FLAG_KEY
          value: ${FLAG_KEY}
        - name: I34_STALE_AFTER_SECONDS
          value: "${String(STALE_AFTER_SECONDS)}"
        - name: I34_EVALUATE_EVERY_MS
          value: "${String(EVALUATE_EVERY_MS)}"
      volumeMounts:
        - name: harness
          mountPath: /repo/apps/sample-app/i34-harness
          readOnly: true
      resources:
        requests:
          cpu: 50m
          memory: 128Mi
        limits:
          memory: 384Mi
      securityContext:
        allowPrivilegeEscalation: false
  volumes:
    - name: harness
      configMap:
        name: ${CM_NAME}
`,
  );
  kube([
    "wait",
    "--for=condition=Ready",
    `pod/${POD_NAME}`,
    "-n",
    POD_NS,
    "--timeout=180s",
  ]);

  await eventually(
    () => {
      const { samples } = readPodLog();
      const last = samples.at(-1);
      return samples.length >= 200 && last !== undefined && healthy(last)
        ? true
        : undefined;
    },
    180_000,
    "pod provider chưa có mẫu đánh giá khoẻ",
  );
  raw["probeBeforeAll"] = probeReachable();
  if (raw["probeBeforeAll"] !== true) {
    throw new Error("probe trong pod không tới được Service 2 trước khi đo");
  }
  raw["geometry"] = {
    podNamespace: POD_NS,
    podName: POD_NAME,
    flagHost: FLAG_HOST,
    writer:
      "Service 2 tiến trình cục bộ trên runner (startFlagService), database trong cụm qua port-forward — ngoài vùng policy",
    flagServiceReplicas,
  };
  raw["method"] = {
    evaluateEveryMs: EVALUATE_EVERY_MS,
    staleAfterSeconds: STALE_AFTER_SECONDS,
    staleWindowSeconds: [STALE_MIN_SECONDS, STALE_MAX_SECONDS],
    convergeLimitSeconds: CONVERGE_LIMIT_MS / 1000,
    outageSeconds: OUTAGE_MS / 1000,
    change:
      "ghi qua writer sau 1/5 thời gian ngắt; mốc ngắt là lúc probe trong pod xác nhận cắt, mốc thông lại là lúc khôi phục hoàn tất theo cụm (pha 1 policy đã xoá khỏi API, pha 2 pod Service 2 Ready trở lại) và probe xác nhận mạng đã thông sau mốc đó, theo đồng hồ pod/node",
    phase1Cut:
      "NetworkPolicy egress deny-all + xoá pod flag-service phá luồng SSE đã thiết lập (policy không cắt conntrack ESTABLISHED); Deployment tự tạo pod mới, kết nối lại bị policy chặn",
    wrong: "lỗi, hoặc value/reason khác lần đánh giá khoẻ cuối trước khi ngắt",
  };
});

afterAll(async () => {
  const cleanupErrors: string[] = [];
  const attempt = async (
    label: string,
    run: () => Promise<void> | void,
  ): Promise<void> => {
    try {
      await run();
    } catch (e) {
      cleanupErrors.push(
        `${label}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  };

  await attempt("chụp đuôi log pod", () => {
    // Đuôi log vào raw/artifact: che SDK key nếu provider có lỡ in ra (INV-23.3)
    raw["podLogTail"] =
      serverKey === ""
        ? readPodLog().tail
        : readPodLog().tail.replaceAll(serverKey, "[redacted]");
  });
  await attempt("gỡ NetworkPolicy", () => {
    deletePolicy();
  });
  await attempt("khôi phục flag-service", async () => {
    scaleFlagService(flagServiceReplicas);
    kube([
      "rollout",
      "status",
      "deployment/flag-service",
      "-n",
      "udp",
      "--timeout=180s",
    ]);
  });
  await attempt("xoá pod + ConfigMap + Secret", () => {
    kubeOk(["delete", "pod", POD_NAME, "-n", POD_NS, "--ignore-not-found"]);
    kubeOk([
      "delete",
      "configmap",
      CM_NAME,
      "-n",
      POD_NS,
      "--ignore-not-found",
    ]);
    kubeOk([
      "delete",
      "secret",
      SECRET_NAME,
      "-n",
      POD_NS,
      "--ignore-not-found",
    ]);
  });
  await attempt("dừng writer", async () => {
    await writer?.stop();
  });
  await attempt("xoá project scratch", async () => {
    await scratch?.dispose();
  });
  await admin.$disconnect();

  raw["phases"] = phases;
  raw["pass"] = phases.length === 2 && phases.every((p) => p["pass"] === true);
  raw["cleanupErrors"] = cleanupErrors;

  const at = new Date();
  const dir = resolve(ROOT, "docs/measurements/raw");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    resolve(dir, `cluster-m3-${rawStamp(at)}.json`),
    `${JSON.stringify(
      {
        experiment: "cluster-m3",
        at: at.toISOString(),
        environment: clusterRawEnvironment("kind-calico", CONTEXT),
        data: raw,
      },
      null,
      2,
    )}\n`,
  );
});

describe("Mảnh 3 — I34-cluster", () => {
  it("pha 1: NetworkPolicy chặn egress — fail-static giữ giá trị cuối, stale đúng cửa sổ, hội tụ sau khi gỡ policy", async () => {
    const result = await phase(
      "NetworkPolicy chặn egress của pod provider",
      async () => {
        applyPolicy();
        severEstablishedFlows();
      },
      async () => {
        deletePolicy();
        // Mốc thông lại: policy đã xoá khỏi API. Dataplane gỡ luật sau mốc
        // này và provider chỉ lật giá trị được sau khi dataplane mở, nên mốc
        // không bao giờ trễ hơn lần lật đầu tiên.
        return podNow();
      },
      false,
    );
    expect(result["pass"]).toBe(true);
  });

  it("pha 2: Service 2 trong cụm chết — fail-static giữ giá trị cuối, stale đúng cửa sổ, hội tụ khi Service 2 trở lại", async () => {
    const result = await phase(
      "Service 2 chết (scale flag-service về 0)",
      async () => {
        scaleFlagService(0);
        kube([
          "wait",
          "--for=delete",
          "pod",
          "-l",
          "app.kubernetes.io/name=flag-service",
          "-n",
          "udp",
          "--timeout=120s",
        ]);
      },
      async () => {
        scaleFlagService(flagServiceReplicas);
        kube([
          "rollout",
          "status",
          "deployment/flag-service",
          "-n",
          "udp",
          "--timeout=180s",
        ]);
        // Mốc thông lại: lúc pod Service 2 Ready trở lại theo
        // lastTransitionTime của điều kiện Ready (kubelet ghi, cùng đồng hồ
        // máy chủ với pod provider). Provider chỉ lật giá trị được sau khi
        // endpoint lan tới kube-proxy và nó kết nối lại, tức sau mốc này.
        const readyAtRaw = kube([
          "get",
          "pod",
          "-l",
          "app.kubernetes.io/name=flag-service",
          "-n",
          "udp",
          "-o",
          'jsonpath={.items[0].status.conditions[?(@.type=="Ready")].lastTransitionTime}',
        ]).trim();
        const readyAt = Date.parse(readyAtRaw);
        return Number.isFinite(readyAt) && readyAt > 0 ? readyAt : podNow();
      },
      true,
    );
    expect(result["pass"]).toBe(true);
  });
});
