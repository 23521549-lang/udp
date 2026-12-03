import { helmChart } from "@udp/config/helm-charts";
import { z } from "zod";
import type { DomainAdapter } from "@udp/adapter-core";
import { createHelmBasedAdapter } from "../../adapter-base/helm.js";
import { secretsStoreBinding } from "../../adapter-base/secrets-store.js";

/**
 * Adapter AWS Secrets Manager (§5.5 Secrets Management, Plan #34 QĐ-3) — họ Helm, hai release:
 * Secrets Store CSI Driver rồi provider của AWS.
 *
 * Định danh là IRSA: workload đọc bí mật bằng IAM role gắn vào ServiceAccount — không khoá tĩnh
 * nào trong cluster. Role ARN đi trong binding cho `SecretProviderClass` của project.
 */

export const awsSecretsManagerConfigSchema = z.object({
  region: z.string().regex(/^[a-z]{2}(-gov)?-[a-z]+-\d$/),
  /** IAM role mà workload assume qua IRSA */
  roleArn: z
    .string()
    .regex(/^arn:aws:iam::\d{12}:role\/[A-Za-z0-9+=,.@_/-]{1,128}$/),
  /** Chu kỳ CSI driver hỏi lại bí mật đã xoay, giây */
  rotationPollSeconds: z.number().int().min(30).max(3600).default(120),
});

/** Giá trị của CSI driver — chung cho cả hai version, chỉ toạ độ chart đổi (02/12/2026: 1.4.5 ⇒ 1.4.8, provider 0.3.9 ⇒ 0.3.11) */
const csiDriverValues = (config: unknown): Record<string, unknown> => ({
  syncSecret: { enabled: true },
  enableSecretRotation: true,
  rotationPollInterval: `${String(awsSecretsManagerConfigSchema.parse(config).rotationPollSeconds)}s`,
});

const adapter: DomainAdapter = createHelmBasedAdapter({
  domainType: "SECRETS",
  toolId: "aws-secrets-manager",
  version: "1.0.1",
  upgradesFrom: [
    {
      version: "1.0.0",
      chart: {
        name: "secrets-store-csi-driver",
        version: "1.4.5",
        repo: "https://kubernetes-sigs.github.io/secrets-store-csi-driver/charts",
      },
      values: csiDriverValues,
      companions: [
        {
          releaseName: "udp-csi-provider-aws",
          chart: {
            name: "secrets-store-csi-driver-provider-aws",
            version: "0.3.9",
            repo: "https://aws.github.io/secrets-store-csi-driver-provider-aws",
          },
          /** Định nghĩa của bản 1.0.0: khoá `install` trỏ tới một subchart mà chart provider không có ở cả 0.3.9 lẫn 0.3.11 */
          values: () => ({ "secrets-store-csi-driver": { install: false } }),
        },
      ],
    },
  ],
  scope: "cluster",
  capabilities: {
    provides: [{ id: "secrets.store", version: "1.0.0" }],
    requires: [],
  },
  configSchema: awsSecretsManagerConfigSchema,
  chart: helmChart("secrets-store-csi-driver"),
  releaseName: "udp-csi-secrets-store",
  quotaDimensions: [],
  ignoredKeyPrefixes: ["kubectl.kubernetes.io/", "helm.sh/"],

  values: csiDriverValues,
  companions: [
    {
      releaseName: "udp-csi-provider-aws",
      chart: helmChart("secrets-store-csi-driver-provider-aws"),
      /**
       * Chart provider không mang subchart CSI driver (kiểm `Chart.yaml` của 0.3.9 và 0.3.11 ngày 02/12/2026):
       * driver do release chính cài. Bản 1.0.0 đặt `secrets-store-csi-driver.install: false` — một khoá không
       * tồn tại, Helm bỏ qua trong im lặng; bản này bỏ khoá chết đó, manifest sinh ra không đổi.
       */
      values: () => ({}),
    },
  ],

  bindings: (_ctx, config) => {
    const { region, roleArn } = awsSecretsManagerConfigSchema.parse(config);
    return [
      secretsStoreBinding("secrets:aws-secrets-manager", "aws", {
        region,
        roleArn,
      }),
    ];
  },
});

export default adapter;
