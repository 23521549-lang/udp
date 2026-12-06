import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { helmChart } from "@udp/config/helm-charts";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  CALICO_MANIFEST_URL,
  CALICO_VERSION,
  METRICS_SERVER_URL,
  METRICS_SERVER_VERSION,
  PROMETHEUS_RELEASE,
  SYSTEM_NAMESPACE,
} from "../src/calico-cluster.js";
import { HOST_PORTS, SAMPLE_NAMESPACE } from "../src/cluster.js";

/**
 * Cụm đo Calico (chương trình cụm kind + Prometheus thật): config riêng không đụng cụm kindnet cũ,
 * mọi thứ tải về đều ghim version, PodMonitor trỏ đúng namespace env của seed.
 */

const here = dirname(fileURLToPath(import.meta.url));
const read = (path: string): string =>
  readFileSync(resolve(here, path), "utf8");

interface KindConfig {
  networking?: { disableDefaultCNI?: boolean; podSubnet?: string };
  nodes: {
    role: string;
    extraPortMappings?: { containerPort: number; hostPort: number }[];
  }[];
}

describe("cụm đo Calico", () => {
  it("cluster-calico.yaml tắt CNI mặc định, podSubnet khớp IPPool Calico, cổng máy như cụm cũ", () => {
    const config = parse(read("../kind/cluster-calico.yaml")) as KindConfig;
    expect(config.networking?.disableDefaultCNI).toBe(true);
    expect(config.networking?.podSubnet).toBe("192.168.0.0/16");
    expect(config.nodes).toHaveLength(1);
    expect(config.nodes[0]?.role).toBe("control-plane");
    const ports = (config.nodes[0]?.extraPortMappings ?? []).map(
      (p) => p.hostPort,
    );
    expect(ports).toEqual([HOST_PORTS.portal, HOST_PORTS.flagService]);
  });

  it("cluster.yaml cũ không bị đổi thành Calico (job kind giữ kindnet)", () => {
    const config = parse(read("../kind/cluster.yaml")) as KindConfig;
    expect(config.networking?.disableDefaultCNI).toBeUndefined();
  });

  it("manifest tải về đều ghim version trong URL", () => {
    expect(CALICO_MANIFEST_URL).toContain(`/${CALICO_VERSION}/`);
    expect(CALICO_MANIFEST_URL).toContain("manifests/calico.yaml");
    expect(METRICS_SERVER_URL).toContain(
      `/download/${METRICS_SERVER_VERSION}/components.yaml`,
    );
  });

  it("chart Prometheus lấy ghim từ bảng chart của sản phẩm, không ghim riêng", () => {
    const chart = helmChart("kube-prometheus-stack");
    expect(chart.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(chart.repo).toContain("prometheus-community");
    const up = read("../src/up-calico.ts");
    expect(up).toContain('helmChart("kube-prometheus-stack")');
    expect(up).not.toContain(chart.version);
  });

  it("PodMonitor chọn đúng workload mẫu ở namespace env của seed", () => {
    const monitor = parse(read("../kind/sample-app-podmonitor.yaml")) as {
      metadata: { namespace: string; labels: Record<string, string> };
      spec: {
        namespaceSelector: { matchNames: string[] };
        selector: { matchLabels: Record<string, string> };
        podMetricsEndpoints: { port: string; path: string }[];
      };
    };
    expect(monitor.metadata.namespace).toBe(SYSTEM_NAMESPACE);
    expect(monitor.metadata.labels["release"]).toBe(PROMETHEUS_RELEASE);
    expect(monitor.spec.namespaceSelector.matchNames).toEqual([
      SAMPLE_NAMESPACE,
    ]);
    expect(monitor.spec.selector.matchLabels["app.kubernetes.io/name"]).toBe(
      "sample-app",
    );
    expect(monitor.spec.podMetricsEndpoints[0]?.path).toBe("/metrics");
  });

  it("values stack không chứa mật khẩu Grafana (script sinh từng lượt)", () => {
    const values = read("../kind/prometheus-stack-values.yaml");
    expect(values).not.toContain("adminPassword");
    const up = read("../src/up-calico.ts");
    expect(up).toContain("randomBytes(24)");
  });

  it("script đo mảnh 1 nói với đúng cụm Calico, mask bí mật và có bước thu hồi", () => {
    const script = read("../kind/test-cluster.sh");
    expect(script).toContain('CONTEXT="kind-udp-calico"');
    expect(script).toContain("::add-mask::");
    expect(script).toContain("test:cluster");
    expect(script).toContain("cleanup");
    // Token quản trị tạm ở kube-system như test-real.sh, không ở namespace udp
    expect(script).toContain("-n kube-system");
    expect(script).toContain("grep -cF");
  });

  it("fullnameOverride ghim tên Prometheus suy ra từ tên release", () => {
    const values = parse(read("../kind/prometheus-stack-values.yaml")) as {
      fullnameOverride?: string;
    };
    expect(values.fullnameOverride).toBe(PROMETHEUS_RELEASE);
    // Helper fullname của chart cắt 26 ký tự: tên release dài hơn thì tên suy ra lại lệch
    expect(PROMETHEUS_RELEASE.length).toBeLessThanOrEqual(26);
    const up = read("../src/up-calico.ts");
    expect(up).toContain("prometheus-${PROMETHEUS_RELEASE}-prometheus");
    const e2e = read("../e2e-cluster/cluster-metrics.e2e.test.ts");
    expect(e2e).toContain("${PROMETHEUS_RELEASE}-prometheus:9090");
  });
});
