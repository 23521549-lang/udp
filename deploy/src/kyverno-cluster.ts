/**
 * Hằng của cụm đo Kyverno (chương trình cụm kind + Prometheus thật, Mảnh 4 + 5) — một nơi cho
 * script dựng cụm (`up-kyverno.ts`), E2E cổng M4/M5 và test canh ghim version.
 *
 * Cụm này đo `kyverno-admission-real`: registry TLS mà cả kubelet lẫn pod Kyverno gọi bằng CÙNG
 * một chuỗi `kind-registry:5000/...`, Kyverno Helm thật với policy sinh từ chính adapter. Mảnh 4
 * dựng nền (pod kéo được image, policy đúng trường, pod thăm dò chưa ký sinh vi phạm); Mảnh 5 ký
 * image thật bằng đúng đường sản phẩm (bundle cosign + chữ ký tương thích) và chấm 6 ô của sổ nợ
 * kèm CT-2 (bỏ Secret ở namespace Kyverno thì chữ ký không kéo được).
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

/**
 * Annotation `dev.udp.project` mà pipeline ký đóng vào chữ ký — adapter suy nó từ đoạn cuối của
 * repository (`projectAnnotationOf` trong `image-policy.ts`), nên ký với giá trị khác là chữ ký
 * của project khác và attestor sẽ từ chối. Mảnh 5 ký với đúng giá trị này.
 */
export const PROJECT_ANNOTATION = "udp-e2e";

/**
 * Image của Mảnh 5 — ba digest KHÁC NHAU trong repository của project để mỗi ô chấm đúng một
 * đường: image đã ký (ô 1, 3, 6), image chưa ký (ô 2, 3, 4), image ký mới cho CT-2 (digest chưa
 * từng được Kyverno kiểm trước khi Secret bị bỏ, tránh cache kết quả kiểm che mất phép đo).
 * Image của project khác (ô 5) nằm ở repository khác trên cùng registry nên policy không khớp;
 * nó dùng lại nội dung image chưa ký vì phép đo chấm đường khớp repository, không chấm digest.
 * Nguồn ghim trong `up-kyverno.ts` (`TEST_IMAGES` + `BUILD_TOOLCHAIN.images`); pod tham chiếu
 * bằng digest để phép đo chấm đường chữ ký, không chấm đường thiếu digest của Mảnh 4.
 */
export const SIGNED_TAG = "m5-signed";
export const UNSIGNED_TAG = "m5-unsigned";
export const CT2_TAG = "m5-ct2";
export const OTHER_REPOSITORY = `${REGISTRY_HOST}/other-e2e`;
export const OTHER_TAG = "m5";

/** Hai release Helm của adapter Kyverno ở namespace hệ thống (xem `calico-cluster.ts`) */
export const KYVERNO_RELEASE = "udp-kyverno";
export const KYVERNO_POLICIES_RELEASE = "udp-kyverno-policies";
/**
 * Deployment admission của chart 3.9.2 với release `udp-kyverno` — tên đọc từ `helm template` thật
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

/** Report có thuộc về pod này không — khớp `scope` của Kyverno 1.19 lẫn `resources` của kết quả */
function reportMatchesPod(
  report: PolicyReportLike,
  result: PolicyReportResultLike,
  podName: string,
  namespace: string,
): boolean {
  const scopeMatches =
    report.scope?.kind === "Pod" &&
    report.scope.name === podName &&
    report.scope.namespace === namespace;
  const resourceMatches = (result.resources ?? []).some(
    (r) =>
      r.kind === "Pod" &&
      r.name === podName &&
      (r.namespace === undefined || r.namespace === namespace),
  );
  return scopeMatches || resourceMatches;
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
    for (const result of report.results ?? []) {
      if (
        result.policy === policyName &&
        result.result === "fail" &&
        reportMatchesPod(report, result, podName, namespace)
      ) {
        return { ...result, scope: report.scope };
      }
    }
  }
  return undefined;
}

/** Toàn bộ kết quả của một policy cho một pod — cổng M5 đếm vi phạm theo từng danh sách container */
export interface PolicyResultsForPod {
  /** Có PolicyReport nào mang scope của pod này chưa (bằng chứng pod đã được đánh giá) */
  reportFound: boolean;
  /** Kết quả `fail` của policy — mỗi biểu thức validation trượt là một vi phạm */
  fails: PolicyReportResultLike[];
  /** Kết quả `pass` của policy — có mặt nghĩa là policy đã thật sự kiểm pod này */
  passes: PolicyReportResultLike[];
  /** Kết quả còn lại của policy (`skip`, `error`, `warn`…) — ghi vào raw để chẩn đoán */
  others: PolicyReportResultLike[];
}

/**
 * Gom kết quả của `policyName` cho một pod từ mọi PolicyReport của namespace.
 *
 * Sổ nợ đòi "đúng một vi phạm" cho pod chưa ký và "không vi phạm" cho pod đã ký/project khác:
 * đếm phải trên toàn bộ kết quả của policy cho pod đó, không dừng ở vi phạm đầu tiên như
 * `findProbeViolation`. `reportFound` tách "pod chưa được đánh giá" khỏi "đã đánh giá và qua" —
 * thiếu nó, một policy im lặng bỏ qua pod cũng trông như đạt.
 */
export function policyResultsForPod(
  reports: readonly PolicyReportLike[],
  policyName: string,
  podName: string,
  namespace: string,
): PolicyResultsForPod {
  const out: PolicyResultsForPod = {
    reportFound: false,
    fails: [],
    passes: [],
    others: [],
  };
  for (const report of reports) {
    if (
      report.scope?.kind === "Pod" &&
      report.scope.name === podName &&
      report.scope.namespace === namespace
    ) {
      out.reportFound = true;
    }
    for (const result of report.results ?? []) {
      if (result.policy !== policyName) continue;
      if (!reportMatchesPod(report, result, podName, namespace)) continue;
      if (result.result === "fail") out.fails.push(result);
      else if (result.result === "pass") out.passes.push(result);
      else out.others.push(result);
    }
  }
  return out;
}
