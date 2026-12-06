import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BUILD_TOOLCHAIN, TEST_IMAGES } from "@udp/config/build-toolchain";
import { helmChart } from "@udp/config/helm-charts";
import { SYSTEM_NAMESPACE } from "./calico-cluster.js";
import { ensureNamespace, pinnedKubectl } from "./install.js";
import {
  ADMISSION_DEPLOYMENT,
  ADMISSION_SELECTOR,
  CERTS_CONTAINER_PATH,
  CERTS_HOST_PATH,
  CT2_TAG,
  ENV_NAMESPACE,
  ENVIRONMENT_LABEL,
  IMAGE_REF,
  IMAGE_REPOSITORY,
  KYVERNO_CLUSTER,
  KYVERNO_CONTEXT,
  KYVERNO_POLICIES_RELEASE,
  KYVERNO_RELEASE,
  OTHER_REPOSITORY,
  OTHER_TAG,
  POLICY_NAME,
  PULL_SECRET,
  REGISTRY_CONTAINER,
  REGISTRY_HOST,
  REGISTRY_IMAGE,
  REGISTRY_USER,
  SIGNED_TAG,
  UNSIGNED_TAG,
  digestOnlyRef,
} from "./kyverno-cluster.js";
import { has, query, run } from "./shell.js";

/**
 * Dựng cụm đo Kyverno của chương trình cụm kind + Prometheus thật (Mảnh 4 + 5 — Job 2): cụm kind
 * riêng `udp-kyverno`, registry zot TLS trên mạng docker `kind` mà cả kubelet lẫn pod Kyverno gọi
 * bằng cùng chuỗi `kind-registry:5000/...`, Kyverno Helm thật (chart ghim trong
 * `@udp/config/helm-charts`) với values sinh từ chính adapter của sản phẩm, và các image ghim sẵn
 * đã đẩy vào registry cho cổng M4 (một image) và M5 (bốn digest: đã ký, chưa ký, CT-2, project
 * khác — ký do E2E M5 làm bằng đúng đoạn shell của pipeline).
 *
 *   pnpm --filter @udp/deploy kind-up-kyverno
 *
 * Mọi bí mật của lượt (mật khẩu registry, khoá cosign, khoá TLS) sinh trong thư mục lượt quyền
 * 0700 (`UDP_KYVERNO_DIR`, mặc định thư mục tạm) và không in ra; trên CI mật khẩu registry được
 * `::add-mask::` ngay khi sinh. Chạy lại được: cụm đã có thì giữ, registry dựng lại, Helm
 * upgrade --install. Cổng M4 nằm ở `e2e-kyverno/cluster-kyverno.e2e.test.ts`.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const KIND_CONFIG = join(ROOT, "deploy/kind/cluster-kyverno.yaml");
const DIR =
  process.env["UDP_KYVERNO_DIR"] ?? join(tmpdir(), "udp-kyverno-cluster");
const REGISTRY_DIR = join(DIR, "registry");
const CERTS_ROOT = join(DIR, "certs.d");
const CERTS_DIR = join(CERTS_ROOT, REGISTRY_HOST);
const KEYS_DIR = join(DIR, "keys");
const VALUES_DIR = join(DIR, "values");
const CA_CRT = join(REGISTRY_DIR, "ca.crt");

/** kubectl luôn nói với ĐÚNG cụm Kyverno của chương trình đo */
const kube = pinnedKubectl(["--context", KYVERNO_CONTEXT]);

function requireTools(): void {
  const missing = [
    "docker",
    "kind",
    "kubectl",
    "helm",
    "openssl",
    "skopeo",
  ].filter((tool) => !has(tool) && query(tool, ["--version"]) === null);
  if (missing.length > 0) {
    throw new Error(
      `Thiếu hoặc chưa chạy: ${missing.join(", ")} — cần Docker đang chạy, kind, kubectl, helm, openssl và skopeo trên PATH`,
    );
  }
}

/** Chạy một lệnh có env riêng (cosign không mật khẩu) — `shell.run` không nhận env */
function runEnv(
  command: string,
  args: readonly string[],
  env: Record<string, string>,
  cwd?: string,
): void {
  const result = spawnSync(command, args, {
    stdio: "inherit",
    env: { ...process.env, ...env },
    ...(cwd === undefined ? {} : { cwd }),
  });
  if (result.error !== undefined) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} thoát mã ${String(result.status)}`,
    );
  }
}

function privateDir(path: string): void {
  mkdirSync(path, { recursive: true });
  chmodSync(path, 0o700);
}

function writePrivate(path: string, body: string): void {
  writeFileSync(path, body, { mode: 0o600 });
  chmodSync(path, 0o600);
}

function waitFor(label: string, probe: () => boolean, timeoutMs: number): void {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (probe()) return;
    if (Date.now() > deadline) {
      throw new Error(
        `${label} không sẵn sàng sau ${String(timeoutMs / 1000)} giây`,
      );
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2_000);
  }
}

/**
 * CA tự ký của lượt + chứng chỉ máy chủ cho `kind-registry` (SAN kind-registry, localhost,
 * 127.0.0.1). Policy sản phẩm không khai `insecure` nên registry HTTP sẽ làm phép kiểm chữ ký
 * trượt vì transport — TLS ở đây là cấu hình cụm đo, không sửa policy. Khoá CA xoá ngay sau khi
 * ký chứng chỉ máy chủ; chỉ CA công khai đi vào node (certs.d) và pod Kyverno (caCertificates).
 */
function generateTls(): void {
  privateDir(REGISTRY_DIR);
  // Cụm đã có giữ mount CA của lượt tạo nó: sinh CA mới mà không tạo lại cụm thì kubelet tin CA
  // cũ còn registry trình chứng chỉ mới. Nên TLS sinh một lần cho thư mục lượt; chạy lại dùng lại.
  if (existsSync(CA_CRT) && existsSync(join(REGISTRY_DIR, "tls.crt"))) {
    return;
  }
  const caKey = join(REGISTRY_DIR, "ca.key");
  run("openssl", [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    caKey,
    "-out",
    CA_CRT,
    "-days",
    "2",
    "-subj",
    "/CN=udp-kyverno-m4-ca",
    "-addext",
    "basicConstraints=critical,CA:TRUE",
    "-addext",
    "keyUsage=critical,keyCertSign,cRLSign",
  ]);
  const csr = join(REGISTRY_DIR, "tls.csr");
  const ext = join(REGISTRY_DIR, "tls.ext");
  writeFileSync(
    ext,
    "subjectAltName=DNS:kind-registry,DNS:localhost,IP:127.0.0.1\n",
  );
  run("openssl", [
    "req",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    join(REGISTRY_DIR, "tls.key"),
    "-out",
    csr,
    "-subj",
    "/CN=kind-registry",
  ]);
  run("openssl", [
    "x509",
    "-req",
    "-in",
    csr,
    "-CA",
    CA_CRT,
    "-CAkey",
    caKey,
    "-CAcreateserial",
    "-out",
    join(REGISTRY_DIR, "tls.crt"),
    "-days",
    "2",
    "-extfile",
    ext,
  ]);
  chmodSync(join(REGISTRY_DIR, "tls.key"), 0o600);
  rmSync(caKey, { force: true });
  rmSync(csr, { force: true });
  rmSync(join(REGISTRY_DIR, "ca.srl"), { force: true });

  // certs.d của containerd: hosts.toml trỏ https + CA của lượt (mount vào node qua extraMounts)
  privateDir(CERTS_DIR);
  writeFileSync(join(CERTS_DIR, "ca.crt"), readFileSync(CA_CRT));
  writeFileSync(
    join(CERTS_DIR, "hosts.toml"),
    [
      `server = "https://${REGISTRY_HOST}"`,
      "",
      `[host."https://${REGISTRY_HOST}"]`,
      '  capabilities = ["pull", "resolve"]',
      `  ca = "${CERTS_CONTAINER_PATH}/ca.crt"`,
      "",
    ].join("\n"),
  );
}

/** Mật khẩu + htpasswd bcrypt của lượt — sinh bởi script core-backend (bcryptjs đã có ở đó) */
function registryCredential(): string {
  run("pnpm", [
    "--filter",
    "@udp/core-backend",
    "exec",
    "tsx",
    "scripts/kyverno-values.ts",
    "htpasswd",
    "--out-dir",
    REGISTRY_DIR,
  ]);
  const password = readFileSync(
    join(REGISTRY_DIR, "registry-password.txt"),
    "utf8",
  );
  if (process.env["GITHUB_ACTIONS"] === "true") {
    // Mask trước mọi đầu ra khác có thể chạm tới mật khẩu (log docker, skopeo)
    process.stdout.write(`::add-mask::${password}\n`);
  }
  return password;
}

/** Cấu hình zot của lượt: TLS + htpasswd + quyền đầy đủ cho đúng một người dùng đo */
function writeRegistryConfig(): void {
  const config = {
    distSpecVersion: "1.1.1",
    storage: { rootDirectory: "/var/lib/zot", gc: true },
    http: {
      address: "0.0.0.0",
      port: "5000",
      realm: "zot",
      tls: { cert: "/etc/zot/tls.crt", key: "/etc/zot/tls.key" },
      auth: { htpasswd: { path: "/etc/zot/htpasswd" } },
      accessControl: {
        repositories: {
          "**": {
            policies: [
              {
                users: [REGISTRY_USER],
                actions: ["read", "create", "update", "delete"],
              },
            ],
            defaultPolicy: [],
          },
        },
        adminPolicy: { users: [REGISTRY_USER] },
      },
    },
    log: { level: "info" },
  };
  writeFileSync(
    join(REGISTRY_DIR, "config.json"),
    `${JSON.stringify(config, null, 2)}\n`,
  );
}

function ensureCluster(): void {
  const clusters = (query("kind", ["get", "clusters"]) ?? "").split(/\s+/);
  if (!clusters.includes(KYVERNO_CLUSTER)) {
    // hostPath tương đối trong yaml → đường tuyệt đối của thư mục certs.d CHA của lượt này
    // (mount cha, không mount thư mục con `kind-registry:5000`: dấu `:` phá volume spec của Docker)
    const effective = readFileSync(KIND_CONFIG, "utf8").replace(
      CERTS_HOST_PATH,
      CERTS_ROOT,
    );
    const effectivePath = join(DIR, "cluster-kyverno.effective.yaml");
    writeFileSync(effectivePath, effective);
    run("kind", [
      "create",
      "cluster",
      "--name",
      KYVERNO_CLUSTER,
      "--config",
      effectivePath,
    ]);
  }
  kube.run([
    "wait",
    "--for=condition=Ready",
    "nodes",
    "--all",
    "--timeout=300s",
  ]);
}

function ensureRegistry(): void {
  const storage = join(DIR, "registry-storage");
  privateDir(storage);
  // Container chạy root: thư mục lượt là 0700 của người dùng runner và tls.key/htpasswd là 0600,
  // nên UID khác của image không đọc được qua bind mount. Đây là container đo dùng một lần trên
  // runner dùng một lần; quyền tệp giữ chặt thay vì nới ra cho mọi người.
  // Kiểm cấu hình bằng chính zot trước khi dựng container dài hạn (`zot verify`)
  run("docker", [
    "run",
    "--rm",
    "--user",
    "0:0",
    "-v",
    `${REGISTRY_DIR}:/etc/zot:ro`,
    "-v",
    `${storage}:/var/lib/zot`,
    REGISTRY_IMAGE,
    "verify",
    "/etc/zot/config.json",
  ]);
  query("docker", ["rm", "-f", REGISTRY_CONTAINER]);
  run("docker", [
    "run",
    "-d",
    "--name",
    REGISTRY_CONTAINER,
    "--user",
    "0:0",
    "--network",
    "kind",
    "-p",
    "5000:5000",
    "-v",
    `${REGISTRY_DIR}:/etc/zot:ro`,
    "-v",
    `${storage}:/var/lib/zot`,
    REGISTRY_IMAGE,
  ]);
  // Runner đẩy qua cùng chuỗi kind-registry:5000 như kubelet và Kyverno (cổng 5000 đã publish)
  if (query("getent", ["hosts", "kind-registry"]) === null) {
    runEnv(
      "sudo",
      ["sh", "-c", "echo '127.0.0.1 kind-registry' >> /etc/hosts"],
      {},
    );
  }
  waitFor(
    "registry zot trả lời /v2/",
    () => {
      const out = query("curl", [
        "-s",
        "-o",
        "/dev/null",
        "-w",
        "%{http_code}",
        "--cacert",
        CA_CRT,
        `https://${REGISTRY_HOST}/v2/`,
      ]);
      // 401 = TLS đúng + auth htpasswd đang bật (chưa gửi khoá)
      return out?.trim() === "401";
    },
    120_000,
  );
}

/**
 * Đẩy một image ghim sẵn vào registry của lượt, dạng OCI như signing-e2e. Nguồn qua
 * `digestOnlyRef`: các bảng ghim (`TEST_IMAGES`, `BUILD_TOOLCHAIN.images`) ghi dạng tag+digest
 * mà skopeo từ chối (run 47147803627); digest-only giữ nguyên ghim bất biến, `--override-arch`
 * chọn amd64 trong index.
 */
function pushImage(sourceRef: string, destRef: string): void {
  run("skopeo", [
    "copy",
    "-q",
    "--format",
    "oci",
    "--override-arch",
    "amd64",
    "--dest-cert-dir",
    CERTS_DIR,
    "--dest-authfile",
    join(REGISTRY_DIR, "dockerconfig.json"),
    `docker://${digestOnlyRef(sourceRef)}`,
    `docker://${destRef}`,
  ]);
}

/**
 * Image của cả hai cổng: M4 một image; M5 bốn digest khác nhau để mỗi ô chấm đúng một đường
 * (đã ký, chưa ký, ký mới cho CT-2, project khác) — xem `kyverno-cluster.ts`. Ký là việc của
 * E2E M5 (nó cần digest sau khi đẩy và, với CT-2, ký đúng lúc Secret đã bị bỏ); ở đây chỉ đẩy.
 * Nguồn đều là image nhỏ có `sleep`/`true`: python (slim), alpine và curl (alpine) của bảng ghim.
 */
function pushImages(): void {
  pushImage(TEST_IMAGES.nodejs, IMAGE_REF);
  pushImage(TEST_IMAGES.python, `${IMAGE_REPOSITORY}:${SIGNED_TAG}`);
  pushImage(
    BUILD_TOOLCHAIN.images.alpine,
    `${IMAGE_REPOSITORY}:${UNSIGNED_TAG}`,
  );
  pushImage(BUILD_TOOLCHAIN.images.curl, `${IMAGE_REPOSITORY}:${CT2_TAG}`);
  pushImage(BUILD_TOOLCHAIN.images.alpine, `${OTHER_REPOSITORY}:${OTHER_TAG}`);
}

/** Namespace environment mang nhãn udp.environment — selector Exists của policy chọn đúng nó */
function ensureEnvNamespace(): void {
  const manifest = [
    "apiVersion: v1",
    "kind: Namespace",
    "metadata:",
    `  name: ${ENV_NAMESPACE}`,
    "  labels:",
    `    ${ENVIRONMENT_LABEL}: m4`,
    "",
  ].join("\n");
  const result = kube.attempt(["apply", "-f", "-"], manifest);
  if (result.code !== 0) {
    throw new Error(`apply namespace ${ENV_NAMESPACE} hỏng: ${result.output}`);
  }
}

/**
 * `udp-registry-pull` ở hai nơi như sản phẩm phân phối (`registry-pull.ts`): `udp-system` cho
 * Kyverno đọc qua `credentials.secrets` (CT-2), namespace environment cho kubelet kéo image.
 * Thân Secret đi qua tệp tạm 0600, server-side apply để không để lại annotation chứa giá trị.
 */
function applyPullSecrets(): void {
  const dockerConfig = readFileSync(
    join(REGISTRY_DIR, "dockerconfig.json"),
    "utf8",
  );
  for (const namespace of [SYSTEM_NAMESPACE, ENV_NAMESPACE]) {
    const manifest = {
      apiVersion: "v1",
      kind: "Secret",
      metadata: { name: PULL_SECRET, namespace },
      type: "kubernetes.io/dockerconfigjson",
      data: {
        ".dockerconfigjson": Buffer.from(dockerConfig, "utf8").toString(
          "base64",
        ),
      },
    };
    const file = join(DIR, `pull-secret-${namespace}.json`);
    writePrivate(file, JSON.stringify(manifest));
    try {
      kube.run([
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
}

/**
 * Khoá ký của lượt: cosign ghim BUILD_TOOLCHAIN (kiểm sha256), mật khẩu rỗng, chỉ sống trong thư
 * mục lượt. Policy cần PEM thật ngay ở M4; M5 ký image bằng chính khoá này. CI có thể tải sẵn
 * cosign bằng bước công cụ ký như job signing-e2e (`UDP_KYVERNO_COSIGN`); ở đây vẫn kiểm sha256.
 */
function cosignKeyPair(): string {
  privateDir(KEYS_DIR);
  const { cosign } = BUILD_TOOLCHAIN;
  const provided = process.env["UDP_KYVERNO_COSIGN"];
  const binary = provided ?? join(KEYS_DIR, "cosign");
  if (provided === undefined) {
    run("curl", [
      "-fsSL",
      "-o",
      binary,
      `https://github.com/sigstore/cosign/releases/download/v${cosign.version}/cosign-linux-amd64`,
    ]);
    chmodSync(binary, 0o755);
  }
  const digest = createHash("sha256")
    .update(readFileSync(binary))
    .digest("hex");
  if (digest !== cosign.linuxSha256) {
    throw new Error(
      `sha256 của cosign không khớp ghim BUILD_TOOLCHAIN (${digest} ≠ ${cosign.linuxSha256})`,
    );
  }
  runEnv(binary, ["generate-key-pair"], { COSIGN_PASSWORD: "" }, KEYS_DIR);
  chmodSync(join(KEYS_DIR, "cosign.key"), 0o600);
  return readFileSync(join(KEYS_DIR, "cosign.pub"), "utf8");
}

/**
 * Values từ chính adapter (script core-backend) + CA của lượt hợp vào values engine ở tầng
 * harness: `global.caCertificates.data` của chart 3.9.2 mount CA vào
 * `/etc/ssl/certs/ca-certificates.crt` của mọi controller (đã kiểm bằng helm template) — Go x509
 * đọc đúng tệp đó khi Kyverno gọi registry. Values sản phẩm không đổi; chỉ lượt đo thêm CA của nó.
 */
function helmValues(publicKeyPem: string): {
  engine: string;
  policies: string;
} {
  privateDir(VALUES_DIR);
  const publicKeyFile = join(KEYS_DIR, "cosign.pub");
  if (!existsSync(publicKeyFile)) writeFileSync(publicKeyFile, publicKeyPem);
  run("pnpm", [
    "--filter",
    "@udp/core-backend",
    "exec",
    "tsx",
    "scripts/kyverno-values.ts",
    "values",
    "--public-key",
    publicKeyFile,
    "--out-dir",
    VALUES_DIR,
  ]);
  const engine = JSON.parse(
    readFileSync(join(VALUES_DIR, "udp-kyverno.values.json"), "utf8"),
  ) as Record<string, unknown>;
  engine["global"] = {
    caCertificates: { data: readFileSync(CA_CRT, "utf8") },
  };
  const engineFile = join(VALUES_DIR, "udp-kyverno.merged.json");
  writePrivate(engineFile, `${JSON.stringify(engine, null, 2)}\n`);
  return {
    engine: engineFile,
    policies: join(VALUES_DIR, "udp-kyverno-policies.values.json"),
  };
}

function installKyverno(values: { engine: string; policies: string }): void {
  const engineChart = helmChart("kyverno");
  const policiesChart = helmChart("kyverno-policies");
  ensureNamespace(kube, SYSTEM_NAMESPACE);
  run("helm", ["repo", "add", "--force-update", "kyverno", engineChart.repo]);
  run("helm", ["repo", "update", "kyverno"]);
  run("helm", [
    "upgrade",
    "--install",
    KYVERNO_RELEASE,
    `kyverno/${engineChart.name}`,
    "--version",
    engineChart.version,
    "--namespace",
    SYSTEM_NAMESPACE,
    "--kube-context",
    KYVERNO_CONTEXT,
    "--values",
    values.engine,
    "--wait",
    "--timeout",
    "10m",
  ]);
  kube.run([
    "rollout",
    "status",
    `deployment/${ADMISSION_DEPLOYMENT}`,
    "-n",
    SYSTEM_NAMESPACE,
    "--timeout=300s",
  ]);
  run("helm", [
    "upgrade",
    "--install",
    KYVERNO_POLICIES_RELEASE,
    `kyverno/${policiesChart.name}`,
    "--version",
    policiesChart.version,
    "--namespace",
    SYSTEM_NAMESPACE,
    "--kube-context",
    KYVERNO_CONTEXT,
    "--values",
    values.policies,
    "--wait",
    "--timeout",
    "10m",
  ]);
  // Webhook configuration do admission controller tự đăng ký lúc chạy — chờ nó xuất hiện
  waitFor(
    "webhook configuration của Kyverno",
    () => {
      const out = kube.ask([
        "get",
        "validatingwebhookconfiguration",
        "-o",
        "name",
      ]);
      return out?.includes("kyverno") === true;
    },
    180_000,
  );
  waitFor(
    `ImageValidatingPolicy ${POLICY_NAME}`,
    () =>
      kube.ask(["get", "imagevalidatingpolicy", POLICY_NAME, "-o", "name"]) !==
      null,
    180_000,
  );
}

requireTools();
privateDir(DIR);
generateTls();
registryCredential();
writeRegistryConfig();
ensureCluster();
ensureRegistry();
pushImages();
ensureNamespace(kube, SYSTEM_NAMESPACE);
ensureEnvNamespace();
applyPullSecrets();
const publicKeyPem = cosignKeyPair();
installKyverno(helmValues(publicKeyPem));
console.info(`\nCụm đo Kyverno đã chạy trên kind "${KYVERNO_CLUSTER}":
  Context    ${KYVERNO_CONTEXT}
  Registry   https://${REGISTRY_HOST} (container ${REGISTRY_CONTAINER}, người dùng ${REGISTRY_USER})
  Image cổng ${IMAGE_REF} (repository ${IMAGE_REPOSITORY}); M5: ${SIGNED_TAG}, ${UNSIGNED_TAG}, ${CT2_TAG} + ${OTHER_REPOSITORY}:${OTHER_TAG}
  Kyverno    release ${KYVERNO_RELEASE} + ${KYVERNO_POLICIES_RELEASE} ở ${SYSTEM_NAMESPACE}, admission ${ADMISSION_SELECTOR}
  Policy     ${POLICY_NAME}
  Thư mục lượt ${DIR}`);
