/**
 * Hằng của cụm đo Calico (chương trình cụm kind + Prometheus thật) — một nơi cho script dựng cụm
 * (`up-calico.ts`), E2E của job `cluster-metrics` và test canh ghim version.
 */

export const CALICO_CLUSTER = "udp-calico";
export const CALICO_CONTEXT = `kind-${CALICO_CLUSTER}`;
/** Ghim version manifest Calico (đơn manifest, tránh nhánh CRD theo version Kubernetes của operator) */
export const CALICO_VERSION = "v3.33.1";
export const CALICO_MANIFEST_URL = `https://raw.githubusercontent.com/projectcalico/calico/${CALICO_VERSION}/manifests/calico.yaml`;
/** Ghim version metrics-server; kubelet của kind dùng chứng chỉ tự ký nên cần --kubelet-insecure-tls */
export const METRICS_SERVER_VERSION = "v0.9.1";
export const METRICS_SERVER_URL = `https://github.com/kubernetes-sigs/metrics-server/releases/download/${METRICS_SERVER_VERSION}/components.yaml`;
/** Namespace hệ thống của tenant (§12.2) — nơi domain Monitoring cài Prometheus */
export const SYSTEM_NAMESPACE = "udp-system";
export const PROMETHEUS_RELEASE = "udp-prometheus";
