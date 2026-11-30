import { spawnSync } from "node:child_process";
import { KIND_CLUSTER } from "./cluster.js";

/**
 * [Plan #68] Audit log của API server trên cụm kind - chỉ khi `UDP_KIND_AUDIT=1` (bước `deploy:up` của job `kind`), để
 * `test:real` đọc được ai đã ghi gì. `deploy/kind/cluster.yaml` dùng chung không đổi; cấu hình có audit là một bản sao
 * nối thêm vào node control-plane.
 *
 * Ba bẫy mà QA vòng C của Plan #68 đọc từ nguồn kind v0.31.0:
 *
 *  - kind sinh cấu hình kubeadm **v1beta3** kể cả với node 1.35: `extraArgs` là MAP chuỗi → chuỗi.
 *  - Bản vá ghi `apiVersion` không khớp tài liệu kind sinh ra bị **bỏ qua im lặng** (cụm lên, không audit) ⇒ bản vá
 *    không ghi `apiVersion`, và `assertKindAudit` kiểm ngay sau khi dựng cụm - fail-closed.
 *  - Log bị xoay theo `maxsize` ⇒ bộ đọc `cat` mọi `audit*.log`.
 *
 * Policy là `deploy/envtest/audit-policy.yaml` - cùng tệp với envtest ở máy dev: mức Metadata, không thân request nào
 * (thân TokenRequest và TokenReview mang token).
 */

export const KIND_AUDIT_ENV = "UDP_KIND_AUDIT";
const POLICY_IN_NODE = "/etc/kubernetes/policies/audit-policy.yaml";
export const AUDIT_DIR_IN_NODE = "/var/log/kubernetes/audit";

export const kindAuditEnabled = (
  env: NodeJS.ProcessEnv = process.env,
): boolean => env[KIND_AUDIT_ENV] === "1";

/** Tên container của node control-plane mà kind dựng - nơi `docker exec` đọc log */
export const CONTROL_PLANE_CONTAINER = `${KIND_CLUSTER}-control-plane`;

/**
 * Cấu hình kind có audit: `base` (nội dung `cluster.yaml`, node control-plane là node CUỐI) nối thêm `extraMounts` và
 * `kubeadmConfigPatches` vào node đó. `policyPath` là đường TUYỆT ĐỐI trên máy chạy `kind`.
 */
export function kindConfigWithAudit(base: string, policyPath: string): string {
  const lines = base.trimEnd().split("\n");
  const isControlPlane = (l: string): boolean =>
    /^\s*- role:\s*control-plane\s*$/.test(l);
  let last = -1;
  lines.forEach((l, i) => {
    if (isControlPlane(l)) last = i;
  });
  if (last === -1 || lines.slice(last + 1).some((l) => /^\s*- role:/.test(l))) {
    throw new Error(
      "cluster.yaml: node control-plane phải là node cuối - kind-audit nối thêm vào nó",
    );
  }
  const indent = " ".repeat((lines[last] ?? "").indexOf("-") + 2);
  const block = [
    "extraMounts:",
    `  - hostPath: ${JSON.stringify(policyPath)}`,
    `    containerPath: ${POLICY_IN_NODE}`,
    "    readOnly: true",
    "kubeadmConfigPatches:",
    "  - |",
    "    kind: ClusterConfiguration",
    "    apiServer:",
    "      extraArgs:",
    `        audit-policy-file: "${POLICY_IN_NODE}"`,
    `        audit-log-path: "${AUDIT_DIR_IN_NODE}/audit.log"`,
    '        audit-log-maxsize: "100"',
    '        audit-log-maxbackup: "1"',
    "      extraVolumes:",
    "        - name: audit-policies",
    "          hostPath: /etc/kubernetes/policies",
    "          mountPath: /etc/kubernetes/policies",
    "          readOnly: true",
    "          pathType: DirectoryOrCreate",
    "        - name: audit-logs",
    `          hostPath: ${AUDIT_DIR_IN_NODE}`,
    `          mountPath: ${AUDIT_DIR_IN_NODE}`,
    "          readOnly: false",
    "          pathType: DirectoryOrCreate",
  ].map((l) => `${indent}${l}`);
  return `${[...lines, ...block].join("\n")}\n`;
}

/**
 * Fail-closed: kube-apiserver của node THẬT SỰ chạy với audit policy. Bản vá bị kind bỏ qua thì cụm vẫn lên - không có
 * phép kiểm này, `test:real` sẽ đọc một log không tồn tại và báo lỗi xa chỗ phải sửa.
 */
export function assertKindAudit(): void {
  const manifest = spawnSync(
    "docker",
    [
      "exec",
      CONTROL_PLANE_CONTAINER,
      "grep",
      "-c",
      "--",
      `--audit-policy-file=${POLICY_IN_NODE}`,
      "/etc/kubernetes/manifests/kube-apiserver.yaml",
    ],
    { encoding: "utf8" },
  );
  if (manifest.status !== 0 || manifest.stdout.trim() !== "1") {
    throw new Error(
      `${KIND_AUDIT_ENV}=1 mà kube-apiserver của ${CONTROL_PLANE_CONTAINER} không chạy với audit policy - cụm cũ dựng không có audit (kind delete cluster --name ${KIND_CLUSTER}) hay kind bỏ qua bản vá`,
    );
  }
}

/** `UDP_REAL_AUDIT` cho `test:real`: mọi tệp `audit*.log` (log bị xoay) trong node control-plane */
export const kindAuditSource = (): string =>
  `docker:${CONTROL_PLANE_CONTAINER}:${AUDIT_DIR_IN_NODE}`;
