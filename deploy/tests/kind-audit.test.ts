import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { kindConfigWithAudit } from "../src/kind-audit.js";

/**
 * [Plan #68] Cấu hình kind có audit log (`UDP_KIND_AUDIT=1`). Ba cách nó hỏng mà cụm vẫn lên - kind bỏ qua bản vá
 * không khớp, không báo lỗi (QA vòng C, nguồn kind v0.31.0):
 *
 *  - bản vá ghi `apiVersion` (v1beta4) trong khi kind sinh v1beta3 ⇒ bị bỏ qua, cụm không audit;
 *  - `extraArgs` dạng danh sách hay giá trị số ⇒ kubeadm v1beta3 giải mã đỏ;
 *  - mất `extraPortMappings` của `cluster.yaml` ⇒ Portal và Service 2 không ra tới máy.
 */

const here = dirname(fileURLToPath(import.meta.url));
const BASE = readFileSync(resolve(here, "../kind/cluster.yaml"), "utf8");
const POLICY = "/abs/repo/deploy/envtest/audit-policy.yaml";

interface KindNode {
  role: string;
  extraPortMappings?: unknown[];
  extraMounts?: { hostPath: string; containerPath: string }[];
  kubeadmConfigPatches?: string[];
}

const nodesOf = (text: string): KindNode[] =>
  (parse(text) as { nodes: KindNode[] }).nodes;

describe("cấu hình kind có audit (Plan #68)", () => {
  const generated = kindConfigWithAudit(BASE, POLICY);
  const nodes = nodesOf(generated);
  const plane = nodes.find((n) => n.role === "control-plane") as KindNode;

  it("giữ nguyên mọi node và cổng của cluster.yaml", () => {
    const base = nodesOf(BASE);
    expect(nodes).toHaveLength(base.length);
    expect(plane.extraPortMappings).toEqual(
      base.find((n) => n.role === "control-plane")?.extraPortMappings,
    );
  });

  it("mount policy bằng đường tuyệt đối vào đúng chỗ extraArgs trỏ tới", () => {
    expect(plane.extraMounts).toEqual([
      {
        hostPath: POLICY,
        containerPath: "/etc/kubernetes/policies/audit-policy.yaml",
        readOnly: true,
      },
    ]);
  });

  it("bản vá kubeadm không ghi apiVersion, extraArgs là map chuỗi, extraVolumes là danh sách", () => {
    expect(plane.kubeadmConfigPatches).toHaveLength(1);
    const patch = parse(plane.kubeadmConfigPatches?.[0] ?? "") as {
      apiVersion?: string;
      kind: string;
      apiServer: {
        extraArgs: Record<string, unknown>;
        extraVolumes: unknown[];
      };
    };
    expect(patch.apiVersion).toBeUndefined();
    expect(patch.kind).toBe("ClusterConfiguration");
    expect(Array.isArray(patch.apiServer.extraArgs)).toBe(false);
    for (const [k, v] of Object.entries(patch.apiServer.extraArgs)) {
      expect(typeof v, k).toBe("string");
    }
    expect(patch.apiServer.extraArgs["audit-policy-file"]).toBe(
      plane.extraMounts?.[0]?.containerPath,
    );
    expect(Array.isArray(patch.apiServer.extraVolumes)).toBe(true);
  });

  it("cluster.yaml có node khác SAU control-plane ⇒ ném, không nối nhầm node", () => {
    expect(() =>
      kindConfigWithAudit(`${BASE}\n  - role: worker\n`, POLICY),
    ).toThrow(/node cuối/);
  });
});
