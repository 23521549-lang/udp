/**
 * Hằng của cụm đo Kyverno (chương trình cụm kind + Prometheus thật, Mảnh 4) — một nơi cho script
 * dựng cụm (`up-kyverno.ts`), E2E cổng M4 và test canh ghim version.
 *
 * Cụm này đo `kyverno-admission-real` ở tầng nền: registry TLS mà cả kubelet lẫn pod Kyverno gọi
 * bằng CÙNG một chuỗi `kind-registry:5000/...`, Kyverno Helm thật với policy sinh từ chính
 * adapter, và một pod thăm dò image chưa ký sinh vi phạm trong PolicyReport. Ký image thật là
 * Mảnh 5; ở đây policy chỉ cần PEM của lượt.
 */

export const KYVERNO_CLUSTER = "udp-kyverno";
export const KYVERNO_CONTEXT = `kind-${KYVERNO_CLUSTER}`;

/** Container registry trên mạng docker `kind` của kind — kubelet và pod Kyverno phân giải cùng tên */
export const REGISTRY_CONTAINER = "kind-registry";
export const REGISTRY_HOST = "kind-registry:5000";
/**
 * zot ghim digest đúng như job `signing-e2e` của ci.yml (test canh đối chiếu hai nơi): referrers
 * API thật cho bundle cosign v3 ở Mảnh 5, và htpasswd chỉ nhận bcrypt (docs zot, mục htpasswd).
 */
export const REGISTRY_IMAGE =
  "ghcr.io/project-zot/zot-linux-amd64:v2.1.21@sha256:8258443838e95989c13c891f78a02bc1c391b5a00591ffef24cb8c17cde28038";
/** Người dùng registry của lượt — mật khẩu sinh từng lượt, không nằm trong mã */
export const REGISTRY_USER = "udp-e2e";

/** Repository của project đo — `matchImageReferences` của policy khớp đúng chuỗi này */
export const IMAGE_REPOSITORY = `${REGISTRY_HOST}/udp-e2e`;
export const IMAGE_TAG = "m4";
export const IMAGE_REF = `${IMAGE_REPOSITORY}:${IMAGE_TAG}`;

/** Hai release Helm của adapter Kyverno ở namespace hệ thống (xem `calico-cluster.ts`) */
export const KYVERNO_RELEASE = "udp-kyverno";
export const KYVERNO_POLICIES_RELEASE = "udp-kyverno-policies";
/**
 * Deployment admission của chart 3.9.1 với release `udp-kyverno` — tên đọc từ `helm template` thật
 * (chart đặt tên theo component, không theo release): `kyverno-admission-controller`, nhãn chọn
 * `app.kubernetes.io/component=admission-controller`.
 */
export const ADMISSION_DEPLOYMENT = "kyverno-admission-controller";
export const ADMISSION_SELECTOR =
  "app.kubernetes.io/component=admission-controller";

/** Namespace environment của lượt đo — nhãn `udp.environment` đưa nó vào tầm policy (selector Exists) */
export const ENV_NAMESPACE = "udp-kyverno-env";
export const ENVIRONMENT_LABEL = "udp.environment";

/** Secret kéo image mà policy khai trong `credentials.secrets` (`registry-pull.ts` của sản phẩm) */
export const PULL_SECRET = "udp-registry-pull";
/** Tên ImageValidatingPolicy của sản phẩm (`image-policy.ts`) */
export const POLICY_NAME = "udp-require-signed-images";

/**
 * certs.d của containerd trong node: `cluster-kyverno.yaml` mount thư mục certs.d của lượt vào
 * `CERTS_CONTAINER_DIR` và trỏ `config_path` tới đó; thư mục con `kind-registry:5000` (hosts.toml
 * + ca.crt) nằm bên trong mount. Mount thư mục CHA, không mount thẳng thư mục con: kind sinh
 * `docker run --volume=<host>:<container>` nên dấu `:` trong đường dẫn mount làm Docker từ chối
 * spec ("too many colons", run 47142688321) — dấu `:` chỉ được nằm ở tên thư mục con bên trong.
 * Đường dẫn host trong yaml là tương đối; `up-kyverno.ts` thay bằng đường dẫn tuyệt đối của thư
 * mục lượt trước khi `kind create`.
 */
export const CERTS_HOST_PATH = "./kyverno-certs.d";
export const CERTS_CONTAINER_DIR = "/etc/containerd/certs.d";
export const CERTS_CONTAINER_PATH = `${CERTS_CONTAINER_DIR}/${REGISTRY_HOST}`;

/**
 * Ref nguồn cho `skopeo copy docker://...`: bỏ tag, giữ digest. skopeo từ chối ref vừa tag vừa
 * digest ("Docker references with both a tag and digest are currently not supported", run
 * 47147803627) — đúng lý do `BASE` của job signing-e2e là digest-only. Digest là ghim bất biến
 * nên bỏ tag không nới ghim; `--override-arch` chọn kiến trúc trong index. Ref không có digest
 * sha256 hợp lệ thì ném lỗi thay vì kéo image không ghim.
 */
export function digestOnlyRef(ref: string): string {
  const match = /^(.*)@(sha256:[0-9a-f]{64})$/.exec(ref);
  if (match === null) {
    throw new Error(`ref image thiếu ghim digest sha256: ${ref}`);
  }
  const name = match[1] as string;
  const slash = name.lastIndexOf("/");
  const colon = name.lastIndexOf(":");
  const repo = colon > slash ? name.slice(0, colon) : name;
  return `${repo}@${match[2] as string}`;
}

/** Một kết quả trong PolicyReport — trường tối thiểu cổng M4 cần đọc */
export interface PolicyReportResultLike {
  policy: string;
  result: string;
  message?: string;
  source?: string;
  resources?: { kind: string; name: string; namespace?: string }[];
}

/** PolicyReport của Kyverno 1.19 (`wgpolicyk8s.io/v1alpha2`) — tài nguyên nằm ở `scope` */
export interface PolicyReportLike {
  scope?: { kind: string; name: string; namespace?: string };
  results?: PolicyReportResultLike[];
}

/**
 * Tìm vi phạm của policy ký image cho pod thăm dò trong các PolicyReport của namespace env.
 *
 * Kyverno 1.19 ghi tài nguyên được đánh giá ở `report.scope`, không ở `result.resources` —
 * khớp theo `result.resources` làm cổng M4 chờ đủ 300 giây rồi đỏ dù vi phạm đã có từ giây
 * thứ 30 (run 47160974775: report của `m4-probe` tạo 17:22:57Z, kết quả IVP `fail` lúc
 * 17:23:07Z, test vẫn báo chưa thấy). Khớp cả hai hình dạng: `scope` của report và
 * `resources` của từng kết quả, để đổi phiên bản Kyverno không làm cổng mù lại.
 */
export function findProbeViolation(
  reports: readonly PolicyReportLike[],
  policyName: string,
  podName: string,
  namespace: string,
):
  (PolicyReportResultLike & { scope?: PolicyReportLike["scope"] }) | undefined {
  for (const report of reports) {
    const scopeMatches =
      report.scope?.kind === "Pod" &&
      report.scope.name === podName &&
      report.scope.namespace === namespace;
    for (const result of report.results ?? []) {
      const resourceMatches = (result.resources ?? []).some(
        (r) =>
          r.kind === "Pod" &&
          r.name === podName &&
          (r.namespace === undefined || r.namespace === namespace),
      );
      if (
        result.policy === policyName &&
        result.result === "fail" &&
        (scopeMatches || resourceMatches)
      ) {
        return { ...result, scope: report.scope };
      }
    }
  }
  return undefined;
}
