import { randomUUID } from "node:crypto";
import { ClusterCallFailedError } from "@udp/cluster-access";
import { describe, expect, inject, it } from "vitest";
import { runManifests } from "./global-setup.js";
import {
  adminAccess,
  rawCall,
  realTarget,
  serviceAccountAccess,
} from "./target.js";

/**
 * [Plan #68] `I32-cluster` + `clusteraccess-direct` - `ClusterAccess` chế độ `direct` trên API server THẬT.
 * Sổ nợ: `I32-cluster`, `clusteraccess-direct` (giữ 53 mục; hai mục này chỉ trả một phần).
 *
 * Bộ giả (`packages/cluster-access/tests/direct.test.ts`) chứng minh mã đúng theo ĐẶC TẢ của `ClusterAccess`; tệp này
 * chứng minh đặc tả khớp API server: server-side apply lặp lại không đổi nội dung, 404 là câu trả lời chứ không phải lỗi
 * ở chỗ mã nói vậy, và NetworkPolicy của namespace environment thật sự cách ly (chỉ trên cụm có node).
 *
 * KHÔNG đo, ghi ở sổ nợ: `watch` (không consumer; luồng và 410 nằm trong thân 200), 429 `Retry-After` (không ép được
 * trên một node).
 */

const target = realTarget();
const run = inject("realRun");
const [devNs, prodNs] = run.namespaces as [string, string];

/** Trường NỘI DUNG của từng kind - thứ mà một lần áp lại không được đổi (`status`, `resourceVersion` thì được) */
const CONTENT: Record<string, readonly string[]> = {
  Namespace: ["metadata.labels"],
  ServiceAccount: ["metadata.labels"],
  Role: ["rules"],
  RoleBinding: ["roleRef", "subjects"],
  ClusterRole: ["rules"],
  ClusterRoleBinding: ["roleRef", "subjects"],
  ResourceQuota: ["spec"],
  LimitRange: ["spec"],
  NetworkPolicy: ["spec"],
  Secret: ["type", "data"],
};

const pick = (obj: unknown, path: string): unknown =>
  path
    .split(".")
    .reduce<unknown>(
      (o, k) =>
        typeof o === "object" && o !== null
          ? (o as Record<string, unknown>)[k]
          : undefined,
      obj,
    );

/**
 * `declared` nằm trong `live`: mọi khoá của object có mặt và khớp đệ quy; mảng cùng độ dài, từng phần tử khớp theo thứ
 * tự. Không so bằng `JSON.stringify`: API server trả khoá của mỗi rule theo thứ tự của nó (`verbs` trước `apiGroups`).
 */
function within(declared: unknown, live: unknown): boolean {
  if (Array.isArray(declared)) {
    return (
      Array.isArray(live) &&
      live.length === declared.length &&
      declared.every((d, i) => within(d, live[i]))
    );
  }
  if (typeof declared === "object" && declared !== null) {
    if (typeof live !== "object" || live === null) return false;
    return Object.entries(declared).every(([k, v]) =>
      within(v, (live as Record<string, unknown>)[k]),
    );
  }
  return declared === live;
}

describe("I32-cluster: ClusterAccess trên API server thật (Plan #68)", () => {
  it("probe tới được và báo phiên bản của API server", async () => {
    const result = await serviceAccountAccess(target).probe();
    expect(result.status).toBe("SUCCESS");
    expect(result.data?.reachable).toBe(true);
    expect(result.data?.serverVersion).toMatch(/^v1\.\d+/);
    // Phiên bản thật của đích (kind không ghim node image ở repo) - để đối chiếu với envtest ở máy dev
    console.info(`API server: ${String(result.data?.serverVersion)}`);
  });

  it("bootstrap áp lại lần hai không đổi nội dung đối tượng nào", async () => {
    const manifests = runManifests(run);
    const kinds = new Set(manifests.map((m) => m.ref.kind));
    expect(
      [...kinds].filter((k) => CONTENT[k] === undefined),
      "kind chưa khai trường nội dung",
    ).toEqual([]);

    const client = await adminAccess(target).getClient("tooling");
    const snapshot = async () =>
      Promise.all(
        manifests.map(async (m) => {
          const live = await client.read<Record<string, unknown>>("get", m.ref);
          expect(live, `${m.ref.kind}/${m.ref.name ?? ""}`).not.toBeNull();
          return (CONTENT[m.ref.kind] ?? []).map((f) => pick(live, f));
        }),
      );
    const before = await snapshot();
    for (const m of manifests) await client.write("apply", m.ref, m.body);
    expect(await snapshot()).toEqual(before);

    // Mạnh hơn "không đổi": thứ bootstrap khai NẰM TRONG đối tượng thật. API server thêm vào (nhãn
    // `kubernetes.io/metadata.name`, `spec.finalizers` của Namespace) thì được; bớt hay đổi thì không
    const drift: string[] = [];
    for (const m of manifests) {
      const live = await client.read<Record<string, unknown>>("get", m.ref);
      const { apiVersion: _a, kind: _k, ...declared } = m.body;
      if (!within(declared, live)) {
        drift.push(`${m.ref.kind}/${m.ref.name ?? ""}`);
      }
    }
    expect(drift).toEqual([]);
  });

  it("đọc đối tượng không có ⇒ null; xoá hai lần đều thành công; patch đối tượng không có ⇒ 404 ném", async () => {
    // Ngữ nghĩa của `ClusterAccess`, không phải quyền: `udp-workload` không có `delete` (§12.2 chỉ cấp
    // get/list/watch/create/update/patch - lượt đầu trên envtest trả đúng 403), nên đi bằng token của bootstrap
    const client = await adminAccess(target).getClient("workload");
    const ref = {
      apiVersion: "v1",
      kind: "ConfigMap",
      namespace: devNs,
      name: `udp-real-${randomUUID().slice(0, 8)}`,
    };
    expect(await client.read("get", ref)).toBeNull();

    await client.write("apply", ref, {
      apiVersion: "v1",
      kind: "ConfigMap",
      metadata: { name: ref.name, namespace: devNs },
      data: { a: "1" },
    });
    expect(await client.read("get", ref)).not.toBeNull();
    await client.write("delete", ref);
    await client.write("delete", ref);
    expect(await client.read("get", ref)).toBeNull();

    const failed = await client.write("patch", ref, { data: { a: "2" } }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(failed).toBeInstanceOf(ClusterCallFailedError);
    expect((failed as ClusterCallFailedError).status).toBe(404);
  });

  // Chỉ kind (UDP_REAL_KUBE_HAS_NODES=1): Service `prometheus` ở namespace `udp`
  // chỉ tồn tại trên cụm kind của CI, không có trên envtest ở máy dev.
  it.runIf(target.hasNodes)(
    "proxyService ra ngoài udp-system bị API server từ chối (traffic chỉ có services/proxy trong udp-system)",
    async () => {
      const res = await serviceAccountAccess(target).proxyService(
        { namespace: "udp", service: "prometheus", port: 9090, scheme: "http" },
        "/-/ready",
      );
      expect(res.status).toBe(403);
    },
  );

  it.runIf(target.hasNodes)(
    "NetworkPolicy của namespace environment: pod cùng env tới được, pod env khác thì không",
    async () => {
      const admin = target.adminToken;
      const server = `udp-real-server-${randomUUID().slice(0, 6)}`;
      const pod = (name: string, ns: string, command: string[]) => ({
        apiVersion: "v1",
        kind: "Pod",
        metadata: { name, namespace: ns, labels: { "udp.real": name } },
        spec: {
          restartPolicy: "Never",
          containers: [
            {
              name: "c",
              // Đã có sẵn trên node của cụm kind (postgres của UDP) - không kéo image mới
              image: "postgres:16-alpine",
              imagePullPolicy: "IfNotPresent",
              command,
            },
          ],
        },
      });
      const phaseOf = async (name: string, ns: string) =>
        ((
          await rawCall(
            target,
            admin,
            "GET",
            `/api/v1/namespaces/${ns}/pods/${name}`,
          )
        ).body["status"] as { phase?: string; podIP?: string } | undefined) ??
        {};
      const waitFor = async (
        name: string,
        ns: string,
        done: (s: { phase?: string; podIP?: string }) => boolean,
      ) => {
        // 50 lần × 2s ≈ 100s: phải xong trước testTimeout 120s của vitest.real.config.ts,
        // để khi pod không tới trạng thái chờ thì lỗi mô tả dưới đây được ném ra —
        // chờ lâu hơn thì vitest giết test trước, mất thông điệp lỗi.
        for (let i = 0; i < 50; i += 1) {
          const s = await phaseOf(name, ns);
          if (done(s)) return s;
          await new Promise((r) => setTimeout(r, 2_000));
        }
        throw new Error(`${ns}/${name} không tới trạng thái chờ`);
      };

      const made = await rawCall(
        target,
        admin,
        "POST",
        `/api/v1/namespaces/${devNs}/pods`,
        pod(server, devNs, [
          "sh",
          "-c",
          "while true; do echo ok | nc -l -p 8080; done",
        ]),
      );
      expect(made.status).toBe(201);
      const { podIP } = await waitFor(
        server,
        devNs,
        (s) => s.phase === "Running" && s.podIP !== undefined,
      );

      // 0: tới được trong 10 lượt; 2: không lượt nào tới. Lặp đối xứng như phép kẹp của Plan #65
      const probe = async (ns: string): Promise<string> => {
        const name = `udp-real-client-${randomUUID().slice(0, 6)}`;
        const created = await rawCall(
          target,
          admin,
          "POST",
          `/api/v1/namespaces/${ns}/pods`,
          pod(name, ns, [
            "sh",
            "-c",
            `i=0; while [ $i -lt 10 ]; do nc -z -w 3 ${String(podIP)} 8080 && exit 0; i=$((i+1)); sleep 2; done; exit 2`,
          ]),
        );
        expect(created.status).toBe(201);
        const s = await waitFor(
          name,
          ns,
          (x) => x.phase === "Succeeded" || x.phase === "Failed",
        );
        return String(s.phase);
      };

      expect(await probe(devNs), "cùng env").toBe("Succeeded");
      expect(await probe(prodNs), "env khác").toBe("Failed");
      expect(await probe(devNs), "cùng env, lần hai").toBe("Succeeded");
    },
  );
});
