import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { request } from "node:https";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { clusterRawEnvironment, rawStamp } from "@udp/experiments";
import { afterAll, describe, expect, it } from "vitest";
import { SYSTEM_NAMESPACE } from "../src/calico-cluster.js";
import {
  ADMISSION_DEPLOYMENT,
  ENV_NAMESPACE,
  IMAGE_REF,
  IMAGE_REPOSITORY,
  IMAGE_TAG,
  KYVERNO_CONTEXT,
  POLICY_NAME,
  PULL_SECRET,
  REGISTRY_HOST,
  REGISTRY_USER,
} from "../src/kyverno-cluster.js";
import { eventually } from "../e2e/support.js";

/**
 * **Mảnh 4 — nền Job 2 Kyverno** của chương trình cụm kind + Prometheus thật: cụm `udp-kyverno`
 * với registry zot TLS trên mạng kind, Kyverno Helm thật và policy sinh từ adapter sản phẩm.
 *
 * Cổng ra (đăng ký trước): (1) pod ở namespace env kéo được image `kind-registry:5000/udp-e2e`
 * và chạy, digest khớp registry; (2) admission controller Ready, webhook configuration của
 * Kyverno tồn tại, `ImageValidatingPolicy udp-require-signed-images` đọc lại từ cụm có
 * `mutateDigest: false` + `required: true` (+ verifyDigest, credentials.secrets, namespaceSelector
 * `udp.environment` Exists); (3) pod thăm dò mang image chưa ký của repo project sinh vi phạm
 * trong PolicyReport. Raw ghi vào `docs/measurements/raw/cluster-m4-*.json`.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const DIR =
  process.env["UDP_KYVERNO_DIR"] ?? join(tmpdir(), "udp-kyverno-cluster");
const GATE_POD = "m4-gate";
const PROBE_POD = "m4-probe";

const gate: Record<string, unknown> = {};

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

/** Digest manifest từ registry API của lượt (TLS bằng CA lượt, auth htpasswd lượt) */
async function registryDigest(): Promise<string> {
  const password = readFileSync(
    join(DIR, "registry", "registry-password.txt"),
    "utf8",
  );
  const ca = readFileSync(join(DIR, "registry", "ca.crt"));
  const repo = IMAGE_REPOSITORY.slice(REGISTRY_HOST.length + 1);
  return new Promise((resolvePromise, reject) => {
    const req = request(
      {
        host: "kind-registry",
        port: 5000,
        path: `/v2/${repo}/manifests/${IMAGE_TAG}`,
        method: "GET",
        ca,
        auth: `${REGISTRY_USER}:${password}`,
        headers: {
          Accept:
            "application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json",
        },
      },
      (res) => {
        res.resume();
        const digest = res.headers["docker-content-digest"];
        if (res.statusCode === 200 && typeof digest === "string") {
          resolvePromise(digest);
        } else {
          reject(
            new Error(
              `registry trả ${String(res.statusCode)} cho manifest ${IMAGE_REF}, digest=${String(digest)}`,
            ),
          );
        }
      },
    );
    req.on("error", reject);
    req.end();
  });
}

function applyPod(name: string): void {
  const manifest = {
    apiVersion: "v1",
    kind: "Pod",
    metadata: { name, namespace: ENV_NAMESPACE, labels: { app: name } },
    spec: {
      restartPolicy: "Never",
      imagePullSecrets: [{ name: PULL_SECRET }],
      containers: [
        {
          name: "gate",
          image: IMAGE_REF,
          command: ["sleep", "3600"],
          resources: {
            requests: { cpu: "10m", memory: "16Mi" },
            limits: { cpu: "100m", memory: "64Mi" },
          },
        },
      ],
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

interface PodBody {
  status: {
    phase: string;
    containerStatuses?: { imageID: string; ready: boolean }[];
  };
}

interface PolicyBody {
  spec: {
    validationConfigurations: {
      required: boolean;
      verifyDigest: boolean;
      mutateDigest: boolean;
    };
    credentials: { secrets: string[] };
    matchConstraints: {
      namespaceSelector: {
        matchExpressions: { key: string; operator: string }[];
      };
    };
  };
}

interface PolicyReportList {
  items: {
    results?: {
      policy: string;
      result: string;
      message?: string;
      resources?: { kind: string; name: string; namespace?: string }[];
    }[];
  }[];
}

afterAll(() => {
  try {
    kube([
      "delete",
      "pod",
      GATE_POD,
      PROBE_POD,
      "-n",
      ENV_NAMESPACE,
      "--ignore-not-found",
      "--wait=false",
    ]);
  } catch {
    // Raw vẫn phải ghi dù dọn pod hỏng — cổng đã chấm xong ở các test trên
  }
  const at = new Date();
  const dir = resolve(ROOT, "docs/measurements/raw");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    resolve(dir, `cluster-m4-${rawStamp(at)}.json`),
    `${JSON.stringify(
      {
        experiment: "cluster-m4",
        at: at.toISOString(),
        environment: clusterRawEnvironment("kind-kyverno", KYVERNO_CONTEXT),
        data: gate,
      },
      null,
      2,
    )}\n`,
  );
});

describe("Mảnh 4 — nền Kyverno trên cụm có registry thật", () => {
  it("admission Ready, webhook configuration tồn tại, policy đọc lại đúng trường", () => {
    const deployment = kubeJson<{
      status: { availableReplicas?: number; readyReplicas?: number };
    }>(["get", `deployment/${ADMISSION_DEPLOYMENT}`, "-n", SYSTEM_NAMESPACE]);
    gate["admission"] = deployment.status;
    expect(deployment.status.availableReplicas ?? 0).toBeGreaterThanOrEqual(1);

    const webhooks = kubeJson<{ items: { metadata: { name: string } }[] }>([
      "get",
      "validatingwebhookconfiguration",
    ]);
    const kyvernoWebhooks = webhooks.items
      .map((item) => item.metadata.name)
      .filter((name) => name.includes("kyverno"));
    gate["webhookConfigurations"] = kyvernoWebhooks;
    expect(kyvernoWebhooks.length).toBeGreaterThan(0);

    const policy = kubeJson<PolicyBody>([
      "get",
      "imagevalidatingpolicy",
      POLICY_NAME,
    ]);
    gate["policy"] = policy.spec;
    expect(policy.spec.validationConfigurations).toEqual({
      required: true,
      verifyDigest: true,
      mutateDigest: false,
    });
    expect(policy.spec.credentials.secrets).toEqual([PULL_SECRET]);
    expect(
      policy.spec.matchConstraints.namespaceSelector.matchExpressions,
    ).toEqual([{ key: "udp.environment", operator: "Exists" }]);
  });

  it("pod ở namespace env kéo được image từ registry và digest khớp registry", async () => {
    applyPod(GATE_POD);
    const pod = kubeJson<PodBody>([
      "get",
      `pod/${GATE_POD}`,
      "-n",
      ENV_NAMESPACE,
    ]);
    const imageID = pod.status.containerStatuses?.[0]?.imageID ?? "";
    const podDigest = imageID.split("@")[1] ?? "";
    const manifestDigest = await registryDigest();
    gate["image"] = { ref: IMAGE_REF, imageID, podDigest, manifestDigest };
    expect(pod.status.phase).toBe("Running");
    expect(podDigest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(podDigest).toBe(manifestDigest);
  });

  it("pod thăm dò image chưa ký sinh vi phạm trong PolicyReport", async () => {
    applyPod(PROBE_POD);
    const violation = await eventually(
      () => {
        const reports = kubeJson<PolicyReportList>([
          "get",
          "policyreport",
          "-n",
          ENV_NAMESPACE,
        ]);
        for (const report of reports.items) {
          for (const result of report.results ?? []) {
            const forProbe = (result.resources ?? []).some(
              (r) => r.kind === "Pod" && r.name === PROBE_POD,
            );
            if (
              result.policy === POLICY_NAME &&
              result.result === "fail" &&
              forProbe
            ) {
              return result;
            }
          }
        }
        return undefined;
      },
      300_000,
      `vi phạm ${POLICY_NAME} cho pod ${PROBE_POD} trong PolicyReport`,
    );
    gate["probeViolation"] = violation;
    expect(violation.policy).toBe(POLICY_NAME);
    expect(violation.result).toBe("fail");
  });
});
