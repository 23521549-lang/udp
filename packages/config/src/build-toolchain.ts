/**
 * [Plan #61 QĐ-8] Công cụ mà pipeline UDP sinh ra dùng để build image của khách — MỘT chỗ ghim.
 *
 * Mọi image ghim theo digest (tag chỉ để người đọc biết phiên bản): tag đẩy đè được — sự cố Trivy 03/2026
 * (CVE-2026-33634) đẩy đè 75/76 tag của `trivy-action` để lấy cắp secret CI. Action của GitHub ghim theo SHA
 * 40 ký tự; `pack` tải bản phát hành rồi kiểm sha256. Chỉ dùng MỘT action bên thứ ba (`actions/checkout`):
 * mọi việc khác là lệnh shell và image ghim digest, nên bề mặt chuỗi cung ứng nhỏ nhất.
 *
 * Đổi phiên bản: sửa ở đây (đủ cả tag và digest), chạy lại test. `toolchain:check` báo khi có bản mới hơn.
 */

export const BUILD_TOOLCHAIN = {
  images: {
    /** BuildKit không root — build Dockerfile trong cluster bằng `buildctl-daemonless.sh` */
    buildkit:
      "moby/buildkit:v0.33.1-rootless@sha256:f8a833b2de9d68e27f0815e4a737abdfaf8a2e4c615650557df11025101557b4",
    /** Builder Paketo Ubuntu 24.04: .NET, Go, Java, Java Native Image, Node.js, PHP, Procfile, Python, Ruby, web tĩnh; amd64 + arm64 */
    builder:
      "paketobuildpacks/ubuntu-noble-builder:0.0.237@sha256:29ec6d7178082b5836af0939278363ecb89a73462554751c4706f41950a20a44",
    /** Docker CLI có buildx — job build của GitLab chạy trong image này cạnh dịch vụ dind */
    dockerCli:
      "docker:29.8.2-cli@sha256:35cfcf893c20f2931f4909151b5407aaaeab711277de7ce8b8f521f095d54c32",
    dockerDind:
      "docker:29.8.2-dind@sha256:1e08cdb63405ca788aea94ef35b792d1e299607c667d33d7bcbcae1fd2611ced",
    awsCli:
      "amazon/aws-cli:2.37.13@sha256:d32864c20087d486f5988c3e70817d67a73f584a47535cada9ad97e0ea1e5196",
    gcloud:
      "google/cloud-sdk:587.0.0-slim@sha256:7c2dbc4eeba1e500b788be19cae33599cefe3294949a62c034bd1c2002329f69",
    azureCli:
      "mcr.microsoft.com/azure-cli:2.90.0@sha256:e3768dde8142efa45d8f356a317aaac77abd7da15ba3719b0a150e9453f251db",
    /** Bước báo UDP và bước chuẩn bị (jq, curl, openssl cài lúc chạy từ kho của đúng bản Alpine này) */
    alpine:
      "alpine:3.24.4@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf",
    /** Lấy mã nguồn trong Tekton */
    git: "alpine/git:v2.54.1@sha256:27279f417b0d0f6267fe22468fb12ecc2dd84783e6b44a6642d1c31f61e174b7",
    /** Xin token ServiceAccount (TokenRequest) trong cluster — curl kiểm chứng chỉ, wget của busybox thì không */
    curl: "curlimages/curl:8.22.0@sha256:58adaa4e8dca9c988bae2aba4ab3434a0bb2da16bbe3f92dec39ec7785166777",
  },
  pack: {
    version: "0.40.11",
    /** sha256 của `pack-v<version>-linux.tgz` công bố cạnh bản phát hành */
    linuxSha256:
      "280a53ff6526f1aa26cc903b5c5aab515afef25e3d7abac977fe193331d3b301",
  },
  /**
   * [Plan #61 QĐ-14] Ký image (bundle Sigstore + chữ ký tương thích). Nâng cosign thì bản mới phải kéo
   * `sigstore/sigstore` ≥ v1.10.10: lỗi Azure KMS sigstore#2409 (ghép sai chữ ký EC) có từ v1.10.9; 3.1.6 dùng
   * v1.11.4 (kiểm `go.mod` của tag v3.1.6 ngày 02/12/2026), 3.1.3 dùng v1.10.8.
   */
  cosign: {
    version: "3.1.6",
    /** sha256 của `cosign-linux-amd64` công bố trong `cosign_checksums.txt` */
    linuxSha256:
      "318a99ade4156a0c4113aa983b46c0a0830fa7896a096c63121ee47b610a94c6",
  },
  /** Gắn chữ ký tương thích vào registry — cosign khuyên dùng oras thay `cosign attach` (bị xoá ở v4) */
  oras: {
    version: "1.3.4",
    /** sha256 của `oras_<version>_linux_amd64.tar.gz` công bố trong `oras_<version>_checksums.txt` */
    linuxSha256:
      "f27adb935022d94df8dc77719c322dda592c78a0d57a6f7dcdd8d900b248c454",
  },
  actions: {
    checkout: {
      repo: "actions/checkout",
      version: "v7.0.1",
      sha: "3d3c42e5aac5ba805825da76410c181273ba90b1",
    },
  },
  /** Người dùng của builder Paketo (`CNB_USER_ID`/`CNB_GROUP_ID` trong cấu hình image) — `creator` chạy bằng nó */
  builderUser: { uid: 1001, gid: 1001 },
  /** Platform API mà `creator` nói — lifecycle 0.21.30 của builder nhận 0.7…0.15 */
  cnbPlatformApi: "0.14",
  /** BuildKit không root chạy bằng UID này (ảnh `-rootless`) */
  buildkitUser: { uid: 1000, gid: 1000 },
} as const;

/**
 * [Plan #61 QĐ-9] Image của bước test theo ngôn ngữ — chỉ những ngôn ngữ có lệnh test KHÔNG mơ hồ. Node.js và
 * Python khớp image của Dockerfile Golden Path.
 */
export const TEST_IMAGES = {
  nodejs:
    "node:22.23.5-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a",
  python:
    "python:3.12.16-slim@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016",
  go: "golang:1.27.4@sha256:6c84d962396dfb090cedb41e7ec9e9f979888641bb159a317a2bcb11c4f99bd5",
  "java-maven":
    "maven:3.9.16-eclipse-temurin-25@sha256:93b8a14ea2f412782e4e842651273b4d903e35cc496284f178fbbe2d67d00976",
  "java-gradle":
    "gradle:9.8.2-jdk25@sha256:e46e15353757ef9c9be0197a243653e88d25ebcd4c3c841057cf839c11fcf898",
  dotnet:
    "mcr.microsoft.com/dotnet/sdk:10.0.404@sha256:cf3f65c82e25016f002204a1940137934f5a368b4fa7084b6b744b08a4832eff",
} as const;

/**
 * [Plan #61 QĐ-11] Kiến trúc CPU của node mà UDP dựng (t3/m5 của AWS, e2 của GCP, Dsv5 của Azure đều x86) — build
 * cho đúng kiến trúc này. Test của cloud adapter khẳng định mọi cỡ node là x86: thêm Graviton hay Ampere thì đỏ.
 */
export const NODE_ARCH = "amd64";
export const BUILD_PLATFORM = `linux/${NODE_ARCH}` as const;

/**
 * [Plan #63 QĐ-6] Nhãn runner của pipeline GitHub Actions mà UDP SINH CHO KHÁCH (`cicd-adapter/github-actions`).
 *
 * Để trôi theo GitHub chứ không ghim như image và action ở trên: bytes của image do công cụ trong pipeline quyết định
 * (ghim digest, sha256), còn ghim nhãn cho mọi project khách là nhận nghĩa vụ theo ngày GitHub bỏ nhãn — một quyết
 * định sản phẩm riêng (spec Plan #63 §4). Hai job `build-smoke` và `signing-e2e` của CI chính UDP diễn tập đúng
 * pipeline này nên chạy đúng nhãn này, trong khi mọi job khác của UDP ghim `ubuntu-24.04`
 * (`deploy/tests/ci-workflow.test.ts` canh cả hai chiều).
 */
export const GITHUB_ACTIONS_RUNNER = "ubuntu-latest";

/**
 * [Plan #61 QĐ-14] Signing config của cosign KHÔNG khai dịch vụ nào: không Fulcio, không Rekor, không TSA — ký bằng
 * khoá KMS, image riêng tư không lộ tên hay digest ra sổ minh bạch công khai. Đúng nội dung `cosign signing-config
 * create` sinh ra; đây là cách cosign v3 khuyên dùng thay cờ `--tlog-upload=false` (sắp bỏ).
 */
export const SIGNING_CONFIG_JSON =
  '{"mediaType":"application/vnd.dev.sigstore.signingconfig.v0.2+json","rekorTlogConfig":{},"tsaConfig":{}}';

/** `name:tag@sha256:<64 hex>` — dạng ghim mà test của toolchain và của template đòi */
export const PINNED_IMAGE =
  /^[a-z0-9.\-/]+(:[A-Za-z0-9_.-]+)?@sha256:[0-9a-f]{64}$/;

interface StepImageSpec {
  repo: string;
  /** Hậu tố của tag sau phiên bản (`-debug`) */
  tagSuffix: string;
  /** Dạng phiên bản người dùng ghi trong cấu hình domain (không gồm digest) */
  version: RegExp;
  /** Mặc định của cấu hình domain */
  latest: string;
  /** Phiên bản ⇒ digest của image (index đa kiến trúc khi nhà phát hành có) */
  pins: Readonly<Record<string, string>>;
}

/**
 * [Plan #61 QĐ-8] Image của bước pipeline mà domain khác góp (Plan #37: Terraform, Pulumi, Ansible, Checkov, Grype,
 * ZAP). Người dùng chọn PHIÊN BẢN trong cấu hình domain; UDP đổi nó thành image ghim digest ở bảng này. Phiên bản
 * ngoài bảng phải ghi kèm digest (`1.2.3@sha256:…`), nên bước nào cũng chạy đúng image đã kiểm.
 *
 * Bản mặc định cũ vẫn trong bảng: project đã lưu nó không bị nâng âm thầm (Terraform nâng định dạng state một chiều).
 * Pulumi: ba image theo runtime, CÙNG một tập phiên bản (test giữ điều đó).
 */
export const STEP_IMAGES = {
  grype: {
    repo: "anchore/grype",
    // Bản `-debug` có busybox: image thường dựng từ `scratch`, không có shell để chạy lệnh của bước
    tagSuffix: "-debug",
    version: /^v\d+\.\d+\.\d+$/,
    latest: "v0.119.0",
    pins: {
      "v0.119.0":
        "sha256:166001ed93ae8463acad508c746586ced665abe9d817ae452ed9b781ddb6cebb",
      "v0.84.0":
        "sha256:b33d2dd2c6895857a62b01a4468b1417313a418de2166d34ced0fac679ad63be",
    },
  },
  checkov: {
    repo: "bridgecrew/checkov",
    tagSuffix: "",
    version: /^\d+\.\d+\.\d+$/,
    latest: "3.3.30",
    pins: {
      "3.3.30":
        "sha256:4b65e89f1fde292249fc0aa0d0db43302c036dfe39f7370b2d3517571082b894",
      "3.3.22":
        "sha256:617c76e3f9b1f7907ebca9abb6b9d746844edcb48e9bd775e4692c69c1c6ac47",
      "3.2.255":
        "sha256:4aeb6ec527837beb5507392074b56df946545ebb34b8da8855c6814d80b6944a",
    },
  },
  zap: {
    repo: "ghcr.io/zaproxy/zaproxy",
    tagSuffix: "",
    version: /^\d+\.\d+\.\d+$/,
    latest: "2.17.1",
    pins: {
      "2.17.1":
        "sha256:d0fa70b1d435b883ed66ab97f8b50a5406dc75e9fbaeef80a8884293c8f9437c",
      "2.17.0":
        "sha256:781a2bdaea47324e7bab583e2263f21d257b0aee61ed51521a5be45f5f5081ef",
      "2.15.0":
        "sha256:8dc78e39fafc3281ac2cf54eab05c3ea02721a1ea58f1c135f981a57f4e218b1",
    },
  },
  terraform: {
    repo: "hashicorp/terraform",
    tagSuffix: "",
    version: /^\d+\.\d+\.\d+$/,
    latest: "1.16.7",
    pins: {
      "1.16.7":
        "sha256:c9c77f5b9820832cbc7b88d16df406ac6e75fee5a9077e5437db0c54e5ff33e3",
      "1.16.4":
        "sha256:985cdc6c1d9b0a65b83377f666efd2f740b47f02ac55be1ced3d18f7d3b0e829",
      "1.9.8":
        "sha256:18f9986038bbaf02cf49db9c09261c778161c51dcc7fb7e355ae8938459428cd",
    },
  },
  "pulumi-nodejs": {
    repo: "pulumi/pulumi-nodejs",
    tagSuffix: "",
    version: /^\d+\.\d+\.\d+$/,
    latest: "3.267.0",
    pins: {
      "3.267.0":
        "sha256:5ddf68eab8e39f14dff483cc807906b59280f2bb3268450e2ee28928abb3d9f8",
      "3.136.1":
        "sha256:0b7bc2da68b6f3baf321937aad704c6df27c359a928ea9eafd8d3177b0b9c6df",
    },
  },
  "pulumi-python": {
    repo: "pulumi/pulumi-python",
    tagSuffix: "",
    version: /^\d+\.\d+\.\d+$/,
    latest: "3.267.0",
    pins: {
      "3.267.0":
        "sha256:07d7335ccd4254ad8f1e4841155d4862f7a1e964a0d0bd6f1488da2fba851c5e",
      "3.136.1":
        "sha256:ff2fd2753debc649d36b6cbfb251d6c7fde600bfec241a4abeba91d72ac98f87",
    },
  },
  "pulumi-go": {
    repo: "pulumi/pulumi-go",
    tagSuffix: "",
    version: /^\d+\.\d+\.\d+$/,
    latest: "3.267.0",
    pins: {
      "3.267.0":
        "sha256:2c896c3d58543bcc7b04812d6355492a8f795d6ce6dee2375a11ff3f7673720c",
      "3.136.1":
        "sha256:8971a3e15eebb161e5d5c5d1395ac671f1ee11c5adfacc10f5b48e222708e20a",
    },
  },
  ansible: {
    repo: "alpine/ansible",
    tagSuffix: "",
    version: /^\d+\.\d+\.\d+$/,
    latest: "2.21.0",
    pins: {
      "2.21.0":
        "sha256:18113340aa1a97b0d45d711377ca59c2677e1ca966d9fc8b24ed8e8fcddec21b",
      "2.18.1":
        "sha256:22227b578da3371267201879f44de86569e9b531db536e1d9d2b83aed35b6cfc",
    },
  },
} as const satisfies Record<string, StepImageSpec>;

export type StepImageTool = keyof typeof STEP_IMAGES;

const DIGEST = /^sha256:[0-9a-f]{64}$/;

/** Phiên bản trong cấu hình domain ⇒ phần tag và digest (digest ghi kèm thắng bảng), `null` khi không ghim được */
function stepPin(
  tool: StepImageTool,
  version: string,
): { version: string; digest: string } | null {
  const spec: StepImageSpec = STEP_IMAGES[tool];
  const at = version.indexOf("@");
  const bare = at >= 0 ? version.slice(0, at) : version;
  if (!spec.version.test(bare)) return null;
  const digest = at >= 0 ? version.slice(at + 1) : spec.pins[bare];
  return digest !== undefined && DIGEST.test(digest)
    ? { version: bare, digest }
    : null;
}

/** Phiên bản dùng được: có trong bảng, hay đúng dạng và ghi kèm digest */
export function isPinnedStepVersion(
  tool: StepImageTool,
  version: string,
): boolean {
  return stepPin(tool, version) !== null;
}

/** Phiên bản ⇒ `repo:tag@sha256:…` — schema của adapter đã chặn phiên bản không ghim được */
export function stepImage(tool: StepImageTool, version: string): string {
  const pin = stepPin(tool, version);
  if (pin === null) {
    throw new Error(`${tool}: phiên bản ${version} chưa ghim digest`);
  }
  const spec: StepImageSpec = STEP_IMAGES[tool];
  return `${spec.repo}:${pin.version}${spec.tagSuffix}@${pin.digest}`;
}
