import { helmChart } from "@udp/config/helm-charts";
import { z } from "zod";
import type { DomainAdapter } from "@udp/adapter-core";
import { createHelmBasedAdapter } from "../../adapter-base/helm.js";
import { trafficSplitBinding } from "../../adapter-base/traffic-router.js";

/**
 * Adapter Istio (§5.5 Service Mesh, Plan #33) — họ Helm, ba release theo đúng thứ tự Istio
 * yêu cầu: `base` (CRD) → `istiod` (control plane) → `gateway` (ingress của mesh).
 *
 * `mesh.traffic-split` với `provider: istio` — Flagger và Argo Rollouts điều khiển canary bằng
 * VirtualService. Gateway tạo một Service LoadBalancer ⇒ tiêu thụ `maxLoadBalancers` (QĐ-5).
 */

export const istioConfigSchema = z.object({
  /** Ghi access log của Envoy ra stdout — tiện gỡ lỗi, tốn log */
  accessLog: z.boolean().default(false),
  /** Tỉ lệ trace được lấy mẫu, phần trăm */
  tracingSamplingPercent: z.number().min(0).max(100).default(1),
});

const REPO = "https://istio-release.storage.googleapis.com/charts";

/** Giá trị của ba chart — chung cho cả hai version, chỉ toạ độ chart đổi (02/12/2026: 1.23.2 ⇒ 1.23.6) */
const baseValues = (): Record<string, unknown> => ({
  defaultRevision: "default",
});
const istiodValues = (config: unknown): Record<string, unknown> => {
  const parsed = istioConfigSchema.parse(config);
  return {
    meshConfig: {
      accessLogFile: parsed.accessLog ? "/dev/stdout" : "",
      defaultConfig: {
        tracing: { sampling: parsed.tracingSamplingPercent },
      },
    },
  };
};
const gatewayValues = (): Record<string, unknown> => ({
  service: { type: "LoadBalancer" },
});

const adapter: DomainAdapter = createHelmBasedAdapter({
  domainType: "SERVICE_MESH",
  toolId: "istio",
  version: "1.0.1",
  upgradesFrom: [
    {
      version: "1.0.0",
      chart: { name: "base", version: "1.23.2", repo: REPO },
      values: baseValues,
      companions: [
        {
          releaseName: "udp-istiod",
          chart: { name: "istiod", version: "1.23.2", repo: REPO },
          values: istiodValues,
        },
        {
          releaseName: "udp-istio-ingress",
          chart: { name: "gateway", version: "1.23.2", repo: REPO },
          values: gatewayValues,
        },
      ],
    },
  ],
  scope: "cluster",
  capabilities: {
    provides: [{ id: "mesh.traffic-split", version: "1.0.0" }],
    requires: [],
    recommends: ["metrics.query", "traces.sink"],
  },
  configSchema: istioConfigSchema,
  chart: helmChart("base"),
  releaseName: "udp-istio-base",
  quotaDimensions: ["maxLoadBalancers"],
  ignoredKeyPrefixes: ["kubectl.kubernetes.io/", "helm.sh/"],

  values: baseValues,
  companions: [
    {
      releaseName: "udp-istiod",
      chart: helmChart("istiod"),
      values: istiodValues,
    },
    {
      releaseName: "udp-istio-ingress",
      chart: helmChart("gateway"),
      values: gatewayValues,
    },
  ],

  bindings: () => [
    trafficSplitBinding("mesh.traffic-split", "service_mesh:istio", "istio"),
  ],
});

export default adapter;
