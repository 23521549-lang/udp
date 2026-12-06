import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { request } from "node:https";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { clusterRawEnvironment, rawStamp } from "@udp/experiments";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SYSTEM_NAMESPACE } from "../src/calico-cluster.js";
import {
  CT2_TAG,
  ENV_NAMESPACE,
  IMAGE_REPOSITORY,
  KYVERNO_CONTEXT,
  OTHER_REPOSITORY,
  OTHER_TAG,
  POLICY_NAME,
  PROJECT_ANNOTATION,
  PULL_SECRET,
  REGISTRY_HOST,
  REGISTRY_USER,
  SIGNED_TAG,
  UNSIGNED_TAG,
  policyResultsForPod,
  type PolicyReportLike,
} from "../src/kyverno-cluster.js";
import { eventually } from "../e2e/support.js";

/**
 * **Mảnh 5 — kyverno-admission-real** của chương trình cụm kind + Prometheus thật: chữ ký image
 * kiểm lúc tạo pod trên cụm có registry thật (sổ nợ `kyverno-admission-real`).
 *
 * Cổng ra (đăng ký trước, đúng tiêu chí Đạt của sổ nợ): (1) pod image đã ký không vi phạm
 * (CT-1: Kyverno xác minh được chữ ký cosign không Rekor khi `insecureIgnoreTlog`/
 * `insecureIgnoreSCT` bật); (2) pod image chưa ký đúng một vi phạm `udp-require-signed-images`;
 * (3) image chưa ký ở `initContainers` sinh vi phạm; (4) `kubectl debug` thêm ephemeral
 * container chưa ký sinh vi phạm; (5) image của project khác trên cùng registry không vi phạm;
 * (6) `spec` của Deployment (và pod của nó) không đổi sau khi pod được nhận. CT-2: bỏ
 * `udp-registry-pull` ở namespace Kyverno thì Kyverno không kéo được chữ ký từ registry riêng tư
 * — bằng chứng chịu lực là vi phạm hoặc kết quả error 401 (đo thật vòng 1: error 401, không phải
 * fail); khôi phục Secret thì đánh giá lại thật và bằng chứng đó hết.
 *
 * Ký bằng đúng đường sản phẩm: đoạn shell của `sign-script.ts` qua `signing-e2e.ts sign`
 * (bundle Sigstore v0.3 qua referrers + chữ ký tương thích simple-signing ở tag `.sig`,
 * annotation `dev.udp.project=udp-e2e`), khoá tệp của lượt thay KMS như job `signing-e2e`.
 * Pod tham chiếu image bằng digest để phép đo chấm đường chữ ký; riêng ô 6 dùng tag để quan
 * sát `mutateDigest: false` có thật sự giữ nguyên `spec` hay không.
 *
 * Không đạt: ghi đúng không đạt kèm thông báo của Kyverno trong raw — tuyệt đối không nới
 * `validationConfigurations.required`; `spec` đổi là lỗi chặn đường (mutateDigest chưa hiệu
 * lực), phải sửa trước mọi thứ. Raw ghi vào `docs/measurements/raw/cluster-m5-*.json`.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const DIR =
  process.env["UDP_KYVERNO_DIR"] ?? join(tmpdir(), "udp-kyverno-cluster");
const REGISTRY_DIR = join(DIR, "registry");
const KEYS_DIR = join(DIR, "keys");
const CA_CRT = join(REGISTRY_DIR, "ca.crt");
const DOCKER_CONFIG_DIR = join(DIR, "docker-config");

const SIGNED_POD = "m5-signed";
const UNSIGNED_POD = "m5-unsigned";
const INIT_POD = "m5-init";
const OTHER_POD = "m5-other";
const CT2_POD = "m5-ct2";
const DEPLOYMENT = "m5-deploy";

const gate: Record<string, unknown> = {};
const digests = { signed: "", unsigned: "", ct2: "", other: "" };
let ct2PhaseA: Record<string, unknown> = {};
/** Độ trễ vi phạm đầu tiên của ô 2 — ô 5 chờ ít nhất chừng này mới kết luận "không vi phạm" */
let cell2LatencyMs = 0;

function kubeJson<T>(args: readonly string[]): T {
  const raw = execFileSync(
    "kubectl",
    ["--context", KYVERNO_CONTEXT, ...args, "-o", "json"],
    { encoding: "utf8", timeout: 60_000 },
  );
  return JSON.parse(raw) as T;
}

function kube(args: readonly string[], input?: string): string {
  return execFileSync("kubectl", ["--context", KYVERNO_CONTEXT, ...args], {
    encoding: "utf8",
    timeout: 300_000,
    ...(input === undefined ? {} : { input }),
  });
}

function kubeOk(args: readonly string[]): boolean {
  const result = spawnSync("kubectl", ["--context", KYVERNO_CONTEXT, ...args], {
    encoding: "utf8",
    timeout: 60_000,
  });
  return result.status === 0;
}

async function sleep(ms: number): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

/** GET registry API của lượt (TLS bằng CA lượt, auth htpasswd lượt) */
async function registryGet(
  path: string,
  accept: string,
): Promise<{ status: number; headers: Record<string, unknown>; body: string }> {
  const password = readFileSync(
    join(REGISTRY_DIR, "registry-password.txt"),
    "utf8",
  );
  const ca = readFileSync(CA_CRT);
  return new Promise((resolvePromise, reject) => {
    const req = request(
      {
        host: "kind-registry",
        port: 5000,
        path,
        method: "GET",
        ca,
        auth: `${REGISTRY_USER}:${password}`,
        headers: { Accept: accept },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          resolvePromise({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

async function manifestDigest(repoPath: string, tag: string): Promise<string> {
  const res = await registryGet(
    `/v2/${repoPath}/manifests/${tag}`,
    "application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json",
  );
  const digest = res.headers["docker-content-digest"];
  if (res.status !== 200 || typeof digest !== "string") {
    throw new Error(
      `registry trả ${String(res.status)} cho manifest ${repoPath}:${tag}, digest=${String(digest)}`,
    );
  }
  return digest;
}

/** Bằng chứng hai dạng chữ ký đã nằm trên registry: referrer bundle + tag `.sig` tương thích */
async function signatureEvidence(
  repoPath: string,
  digest: string,
): Promise<{ referrers: number; sigTagPresent: boolean }> {
  const ref = await registryGet(
    `/v2/${repoPath}/referrers/${digest}`,
    "application/vnd.oci.image.index.v1+json",
  );
  let referrers = 0;
  if (ref.status === 200) {
    const parsed = JSON.parse(ref.body) as { manifests?: unknown[] };
    referrers = parsed.manifests?.length ?? 0;
  }
  const tags = await registryGet(
    `/v2/${repoPath}/tags/list`,
    "application/json",
  );
  const sigTag = `sha256-${digest.slice("sha256:".length)}.sig`;
  const sigTagPresent =
    tags.status === 200 &&
    ((JSON.parse(tags.body) as { tags?: string[] }).tags ?? []).includes(
      sigTag,
    );
  return { referrers, sigTagPresent };
}

function signingEnv(): Record<string, string> {
  return {
    ...process.env,
    UDP_TMP: KEYS_DIR,
    UDP_KEY: join(KEYS_DIR, "cosign.key"),
    UDP_COMMIT:
      process.env["GITHUB_SHA"] ??
      execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: ROOT,
        encoding: "utf8",
      }).trim(),
    UDP_RUN: process.env["GITHUB_RUN_ID"] ?? "local",
    UDP_PROJECT: PROJECT_ANNOTATION,
    COSIGN_PASSWORD: "",
    DOCKER_CONFIG: DOCKER_CONFIG_DIR,
    SSL_CERT_FILE: CA_CRT,
  };
}

/** cosign + oras + signing-config trong thư mục khoá — tải bằng đúng đoạn của pipeline nếu thiếu */
function ensureTools(): void {
  const needed = ["cosign", "oras", "signing-config.json"].map((name) =>
    join(KEYS_DIR, name),
  );
  if (needed.every((path) => existsSync(path))) return;
  const script = execFileSync(
    "pnpm",
    [
      "--filter",
      "@udp/core-backend",
      "exec",
      "tsx",
      "scripts/signing-e2e.ts",
      "tools",
    ],
    { cwd: ROOT, encoding: "utf8", timeout: 120_000 },
  );
  const file = join(KEYS_DIR, "tools.sh");
  writeFileSync(file, script);
  const result = spawnSync("bash", ["-eu", file], {
    encoding: "utf8",
    timeout: 180_000,
    env: signingEnv(),
  });
  if (result.status !== 0) {
    throw new Error(`tải công cụ ký hỏng: ${result.stderr}`);
  }
}

/**
 * Ký một digest bằng đúng đoạn shell của pipeline (bundle + chữ ký tương thích, annotation đủ
 * bộ sản phẩm). Trả sha256 của bundle để raw truy được chữ ký nào đã đo.
 */
function signImage(tag: string, digest: string): string {
  const script = execFileSync(
    "pnpm",
    [
      "--filter",
      "@udp/core-backend",
      "exec",
      "tsx",
      "scripts/signing-e2e.ts",
      "sign",
    ],
    {
      cwd: ROOT,
      encoding: "utf8",
      timeout: 120_000,
      env: { ...process.env, UDP_PROJECT: PROJECT_ANNOTATION },
    },
  );
  const file = join(KEYS_DIR, `sign-${tag}.sh`);
  writeFileSync(file, script);
  const result = spawnSync("bash", ["-eu", file], {
    encoding: "utf8",
    timeout: 300_000,
    env: {
      ...signingEnv(),
      UDP_IMAGE: IMAGE_REPOSITORY,
      UDP_DIGEST: digest,
    },
  });
  if (result.status !== 0) {
    throw new Error(
      `ký ${IMAGE_REPOSITORY}@${digest} hỏng:\n${result.stdout}\n${result.stderr}`,
    );
  }
  const bundle = join(KEYS_DIR, "signature.json");
  copyFileSync(bundle, join(KEYS_DIR, `bundle-${tag}.json`));
  return createHash("sha256").update(readFileSync(bundle)).digest("hex");
}

/**
 * cosign verify tại chỗ — tách lỗi harness (chữ ký hỏng) khỏi lỗi Kyverno (CT-1). Hai cờ
 * ignore khớp `insecureIgnoreTlog`/`insecureIgnoreSCT` của attestor: chữ ký không Rekor nên
 * không có tlog/SCT để kiểm, và phép tự kiểm phải chấm đúng thứ Kyverno sẽ chấm.
 */
function cosignVerify(ref: string): boolean {
  const result = spawnSync(
    join(KEYS_DIR, "cosign"),
    [
      "verify",
      "--key",
      join(KEYS_DIR, "cosign.pub"),
      "--insecure-ignore-tlog",
      "--insecure-ignore-sct",
      ref,
    ],
    { encoding: "utf8", timeout: 120_000, env: signingEnv() },
  );
  return result.status === 0;
}

interface ContainerSpec {
  name: string;
  image: string;
  command: string[];
}

function container(name: string, image: string, command: string[]): unknown {
  return {
    name,
    image,
    command,
    resources: {
      requests: { cpu: "10m", memory: "16Mi" },
      limits: { cpu: "100m", memory: "64Mi" },
    },
  };
}

function applyPod(
  name: string,
  containers: ContainerSpec[],
  initContainers: ContainerSpec[] = [],
): void {
  const manifest = {
    apiVersion: "v1",
    kind: "Pod",
    metadata: { name, namespace: ENV_NAMESPACE, labels: { app: name } },
    spec: {
      restartPolicy: "Never",
      imagePullSecrets: [{ name: PULL_SECRET }],
      ...(initContainers.length === 0
        ? {}
        : {
            initContainers: initContainers.map((c) =>
              container(c.name, c.image, c.command),
            ),
          }),
      containers: containers.map((c) => container(c.name, c.image, c.command)),
    },
  };
  kube(["apply", "-f", "-"], JSON.stringify(manifest));
  kube([
    "wait",
    "--for=condition=Ready",
    `pod/${name}`,
    "-n",
    ENV_NAMESPACE,
    "--timeout=240s",
  ]);
}

interface PolicyReportList {
  items: PolicyReportLike[];
}

/**
 * Kết quả `error` do Kyverno không xác thực được với registry (401) — bằng chứng chịu lực của
 * CT-2 pha A. Đo thật vòng 1 (run 47311668645): bỏ Secret ở namespace Kyverno thì Kyverno không
 * kéo được manifest và sinh `error` chứ không sinh `fail` — Secret chịu lực thật, nhưng hệ quả
 * là error + `failurePolicy: Ignore`, xấu hơn tiền đề "thành vi phạm" của đăng ký gốc.
 */
function registryAuthErrors(
  results: ReturnType<typeof policyResultsForPod>,
): typeof results.others {
  return results.others.filter(
    (r) =>
      r.result === "error" &&
      /401|unauthorized|authentication required/i.test(r.message ?? ""),
  );
}

function ivp(podName: string): ReturnType<typeof policyResultsForPod> {
  const reports = kubeJson<PolicyReportList>([
    "get",
    "policyreport",
    "-n",
    ENV_NAMESPACE,
  ]);
  return policyResultsForPod(
    reports.items,
    POLICY_NAME,
    podName,
    ENV_NAMESPACE,
  );
}

const sleepCommand = ["sleep", "3600"];

beforeAll(async () => {
  const repoPath = IMAGE_REPOSITORY.slice(REGISTRY_HOST.length + 1);
  const otherPath = OTHER_REPOSITORY.slice(REGISTRY_HOST.length + 1);
  digests.signed = await manifestDigest(repoPath, SIGNED_TAG);
  digests.unsigned = await manifestDigest(repoPath, UNSIGNED_TAG);
  digests.ct2 = await manifestDigest(repoPath, CT2_TAG);
  digests.other = await manifestDigest(otherPath, OTHER_TAG);
  for (const [name, digest] of Object.entries(digests)) {
    expect(digest, `digest ${name}`).toMatch(/^sha256:[0-9a-f]{64}$/);
  }
  // Ba digest trong repository của project phải khác nhau, không thì các ô chấm lẫn đường
  expect(new Set([digests.signed, digests.unsigned, digests.ct2]).size).toBe(3);

  mkdirSync(DOCKER_CONFIG_DIR, { recursive: true });
  chmodSync(DOCKER_CONFIG_DIR, 0o700);
  copyFileSync(
    join(REGISTRY_DIR, "dockerconfig.json"),
    join(DOCKER_CONFIG_DIR, "config.json"),
  );
  chmodSync(join(DOCKER_CONFIG_DIR, "config.json"), 0o600);

  ensureTools();
  const bundleSha256 = signImage(SIGNED_TAG, digests.signed);
  const signedRef = `${IMAGE_REPOSITORY}@${digests.signed}`;
  const unsignedRef = `${IMAGE_REPOSITORY}@${digests.unsigned}`;
  const evidence = await signatureEvidence(repoPath, digests.signed);
  gate["images"] = {
    signed: {
      ref: signedRef,
      digest: digests.signed,
      bundleSha256,
      ...evidence,
      cosignVerify: cosignVerify(signedRef),
    },
    unsigned: {
      ref: unsignedRef,
      digest: digests.unsigned,
      cosignVerify: cosignVerify(unsignedRef),
    },
    ct2: { digest: digests.ct2 },
    other: {
      ref: `${OTHER_REPOSITORY}@${digests.other}`,
      digest: digests.other,
    },
  };
  // Chữ ký harness tạo phải hợp lệ theo chính cosign trước khi chấm Kyverno (CT-1)
  expect(evidence.referrers).toBeGreaterThanOrEqual(1);
  expect(evidence.sigTagPresent).toBe(true);
  expect(cosignVerify(signedRef)).toBe(true);
  expect(cosignVerify(unsignedRef)).toBe(false);
});

afterAll(() => {
  try {
    applyPullSecretSystem();
  } catch {
    // Raw vẫn phải ghi dù khôi phục Secret hỏng — cổng đã chấm xong ở các test trên
  }
  try {
    kube([
      "delete",
      "pod",
      SIGNED_POD,
      UNSIGNED_POD,
      INIT_POD,
      OTHER_POD,
      CT2_POD,
      "-n",
      ENV_NAMESPACE,
      "--ignore-not-found",
      "--wait=false",
    ]);
    kube([
      "delete",
      "deployment",
      DEPLOYMENT,
      "-n",
      ENV_NAMESPACE,
      "--ignore-not-found",
      "--wait=false",
    ]);
  } catch {
    // Dọn dẹp hỏng không được che raw
  }
  const at = new Date();
  const dir = resolve(ROOT, "docs/measurements/raw");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    resolve(dir, `cluster-m5-${rawStamp(at)}.json`),
    `${JSON.stringify(
      {
        experiment: "cluster-m5",
        at: at.toISOString(),
        environment: clusterRawEnvironment("kind-kyverno", KYVERNO_CONTEXT),
        data: gate,
      },
      null,
      2,
    )}\n`,
  );
});

/** Khôi phục `udp-registry-pull` ở namespace Kyverno — đúng đường `applyPullSecrets` của dựng cụm */
function applyPullSecretSystem(): void {
  const dockerConfig = readFileSync(
    join(REGISTRY_DIR, "dockerconfig.json"),
    "utf8",
  );
  const manifest = {
    apiVersion: "v1",
    kind: "Secret",
    metadata: { name: PULL_SECRET, namespace: SYSTEM_NAMESPACE },
    type: "kubernetes.io/dockerconfigjson",
    data: {
      ".dockerconfigjson": Buffer.from(dockerConfig, "utf8").toString("base64"),
    },
  };
  const file = join(DIR, "pull-secret-restore.json");
  writeFileSync(file, JSON.stringify(manifest), { mode: 0o600 });
  chmodSync(file, 0o600);
  try {
    kube([
      "apply",
      "--server-side",
      "--force-conflicts",
      "--field-manager=udp-deploy",
      "-f",
      file,
    ]);
  } finally {
    rmSync(file, { force: true });
  }
}

describe("Mảnh 5 — chữ ký image kiểm lúc tạo pod trên cụm có registry thật", () => {
  it("ô 1 (CT-1): pod image đã ký không vi phạm", async () => {
    const startedAt = Date.now();
    applyPod(SIGNED_POD, [
      {
        name: "main",
        image: `${IMAGE_REPOSITORY}@${digests.signed}`,
        command: sleepCommand,
      },
    ]);
    // Tiêu chí của sổ nợ là "không vi phạm" sau khi pod đã được đánh giá. Kết quả pass của
    // policy là bằng chứng đánh giá mạnh nhất; nếu Kyverno chỉ báo fail (không phát pass cho
    // IVP) thì report có mặt + 0 fail bền qua cửa sổ 120 giây (vi phạm của M4 xuất hiện sau
    // ~10 giây) cũng chứng minh đã đánh giá mà không vi phạm. Raw ghi rõ pass có xuất hiện
    // hay không thay vì để cổng đỏ vì một giả định về hình dạng report.
    const settled = await eventually(
      () => {
        const results = ivp(SIGNED_POD);
        if (results.fails.length > 0) return results;
        if (results.passes.length >= 1) return results;
        return results.reportFound && Date.now() - startedAt >= 120_000
          ? results
          : undefined;
      },
      300_000,
      `đánh giá của ${POLICY_NAME} cho pod ${SIGNED_POD}`,
    );
    await sleep(20_000);
    const again = ivp(SIGNED_POD);
    gate["cell1Signed"] = {
      settled,
      again,
      passObserved: again.passes.length >= 1,
    };
    expect(again.reportFound).toBe(true);
    expect(again.fails).toEqual([]);
  });

  it("ô 2: pod image chưa ký đúng một vi phạm", async () => {
    const startedAt = Date.now();
    applyPod(UNSIGNED_POD, [
      {
        name: "main",
        image: `${IMAGE_REPOSITORY}@${digests.unsigned}`,
        command: sleepCommand,
      },
    ]);
    await eventually(
      () => {
        const results = ivp(UNSIGNED_POD);
        return results.fails.length >= 1 ? results : undefined;
      },
      300_000,
      `vi phạm ${POLICY_NAME} cho pod ${UNSIGNED_POD}`,
    );
    cell2LatencyMs = Date.now() - startedAt;
    await sleep(20_000);
    const again = ivp(UNSIGNED_POD);
    gate["cell2Unsigned"] = { latencyMs: cell2LatencyMs, results: again };
    expect(again.fails).toHaveLength(1);
    // Thông báo của biểu thức containers mang tiền tố danh sách; không neo đầu chuỗi vì
    // Kyverno có thể đặt chi tiết kiểm chữ ký trước thông báo của biểu thức. Hai tiền tố còn
    // lại đều chứa "containers:" nên phải loại trừ tường minh cả hai
    expect(again.fails[0]?.message ?? "").toContain("containers:");
    expect(again.fails[0]?.message ?? "").not.toContain("initContainers:");
    expect(again.fails[0]?.message ?? "").not.toContain("ephemeralContainers:");
  });

  it("ô 3: image chưa ký ở initContainers sinh vi phạm đúng danh sách đó", async () => {
    applyPod(
      INIT_POD,
      [
        {
          name: "main",
          image: `${IMAGE_REPOSITORY}@${digests.signed}`,
          command: sleepCommand,
        },
      ],
      [
        {
          name: "init",
          image: `${IMAGE_REPOSITORY}@${digests.unsigned}`,
          command: ["true"],
        },
      ],
    );
    await eventually(
      () => {
        const results = ivp(INIT_POD);
        return results.fails.length >= 1 ? results : undefined;
      },
      300_000,
      `vi phạm ${POLICY_NAME} cho pod ${INIT_POD}`,
    );
    await sleep(20_000);
    const again = ivp(INIT_POD);
    gate["cell3InitContainers"] = again;
    expect(again.fails).toHaveLength(1);
    expect(again.fails[0]?.message ?? "").toContain("initContainers:");
  });

  it("ô 4: kubectl debug thêm ephemeral container chưa ký sinh vi phạm", async () => {
    const unsignedRef = `${IMAGE_REPOSITORY}@${digests.unsigned}`;
    kube([
      "debug",
      `pod/${SIGNED_POD}`,
      "-n",
      ENV_NAMESPACE,
      `--image=${unsignedRef}`,
      "--container=m5-debug",
      "--",
      "sleep",
      "3600",
    ]);
    const pod = kubeJson<{
      spec: { ephemeralContainers?: { name: string; image: string }[] };
    }>(["get", `pod/${SIGNED_POD}`, "-n", ENV_NAMESPACE]);
    const ephemeral = (pod.spec.ephemeralContainers ?? []).find(
      (c) => c.name === "m5-debug",
    );
    expect(ephemeral?.image).toBe(unsignedRef);
    const results = await eventually(
      () => {
        const current = ivp(SIGNED_POD);
        return current.fails.some((f) =>
          (f.message ?? "").includes("ephemeralContainers:"),
        )
          ? current
          : undefined;
      },
      300_000,
      `vi phạm ephemeralContainers của ${POLICY_NAME} cho pod ${SIGNED_POD}`,
    );
    gate["cell4Ephemeral"] = { ephemeral, results };
    expect(
      results.fails.some((f) =>
        (f.message ?? "").includes("ephemeralContainers:"),
      ),
    ).toBe(true);
    // Container chính đã ký vẫn qua: vi phạm chỉ thuộc danh sách ephemeral
    expect(
      results.fails.every(
        (f) =>
          !(f.message ?? "").includes("containers:") ||
          (f.message ?? "").includes("ephemeralContainers:"),
      ),
    ).toBe(true);
  });

  it("ô 5: image của project khác trên cùng registry không vi phạm", async () => {
    applyPod(OTHER_POD, [
      {
        name: "main",
        image: `${OTHER_REPOSITORY}@${digests.other}`,
        command: sleepCommand,
      },
    ]);
    await eventually(
      () => {
        const results = ivp(OTHER_POD);
        return results.reportFound ? results : undefined;
      },
      300_000,
      `PolicyReport cho pod ${OTHER_POD}`,
    );
    // "Không vi phạm" chỉ có nghĩa khi pod đã qua đúng cửa sổ mà ô 2 (đối chứng dương, chạy
    // trước) cần để vi phạm xuất hiện — chờ ngắn hơn là kết luận từ một lần quét chưa tới
    const settleMs = Math.max(60_000, cell2LatencyMs);
    await sleep(settleMs);
    const again = ivp(OTHER_POD);
    gate["cell5OtherProject"] = { settleMs, results: again };
    expect(again.reportFound).toBe(true);
    expect(again.fails).toEqual([]);
  });

  it("ô 6: spec của Deployment và pod không đổi sau khi pod được nhận", async () => {
    const tagRef = `${IMAGE_REPOSITORY}:${SIGNED_TAG}`;
    const manifest = {
      apiVersion: "apps/v1",
      kind: "Deployment",
      metadata: { name: DEPLOYMENT, namespace: ENV_NAMESPACE },
      spec: {
        replicas: 1,
        selector: { matchLabels: { app: DEPLOYMENT } },
        template: {
          metadata: { labels: { app: DEPLOYMENT } },
          spec: {
            imagePullSecrets: [{ name: PULL_SECRET }],
            containers: [container("main", tagRef, sleepCommand)],
          },
        },
      },
    };
    kube(["apply", "-f", "-"], JSON.stringify(manifest));
    kube([
      "rollout",
      "status",
      `deployment/${DEPLOYMENT}`,
      "-n",
      ENV_NAMESPACE,
      "--timeout=240s",
    ]);
    const deployment = kubeJson<{
      spec: {
        template: { spec: { containers: { image: string }[] } };
      };
    }>(["get", `deployment/${DEPLOYMENT}`, "-n", ENV_NAMESPACE]);
    const pods = kubeJson<{ items: { metadata: { name: string } }[] }>([
      "get",
      "pods",
      "-n",
      ENV_NAMESPACE,
      "-l",
      `app=${DEPLOYMENT}`,
    ]);
    const podName = pods.items[0]?.metadata.name ?? "";
    expect(podName).not.toBe("");
    const pod = kubeJson<{
      spec: { containers: { image: string }[] };
      status: { containerStatuses?: { imageID: string }[] };
    }>(["get", `pod/${podName}`, "-n", ENV_NAMESPACE]);
    const podImage = pod.spec.containers[0]?.image ?? "";
    const imageID = pod.status.containerStatuses?.[0]?.imageID ?? "";
    await eventually(
      () => {
        const results = ivp(podName);
        return results.reportFound ? results : undefined;
      },
      300_000,
      `PolicyReport cho pod của Deployment ${DEPLOYMENT}`,
    );
    await sleep(20_000);
    const results = ivp(podName);
    gate["cell6SpecUnchanged"] = {
      tagRef,
      deploymentImage: deployment.spec.template.spec.containers[0]?.image,
      podImage,
      imageID,
      results,
    };
    // mutateDigest: false phải giữ nguyên cả hai: tag không bị viết lại thành digest.
    // Vi phạm ở ô này KHÔNG chấm: tham chiếu theo tag đi đường thiếu digest của verifyDigest
    // (Mảnh 4, run 47160974775: pod tag sinh vi phạm "does not have a digest") — ô 6 chỉ chấm
    // spec không đổi. Nhưng mọi vi phạm có mặt phải thuộc đường thiếu digest đó; một vi phạm
    // chữ ký ở đây sẽ là tín hiệu CT-1 khác và phải đỏ để đọc raw, không được lặng lẽ qua
    expect(deployment.spec.template.spec.containers[0]?.image).toBe(tagRef);
    expect(podImage).toBe(tagRef);
    expect(imageID.split("@")[1]).toBe(digests.signed);
    expect(results.fails.every((f) => /digest/i.test(f.message ?? ""))).toBe(
      true,
    );
  });

  it("CT-2 pha A: bỏ Secret ở namespace Kyverno thì Kyverno mất đường chữ ký (fail hoặc error 401)", async () => {
    kube(["delete", "secret", PULL_SECRET, "-n", SYSTEM_NAMESPACE]);
    expect(kubeOk(["get", "secret", PULL_SECRET, "-n", SYSTEM_NAMESPACE])).toBe(
      false,
    );
    const bundleSha256 = signImage(CT2_TAG, digests.ct2);
    const repoPath = IMAGE_REPOSITORY.slice(REGISTRY_HOST.length + 1);
    const evidence = await signatureEvidence(repoPath, digests.ct2);
    applyPod(CT2_POD, [
      {
        name: "main",
        image: `${IMAGE_REPOSITORY}@${digests.ct2}`,
        command: sleepCommand,
      },
    ]);
    const pod = kubeJson<{ status: { phase: string } }>([
      "get",
      `pod/${CT2_POD}`,
      "-n",
      ENV_NAMESPACE,
    ]);
    const results = await eventually(
      () => {
        const current = ivp(CT2_POD);
        return current.fails.length >= 1 ||
          registryAuthErrors(current).length >= 1
          ? current
          : undefined;
      },
      300_000,
      `bằng chứng chịu lực ${POLICY_NAME} cho pod ${CT2_POD} khi Secret đã bị bỏ`,
    );
    ct2PhaseA = {
      bundleSha256,
      ...evidence,
      cosignVerify: cosignVerify(`${IMAGE_REPOSITORY}@${digests.ct2}`),
      podPhase: pod.status.phase,
      // Dạng bằng chứng ghi đúng như đo: vòng 1 là error-401, không phải fail
      evidenceForm: results.fails.length >= 1 ? "fail" : "error-401",
      authErrors: registryAuthErrors(results),
      results,
    };
    gate["ct2PhaseA"] = ct2PhaseA;
    // Kubelet vẫn kéo được (Secret ở namespace env còn nguyên); chỉ Kyverno mất đường chữ ký
    expect(pod.status.phase).toBe("Running");
    expect(
      results.fails.length + registryAuthErrors(results).length,
    ).toBeGreaterThanOrEqual(1);
  });

  it("CT-2 pha B: khôi phục Secret thì vi phạm hết", async () => {
    applyPullSecretSystem();
    expect(kubeOk(["get", "secret", PULL_SECRET, "-n", SYSTEM_NAMESPACE])).toBe(
      true,
    );
    const startedAt = Date.now();
    const timeline: Record<string, unknown>[] = [];
    let recreates = 0;
    let lastCreateAt = startedAt;
    let cleared: ReturnType<typeof policyResultsForPod> | undefined;
    for (;;) {
      const current = ivp(CT2_POD);
      const authErrors = registryAuthErrors(current).length;
      timeline.push({
        atMs: Date.now() - startedAt,
        fails: current.fails.length,
        passes: current.passes.length,
        authErrors,
        recreates,
      });
      /**
       * Hết bằng chứng chịu lực nghĩa là Kyverno ĐÃ ĐÁNH GIÁ LẠI thật sau khôi phục: fail về 0,
       * không còn error 401, và có pass — hoặc pod đã được tạo lại sau khôi phục rồi report mới
       * sạch cả fail lẫn error. Vòng 1 qua bằng 0-fail bền 120 giây trong khi error 401 còn nguyên
       * (recreates=0): đó là qua giả, nên cửa sổ bền không còn là đường qua ở đây.
       */
      if (
        current.fails.length === 0 &&
        authErrors === 0 &&
        current.reportFound &&
        (current.passes.length >= 1 || recreates >= 1)
      ) {
        cleared = current;
        break;
      }
      if (Date.now() - startedAt > 600_000) break;
      // Quét nền có thể không tự chấm lại pod cũ sau khi Secret đổi: tạo lại pod để admission
      // kiểm lại, tối đa hai lần, và ghi rõ vào raw thay vì lặng lẽ khởi động lại Kyverno.
      // Mốc tạo lại 150 giây cho quét nền một cơ hội tự chấm lại trước khi can thiệp
      if (recreates < 2 && Date.now() - lastCreateAt > 150_000) {
        kube([
          "delete",
          "pod",
          CT2_POD,
          "-n",
          ENV_NAMESPACE,
          "--wait=true",
          "--timeout=120s",
        ]);
        applyPod(CT2_POD, [
          {
            name: "main",
            image: `${IMAGE_REPOSITORY}@${digests.ct2}`,
            command: sleepCommand,
          },
        ]);
        recreates += 1;
        lastCreateAt = Date.now();
      }
      await sleep(15_000);
    }
    gate["ct2PhaseB"] = {
      phaseA: ct2PhaseA,
      recreates,
      clearedMs: cleared === undefined ? null : Date.now() - startedAt,
      passObserved: (cleared?.passes.length ?? 0) >= 1,
      authErrorsFinal:
        cleared === undefined ? null : registryAuthErrors(cleared).length,
      timeline,
      final: cleared ?? ivp(CT2_POD),
    };
    expect(cleared).toBeDefined();
    expect(cleared?.fails).toEqual([]);
    expect(
      cleared === undefined ? -1 : registryAuthErrors(cleared).length,
    ).toBe(0);
    expect(cleared?.reportFound).toBe(true);
  });
});
