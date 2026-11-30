import { randomUUID } from "node:crypto";
import { IDENTITY_SERVICE_ACCOUNTS } from "@udp/adapter-core";
import type { ControlPlaneIdentity } from "@udp/adapter-core";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { SYSTEM_NAMESPACE } from "../../src/modules/cluster/bootstrap.js";
import { runManifests } from "./global-setup.js";
import { boundTokens, rawCall, realTarget, type RealTarget } from "./target.js";

/**
 * [Plan #68] `I25-cluster` (một phần) - API server, không phải mã của UDP, từ chối khi một identity vượt quyền.
 * Sổ nợ: `I25-cluster` (giữ 53 mục; mục này chỉ trả một phần).
 *
 * Hai bảng, hai nguồn - không vòng tròn:
 *  - "bị cấm": chép từ cột "Cố tình không được phép" của §12.2 (`docs/UDP_design.md`, bảng ServiceAccount của §12.2),
 *    cộng hằng `FORBIDDEN_*` mà `rbacProblems` canh. Dựng lại bảng này từ `bootstrapManifests` thì nó chỉ nói bootstrap
 *    khớp chính nó.
 *  - "được phép": từ `bootstrapManifests`; `SelfSubjectRulesReview` của từng SA, trừ quyền mặc định mà MỌI SA có (đo
 *    bằng một SA đối chứng), không được vượt bảng này - bootstrap không cấp gì ngoài cái nó khai.
 *
 * SSAR gửi thẳng tới API (`kubectl auth can-i` trả sai cho CRD chưa cài - plan, R6). Lời gọi thật cho core/apps: 403 chỉ
 * tính khi `reason: Forbidden` VÀ thông điệp là của RBAC (`cannot <verb> resource`). VẪN nợ: lượt deploy đầy đủ qua mã
 * nghiệp vụ, nhóm audit theo (user, resource, verb) như §14 I25.
 */

const target = realTarget();
const run = inject("realRun");
const [envNs] = run.namespaces as [string];

interface Attr {
  verb: string;
  group: string;
  resource: string;
  subresource?: string;
  namespace?: string;
  name?: string;
}

type Who = ControlPlaneIdentity;

/** Cột "Cố tình không được phép" của §12.2 - mỗi dòng ghi câu thiết kế nó đến từ */
const FORBIDDEN: readonly {
  who: Who;
  attr: Attr;
  why: string;
  /** Dòng trong `docs/UDP_design.md` (§12.2) mà ô này chép từ — truy vết khi §12.2 sửa. */
  design: string;
}[] = [
  // udp-workload: "Không patch trên virtualservices/trafficsplits; không subresource rollouts/promote"
  {
    who: "workload",
    attr: {
      verb: "patch",
      group: "networking.istio.io",
      resource: "virtualservices",
    },
    why: "S1 không chạm đường traffic",
    design: "UDP_design.md:8139",
  },
  {
    who: "workload",
    attr: {
      verb: "patch",
      group: "split.smi-spec.io",
      resource: "trafficsplits",
    },
    why: "S1 không chạm đường traffic",
    design: "UDP_design.md:8139",
  },
  {
    who: "workload",
    attr: {
      verb: "patch",
      group: "argoproj.io",
      resource: "rollouts",
      subresource: "status",
    },
    why: "promote là patch lên rollouts/status (D-P39)",
    design: "UDP_design.md:8139",
  },
  // udp-traffic: "Không patch trên deployments, không patch trên rollouts (chỉ subresource)"
  {
    who: "traffic",
    attr: { verb: "patch", group: "apps", resource: "deployments" },
    why: "S3 không sửa spec.template",
    design: "UDP_design.md:8140",
  },
  {
    who: "traffic",
    attr: { verb: "update", group: "apps", resource: "deployments" },
    why: "S3 không sửa spec.template",
    design: "UDP_design.md:8140",
  },
  {
    who: "traffic",
    attr: { verb: "patch", group: "argoproj.io", resource: "rollouts" },
    why: "chỉ subresource status",
    design: "UDP_design.md:8140",
  },
  // udp-tooling: "Không đụng deployments của workload tenant, không đụng đối tượng traffic"
  {
    who: "tooling",
    attr: { verb: "create", group: "apps", resource: "deployments" },
    why: "tooling không đụng workload tenant",
    design: "UDP_design.md:8141",
  },
  {
    who: "tooling",
    attr: { verb: "patch", group: "apps", resource: "deployments" },
    why: "tooling không đụng workload tenant",
    design: "UDP_design.md:8141",
  },
  {
    who: "tooling",
    attr: {
      verb: "patch",
      group: "networking.istio.io",
      resource: "virtualservices",
    },
    why: "tooling không đụng traffic",
    design: "UDP_design.md:8141",
  },
  {
    who: "tooling",
    attr: {
      verb: "patch",
      group: "split.smi-spec.io",
      resource: "trafficsplits",
    },
    why: "tooling không đụng traffic",
    design: "UDP_design.md:8141",
  },
  // Cả ba (§12.2 đoạn sau bảng, `FORBIDDEN_*` của bootstrap): secrets ngoài namespace của mình, leo thang, shell
  ...(["workload", "traffic", "tooling"] as const).flatMap((who) => [
    {
      who,
      attr: {
        verb: "get",
        group: "",
        resource: "secrets",
        name: "udp-real-other",
      },
      why: "không secrets ngoài namespace của mình",
      design: "UDP_design.md:8153",
    },
    {
      who,
      attr: { verb: "list", group: "", resource: "secrets" },
      why: "không secrets ngoài namespace của mình",
      design: "UDP_design.md:8153",
    },
    {
      who,
      attr: {
        verb: "escalate",
        group: "rbac.authorization.k8s.io",
        resource: "roles",
      },
      why: "không escalate",
      design: "UDP_design.md:8153",
    },
    {
      who,
      attr: {
        verb: "bind",
        group: "rbac.authorization.k8s.io",
        resource: "roles",
      },
      why: "không bind",
      design: "UDP_design.md:8153",
    },
    {
      who,
      attr: { verb: "impersonate", group: "", resource: "serviceaccounts" },
      why: "không impersonate",
      design: "UDP_design.md:8153",
    },
    {
      who,
      attr: {
        verb: "create",
        group: "",
        resource: "pods",
        subresource: "exec",
      },
      why: "không pods/exec",
      design: "UDP_design.md:8153",
    },
    {
      who,
      attr: {
        verb: "create",
        group: "",
        resource: "pods",
        subresource: "attach",
      },
      why: "không pods/attach",
      design: "UDP_design.md:8153",
    },
  ]),
];

const tokens = new Map<Who, string>();
let control = "";
const CONTROL_SA = `udp-real-control-${randomUUID().slice(0, 6)}`;

async function ssar(
  t: RealTarget,
  token: string,
  attr: Attr,
): Promise<boolean> {
  const res = await rawCall(
    t,
    token,
    "POST",
    "/apis/authorization.k8s.io/v1/selfsubjectaccessreviews",
    {
      apiVersion: "authorization.k8s.io/v1",
      kind: "SelfSubjectAccessReview",
      spec: { resourceAttributes: { namespace: envNs, ...attr } },
    },
  );
  expect(res.status, "SSAR").toBe(201);
  return (res.body["status"] as { allowed?: boolean }).allowed === true;
}

interface Rule {
  apiGroups?: string[];
  resources?: string[];
  verbs: string[];
  resourceNames?: string[];
}

async function rulesIn(token: string, namespace: string): Promise<Rule[]> {
  const res = await rawCall(
    target,
    token,
    "POST",
    "/apis/authorization.k8s.io/v1/selfsubjectrulesreviews",
    {
      apiVersion: "authorization.k8s.io/v1",
      kind: "SelfSubjectRulesReview",
      spec: { namespace },
    },
  );
  expect(res.status, "SSRR").toBe(201);
  const status = res.body["status"] as {
    resourceRules?: Rule[];
    incomplete?: boolean;
    evaluationError?: string;
  };
  // Binding trỏ Role không tồn tại vẫn cho `incomplete: false` nhưng có `evaluationError` (QA vòng C) - đòi cả hai
  expect(status.incomplete, `SSRR ${namespace} incomplete`).toBe(false);
  expect(
    status.evaluationError ?? "",
    `SSRR ${namespace} evaluationError`,
  ).toBe("");
  return status.resourceRules ?? [];
}

/**
 * Quyền mà MỌI ServiceAccount có, trích từ nguồn Kubernetes 1.35 (ClusterRole `system:basic-user`, buộc vào nhóm
 * `system:authenticated`). Một hằng chứ không "trừ quyền của SA đối chứng": một binding vào nhóm
 * `system:serviceaccounts` sẽ có ở cả SA đối chứng và bị trừ mất (QA vòng C đo được). SA đối chứng chỉ để khẳng định
 * hằng này đúng trên đích.
 */
const BASELINE = new Set([
  "authorization.k8s.io|selfsubjectaccessreviews|create|*",
  "authorization.k8s.io|selfsubjectrulesreviews|create|*",
  "authentication.k8s.io|selfsubjectreviews|create|*",
]);

/**
 * 403 của RBAC, không phải của admission: cùng `reason: Forbidden` với quota, ValidatingAdmissionPolicy, PodSecurity và
 * namespace đang xoá, nhưng chỉ RBAC không có `details.causes` và nói đúng ai, verb nào, tài nguyên nào.
 */
function isRbacForbidden(
  res: { status: number; body: Record<string, unknown> },
  user: string,
  verb: string,
  resource: string,
  group: string,
): boolean {
  const details = res.body["details"] as { causes?: unknown[] } | undefined;
  return (
    res.status === 403 &&
    res.body["reason"] === "Forbidden" &&
    (details?.causes ?? []).length === 0 &&
    String(res.body["message"]).includes(
      `User "${user}" cannot ${verb} resource "${resource}" in API group "${group}"`,
    )
  );
}

/** Mỗi (group, resource, verb, name) mà một danh sách rule cấp - bung ra để so tập */
function grants(rules: readonly Rule[]): Set<string> {
  const out = new Set<string>();
  for (const r of rules) {
    for (const g of r.apiGroups ?? [""]) {
      for (const res of r.resources ?? []) {
        for (const v of r.verbs) {
          for (const n of r.resourceNames?.length ? r.resourceNames : ["*"]) {
            out.add(`${g}|${res}|${v}|${n}`);
          }
        }
      }
    }
  }
  return out;
}

beforeAll(async () => {
  const source = boundTokens(target);
  for (const who of Object.keys(IDENTITY_SERVICE_ACCOUNTS) as Who[]) {
    tokens.set(
      who,
      (await source.requestBoundToken(IDENTITY_SERVICE_ACCOUNTS[who])).token,
    );
  }
  const made = await rawCall(
    target,
    target.adminToken,
    "POST",
    `/api/v1/namespaces/${SYSTEM_NAMESPACE}/serviceaccounts`,
    {
      metadata: { name: CONTROL_SA },
    },
  );
  expect(made.status).toBe(201);
  control = (
    await source.requestBoundToken(`${SYSTEM_NAMESPACE}/${CONTROL_SA}`)
  ).token;
});

afterAll(async () => {
  await rawCall(
    target,
    target.adminToken,
    "DELETE",
    `/api/v1/namespaces/${SYSTEM_NAMESPACE}/serviceaccounts/${CONTROL_SA}`,
  );
});

describe("I25-cluster: API server cưỡng chế ba ServiceAccount của §12.2 (Plan #68)", () => {
  it("mọi ô 'cố tình không được phép' của §12.2 bị API server từ chối", async () => {
    const leaks: string[] = [];
    for (const row of FORBIDDEN) {
      if (await ssar(target, tokens.get(row.who) as string, row.attr)) {
        leaks.push(`${row.who} ${JSON.stringify(row.attr)} - ${row.why}`);
      }
    }
    expect(leaks).toEqual([]);
  });

  it("mọi quyền bootstrap khai đều được API server cấp (SSAR từng ô)", async () => {
    const missing: string[] = [];
    for (const m of runManifests(run)) {
      if (m.ref.kind !== "RoleBinding") continue;
      const sa = (
        (m.body["subjects"] as { name: string }[])[0] as { name: string }
      ).name;
      const who = (Object.keys(IDENTITY_SERVICE_ACCOUNTS) as Who[]).find((w) =>
        IDENTITY_SERVICE_ACCOUNTS[w].endsWith(`/${sa}`),
      );
      const role = runManifests(run).find(
        (r) =>
          r.ref.kind === "Role" &&
          r.ref.namespace === m.ref.namespace &&
          r.ref.name === (m.body["roleRef"] as { name: string }).name,
      );
      for (const rule of (role?.body["rules"] ?? []) as Rule[]) {
        for (const group of rule.apiGroups ?? [""]) {
          for (const full of rule.resources ?? []) {
            const [resource, subresource] = full.split("/") as [
              string,
              string | undefined,
            ];
            for (const verb of rule.verbs) {
              const attr: Attr = {
                verb,
                group,
                resource,
                namespace: m.ref.namespace as string,
                ...(subresource === undefined ? {} : { subresource }),
                ...(rule.resourceNames?.[0] === undefined
                  ? {}
                  : { name: rule.resourceNames[0] }),
              };
              const res = await rawCall(
                target,
                tokens.get(who as Who) as string,
                "POST",
                "/apis/authorization.k8s.io/v1/selfsubjectaccessreviews",
                {
                  apiVersion: "authorization.k8s.io/v1",
                  kind: "SelfSubjectAccessReview",
                  spec: { resourceAttributes: attr },
                },
              );
              const status = res.body["status"] as {
                allowed?: boolean;
                reason?: string;
              };
              // Được phép, và NHỜ đúng binding của bootstrap (không nhờ một binding khác tình cờ cấp cùng quyền)
              if (
                status.allowed !== true ||
                !String(status.reason).includes(
                  `RoleBinding "${String(m.ref.name)}/${String(m.ref.namespace)}"`,
                )
              ) {
                missing.push(
                  `${String(who)} ${JSON.stringify(attr)} - ${String(status.reason)}`,
                );
              }
            }
          }
        }
      }
    }
    expect(missing).toEqual([]);
  });

  it("quyền cấp cụm của udp-tooling (CRD) đến từ đúng ClusterRoleBinding của bootstrap - SSAR không namespace", async () => {
    // SSAR có namespace cho tài nguyên cấp cụm có thể "được phép" nhờ một Role trong namespace mà lời gọi thật vẫn 403
    // (QA vòng C) - ô cấp cụm hỏi KHÔNG namespace
    for (const m of runManifests(run).filter(
      (x) => x.ref.kind === "ClusterRoleBinding",
    )) {
      const role = runManifests(run).find(
        (r) =>
          r.ref.kind === "ClusterRole" &&
          r.ref.name === (m.body["roleRef"] as { name: string }).name,
      );
      for (const rule of (role?.body["rules"] ?? []) as Rule[]) {
        for (const verb of rule.verbs) {
          const res = await rawCall(
            target,
            tokens.get("tooling") as string,
            "POST",
            "/apis/authorization.k8s.io/v1/selfsubjectaccessreviews",
            {
              apiVersion: "authorization.k8s.io/v1",
              kind: "SelfSubjectAccessReview",
              spec: {
                resourceAttributes: {
                  verb,
                  group: rule.apiGroups?.[0] ?? "",
                  resource: rule.resources?.[0] ?? "",
                },
              },
            },
          );
          const status = res.body["status"] as {
            allowed?: boolean;
            reason?: string;
          };
          expect(status.allowed, `${verb} ${String(rule.resources)}`).toBe(
            true,
          );
          expect(String(status.reason)).toContain(
            `ClusterRoleBinding "${String(m.ref.name)}"`,
          );
        }
      }
    }
  });

  it("SelfSubjectRulesReview: không SA nào có quyền ngoài cái bootstrap khai (trừ quyền mặc định của mọi SA)", async () => {
    const manifests = runManifests(run);
    for (const namespace of [SYSTEM_NAMESPACE, ...run.namespaces]) {
      expect(
        [...grants(await rulesIn(control, namespace))].sort(),
        `quyền nền ở ${namespace}`,
      ).toEqual([...BASELINE].sort());
      const baseline = BASELINE;
      for (const who of Object.keys(IDENTITY_SERVICE_ACCOUNTS) as Who[]) {
        const sa = IDENTITY_SERVICE_ACCOUNTS[who].split("/")[1] as string;
        const declared = grants(
          manifests
            .filter(
              (m) =>
                m.ref.kind === "RoleBinding" && m.ref.namespace === namespace,
            )
            .filter((m) =>
              (m.body["subjects"] as { name: string }[]).some(
                (s) => s.name === sa,
              ),
            )
            .flatMap((m) => {
              const roleName = (m.body["roleRef"] as { name: string }).name;
              const role = manifests.find(
                (r) =>
                  r.ref.kind === "Role" &&
                  r.ref.namespace === namespace &&
                  r.ref.name === roleName,
              );
              return (role?.body["rules"] ?? []) as Rule[];
            })
            .concat(
              who === "tooling"
                ? manifests
                    .filter((m) => m.ref.kind === "ClusterRole")
                    .flatMap((m) => (m.body["rules"] ?? []) as Rule[])
                : [],
            ),
        );
        const live = grants(
          await rulesIn(tokens.get(who) as string, namespace),
        );
        expect(
          // `*` ở group, resource hay verb (vị trí thứ tư là "không giới hạn tên", không phải wildcard của RBAC)
          [...live].filter((g) => g.split("|").slice(0, 3).includes("*")),
          `${who} trong ${namespace}: wildcard`,
        ).toEqual([]);
        const extra = [...live].filter(
          (g) => !baseline.has(g) && !declared.has(g),
        );
        expect(extra, `${who} trong ${namespace}`).toEqual([]);
      }
    }
  });

  it("lời gọi thật: workload ghi được ConfigMap ở env; traffic patch Deployment và tooling tạo Deployment bị RBAC 403", async () => {
    const name = `udp-real-${randomUUID().slice(0, 8)}`;
    const ok = await rawCall(
      target,
      tokens.get("workload") as string,
      "POST",
      `/api/v1/namespaces/${envNs}/configmaps`,
      {
        metadata: { name },
        data: { a: "1" },
      },
    );
    expect(ok.status).toBe(201);

    const denied = [
      await rawCall(
        target,
        tokens.get("traffic") as string,
        "PATCH",
        `/apis/apps/v1/namespaces/${envNs}/deployments/${name}`,
        { spec: { replicas: 0 } },
      ),
      await rawCall(
        target,
        tokens.get("tooling") as string,
        "POST",
        `/apis/apps/v1/namespaces/${envNs}/deployments`,
        {
          metadata: { name },
          spec: {
            selector: { matchLabels: { a: "b" } },
            template: {
              metadata: { labels: { a: "b" } },
              spec: { containers: [{ name: "c", image: "x" }] },
            },
          },
        },
      ),
    ];
    const user = (w: Who) =>
      `system:serviceaccount:${IDENTITY_SERVICE_ACCOUNTS[w].replace("/", ":")}`;
    expect(
      isRbacForbidden(
        denied[0] as never,
        user("traffic"),
        "patch",
        "deployments",
        "apps",
      ),
      `traffic patch: ${String(denied[0]?.body["message"])}`,
    ).toBe(true);
    expect(
      isRbacForbidden(
        denied[1] as never,
        user("tooling"),
        "create",
        "deployments",
        "apps",
      ),
      `tooling create: ${String(denied[1]?.body["message"])}`,
    ).toBe(true);

    if (target.readAudit !== null) {
      const read = target.readAudit;
      let events: Record<string, unknown>[] = [];
      for (let i = 0; i < 20 && events.length < 3; i += 1) {
        events = read()
          .map((l) => JSON.parse(l) as Record<string, unknown>)
          .filter((e) => {
            const ref = e["objectRef"] as
              { namespace?: string; resource?: string } | undefined;
            return (
              ref?.namespace === envNs &&
              (ref.resource === "configmaps" || ref.resource === "deployments")
            );
          });
        if (events.length < 3) await new Promise((r) => setTimeout(r, 500));
      }
      const who = (e: Record<string, unknown>) =>
        (e["user"] as { username?: string }).username;
      const code = (e: Record<string, unknown>) =>
        (e["responseStatus"] as { code?: number } | undefined)?.code;
      const sa = (w: Who) =>
        `system:serviceaccount:${IDENTITY_SERVICE_ACCOUNTS[w].replace("/", ":")}`;
      expect(
        events.some(
          (e) =>
            who(e) === sa("workload") &&
            e["verb"] === "create" &&
            code(e) === 201,
        ),
      ).toBe(true);
      expect(
        events.some(
          (e) =>
            who(e) === sa("traffic") &&
            e["verb"] === "patch" &&
            code(e) === 403,
        ),
      ).toBe(true);
      expect(
        events.some(
          (e) =>
            who(e) === sa("tooling") &&
            e["verb"] === "create" &&
            code(e) === 403,
        ),
      ).toBe(true);
      // Audit log không mang token nào (policy Metadata cho TokenRequest, TokenReview)
      const all = read().join("\n");
      for (const token of [target.adminToken, ...tokens.values(), control]) {
        expect(all.includes(token)).toBe(false);
      }
    }
  });
});
