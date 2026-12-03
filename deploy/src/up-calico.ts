import { randomBytes } from "node:crypto";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { helmChart } from "@udp/config/helm-charts";
import {
  generateSecrets,
  HOST_PORTS,
  IMAGES,
  imageRef,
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
  CALICO_CLUSTER,
  CALICO_CONTEXT,
  CALICO_MANIFEST_URL,
  METRICS_SERVER_URL,
  PROMETHEUS_RELEASE,
  SYSTEM_NAMESPACE,
} from "./calico-cluster.js";
import { has, query, run } from "./shell.js";
import { SEED_DEV_PASSWORD, SEED_OWNER_EMAIL } from "@udp/db/seed-constants";

/**
 * Dựng cụm đo của chương trình cụm kind + Prometheus thật: kind với Calico (NetworkPolicy cưỡng chế
 * egress), metrics-server (tín hiệu node của Bảng điều khiển nền tảng), stack UDP như `deploy:up`, và
 * Prometheus của domain Monitoring (kube-prometheus-stack, release `udp-prometheus` ở `udp-system`,
 * chart ghim trong `@udp/config/helm-charts`) cài bằng Helm thật trong harness.
 *
 *   pnpm --filter @udp/deploy kind-up-calico
 *
 * Cụm tên riêng (`udp-calico`) và config riêng (`deploy/kind/cluster-calico.yaml`): cụm kindnet của
 * `deploy:up` và job `kind` cũ không đổi. Chạy lại được: cụm đã có thì giữ, manifest áp lại, Helm
 * upgrade --install.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const OVERLAY = join(ROOT, "deploy/k8s/overlays/kind");
const CALICO_CONFIG = join(ROOT, "deploy/kind/cluster-calico.yaml");
const STACK_VALUES = join(ROOT, "deploy/kind/prometheus-stack-values.yaml");
const PODMONITOR = join(ROOT, "deploy/kind/sample-app-podmonitor.yaml");
const SERVICES = ["core-backend", "flag-service", "pd-controller"];

/** kubectl luôn nói với ĐÚNG cụm Calico của chương trình đo */
const kube = pinnedKubectl(["--context", CALICO_CONTEXT]);

function requireTools(): void {
  const missing = ["docker", "kind", "kubectl", "helm"].filter(
    (tool) => !has(tool),
  );
  if (missing.length > 0) {
    throw new Error(
      `Thiếu hoặc chưa chạy: ${missing.join(", ")} — cần Docker đang chạy, kind, kubectl và helm trên PATH`,
    );
  }
}

function ensureClusterCalico(): void {
  const clusters = (query("kind", ["get", "clusters"]) ?? "").split(/\s+/);
  if (!clusters.includes(CALICO_CLUSTER)) {
    run("kind", [
      "create",
      "cluster",
      "--name",
      CALICO_CLUSTER,
      "--config",
      CALICO_CONFIG,
    ]);
  }
  kube.run(["apply", "-f", CALICO_MANIFEST_URL]);
  kube.run([
    "rollout",
    "status",
    "daemonset/calico-node",
    "-n",
    "kube-system",
    "--timeout=300s",
  ]);
  kube.run([
    "wait",
    "--for=condition=Ready",
    "nodes",
    "--all",
    "--timeout=300s",
  ]);
}

function installMetricsServer(): void {
  kube.run(["apply", "-f", METRICS_SERVER_URL]);
  const args = kube.ask([
    "get",
    "deployment/metrics-server",
    "-n",
    "kube-system",
    "-o",
    "jsonpath={.spec.template.spec.containers[0].args}",
  ]);
  if (args === null || !args.includes("--kubelet-insecure-tls")) {
    kube.run([
      "patch",
      "deployment/metrics-server",
      "-n",
      "kube-system",
      "--type=json",
      "-p",
      '[{"op":"add","path":"/spec/template/spec/containers/0/args/-","value":"--kubelet-insecure-tls"}]',
    ]);
  }
  kube.run([
    "rollout",
    "status",
    "deployment/metrics-server",
    "-n",
    "kube-system",
    "--timeout=300s",
  ]);
  kube.run([
    "wait",
    "--for=condition=Available",
    "apiservice/v1beta1.metrics.k8s.io",
    "--timeout=180s",
  ]);
}

function buildAndLoadImages(): void {
  for (const image of IMAGES) {
    buildImage(ROOT, image, imageRef(image));
    run("kind", [
      "load",
      "docker-image",
      imageRef(image),
      "--name",
      CALICO_CLUSTER,
    ]);
  }
}

/** Mật khẩu admin Grafana sinh cho lượt này, qua tệp tạm 0600 — không qua dòng lệnh, không in ra */
function grafanaPasswordValues(): { path: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "udp-grafana-"));
  chmodSync(dir, 0o700);
  const path = join(dir, "values.yaml");
  const password = randomBytes(24).toString("base64url");
  writeFileSync(path, `grafana:\n  adminPassword: ${password}\n`, {
    mode: 0o600,
  });
  chmodSync(path, 0o600);
  return {
    path,
    cleanup: () => {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function installPrometheusStack(): void {
  const chart = helmChart("kube-prometheus-stack");
  ensureNamespace(kube, SYSTEM_NAMESPACE);
  run("helm", [
    "repo",
    "add",
    "--force-update",
    "prometheus-community",
    chart.repo,
  ]);
  run("helm", ["repo", "update", "prometheus-community"]);
  const password = grafanaPasswordValues();
  try {
    run("helm", [
      "upgrade",
      "--install",
      PROMETHEUS_RELEASE,
      `prometheus-community/${chart.name}`,
      "--version",
      chart.version,
      "--namespace",
      SYSTEM_NAMESPACE,
      "--kube-context",
      CALICO_CONTEXT,
      "--values",
      STACK_VALUES,
      "--values",
      password.path,
      "--wait",
      "--timeout",
      "10m",
    ]);
  } finally {
    password.cleanup();
  }
  kube.run(["apply", "-f", PODMONITOR]);
  // Tên suy từ fullnameOverride = tên release (values stack): CR Prometheus là
  // <release>-prometheus, operator đặt StatefulSet là prometheus-<CR>. Operator tạo
  // StatefulSet sau khi Helm trả về mà rollout status gặp NotFound là thoát ngay, nên
  // chờ StatefulSet xuất hiện trước rồi mới chờ rollout.
  const statefulSet = `prometheus-${PROMETHEUS_RELEASE}-prometheus`;
  waitForStatefulSet(statefulSet);
  kube.run([
    "rollout",
    "status",
    `statefulset/${statefulSet}`,
    "-n",
    SYSTEM_NAMESPACE,
    "--timeout=300s",
  ]);
}

/** Chờ một StatefulSet xuất hiện (operator tạo bất đồng bộ sau Helm) */
function waitForStatefulSet(name: string): void {
  const deadline = Date.now() + 300_000;
  for (;;) {
    const found = kube.ask([
      "get",
      `statefulset/${name}`,
      "-n",
      SYSTEM_NAMESPACE,
      "-o",
      "name",
    ]);
    if (found !== null && found.trim() !== "") return;
    if (Date.now() > deadline) {
      throw new Error(
        `StatefulSet ${name} ở ${SYSTEM_NAMESPACE} không xuất hiện sau 300 giây — operator Prometheus chưa tạo được`,
      );
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2_000);
  }
}

requireTools();
ensureClusterCalico();
installMetricsServer();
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
installPrometheusStack();
console.info(`\nCụm đo Calico đã chạy trên kind "${CALICO_CLUSTER}":
  Portal     http://localhost:${String(HOST_PORTS.portal)}   (tài khoản seed: ${SEED_OWNER_EMAIL} / ${SEED_DEV_PASSWORD})
  Service 2  http://localhost:${String(HOST_PORTS.flagService)}   (SDK, OFREP)
  Prometheus domain  kubectl --context ${CALICO_CONTEXT} -n ${SYSTEM_NAMESPACE} port-forward svc/${PROMETHEUS_RELEASE}-prometheus 9090:9090
  Grafana            kubectl --context ${CALICO_CONTEXT} -n ${SYSTEM_NAMESPACE} port-forward svc/${PROMETHEUS_RELEASE}-grafana 3000:80`);
