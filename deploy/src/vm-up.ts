import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  imageRefWithTag,
  NAMESPACE,
  SECRET_NAME,
  type ImageSpec,
} from "./cluster.js";
import {
  applySecret,
  buildImage,
  ensureNamespace,
  ensureSecret,
  install,
  pinnedKubectl,
  type Kube,
} from "./install.js";
import { has, query, run } from "./shell.js";
import {
  BACKUP_SECRET,
  backupSecretValues,
  generateVmSecrets,
  imagePullRef,
  imageSource,
  parseImageDigests,
  publicOrigin,
  readVmSettings,
  recoveryMismatches,
  releaseKustomization,
  releaseTag,
  VM_IMAGES,
  VM_KUBECTL_PIN,
  VM_SETTINGS_PATH,
  type ImageDigest,
  type VmSettings,
} from "./vm.js";

/**
 * Một bản phát hành UDP trên máy ảo công khai (Plan #52) — chạy TRÊN máy ảo, từ thư mục mã nguồn của commit:
 *
 *   pnpm --filter @udp/deploy vm-up --release <sha 40 ký tự> [--images <tệp digest>]
 *
 * (`deploy/vm/release.sh` gọi nó; workflow `Deploy` gọi release.sh qua SSH.) Đường chính (sổ nợ
 * `vm-azure-real`): kéo image GHCR theo digest trong tệp mà runner ghi, nạp sẵn vào containerd của k3s.
 * GHCR không tới được hay không có tệp digest ⇒ đường dự phòng: build tại chỗ, nạp vào k3s với tag của
 * commit (QĐ-3). Sau đó bổ sung Secret (QĐ-8), sinh bản phát hành từ `~/udp/vm.env` (QĐ-4) rồi áp, chạy
 * migrate và chờ sẵn sàng — cùng các bước với kind (`install.ts`).
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const RELEASE_DIR = join(ROOT, "deploy/k8s/release");
const OVERLAY = join(ROOT, "deploy/k8s/overlays/vm");
const COMPONENTS = join(ROOT, "deploy/k8s/components");
const SERVICES = ["core-backend", "flag-service", "pd-controller"];

function releaseSha(argv: readonly string[]): string {
  const at = argv.indexOf("--release");
  const sha = at >= 0 ? argv[at + 1] : undefined;
  if (sha === undefined) {
    throw new Error(
      "thiếu --release <sha> — bản phát hành gắn với đúng một commit",
    );
  }
  return sha;
}

/** Tệp digest GHCR của bản phát hành này (runner ghi, `ship.sh` gửi kèm) — vắng mặt là đường dự phòng */
function imagesPath(argv: readonly string[]): string | undefined {
  const at = argv.indexOf("--images");
  if (at < 0) return undefined;
  const path = argv[at + 1];
  if (path === undefined) throw new Error("thiếu đường dẫn sau --images");
  return resolve(path);
}

function requireHost(kube: Kube): void {
  // Docker chỉ cần cho đường dự phòng build tại chỗ — kiểm ở `buildAndImport`, không chặn đường kéo GHCR
  const missing = ["kubectl", "sudo"].filter((tool) => !has(tool));
  if (missing.length > 0) {
    throw new Error(
      `Thiếu ${missing.join(", ")} — máy chưa qua deploy/vm/bootstrap.sh`,
    );
  }
  if (query("sudo", ["-n", "k3s", "--version"]) === null) {
    throw new Error(
      "không gọi được `sudo -n k3s` — cần k3s (bootstrap.sh) và sudo không mật khẩu để kéo/nạp image",
    );
  }
  if (kube.ask(["get", "crd", "clusterissuers.cert-manager.io"]) === null) {
    throw new Error(
      "cụm chưa có cert-manager hay kubeconfig udp-vm — chạy lại deploy/vm/bootstrap.sh",
    );
  }
}

/** `docker build` tại chỗ → containerd của k3s; bản trong kho Docker xoá đi, cache build giữ lại */
function buildAndImport(images: readonly ImageSpec[], tag: string): void {
  if (!has("docker")) {
    throw new Error(
      "đường dự phòng build tại chỗ cần Docker đang chạy — máy chưa qua deploy/vm/bootstrap.sh",
    );
  }
  for (const image of images) {
    const ref = imageRefWithTag(image, tag);
    buildImage(ROOT, image, ref);
    // `ref` chỉ gồm hằng và tag hex đã kiểm (`releaseTag`) — an toàn trong chuỗi lệnh
    run("bash", [
      "-o",
      "pipefail",
      "-c",
      `docker save ${ref} | sudo -n k3s ctr -n k8s.io images import -`,
    ]);
    run("docker", ["image", "rm", ref]);
  }
}

/**
 * Kéo mọi image GHCR theo digest vào containerd của k3s TRƯỚC khi áp bản phát hành: kéo hỏng ở đây thì còn
 * đường dự phòng build tại chỗ, kéo hỏng giữa rollout thì pod mới kẹt ImagePullBackOff. `false` khi bất kỳ
 * image nào không kéo được — lý do in ra để người vận hành thấy GHCR hay mạng của máy có vấn đề.
 *
 * Chạy bằng `run` (stdio thẳng ra màn hình) chứ không `attempt`: `ctr pull` in tiến trình mỗi 100 ms, đầu ra
 * của lần kéo đầu trên máy thật vượt đệm 1 MiB mặc định của spawnSync và `attempt` sẽ ném ENOBUFS — phát
 * hành chết thay vì rơi xuống đường dự phòng. Trần 600 giây cho mỗi image: GHCR treo kiểu DROP thì dự phòng
 * sớm thay vì treo tới trần job.
 */
function pullImages(digests: ReadonlyMap<string, ImageDigest>): boolean {
  for (const image of VM_IMAGES) {
    const pinned = digests.get(image.name);
    if (pinned === undefined) return false;
    const ref = imagePullRef(pinned);
    try {
      run("timeout", [
        "600",
        "sudo",
        "-n",
        "k3s",
        "ctr",
        "-n",
        "k8s.io",
        "images",
        "pull",
        ref,
      ]);
    } catch (err) {
      console.error(
        `không kéo được ${ref}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return false;
    }
  }
  return true;
}

function checkRecovery(kube: Kube, settings: VmSettings): void {
  const mismatched = recoveryMismatches(settings, (key) => {
    const b64 = kube.ask([
      "get",
      "secret",
      SECRET_NAME,
      "-n",
      NAMESPACE,
      "-o",
      `jsonpath={.data.${key}}`,
    ]);
    return b64 === null || b64 === ""
      ? null
      : Buffer.from(b64, "base64").toString("utf8");
  });
  if (mismatched.length > 0) {
    throw new Error(
      `${VM_SETTINGS_PATH} đặt ${mismatched.join(", ")} KHÁC giá trị của cụm đang chạy — Secret không bao giờ bị ghi đè; bỏ các dòng đó, hoặc dựng cụm mới để khôi phục`,
    );
  }
}

function writeRelease(
  sha: string,
  settings: VmSettings,
  digests: ReadonlyMap<string, ImageDigest> | undefined,
): string {
  mkdirSync(RELEASE_DIR, { recursive: true });
  const kustomization = releaseKustomization({
    sha,
    settings,
    overlay: relative(RELEASE_DIR, OVERLAY).replaceAll("\\", "/"),
    components: relative(RELEASE_DIR, COMPONENTS).replaceAll("\\", "/"),
    ...(digests === undefined ? {} : { imageDigests: digests }),
  });
  writeFileSync(
    join(RELEASE_DIR, "kustomization.yaml"),
    `${JSON.stringify(kustomization, null, 2)}\n`,
  );
  return RELEASE_DIR;
}

const sha = releaseSha(process.argv);
const tag = releaseTag(sha);
const settings = readVmSettings();
const kube = pinnedKubectl(VM_KUBECTL_PIN);
const digestFile = imagesPath(process.argv);
const digests =
  digestFile === undefined
    ? undefined
    : parseImageDigests(readFileSync(digestFile, "utf8"), sha);

requireHost(kube);
checkRecovery(kube, settings);
const source = imageSource(
  digests,
  digests === undefined ? false : pullImages(digests),
);
if (source === "local") {
  if (digests !== undefined) {
    console.error(
      "GHCR không tới được — chuyển sang đường dự phòng: build image tại chỗ trên máy",
    );
  }
  buildAndImport(VM_IMAGES, tag);
}
ensureNamespace(kube, NAMESPACE);
ensureSecret(kube, NAMESPACE, SECRET_NAME, () => generateVmSecrets(settings));
applySecret(kube, NAMESPACE, BACKUP_SECRET, backupSecretValues(settings));
install(kube, {
  namespace: NAMESPACE,
  kustomization: writeRelease(
    sha,
    settings,
    source === "ghcr" ? digests : undefined,
  ),
  services: SERVICES,
  alsoReady: ["portal", "prometheus"],
  extra: [],
});
console.info(`
UDP ${tag} đã chạy: ${publicOrigin(settings)}
  Chứng chỉ:  kubectl ${VM_KUBECTL_PIN.join(" ")} -n ${NAMESPACE} get certificate
  Chẩn đoán:  pnpm --filter @udp/deploy diagnose --target vm`);
