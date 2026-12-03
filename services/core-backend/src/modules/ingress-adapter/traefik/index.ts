import { helmChart } from "@udp/config/helm-charts";
import { z } from "zod";
import type { DomainAdapter } from "@udp/adapter-core";
import { createHelmBasedAdapter } from "../../adapter-base/helm.js";
import { trafficSplitBinding } from "../../adapter-base/traffic-router.js";

/**
 * Adapter Traefik (§5.5 Ingress, Plan #33) — họ Helm, chart `traefik`.
 *
 * `ingress.traffic-split` với `provider: traefik` — chia trọng số qua `TraefikService`. Mở Service
 * LoadBalancer ⇒ tiêu thụ `maxLoadBalancers` (QĐ-5).
 */

export const traefikConfigSchema = z.object({
  replicas: z.number().int().min(1).max(5).default(2),
  /** Bật dashboard của Traefik (chỉ trong cluster, không có IngressRoute công khai) */
  dashboard: z.boolean().default(false),
});

/** Giá trị của chart — chung cho cả hai version, chỉ toạ độ chart đổi (02/12/2026: 32.1.0 ⇒ 32.1.1) */
const traefikValues = (config: unknown): Record<string, unknown> => {
  const parsed = traefikConfigSchema.parse(config);
  return {
    deployment: { replicas: parsed.replicas },
    service: { type: "LoadBalancer" },
    ingressRoute: { dashboard: { enabled: parsed.dashboard } },
    providers: {
      kubernetesCRD: { enabled: true },
      kubernetesIngress: { enabled: true },
    },
    metrics: { prometheus: { entryPoint: "metrics" } },
  };
};

const adapter: DomainAdapter = createHelmBasedAdapter({
  domainType: "INGRESS",
  toolId: "traefik",
  version: "1.0.1",
  upgradesFrom: [
    {
      version: "1.0.0",
      chart: {
        name: "traefik",
        version: "32.1.0",
        repo: "https://traefik.github.io/charts",
      },
      values: traefikValues,
    },
  ],
  scope: "cluster",
  capabilities: {
    provides: [{ id: "ingress.traffic-split", version: "1.0.0" }],
    requires: [],
    recommends: ["metrics.query"],
  },
  configSchema: traefikConfigSchema,
  chart: helmChart("traefik"),
  releaseName: "udp-traefik",
  quotaDimensions: ["maxLoadBalancers"],
  ignoredKeyPrefixes: ["kubectl.kubernetes.io/", "helm.sh/"],

  values: traefikValues,

  bindings: () => [
    trafficSplitBinding("ingress.traffic-split", "ingress:traefik", "traefik"),
  ],
});

export default adapter;
