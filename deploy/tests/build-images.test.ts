import { describe, expect, it } from "vitest";
import { VM_IMAGES } from "../src/vm.js";
import {
  buildArgs,
  digestFromRepoDigests,
  sourceLabel,
} from "../src/build-images.js";

/**
 * Bước build trên runner (sổ nợ `vm-azure-real`): lệnh build mà workflow chạy và cách đọc digest sau khi
 * đẩy — hai chỗ sai một ký tự là máy ảo kéo nhầm image hay phát hành dừng giữa chừng.
 */

describe("buildArgs", () => {
  it("build đúng Dockerfile với build-arg của image, gắn nhãn nguồn, tag của commit", () => {
    const service = VM_IMAGES.find((i) => i.name === "udp/core-backend")!;
    const args = buildArgs(
      "/repo",
      service,
      "ghcr.io/23521549-lang/udp-core-backend:0123456789ab",
    );
    expect(args.slice(0, 2)).toEqual(["build", "-f"]);
    expect(args).toContain("/repo/deploy/docker/service.Dockerfile");
    expect(args).toContain("PKG=@udp/core-backend");
    expect(args).toContain("DIR=services/core-backend");
    expect(args).toContain(
      "org.opencontainers.image.source=https://github.com/23521549-lang/udp",
    );
    expect(args).toContain(
      "ghcr.io/23521549-lang/udp-core-backend:0123456789ab",
    );
    expect(args.at(-1)).toBe("/repo");
  });

  it("mọi image của máy ảo đều có lệnh build riêng, không image nào thiếu Dockerfile", () => {
    for (const image of VM_IMAGES) {
      const args = buildArgs("/repo", image, "ghcr.io/x/y:z");
      expect(args, image.name).toContain(`/repo/${image.dockerfile}`);
    }
  });

  it("nhãn nguồn suy từ repo đang chạy workflow — fork nối package với repo của fork", () => {
    expect(sourceLabel("ai-do/udp-fork")).toBe(
      "org.opencontainers.image.source=https://github.com/ai-do/udp-fork",
    );
    const args = buildArgs(
      "/repo",
      VM_IMAGES[0]!,
      "ghcr.io/x/y:z",
      sourceLabel("ai-do/udp-fork"),
    );
    expect(args).toContain(
      "org.opencontainers.image.source=https://github.com/ai-do/udp-fork",
    );
  });
});

describe("digestFromRepoDigests", () => {
  const repo = "ghcr.io/23521549-lang/udp-portal";
  const digest = `sha256:${"a".repeat(64)}`;

  it("đọc đúng digest của kho được hỏi giữa các kho khác", () => {
    expect(
      digestFromRepoDigests(
        JSON.stringify([
          `ghcr.io/23521549-lang/udp-core-backend@sha256:${"b".repeat(64)}`,
          `${repo}@${digest}`,
        ]),
        repo,
      ),
    ).toBe(digest);
  });

  it("thiếu kho, sai dạng hay không phải danh sách là ném — không đoán digest", () => {
    expect(() => digestFromRepoDigests("[]", repo)).toThrow("RepoDigests");
    expect(() =>
      digestFromRepoDigests(JSON.stringify([`${repo}@sha256:xyz`]), repo),
    ).toThrow("RepoDigests");
    expect(() => digestFromRepoDigests("{}", repo)).toThrow("RepoDigests");
    expect(() => digestFromRepoDigests("không phải json", repo)).toThrow();
  });
});
