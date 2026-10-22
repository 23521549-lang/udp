import { randomUUID } from "node:crypto";
import type { GlobalSetupContext } from "vitest/node";
import {
  bootstrapManifests,
  SYSTEM_NAMESPACE,
} from "../../src/modules/cluster/bootstrap.js";
import { adminAccess, rawCall, realTarget, type RealRun } from "./target.js";

/**
 * [Plan #68] Dựng tenant MỘT lần cho cả bộ `test:real`, rồi dọn.
 *
 * Project có id ngẫu nhiên mỗi lượt ⇒ namespace environment riêng, không giẫm namespace `udp` của chính UDP (kind) hay
 * namespace của seed mà E9 đọc sau đó. `udp-system` và ClusterRole `udp-tooling-crd` mang tên cố định của sản phẩm: chúng
 * được áp lại (server-side apply), và một `udp-system` đang `Terminating` từ lượt trước (envtest không có controller
 * namespace) làm lượt này dừng ngay với lý do, thay vì đỏ giữa chừng.
 *
 * Chỉ id project và tên namespace đi qua `provide` - không bao giờ token.
 */

export const QUOTA = {
  maxNodes: 3,
  maxNodeSize: "small",
  maxDatabases: 1,
  maxStorageGb: 10,
  maxLoadBalancers: 1,
} as const;

export function runManifests(run: RealRun) {
  return bootstrapManifests({
    projectId: run.projectId,
    environments: run.namespaces.map((k8sNamespace, i) => ({
      name: i === 0 ? "dev" : "prod",
      k8sNamespace,
    })),
    quota: QUOTA,
  });
}

export default async function setup({
  provide,
}: GlobalSetupContext): Promise<() => Promise<void>> {
  const target = realTarget();
  const short = randomUUID().slice(0, 8);
  const run: RealRun = {
    projectId: randomUUID(),
    namespaces: [`udp-real-${short}-dev`, `udp-real-${short}-prod`],
  };

  const existing = await rawCall(
    target,
    target.adminToken,
    "GET",
    `/api/v1/namespaces/${SYSTEM_NAMESPACE}`,
  );
  const phase = (existing.body["status"] as { phase?: string } | undefined)
    ?.phase;
  if (existing.status === 200 && phase === "Terminating") {
    throw new Error(
      `${SYSTEM_NAMESPACE} đang Terminating từ lượt trước - khởi động lại API server của envtest (deploy/envtest/up.sh)`,
    );
  }

  const client = await adminAccess(target).getClient("tooling");
  for (const m of runManifests(run)) {
    await client.write("apply", m.ref, m.body);
  }
  provide("realRun", run);

  return async () => {
    // Đối tượng KHÔNG thuộc namespace nào (Namespace, ClusterRole, ClusterRoleBinding), ngược thứ tự áp; xoá namespace
    // kéo theo mọi thứ trong nó. Suy từ chính danh sách manifest - không chép tên tay
    const teardown = await adminAccess(target).getClient("tooling");
    for (const m of runManifests(run).reverse()) {
      if (m.ref.namespace === undefined) await teardown.write("delete", m.ref);
    }
  };
}
