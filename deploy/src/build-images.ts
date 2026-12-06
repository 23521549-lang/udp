import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ghcrRepository, type ImageSpec } from "./cluster.js";
import { query, run } from "./shell.js";
import {
  parseImageDigests,
  releaseTag,
  VM_IMAGES,
  type ImageDigest,
} from "./vm.js";

/**
 * Build bộ image của máy ảo trên runner GitHub, đẩy GHCR và ghi tệp digest (sổ nợ `vm-azure-real`) — chạy
 * TRƯỚC `ship.sh` trong workflow `Deploy` và job `vm` của CI:
 *
 *   pnpm --filter @udp/deploy vm-build-images --release <sha 40 ký tự> --out <tệp digest>
 *
 * Máy ảo B2s_v2 chỉ có 4 GB RAM và CPU burstable — build tại chỗ là đường dự phòng, không phải đường chính.
 * Runner build x86 native, đẩy với tag là 12 ký tự đầu của commit, và máy kéo theo DIGEST mà tệp này ghi:
 * tag có thể bị ghi đè, digest thì không. Đăng nhập GHCR do workflow làm (`docker login` bằng GITHUB_TOKEN).
 * Package mới trên GHCR mặc định PRIVATE kể cả khi nhãn nguồn nối nó với repo public — người vận hành đổi
 * năm package `udp-*` sang public một lần sau lượt đẩy đầu (deploy/README.md bước 8); chưa đổi thì máy kéo
 * ẩn danh nhận 401 và phát hành rơi xuống đường dự phòng build tại chỗ.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** Nhãn nối package GHCR với repo nguồn — nối để truy vết, không tự làm package thành public */
export const sourceLabel = (repository: string): string =>
  `org.opencontainers.image.source=https://github.com/${repository}`;

/** Đối số `docker build` cho một image — hàm thuần để test ghim đúng lệnh mà runner chạy */
export function buildArgs(
  root: string,
  image: ImageSpec,
  ref: string,
  source: string = sourceLabel("23521549-lang/udp"),
): string[] {
  return [
    "build",
    "-f",
    join(root, image.dockerfile),
    ...Object.entries(image.args).flatMap(([k, v]) => [
      "--build-arg",
      `${k}=${v}`,
    ]),
    "--label",
    source,
    "-t",
    ref,
    root,
  ];
}

/**
 * Digest của một image vừa đẩy, đọc từ `RepoDigests` mà `docker push` ghi lại — thiếu hay sai dạng là dừng,
 * không đoán: digest sai là máy ảo kéo nhầm byte.
 */
export function digestFromRepoDigests(
  text: string,
  repository: string,
): string {
  const parsed = JSON.parse(text) as unknown;
  if (!Array.isArray(parsed)) {
    throw new Error(`RepoDigests không phải danh sách: ${text}`);
  }
  const prefix = `${repository}@`;
  const found = parsed.find(
    (entry): entry is string =>
      typeof entry === "string" && entry.startsWith(prefix),
  );
  const digest = found?.slice(prefix.length) ?? "";
  if (!/^sha256:[0-9a-f]{64}$/.test(digest)) {
    throw new Error(
      `không đọc được digest của ${repository} từ RepoDigests: ${text}`,
    );
  }
  return digest;
}

function argValue(argv: readonly string[], flag: string): string {
  const at = argv.indexOf(flag);
  const value = at >= 0 ? argv[at + 1] : undefined;
  if (value === undefined) throw new Error(`thiếu ${flag} <giá trị>`);
  return value;
}

function main(): void {
  const sha = argValue(process.argv, "--release");
  const tag = releaseTag(sha);
  const out = resolve(argValue(process.argv, "--out"));
  const owner =
    process.env["UDP_GHCR_OWNER"] ?? process.env["GITHUB_REPOSITORY_OWNER"];
  if (owner === undefined || owner === "") {
    throw new Error(
      "thiếu chủ kho GHCR — đặt UDP_GHCR_OWNER hay GITHUB_REPOSITORY_OWNER",
    );
  }
  const source = sourceLabel(
    process.env["GITHUB_REPOSITORY"] ?? `${owner}/udp`,
  );
  const images: ImageDigest[] = [];
  for (const image of VM_IMAGES) {
    const repository = ghcrRepository(image, owner);
    const ref = `${repository}:${tag}`;
    console.info(`build + đẩy ${ref}`);
    run("docker", buildArgs(ROOT, image, ref, source));
    run("docker", ["push", ref]);
    const repoDigests = query("docker", [
      "image",
      "inspect",
      ref,
      "--format",
      "{{json .RepoDigests}}",
    ]);
    if (repoDigests === null) {
      throw new Error(`không đọc được RepoDigests của ${ref} sau khi đẩy`);
    }
    images.push({
      name: image.name,
      repository,
      digest: digestFromRepoDigests(repoDigests, repository),
    });
  }
  const text = `${JSON.stringify({ sha, images }, null, 2)}\n`;
  // Tự kiểm bằng CHÍNH hàm mà máy ảo sẽ đọc — tệp sai dạng phải đỏ ở runner, không phải giữa phát hành
  parseImageDigests(text, sha);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, text);
  console.info(`đã ghi digest của ${String(images.length)} image vào ${out}`);
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main();
}
