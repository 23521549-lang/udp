import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BUILD_TOOLCHAIN, TEST_IMAGES } from "@udp/config/build-toolchain";
import { helmChart } from "@udp/config/helm-charts";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  ADMISSION_DEPLOYMENT,
  CERTS_CONTAINER_DIR,
  CERTS_CONTAINER_PATH,
  CERTS_HOST_PATH,
  ENV_NAMESPACE,
  IMAGE_REPOSITORY,
  KYVERNO_CLUSTER,
  KYVERNO_POLICIES_RELEASE,
  KYVERNO_RELEASE,
  CT2_TAG,
  OTHER_REPOSITORY,
  POLICY_NAME,
  PROJECT_ANNOTATION,
  PULL_SECRET,
  REGISTRY_HOST,
  REGISTRY_IMAGE,
  SIGNED_TAG,
  UNSIGNED_TAG,
  digestOnlyRef,
  findProbeViolation,
  policyResultsForPod,
  type PolicyReportLike,
} from "../src/kyverno-cluster.js";

/**
 * Cụm đo Kyverno (chương trình cụm kind + Prometheus thật, Mảnh 4): config riêng không đụng cụm
 * cũ, containerd tin CA của lượt qua certs.d, zot ghim digest khớp job signing-e2e, chart lấy từ
 * bảng ghim của sản phẩm, và không credential nào hard-code trong harness.
 */

const here = dirname(fileURLToPath(import.meta.url));
const read = (path: string): string =>
  readFileSync(resolve(here, path), "utf8");

interface KindConfig {
  containerdConfigPatches?: string[];
  nodes: {
    role: string;
    extraMounts?: { hostPath: string; containerPath: string }[];
  }[];
}

describe("cụm đo Kyverno", () => {
  it("cluster-kyverno.yaml trỏ containerd tới certs.d và mount CA của lượt vào node", () => {
    const config = parse(read("../kind/cluster-kyverno.yaml")) as KindConfig;
    const patches = (config.containerdConfigPatches ?? []).join("\n");
    expect(patches).toContain('config_path = "/etc/containerd/certs.d"');
    // containerd 1.7 và 2.x đọc hai khoá plugin khác nhau — khai cả hai
    expect(patches).toContain("io.containerd.grpc.v1.cri");
    expect(patches).toContain("io.containerd.cri.v1.images");
    expect(config.nodes).toHaveLength(1);
    // Mount thư mục certs.d CHA: kind sinh `docker run --volume=<host>:<container>` nên dấu `:`
    // trong đường dẫn mount làm Docker từ chối spec ("too many colons", run 47142688321); thư
    // mục con `kind-registry:5000` nằm bên trong mount, không nằm trong volume spec.
    expect(config.nodes[0]?.extraMounts).toEqual([
      { hostPath: CERTS_HOST_PATH, containerPath: CERTS_CONTAINER_DIR },
    ]);
    expect(CERTS_HOST_PATH).not.toContain(":");
    expect(CERTS_CONTAINER_DIR).not.toContain(":");
    expect(CERTS_CONTAINER_PATH).toBe(
      `/etc/containerd/certs.d/${REGISTRY_HOST}`,
    );
    // up-kyverno thay hostPath tương đối bằng thư mục certs.d cha của lượt, không phải thư mục con
    const up = read("../src/up-kyverno.ts");
    expect(up).toContain("CERTS_HOST_PATH,\n      CERTS_ROOT,");
    expect(up).not.toContain("CERTS_HOST_PATH,\n      CERTS_DIR,");
  });

  it("cluster.yaml cũ không bị đổi (job kind giữ nguyên, không certs.d)", () => {
    const old = read("../kind/cluster.yaml");
    expect(old).not.toContain("certs.d");
    expect(old).not.toContain("containerdConfigPatches");
    const calico = read("../kind/cluster-calico.yaml");
    expect(calico).not.toContain("certs.d");
  });

  it("zot ghim digest khớp job signing-e2e của ci.yml", () => {
    const ci = read("../../.github/workflows/ci.yml");
    expect(ci).toContain(REGISTRY_IMAGE);
    expect(REGISTRY_IMAGE).toMatch(/@sha256:[0-9a-f]{64}$/);
    const up = read("../src/up-kyverno.ts");
    expect(up).toContain("REGISTRY_IMAGE");
    expect(up).not.toContain(
      "8258443838e95989c13c891f78a02bc1c391b5a00591ffef24cb8c17cde28038",
    );
  });

  it("chart Kyverno lấy ghim từ bảng chart của sản phẩm, không ghim riêng", () => {
    for (const name of ["kyverno", "kyverno-policies"] as const) {
      const chart = helmChart(name);
      expect(chart.version).toMatch(/^\d+\.\d+\.\d+$/);
      expect(chart.repo).toContain("kyverno.github.io");
    }
    const up = read("../src/up-kyverno.ts");
    expect(up).toContain('helmChart("kyverno")');
    expect(up).toContain('helmChart("kyverno-policies")');
    expect(up).toContain("engineChart.version");
    expect(up).toContain("policiesChart.version");
    // Không ghim version chart dạng literal trong mã (chữ 3.9.2 trong comment thì được)
    expect(up).not.toContain(`"${helmChart("kyverno").version}"`);
    expect(up).not.toContain(`"${helmChart("kyverno-policies").version}"`);
  });

  it("cosign của lượt kiểm sha256 theo ghim BUILD_TOOLCHAIN, không ghim riêng", () => {
    const up = read("../src/up-kyverno.ts");
    expect(up).toContain("BUILD_TOOLCHAIN");
    expect(up).toContain("cosign.linuxSha256");
    expect(up).not.toContain(BUILD_TOOLCHAIN.cosign.linuxSha256);
    expect(up).not.toContain(BUILD_TOOLCHAIN.cosign.version);
  });

  it("harness không hard-code credential: mật khẩu và khoá sinh từng lượt, mask trên CI", () => {
    const up = read("../src/up-kyverno.ts");
    expect(up).toContain("::add-mask::");
    expect(up).toContain("registry-password.txt");
    expect(up).toContain("COSIGN_PASSWORD");
    // Không mật khẩu literal: COSIGN_PASSWORD chỉ được rỗng (khoá tệp của lượt)
    expect(up).not.toMatch(/COSIGN_PASSWORD:\s*"(?!")/);
    expect(up).not.toMatch(/password\s*[:=]\s*"[^"]+"/i);
    const script = read(
      "../../services/core-backend/scripts/kyverno-values.ts",
    );
    expect(script).toContain("randomBytes(24)");
    expect(script).not.toMatch(/password\s*[:=]\s*"[^"]+"/i);
  });

  it("CA của lượt vào Kyverno bằng caCertificates của chart, policy không bị nới", () => {
    const up = read("../src/up-kyverno.ts");
    expect(up).toContain("caCertificates");
    expect(up).toContain("hosts.toml");
    expect(up).toContain("https://${REGISTRY_HOST}");
    // Policy sinh từ adapter — harness không tự viết policy và không chạm validationConfigurations
    expect(up).not.toContain("validationConfigurations");
    expect(up).not.toContain('kind: "ImageValidatingPolicy"');
    expect(up).toContain("kyverno-values.ts");
  });

  it("hằng cụm khớp thiết kế M4: cùng chuỗi registry, policy và secret của sản phẩm", () => {
    expect(KYVERNO_CLUSTER).toBe("udp-kyverno");
    expect(IMAGE_REPOSITORY).toBe("kind-registry:5000/udp-e2e");
    expect(POLICY_NAME).toBe("udp-require-signed-images");
    expect(PULL_SECRET).toBe("udp-registry-pull");
    expect(KYVERNO_RELEASE).toBe("udp-kyverno");
    expect(KYVERNO_POLICIES_RELEASE).toBe("udp-kyverno-policies");
    expect(ENV_NAMESPACE).toBe("udp-kyverno-env");
    // Tên Deployment đọc từ helm template chart 3.9.2 với release udp-kyverno
    expect(ADMISSION_DEPLOYMENT).toBe("kyverno-admission-controller");
  });

  it("nguồn skopeo của image cổng là digest-only: skopeo từ chối ref vừa tag vừa digest", () => {
    // TEST_IMAGES ghim dạng tag+digest; đưa thẳng vào `docker://` làm skopeo chết
    // "Docker references with both a tag and digest are currently not supported" (run
    // 47147803627). Nguồn phải bỏ tag, giữ digest — cùng luật với BASE của signing-e2e.
    const source = digestOnlyRef(TEST_IMAGES.nodejs);
    expect(source).toMatch(/@sha256:[0-9a-f]{64}$/);
    expect(source).not.toMatch(/:[^/:@]+@sha256:/);
    expect(source).toBe(
      `node@${TEST_IMAGES.nodejs.slice(TEST_IMAGES.nodejs.indexOf("@") + 1)}`,
    );
    // Cổng registry trong tên repo không bị cắt nhầm thành tag; ref đã digest-only giữ nguyên
    const digest = `sha256:${"a".repeat(64)}`;
    expect(digestOnlyRef(`kind-registry:5000/udp-e2e:m4@${digest}`)).toBe(
      `kind-registry:5000/udp-e2e@${digest}`,
    );
    expect(digestOnlyRef(`node@${digest}`)).toBe(`node@${digest}`);
    // Ref không ghim digest bị từ chối thay vì kéo image trôi theo tag
    expect(() => digestOnlyRef("node:22.23.3-alpine")).toThrow(/digest/);
    const up = read("../src/up-kyverno.ts");
    expect(up).toContain("digestOnlyRef(sourceRef)");
    expect(up).toContain("pushImage(TEST_IMAGES.nodejs, IMAGE_REF)");
    expect(up).not.toContain("docker://${TEST_IMAGES.nodejs}");
  });

  it("E2E cổng M4 ghi raw họ cụm và so digest pod với registry", () => {
    const e2e = read("../e2e-kyverno/cluster-kyverno.e2e.test.ts");
    expect(e2e).toContain('clusterRawEnvironment("kind-kyverno"');
    expect(e2e).toContain("cluster-m4-${rawStamp(at)}");
    expect(e2e).toContain("docker-content-digest");
    expect(e2e).toContain("policyreport");
    expect(e2e).toContain("mutateDigest: false");
    expect(e2e).toContain("findProbeViolation(");
  });

  it("vi phạm pod thăm dò khớp theo scope của PolicyReport, không chỉ result.resources", () => {
    // Hình dạng report thật của run 47160974775: tài nguyên ở `scope`, kết quả IVP fail
    // không mang `resources` — khớp cũ theo resources chờ mù đủ 300 giây rồi đỏ.
    const probeReport: PolicyReportLike = {
      scope: { kind: "Pod", name: "m4-probe", namespace: ENV_NAMESPACE },
      results: [
        {
          policy: "disallow-capabilities",
          result: "pass",
          source: "KyvernoValidatingPolicy",
        },
        {
          policy: POLICY_NAME,
          result: "fail",
          message: "image kind-registry:5000/udp-e2e:m4 does not have a digest",
          source: "KyvernoImageValidatingPolicy",
        },
      ],
    };
    const found = findProbeViolation(
      [probeReport],
      POLICY_NAME,
      "m4-probe",
      ENV_NAMESPACE,
    );
    expect(found?.result).toBe("fail");
    expect(found?.scope?.name).toBe("m4-probe");
    // Hình dạng cũ (resources trên từng kết quả) vẫn khớp
    const legacy: PolicyReportLike = {
      results: [
        {
          policy: POLICY_NAME,
          result: "fail",
          resources: [
            { kind: "Pod", name: "m4-probe", namespace: ENV_NAMESPACE },
          ],
        },
      ],
    };
    expect(
      findProbeViolation([legacy], POLICY_NAME, "m4-probe", ENV_NAMESPACE)
        ?.result,
    ).toBe("fail");
    // Không khớp oan: pod khác, policy khác, kết quả pass, report rỗng
    expect(
      findProbeViolation([probeReport], POLICY_NAME, "m4-gate", ENV_NAMESPACE),
    ).toBeUndefined();
    expect(
      findProbeViolation(
        [probeReport],
        "policy-khac",
        "m4-probe",
        ENV_NAMESPACE,
      ),
    ).toBeUndefined();
    expect(
      findProbeViolation(
        [
          {
            scope: { kind: "Pod", name: "m4-probe", namespace: ENV_NAMESPACE },
            results: [{ policy: POLICY_NAME, result: "pass" }],
          },
        ],
        POLICY_NAME,
        "m4-probe",
        ENV_NAMESPACE,
      ),
    ).toBeUndefined();
    expect(
      findProbeViolation([{}], POLICY_NAME, "m4-probe", ENV_NAMESPACE),
    ).toBeUndefined();
  });

  it("hằng M5: annotation ký khớp slug repository, project khác không khớp glob policy", () => {
    // Attestor suy annotation từ đoạn cuối repository (projectAnnotationOf) — ký khác giá trị
    // này là chữ ký của project khác và CT-1 đỏ vì harness, không vì Kyverno
    expect(PROJECT_ANNOTATION).toBe(IMAGE_REPOSITORY.split("/").at(-1));
    // Ba glob của policy là <repo>, <repo>:*, <repo>@* — repository project khác phải ở ngoài
    expect(OTHER_REPOSITORY).not.toBe(IMAGE_REPOSITORY);
    expect(OTHER_REPOSITORY.startsWith(`${IMAGE_REPOSITORY}:`)).toBe(false);
    expect(OTHER_REPOSITORY.startsWith(`${IMAGE_REPOSITORY}@`)).toBe(false);
    expect(OTHER_REPOSITORY.startsWith(`${IMAGE_REPOSITORY}/`)).toBe(false);
    // Bốn tag M5 phân biệt được, không trùng tag cổng M4
    const tags = [SIGNED_TAG, UNSIGNED_TAG, CT2_TAG];
    expect(new Set(tags).size).toBe(3);
    expect(tags).not.toContain("m4");
  });

  it("policyResultsForPod đếm đủ fail/pass của policy cho đúng pod, tách chưa-đánh-giá khỏi đã-qua", () => {
    const report: PolicyReportLike = {
      scope: { kind: "Pod", name: "m5-unsigned", namespace: ENV_NAMESPACE },
      results: [
        {
          policy: POLICY_NAME,
          result: "fail",
          message:
            "containers: image của project không có chữ ký hợp lệ của UDP",
        },
        { policy: POLICY_NAME, result: "pass" },
        { policy: POLICY_NAME, result: "skip" },
        { policy: "disallow-capabilities", result: "fail" },
      ],
    };
    const otherPod: PolicyReportLike = {
      scope: { kind: "Pod", name: "m5-signed", namespace: ENV_NAMESPACE },
      results: [{ policy: POLICY_NAME, result: "fail" }],
    };
    const results = policyResultsForPod(
      [report, otherPod],
      POLICY_NAME,
      "m5-unsigned",
      ENV_NAMESPACE,
    );
    expect(results.reportFound).toBe(true);
    expect(results.fails).toHaveLength(1);
    expect(results.passes).toHaveLength(1);
    expect(results.others).toHaveLength(1);
    // Pod chưa có report: reportFound false — cổng không được đọc thành "đã qua"
    const missing = policyResultsForPod(
      [report],
      POLICY_NAME,
      "m5-chua-co",
      ENV_NAMESPACE,
    );
    expect(missing.reportFound).toBe(false);
    expect(missing.fails).toEqual([]);
    expect(missing.passes).toEqual([]);
  });

  it("E2E M5 ký bằng đoạn shell của pipeline, ghi raw họ cụm, không nới policy", () => {
    const e2e = read("../e2e-kyverno/kyverno-admission.e2e.test.ts");
    expect(e2e).toContain('clusterRawEnvironment("kind-kyverno"');
    expect(e2e).toContain("cluster-m5-${rawStamp(at)}");
    expect(e2e).toContain("policyResultsForPod(");
    expect(e2e).toContain('"scripts/signing-e2e.ts"');
    expect(e2e).toContain("UDP_PROJECT: PROJECT_ANNOTATION");
    expect(e2e).toContain("SSL_CERT_FILE: CA_CRT");
    expect(e2e).toContain("DOCKER_CONFIG: DOCKER_CONFIG_DIR");
    // CT-2 bỏ và khôi phục đúng Secret ở namespace Kyverno, không đụng namespace env
    expect(e2e).toContain(
      'kube(["delete", "secret", PULL_SECRET, "-n", SYSTEM_NAMESPACE])',
    );
    expect(e2e).not.toContain("required: false");
    expect(e2e).not.toContain("mutateDigest: true");
    // signing-e2e nhận project qua env nhưng chỉ slug, mặc định vẫn là e2e của job cũ
    const sign = read("../../services/core-backend/scripts/signing-e2e.ts");
    expect(sign).toContain('process.env["UDP_PROJECT"] ?? "e2e"');
    expect(sign).toContain("/^[a-z0-9][a-z0-9-]*$/");
  });

  it("dựng cụm đẩy bốn digest M5 từ bảng ghim, không ghim riêng trong harness", () => {
    const up = read("../src/up-kyverno.ts");
    expect(up).toContain("pushImage(TEST_IMAGES.python");
    expect(up).toContain("BUILD_TOOLCHAIN.images.alpine");
    expect(up).toContain("BUILD_TOOLCHAIN.images.curl");
    expect(up).toContain("OTHER_REPOSITORY");
    // Nguồn đẩy đều qua digestOnlyRef của pushImage — không ref tag+digest lọt vào skopeo
    expect(up).toContain("docker://${digestOnlyRef(sourceRef)}");
  });
});
