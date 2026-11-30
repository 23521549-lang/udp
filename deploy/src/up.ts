import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  generateSecrets,
  HOST_PORTS,
  IMAGES,
  imageRef,
  KIND_CLUSTER,
  KUBE_CONTEXT,
  NAMESPACE,
  SAMPLE_NAMESPACE,
  SECRET_NAME,
} from "./cluster.js";
import {
  buildImage,
  ensureNamespace,
  ensureSecret,
  install,
  pinnedKubectl,
} from "./install.js";
import {
  assertKindAudit,
  kindAuditEnabled,
  kindConfigWithAudit,
} from "./kind-audit.js";
import { has, query, run } from "./shell.js";
import { SEED_DEV_PASSWORD, SEED_OWNER_EMAIL } from "@udp/db/seed-constants";

/**
 * Dựng UDP trên một cụm `kind` ở máy này — chi phí 0 (Plan #49): không registry, không cloud.
 *
 *   pnpm deploy:up
 *
 * Chạy lại được: cụm đã có thì giữ nguyên; Secret đã có thì giữ mọi khoá cũ, chỉ bổ sung khoá mới (dữ liệu
 * PostgreSQL sống trên PVC, đổi mật khẩu owner sau lần khởi tạo đầu là khoá mình ra ngoài — `install.ts`);
 * image build lại và nạp lại; job migrate chạy lại.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const OVERLAY = join(ROOT, "deploy/k8s/overlays/kind");
const KIND_CONFIG = join(ROOT, "deploy/kind/cluster.yaml");
const SERVICES = ["core-backend", "flag-service", "pd-controller"];

/** kubectl luôn nói với ĐÚNG cụm kind của UDP, bất kể context hiện tại của máy */
const kube = pinnedKubectl(["--context", KUBE_CONTEXT]);

function requireTools(): void {
  const missing = ["docker", "kind", "kubectl"].filter((tool) => !has(tool));
  if (missing.length > 0) {
    throw new Error(
      `Thiếu hoặc chưa chạy: ${missing.join(", ")} — cần Docker đang chạy, kind và kubectl trên PATH`,
    );
  }
}

/**
 * [Plan #68] `UDP_KIND_AUDIT=1` (job `kind` của CI): cụm dựng từ một BẢN SAO của `cluster.yaml` có audit log, và kiểm
 * fail-closed rằng kube-apiserver thật sự chạy với nó - kể cả khi cụm đã có từ trước.
 */
function kindConfig(): string {
  if (!kindAuditEnabled()) return KIND_CONFIG;
  const dir = mkdtempSync(join(tmpdir(), "udp-kind-"));
  const path = join(dir, "cluster.yaml");
  writeFileSync(
    path,
    kindConfigWithAudit(
      readFileSync(KIND_CONFIG, "utf8"),
      join(ROOT, "deploy/envtest/audit-policy.yaml"),
    ),
  );
  return path;
}

function ensureCluster(): void {
  const clusters = (query("kind", ["get", "clusters"]) ?? "").split(/\s+/);
  if (!clusters.includes(KIND_CLUSTER)) {
    run("kind", [
      "create",
      "cluster",
      "--name",
      KIND_CLUSTER,
      "--config",
      kindConfig(),
    ]);
  }
  if (kindAuditEnabled()) assertKindAudit();
}

function buildAndLoadImages(): void {
  for (const image of IMAGES) {
    buildImage(ROOT, image, imageRef(image));
    run("kind", [
      "load",
      "docker-image",
      imageRef(image),
      "--name",
      KIND_CLUSTER,
    ]);
  }
}

requireTools();
ensureCluster();
buildAndLoadImages();
ensureNamespace(kube, NAMESPACE);
ensureSecret(kube, NAMESPACE, SECRET_NAME, generateSecrets);
install(kube, {
  namespace: NAMESPACE,
  kustomization: OVERLAY,
  services: SERVICES,
  alsoReady: ["portal", "prometheus"],
  extra: [{ namespace: SAMPLE_NAMESPACE, name: "sample-app" }],
});
console.info(`
UDP đã chạy trên kind "${KIND_CLUSTER}":
  Portal     http://localhost:${String(HOST_PORTS.portal)}   (tài khoản seed: ${SEED_OWNER_EMAIL} / ${SEED_DEV_PASSWORD})
  Service 2  http://localhost:${String(HOST_PORTS.flagService)}   (SDK, OFREP)
  Prometheus kubectl --context ${KUBE_CONTEXT} -n ${NAMESPACE} port-forward svc/prometheus 9090:9090
Huỷ cụm: pnpm deploy:down`);
