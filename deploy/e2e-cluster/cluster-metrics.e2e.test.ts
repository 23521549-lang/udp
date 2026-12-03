import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SEED_ADMIN_EMAIL } from "@udp/db/seed-constants";
import { afterAll, describe, expect, it } from "vitest";
import { SAMPLE_NAMESPACE } from "../src/cluster.js";
import {
  CALICO_CONTEXT,
  PROMETHEUS_RELEASE,
  SYSTEM_NAMESPACE,
} from "../src/calico-cluster.js";
import { api, eventually, login, promQuery } from "../e2e/support.js";

/**
 * **Mảnh 0 — nền Job 1** của chương trình cụm kind + Prometheus thật: cụm Calico + metrics-server +
 * stack UDP + Prometheus của domain Monitoring (kube-prometheus-stack ở `udp-system`) + workload §7.4.
 *
 * Cổng ra (đăng ký trước): PromQL `up` của workload qua Prometheus domain = 1; `GET /admin/platform`
 * node không còn `unavailable`; chuỗi đếm §7.4 xuất hiện sau một đợt tải ngắn. Raw ghi vào
 * `docs/measurements/raw/cluster-m0-*.json` và lên artifact của job `cluster-metrics`.
 */

/** Service Prometheus của domain: <fullname>-prometheus với fullnameOverride = tên release (values stack) */
const DOMAIN_PROMETHEUS = `${PROMETHEUS_RELEASE}-prometheus:9090`;
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

interface PlatformBody {
  platform: {
    release: string;
    node: { state: string; reason?: string };
  };
}

const gate: Record<string, unknown> = {};
let portForward: ChildProcess | undefined;

afterAll(() => {
  portForward?.kill();
  const stamp = new Date()
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\..+$/, "")
    .replace("T", "-");
  const dir = resolve(ROOT, "docs/measurements/raw");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    resolve(dir, `cluster-m0-${stamp}.json`),
    `${JSON.stringify(
      {
        experiment: "cluster-m0",
        at: new Date().toISOString(),
        environment: {
          commit: process.env["GITHUB_SHA"] ?? null,
          geometry: "kind-calico",
          context: CALICO_CONTEXT,
        },
        data: gate,
      },
      null,
      2,
    )}\n`,
  );
});

describe("Mảnh 0 — nền cụm đo", () => {
  it("tín hiệu node hết unavailable nhờ metrics-server", async () => {
    const admin = await login(SEED_ADMIN_EMAIL);
    const res = await api<PlatformBody>(admin, "GET", "/admin/platform");
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    gate["platformNode"] = res.body.platform.node;
    expect(res.body.platform.node.state).toBe("ok");
  });

  it("Prometheus domain scrape được workload §7.4 (up = 1)", async () => {
    const up = await eventually(
      () =>
        promQuery(
          SYSTEM_NAMESPACE,
          `up{namespace="${SAMPLE_NAMESPACE}"}`,
          DOMAIN_PROMETHEUS,
        ).find((r) => r.value[1] === "1"),
      240_000,
      `target sample-app ở ${SAMPLE_NAMESPACE} qua Prometheus domain`,
    );
    gate["up"] = up;
    expect(up.metric["namespace"]).toBe(SAMPLE_NAMESPACE);
  });

  it("chuỗi đếm §7.4 xuất hiện sau đợt tải ngắn", async () => {
    portForward = spawn(
      "kubectl",
      [
        "--context",
        CALICO_CONTEXT,
        "-n",
        SAMPLE_NAMESPACE,
        "port-forward",
        "svc/sample-app",
        "3010:3010",
      ],
      { stdio: "ignore" },
    );
    await eventually(
      () => {
        try {
          execFileSync("curl", ["-sf", "http://127.0.0.1:3010/healthz"], {
            encoding: "utf8",
          });
          return true;
        } catch {
          return undefined;
        }
      },
      60_000,
      "port-forward tới sample-app",
    );
    execFileSync(
      "pnpm",
      [
        "--filter",
        "@udp/sample-app",
        "load",
        "--",
        "--base",
        "http://127.0.0.1:3010",
        "--rps",
        "20",
        "--duration",
        "20",
      ],
      { cwd: ROOT, encoding: "utf8", timeout: 120_000 },
    );
    const counted = await eventually(
      () => {
        const rows = promQuery(
          SYSTEM_NAMESPACE,
          `sum(http_server_request_duration_seconds_count{service_name="sample-app",namespace="${SAMPLE_NAMESPACE}",ff=""})`,
          DOMAIN_PROMETHEUS,
        );
        const row = rows[0];
        return row !== undefined && Number(row.value[1]) > 0 ? row : undefined;
      },
      180_000,
      "chuỗi đếm §7.4 của sample-app",
    );
    gate["countSeries"] = counted;
    expect(Number(counted.value[1])).toBeGreaterThan(0);
  });
});
