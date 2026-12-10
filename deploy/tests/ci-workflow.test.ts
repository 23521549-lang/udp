import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { GITHUB_ACTIONS_RUNNER } from "@udp/config/build-toolchain";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

/**
 * Plan #50 AC-4 — nối dây của CI theo §13.5. Workflow chỉ chạy được trên GitHub, nên một lỗi thụt lề hay một
 * bước đặt sai chỗ chỉ lộ ra SAU khi push; test này bắt những điều đó tại chỗ.
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

interface Step {
  name?: string;
  uses?: string;
  run?: string;
  if?: string;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
  "timeout-minutes"?: number;
}
interface Job {
  if?: string;
  environment?: string;
  env?: Record<string, string>;
  permissions?: Record<string, string>;
  "runs-on"?: string;
  "timeout-minutes"?: number;
  concurrency?: { group: string; "cancel-in-progress": boolean | string };
  steps: Step[];
}

interface Workflow {
  name: string;
  on: Record<string, unknown>;
  /** `cancel-in-progress` là một biểu thức khi nó phụ thuộc sự kiện (Plan #63 QĐ-8) */
  concurrency?: { group: string; "cancel-in-progress": boolean | string };
  jobs: Record<string, Job>;
}

const workflow = parse(
  readFileSync(resolve(root, ".github/workflows/ci.yml"), "utf8"),
) as Workflow;
const deployText = readFileSync(
  resolve(root, ".github/workflows/deploy.yml"),
  "utf8",
);
const deploy = parse(deployText) as Workflow;
const job = (name: string): Job => {
  const found = workflow.jobs[name];
  if (found === undefined) throw new Error(`thiếu job ${name}`);
  return found;
};
const indexOfRun = (j: Job, command: string): number =>
  j.steps.findIndex((s) => s.run?.includes(command) === true);
const NIGHTLY = /schedule/;

describe("CI (§13.5)", () => {
  it("có làn đêm và làn chạy tay", () => {
    expect(Object.keys(workflow.on)).toEqual(
      expect.arrayContaining([
        "push",
        "pull_request",
        "schedule",
        "workflow_dispatch",
      ]),
    );
  });

  it("I28 chạy trên push/PR với TOÀN BỘ lịch sử — thiếu nó thì khoảng commit không giải được", () => {
    const i28 = job("i28");
    expect(i28.if).toMatch(/push/);
    expect(i28.if).toMatch(/pull_request/);
    const checkout = i28.steps.find((s) =>
      s.uses?.startsWith("actions/checkout"),
    );
    expect(checkout?.with?.["fetch-depth"]).toBe(0);
    expect(
      indexOfRun(i28, "pnpm --filter @udp/design-lint i28"),
    ).toBeGreaterThan(-1);
  });

  it("kind: dựng cụm bằng ĐÚNG lệnh của developer rồi mới E2E; E9 chỉ ở làn đêm/chạy tay", () => {
    const kind = job("kind");
    expect(kind.if).toBeUndefined();
    const up = indexOfRun(kind, "pnpm deploy:up");
    const e2e = indexOfRun(kind, "pnpm --filter @udp/deploy e2e");
    const e9 = indexOfRun(kind, "pnpm --filter @udp/experiments e9");
    expect(up).toBeGreaterThan(-1);
    expect(e2e).toBeGreaterThan(up);
    expect(e9).toBeGreaterThan(e2e);
    expect(kind.steps[e2e]?.if).toBeUndefined();
    expect(kind.steps[e9]?.if).toMatch(NIGHTLY);
    expect(kind.steps[e9]?.if).not.toMatch(/push|pull_request/);
  });

  it("kết quả E9 thành artifact từ đúng thư mục mà harness ghi; khi đỏ thì in chẩn đoán cụm", () => {
    const kind = job("kind");
    const upload = kind.steps.find((s) =>
      s.uses?.startsWith("actions/upload-artifact"),
    );
    expect(upload?.if).toMatch(NIGHTLY);
    const path = String(upload?.with?.["path"]);
    expect(path).toBe("docs/measurements/raw/E9-*.json");
    expect(existsSync(resolve(root, dirname(path)))).toBe(true);
    const diagnose = kind.steps.find((s) =>
      s.run?.includes("@udp/deploy diagnose"),
    );
    expect(diagnose?.if).toBe("failure()");
  });

  it("cluster-metrics: dựng cụm Calico, cổng mảnh 0 rồi mảnh 1+2 rồi mảnh 3; raw lên artifact kể cả khi đỏ", () => {
    const metrics = job("cluster-metrics");
    expect(metrics.if).toBeUndefined();
    const up = indexOfRun(metrics, "kind-up-calico");
    const gate0 = indexOfRun(metrics, "e2e:cluster");
    const generate = indexOfRun(metrics, "db:generate");
    const gate1 = indexOfRun(metrics, "test-cluster.sh");
    const gate3 = indexOfRun(metrics, "test-cluster.sh i34");
    expect(up).toBeGreaterThan(-1);
    expect(gate0).toBeGreaterThan(up);
    // Bộ đo mảnh 1 nạp Prisma client nên sinh client phải đứng trước cổng của nó
    expect(generate).toBeGreaterThan(gate0);
    expect(gate1).toBeGreaterThan(generate);
    // Mảnh 3 ngắt mạng + tắt Service 2 nên phải đứng sau cổng mảnh 1+2
    expect(gate3).toBeGreaterThan(gate1);
    const cleanups = metrics.steps.filter((s) =>
      s.run?.includes("test-cluster.sh cleanup"),
    );
    expect(cleanups).toHaveLength(2);
    expect(cleanups.every((s) => s.if === "always()")).toBe(true);
    const uploads = metrics.steps.filter((s) =>
      s.uses?.startsWith("actions/upload-artifact"),
    );
    expect(uploads.map((s) => s.with?.["path"])).toEqual([
      "docs/measurements/raw/cluster-m0-*.json",
      "docs/measurements/raw/cluster-m1-*.json",
      "docs/measurements/raw/cluster-m2-*.json",
      "docs/measurements/raw/cluster-m3-*.json",
    ]);
    expect(uploads.every((s) => s.if === "always()")).toBe(true);
    const diagnose = metrics.steps.find((s) =>
      s.run?.includes("kind-udp-calico get pods"),
    );
    expect(diagnose?.if).toBe("failure()");
  });

  it("cluster-kyverno: công cụ ký trước, dựng cụm rồi cổng mảnh 4 + 5; raw lên artifact kể cả khi đỏ", () => {
    const kyverno = job("cluster-kyverno");
    expect(kyverno.if).toBeUndefined();
    // Context `runner` không dùng được trong env cấp job (GitHub từ chối cả workflow) —
    // thư mục lượt phải đi qua GITHUB_ENV ở bước đầu, như signing-e2e
    for (const value of Object.values(kyverno.env ?? {})) {
      expect(value).not.toContain("runner.");
    }
    const dirStep = indexOfRun(kyverno, "UDP_KYVERNO_DIR=$RUNNER_TEMP");
    expect(dirStep).toBeGreaterThan(-1);
    const tools = indexOfRun(kyverno, "$E2E tools");
    expect(tools).toBeGreaterThan(dirStep);
    const up = indexOfRun(kyverno, "kind-up-kyverno");
    const gate = indexOfRun(kyverno, "e2e:kyverno");
    expect(tools).toBeGreaterThan(-1);
    expect(up).toBeGreaterThan(tools);
    expect(gate).toBeGreaterThan(up);
    const uploads = kyverno.steps.filter((s) =>
      s.uses?.startsWith("actions/upload-artifact"),
    );
    expect(uploads.map((s) => s.with?.["path"])).toEqual([
      "docs/measurements/raw/cluster-m4-*.json",
      "docs/measurements/raw/cluster-m5-*.json",
    ]);
    expect(uploads.every((s) => s.if === "always()")).toBe(true);
    const diagnose = kyverno.steps.find((s) =>
      s.run?.includes("get policyreport"),
    );
    expect(diagnose?.if).toBe("failure()");
    expect(diagnose?.run).toContain("kyverno-admission-controller");
  });

  it("test-cluster.sh: không comment chen trong khối nối dòng — comment cắt lệnh, env không tới được bộ đo", () => {
    const script = readFileSync(
      resolve(root, "deploy/kind/test-cluster.sh"),
      "utf8",
    );
    const lines = script.split("\n");
    const broken: string[] = [];
    lines.forEach((line, index) => {
      if (!line.trimEnd().endsWith("\\")) return;
      const next = lines[index + 1] ?? "";
      if (next.trimStart().startsWith("#")) {
        broken.push(`dòng ${index + 2}: ${next.trim()}`);
      }
    });
    expect(broken).toEqual([]);
    // Khối env và lệnh test phải là một lệnh nối dòng duy nhất
    expect(script).toContain(
      'CORS_ORIGIN="http://127.0.0.1:5173" \\\n  pnpm --filter @udp/core-backend test:cluster',
    );
  });

  it("portal-demo: build bản xem thử, cài Chromium, rồi mới chụp; ảnh chụp lên artifact kể cả khi đỏ (Plan #53 QĐ-11)", () => {
    const demo = job("portal-demo");
    expect(demo.if).toBeUndefined();
    const order = [
      "@udp/portal demo:build",
      "playwright install --with-deps chromium",
      "@udp/portal demo:screens",
    ].map((command) => indexOfRun(demo, command));
    expect(order.every((i) => i > -1)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    const upload = demo.steps.find((s) =>
      s.uses?.startsWith("actions/upload-artifact"),
    );
    expect(upload?.if).toBe("always()");
    expect(upload?.with?.["path"]).toBe("apps/portal/demo/screens/");
    // Không secret: bản xem thử chạy hoàn toàn trong trang
    expect(JSON.stringify(demo)).not.toMatch(/secrets\./);
  });

  it("build-smoke: sinh đoạn build của UDP rồi chạy CHÍNH nó, rồi chạy image; đủ sáu ứng dụng mẫu; không cho PR (Plan #61)", () => {
    const smoke = job("build-smoke") as Job & {
      permissions?: Record<string, string>;
      strategy?: { matrix?: { app?: string[] } };
    };
    expect(smoke.if).toBe("github.event_name != 'pull_request'");
    expect(smoke.permissions).toEqual({
      contents: "read",
      packages: "write",
    });
    expect(smoke.strategy?.matrix?.app).toEqual([
      "node",
      "python",
      "go",
      "java-maven",
      "dotnet",
      "dockerfile",
    ]);
    const order = [
      "scripts/build-smoke.ts",
      'bash "$RUNNER_TEMP/build.sh"',
      "/healthz",
    ].map((command) => indexOfRun(smoke, command));
    expect(order.every((i) => i > -1)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // Mỗi ứng dụng mẫu có thư mục thật
    for (const app of smoke.strategy?.matrix?.app ?? []) {
      expect(
        existsSync(
          resolve(root, "services/core-backend/tests/fixtures/build-apps", app),
        ),
        app,
      ).toBe(true);
    }
  });

  it("signing-e2e: registry có và không có API referrers ghim digest; ký bằng đoạn shell của UDP rồi mới kiểm bằng cosign, skopeo và cổng deploy, cả ca hỏng (Plan #61)", () => {
    const e2e = job("signing-e2e") as Job & {
      services?: Record<string, { image: string }>;
    };
    expect(Object.keys(e2e.services ?? {}).sort()).toEqual([
      "distribution",
      "zot",
    ]);
    for (const service of Object.values(e2e.services ?? {})) {
      expect(service.image).toMatch(/@sha256:[0-9a-f]{64}$/);
    }
    expect(e2e.env?.BASE).toMatch(/@sha256:[0-9a-f]{64}$/);
    // [Plan #64] skopeo từ chối ref vừa tag vừa digest — BASE (nguồn cho
    // `docker://$BASE`) phải digest-only. Không quét mọi image: service zot là
    // tag+digest nhưng do runner pull trực tiếp, hợp lệ.
    expect(e2e.env?.BASE).not.toMatch(/:[^/:@]+@sha256:/);
    const order = [
      "$E2E tools",
      "skopeo copy",
      '$E2E sign > "$RUNNER_TEMP/sign.sh"',
      '"$UDP_TMP/cosign" verify',
      "use-sigstore-attachments: true",
      "$E2E verify",
    ].map((command) => indexOfRun(e2e, command));
    expect(order.every((i) => i > -1)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    const gate = e2e.steps[indexOfRun(e2e, "$E2E verify")]?.run ?? "";
    for (const outcome of [
      " ok",
      " SIGNATURE_INVALID",
      " SIGNATURE_MISMATCH",
    ]) {
      expect(gate).toContain(outcome);
    }
  });
});

describe("máy ảo công khai (Plan #52)", () => {
  it("vm: dựng máy bằng ĐÚNG bootstrap.sh, cấu hình diễn tập, build + đẩy GHCR, phát hành bằng ĐÚNG release.sh, rồi E2E qua HTTPS", () => {
    const vm = job("vm");
    expect(vm.if).toBeUndefined();
    expect(vm.permissions).toEqual({
      contents: "read",
      packages: "write",
    });
    const order = [
      "bash deploy/vm/bootstrap.sh",
      "bash deploy/vm/ci-settings.sh",
      "vm-build-images",
      'bash deploy/vm/release.sh "$GITHUB_SHA"',
      "pnpm --filter @udp/deploy e2e:vm",
    ].map((command) => indexOfRun(vm, command));
    expect(order.every((i) => i > -1)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // Đường GHCR chỉ khi token ghi được package; PR từ fork đi đường dự phòng build tại chỗ
    const build = vm.steps[indexOfRun(vm, "vm-build-images")];
    expect(build?.if).toContain("head.repo.full_name == github.repository");
    const release =
      vm.steps[indexOfRun(vm, 'bash deploy/vm/release.sh "$GITHUB_SHA"')];
    expect(release?.run).toContain('"$RUNNER_TEMP/udp-images.json"');
    // Không có tệp digest (fork) thì phát hành không truyền đối số thứ hai — build tại chỗ
    expect(release?.run).toContain('if [ -f "$RUNNER_TEMP/udp-images.json" ]');
    expect(release?.run).toContain("else");
    const e2e = vm.steps[indexOfRun(vm, "pnpm --filter @udp/deploy e2e:vm")];
    expect(e2e?.env?.["UDP_IMAGES_FILE"]).toContain("udp-images.json");
    const diagnose = vm.steps.find((s) =>
      s.run?.includes("diagnose --target vm"),
    );
    expect(diagnose?.if).toBe("failure()");
  });

  it("Deploy chạy sau khi CI XANH cho một lần push lên main, hay chạy tay", () => {
    const run = deploy.on["workflow_run"] as {
      workflows: string[];
      types: string[];
      branches: string[];
    };
    expect(run.workflows).toEqual([workflow.name]);
    expect(run.types).toEqual(["completed"]);
    expect(run.branches).toEqual(["main"]);
    expect(Object.keys(deploy.on)).toContain("workflow_dispatch");
    const vm = deploy.jobs["vm"];
    expect(vm?.if).toContain("workflow_run.conclusion == 'success'");
    expect(vm?.if).toContain("workflow_run.event == 'push'");
    expect(vm?.environment).toBe("vm");
    // Lượt đang chạy có thể đang giữa migrate — không huỷ
    expect(deploy.concurrency?.["cancel-in-progress"]).toBe(false);
  });

  it("phát hành đúng commit CI đã kiểm, chỉ khi còn là đỉnh main; thiếu secret thì bỏ qua", () => {
    const vm = deploy.jobs["vm"];
    expect(vm?.env?.["RELEASE_SHA"]).toContain(
      "github.event.workflow_run.head_sha",
    );
    const checkout = vm?.steps.find((s) =>
      s.uses?.startsWith("actions/checkout"),
    );
    expect(checkout?.with?.["ref"]).toBe("${{ env.RELEASE_SHA }}");
    const ship = vm?.steps.find((s) => s.run?.includes("deploy/vm/ship.sh"));
    expect(ship?.run).toBe('bash deploy/vm/ship.sh "$RELEASE_SHA"');
    expect(ship?.if).toContain("env.UDP_VM_HOST != ''");
    expect(ship?.if).toContain("steps.tip.outputs.stale != 'true'");
  });

  it("build image trên runner, đẩy GHCR, rồi mới gửi mã nguồn kèm tệp digest (vm-azure-real)", () => {
    const vm = deploy.jobs["vm"];
    expect(vm?.permissions).toEqual({
      contents: "read",
      packages: "write",
    });
    const steps = vm?.steps ?? [];
    const at = (needle: string): number =>
      steps.findIndex((s) => s.run?.includes(needle) === true);
    const login = at("docker login ghcr.io");
    const build = at("vm-build-images");
    const ship = at("deploy/vm/ship.sh");
    expect(login).toBeGreaterThan(-1);
    expect(build).toBeGreaterThan(login);
    expect(ship).toBeGreaterThan(build);
    expect(steps[build]?.run).toContain('--release "$RELEASE_SHA"');
    expect(steps[build]?.env?.["UDP_GHCR_OWNER"]).toContain(
      "github.repository_owner",
    );
    expect(steps[ship]?.env?.["UDP_IMAGES_FILE"]).toContain("udp-images.json");
    // Thiếu secret máy ảo thì cả build cũng bỏ qua — fork không đỏ vì thiếu thứ chúng không được có
    expect(steps[build]?.if).toContain("env.UDP_VM_HOST != ''");
  });

  it("không nội suy biểu thức vào lệnh shell, không tắt kiểm host key", () => {
    for (const step of deploy.jobs["vm"]?.steps ?? []) {
      expect(step.run ?? "", step.name).not.toContain("${{");
    }
    expect(deployText).not.toMatch(/StrictHostKeyChecking=(no|accept-new)/);
  });
});

/** [Plan #61 QĐ-13] Kiểm phiên bản công cụ ghim: workflow riêng, theo tuần, chỉ đọc, đỏ khi có việc cần làm */
describe("Toolchain (toolchain:check)", () => {
  const toolchain = parse(
    readFileSync(resolve(root, ".github/workflows/toolchain.yml"), "utf8"),
  ) as Workflow & { permissions?: Record<string, string> };
  const rootPackage = JSON.parse(
    readFileSync(resolve(root, "package.json"), "utf8"),
  ) as { scripts: Record<string, string> };

  it("chạy thứ Hai hằng tuần và chạy tay được; không chạy theo push hay PR", () => {
    expect(toolchain.on).toEqual({
      schedule: [{ cron: "0 2 * * 1" }],
      workflow_dispatch: null,
    });
  });

  it("chỉ đọc mã; gọi đúng lệnh gốc với GITHUB_TOKEN cho API GitHub", () => {
    expect(toolchain.permissions).toEqual({ contents: "read" });
    const check = toolchain.jobs["toolchain-check"];
    const step = check?.steps.find((s) => s.run === "pnpm toolchain:check");
    expect(step).toBeDefined();
    expect((step as Step & { env?: Record<string, string> }).env).toEqual({
      GITHUB_TOKEN: "${{ github.token }}",
    });
    expect(rootPackage.scripts["toolchain:check"]).toBe(
      "tsx packages/config/scripts/toolchain-check.ts",
    );
    expect(
      existsSync(resolve(root, "packages/config/scripts/toolchain-check.ts")),
    ).toBe(true);
  });
});

/**
 * [Plan #62 62b-4] Hai workflow phát hành SDK. AC-3 ("không token dài hạn nào") và AC-4 ("không có đường nào để
 * một lượt chạy tay phát hành thật") là mệnh đề về CẤU TRÚC của hai tệp, nên chúng được kiểm ở đây chứ không giao
 * cho `actionlint`: actionlint kiểm cú pháp và biểu thức, và một bản dựng thử đúng hình dạng "dispatch publish
 * thật" cho nó exit 0.
 *
 * Kiểm trên YAML đã `parse()`, không regex trên văn bản thô — bài học `chartPinsOf` của Plan #61.
 */
describe("Publish SDK (Plan #62)", () => {
  type Full = Workflow & {
    permissions?: Record<string, string>;
    jobs: Record<
      string,
      Job & {
        needs?: string | string[];
        permissions?: Record<string, string>;
      }
    >;
  };
  const read = (file: string): { text: string; parsed: Full } => {
    const text = readFileSync(resolve(root, ".github/workflows", file), "utf8");
    return { text, parsed: parse(text) as Full };
  };
  const publish = read("publish.yml");
  const rehearsal = read("publish-rehearsal.yml");
  const PUBLISHERS = ["npm", "pypi"];

  it("tệp phát hành chỉ chạy theo tag `sdk-v*`, KHÔNG có workflow_dispatch", () => {
    expect(publish.parsed.on).toEqual({ push: { tags: ["sdk-v*"] } });
  });

  it("tệp diễn tập chỉ chạy tay, và KHÔNG job nào của nó có id-token hay environment", () => {
    expect(Object.keys(rehearsal.parsed.on)).toEqual(["workflow_dispatch"]);
    for (const [name, job] of Object.entries(rehearsal.parsed.jobs)) {
      expect(job.permissions?.["id-token"], name).toBeUndefined();
      expect(job.environment, name).toBeUndefined();
    }
  });

  it("cả hai tệp có sàn `contents: read` ở cấp workflow, và MỌI job khai permissions", () => {
    for (const { parsed } of [publish, rehearsal]) {
      expect(parsed.permissions).toEqual({ contents: "read" });
      for (const [name, job] of Object.entries(parsed.jobs)) {
        expect(
          job.permissions,
          `job ${name} phải khai permissions`,
        ).toBeDefined();
      }
    }
  });

  it("đúng HAI job cầm id-token, chúng là npm và pypi, và mỗi cái một environment riêng", () => {
    const withToken = Object.entries(publish.parsed.jobs)
      .filter(([, job]) => job.permissions?.["id-token"] === "write")
      .map(([name]) => name)
      .sort();
    expect(withToken).toEqual(PUBLISHERS);
    const environments = PUBLISHERS.map(
      (name) => publish.parsed.jobs[name]?.environment,
    );
    // Hai environment RỜI NHAU: một environment chung thì một lượt duyệt mở cả hai registry, và hai trusted
    // publisher không thể ràng vào hai ràng buộc khác nhau
    expect(environments).toEqual(["release-npm", "release-pypi"]);
    expect(new Set(environments).size).toBe(2);
  });

  it("pypi chạy SAU npm: phía có nhiều cửa từ chối phía client hơn đi trước", () => {
    const needs = publish.parsed.jobs["pypi"]?.needs;
    expect(Array.isArray(needs) ? needs : [needs]).toContain("npm");
  });

  it("không tệp nào nhắc `secrets.` — đường phát hành không có token dài hạn", () => {
    for (const { parsed } of [publish, rehearsal]) {
      expect(JSON.stringify(parsed)).not.toMatch(/secrets\./);
    }
  });

  it("bước publish npm có --provenance và --access public", () => {
    const step = publish.parsed.jobs["npm"]?.steps.find((s) =>
      s.run?.includes("npm publish"),
    );
    expect(step?.run).toContain("--provenance");
    expect(step?.run).toContain("--access public");
  });

  it("npm được ghim một version tường minh, không `latest`", () => {
    const step = publish.parsed.jobs["npm"]?.steps.find((s) =>
      s.run?.startsWith("npm install -g npm@"),
    );
    // Trusted publishing cần npm ≥ 11.5.1 mà dòng Node 22 chỉ kèm 10.9.x; `@latest` là một tarball không ghim
    // tải vào đúng job đang cầm quyền publish
    expect(step?.run).toMatch(/^npm install -g npm@\d+\.\d+\.\d+\b/);
    expect(step?.run).not.toContain("@latest");
  });

  it("action bên thứ ba trong job cầm id-token ghim SHA 40 ký tự", () => {
    const own = /^(actions|pnpm)\//;
    for (const name of PUBLISHERS) {
      for (const step of publish.parsed.jobs[name]?.steps ?? []) {
        const uses = step.uses;
        if (uses === undefined || own.test(uses)) continue;
        expect(uses, `${name}: ${uses}`).toMatch(/@[0-9a-f]{40}$/);
      }
    }
  });

  it("bước phát hành PyPI khai attestations và skip-existing tường minh", () => {
    const step = publish.parsed.jobs["pypi"]?.steps.find((s) =>
      s.uses?.startsWith("pypa/gh-action-pypi-publish@"),
    );
    expect(step?.with).toMatchObject({
      attestations: true,
      "skip-existing": true,
    });
  });

  /**
   * [Plan #62 62d] `publish.yml` không được chép cứng tên TRONG KHO. Chắn idempotent `npm view` dùng tên sai thì
   * **luôn 404** ⇒ chắn vô tác dụng ⇒ lượt chạy lại cùng một tag nhận EPUBLISHCONFLICT và job Đỏ — sau khi chốt
   * duyệt tay đã tiêu. Tên phải đến từ `publishConfig.name`, một nguồn sự thật.
   */
  it("[Plan #62] bước phát hành npm không chép cứng tên trong kho", () => {
    const scope = ["@udp", ""].join("/");
    for (const step of publish.parsed.jobs["npm"]?.steps ?? []) {
      expect(step.run ?? "", step.name ?? step.uses ?? "").not.toContain(scope);
    }
    const guard = publish.parsed.jobs["npm"]?.steps.find((s) =>
      s.run?.includes("npm view"),
    );
    expect(guard?.run).toContain("publishConfig.name");
  });

  it("cổng chạy script version dùng chung, và script đó tồn tại", () => {
    const gate = publish.parsed.jobs["gate"];
    expect(
      gate?.steps.some(
        (s) => s.run?.includes("scripts/sdk-version.ts") === true,
      ),
    ).toBe(true);
    expect(
      existsSync(resolve(root, "packages/design-lint/scripts/sdk-version.ts")),
    ).toBe(true);
    // Cổng KHÔNG chạy lại bộ test của hai gói (chúng cần database và ô chéo ngôn ngữ bỏ qua im lặng) — nó khẳng
    // định `ci.yml` đã xanh trên đúng commit được tag
    expect(
      gate?.steps.some((s) => s.run?.includes("gh run list") === true),
    ).toBe(true);
  });

  it("measure: chỉ chạy tay, trên database scratch cùng cơ chế job test; kết quả đo thành artifact từ raw/", () => {
    const measure = job("measure");
    expect(measure.if).toContain("workflow_dispatch");
    expect(measure.if).not.toMatch(/push|pull_request|schedule/);
    expect(measure.concurrency?.group).toBe("udp-ci-scratch-database");
    expect(measure.concurrency?.["cancel-in-progress"]).toBe(false);
    const order = [
      "pnpm db:generate",
      "pnpm --filter @udp/db scratch-measure",
      "pnpm --filter @udp/db scratch-measure --segment",
      "pnpm --filter @udp/db scratch-measure --e3",
      "pnpm --filter @udp/db scratch-measure --segment-cap",
      "pnpm --filter @udp/db scratch-measure --e6",
    ].map((command) => indexOfRun(measure, command));
    expect(order.every((i) => i > -1)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // Đo lại hẹp sau sửa route stale: input chạy tay bật `--stale-only`,
    // mặc định tắt nên dispatch thường vẫn đo đủ ba phép.
    const dispatch = (
      workflow.on as {
        workflow_dispatch?: {
          inputs?: Record<string, { default?: unknown }>;
        };
      }
    ).workflow_dispatch;
    expect(dispatch?.inputs?.["measure_stale_only"]?.default).toBe(false);
    // Tách lượt đo theo phép đo: segment-only/E3-only bỏ qua bộ ba Phase 1
    // (run 46874274143 đã có raw bộ ba success; đo lại chỉ tốn thời gian).
    // Ba input loại trừ lẫn nhau, mặc định tắt hết nên dispatch thường đo đủ.
    expect(dispatch?.inputs?.["measure_segment_only"]?.default).toBe(false);
    expect(dispatch?.inputs?.["measure_e3_only"]?.default).toBe(false);
    expect(dispatch?.inputs?.["measure_segment_cap_only"]?.default).toBe(false);
    // [E6] Một tay đo mỗi lượt dispatch; smoke mặc định tắt để dispatch
    // verdict không bị rút thành một lần thử.
    expect(dispatch?.inputs?.["measure_e6_only"]?.default).toBe(false);
    expect(dispatch?.inputs?.["e6_arm"]?.default).toBe("2");
    expect(dispatch?.inputs?.["e6_smoke"]?.default).toBe(false);
    const measureStep = measure.steps.find((s) =>
      s.run?.includes("scratch-measure"),
    );
    expect(measureStep?.run).toContain(
      "inputs.measure_stale_only && '--stale-only'",
    );
    expect(measureStep?.if).toContain("!inputs.measure_segment_only");
    expect(measureStep?.if).toContain("!inputs.measure_e3_only");
    expect(measureStep?.if).toContain("!inputs.measure_e6_only");
    expect(measureStep?.if).toContain("!inputs.measure_segment_cap_only");
    // [E4-segment] Bước segment đứng SAU bộ ba Phase 1, trần riêng 210 phút
    // trong trần job 390 (90 + 210 + 30 E3 + 15 segment-cap + dựng/tháo
    // database); lượt stale-only bỏ qua nó. Trần 210 theo số thật run
    // 46874274143: 34/36 ô trong 150 phút, tổng cần ≈165 phút trên runner.
    const segment = measure.steps.find((s) =>
      s.run?.includes("scratch-measure --segment"),
    );
    expect(segment?.["timeout-minutes"]).toBe(210);
    expect(segment?.if).toContain("!inputs.measure_stale_only");
    expect(segment?.if).toContain("!inputs.measure_e3_only");
    expect(segment?.if).toContain("!inputs.measure_e6_only");
    expect(segment?.if).toContain("!inputs.measure_segment_cap_only");
    // [E3] Bước E3 đứng sau segment, trần riêng 30 phút: hai nhánh stats
    // phải cùng một phiên nên chúng nằm trong một bước duy nhất này.
    const e3 = measure.steps.find((s) =>
      s.run?.includes("scratch-measure --e3"),
    );
    expect(e3?.["timeout-minutes"]).toBe(30);
    expect(e3?.if).toContain("!inputs.measure_stale_only");
    expect(e3?.if).toContain("!inputs.measure_segment_only");
    expect(e3?.if).toContain("!inputs.measure_e6_only");
    expect(e3?.if).toContain("!inputs.measure_segment_cap_only");
    // [segment-cap-perf] Bước đo đường ghi segment ở trần đứng sau E3, trần
    // riêng 15 phút (hai lượt độc lập ≈ 6–8 phút dự kiến trên runner); các
    // lượt tách khác bỏ qua nó.
    const segmentCap = measure.steps.find((s) =>
      s.run?.includes("scratch-measure --segment-cap"),
    );
    expect(segmentCap?.["timeout-minutes"]).toBe(15);
    expect(segmentCap?.if).toContain("!inputs.measure_stale_only");
    expect(segmentCap?.if).toContain("!inputs.measure_segment_only");
    expect(segmentCap?.if).toContain("!inputs.measure_e3_only");
    expect(segmentCap?.if).toContain("!inputs.measure_e6_only");
    // [E6] Bước E6 đứng sau segment-cap, trần riêng 210 phút (20 lần hợp lệ
    // × ~7,5 phút + dựng hạ tầng); chỉ chạy ở lượt E6-only và loại trừ các
    // lượt tách kia.
    const e6 = measure.steps.find((s) =>
      s.run?.includes("scratch-measure --e6"),
    );
    expect(e6?.["timeout-minutes"]).toBe(210);
    expect(e6?.run).toContain("--arm=${{ inputs.e6_arm }}");
    expect(e6?.run).toContain("inputs.e6_smoke && '--smoke'");
    expect(e6?.if).toContain("inputs.measure_e6_only");
    expect(e6?.if).toContain("!inputs.measure_stale_only");
    expect(e6?.if).toContain("!inputs.measure_segment_only");
    expect(e6?.if).toContain("!inputs.measure_e3_only");
    expect(e6?.if).toContain("!inputs.measure_segment_cap_only");
    expect(e6?.if).toContain("!inputs.measure_e5_only");
    // [E5] Bước E5 đứng sau E6, trần riêng 210 phút (10 lần hợp lệ × ~8
    // phút + dựng hạ tầng + lần bị loại dự phòng); chỉ chạy ở lượt E5-only
    // và loại trừ các lượt tách kia. Smoke mặc định tắt như E6.
    expect(dispatch?.inputs?.["measure_e5_only"]?.default).toBe(false);
    expect(dispatch?.inputs?.["e5_cell"]?.default).toBe("5xx");
    expect(dispatch?.inputs?.["e5_smoke"]?.default).toBe(false);
    const e5 = measure.steps.find((s) =>
      s.run?.includes("scratch-measure --e5"),
    );
    expect(e5?.["timeout-minutes"]).toBe(210);
    expect(e5?.run).toContain("--cell=${{ inputs.e5_cell }}");
    expect(e5?.run).toContain("inputs.e5_smoke && '--smoke'");
    expect(e5?.if).toContain("inputs.measure_e5_only");
    expect(e5?.if).toContain("!inputs.measure_stale_only");
    expect(e5?.if).toContain("!inputs.measure_segment_only");
    expect(e5?.if).toContain("!inputs.measure_e3_only");
    expect(e5?.if).toContain("!inputs.measure_segment_cap_only");
    expect(e5?.if).toContain("!inputs.measure_e6_only");
    expect(measureStep?.if).toContain("!inputs.measure_e5_only");
    expect(segment?.if).toContain("!inputs.measure_e5_only");
    expect(e3?.if).toContain("!inputs.measure_e5_only");
    expect(segmentCap?.if).toContain("!inputs.measure_e5_only");
    // [E5/E6] preregistrationCommit đọc từ git log: clone đủ lịch sử thì
    // commit ghi vào raw là commit thật chạm file đăng ký, ổn định qua các
    // lượt dispatch bốn ô E5.
    const measureCheckout = measure.steps.find((s) =>
      s.uses?.startsWith("actions/checkout"),
    );
    expect(measureCheckout?.with?.["fetch-depth"]).toBe(0);
    expect(measure["timeout-minutes"]).toBe(390);
    const upload = measure.steps.find((s) =>
      s.uses?.startsWith("actions/upload-artifact"),
    );
    expect(upload?.if).toBe("always()");
    expect(String(upload?.with?.["path"])).toContain(
      "docs/measurements/raw/E4-*.json",
    );
    expect(String(upload?.with?.["path"])).toContain(
      "docs/measurements/raw/E4-segment-*.json",
    );
    expect(String(upload?.with?.["path"])).toContain(
      "docs/measurements/raw/E3-*.json",
    );
    expect(String(upload?.with?.["path"])).toContain(
      "docs/measurements/raw/E6-*.json",
    );
    expect(String(upload?.with?.["path"])).toContain(
      "docs/measurements/raw/E5-*.json",
    );
    expect(String(upload?.with?.["path"])).toContain(
      "docs/measurements/raw/stale-perf-*.json",
    );
    expect(String(upload?.with?.["path"])).toContain(
      "docs/measurements/raw/segment-cap-perf-*.json",
    );
    expect(upload?.with?.["retention-days"]).toBe(30);
    const drop = measure.steps.find((s) =>
      s.run?.includes("@udp/db scratch-drop"),
    );
    expect(drop?.if).toContain("always()");
    // Lượt tách segment-only/E3-only skip bước bộ ba nhưng vẫn dựng database
    // scratch — lưới dọn phải nhìn cả ba bước đo, không chỉ bước bộ ba.
    expect(drop?.if).toContain("steps.measure-segment.outcome");
    expect(drop?.if).toContain("steps.measure-e3.outcome");
    expect(drop?.if).toContain("steps.measure-segment-cap.outcome");
    expect(drop?.if).toContain("steps.measure-e6.outcome");
    expect(drop?.if).toContain("steps.measure-e5.outcome");
    // Không secret nào khác ngoài 7 chuỗi của job test
    expect(JSON.stringify(measure.env)).toMatch(/secrets\.DATABASE_URL_DIRECT/);
  });

  it("measure-e14: job riêng không database, ma trận ô song song, chỉ chạy tay", () => {
    const e14 = job("measure-e14");
    expect(e14.if).toContain("workflow_dispatch");
    expect(e14.if).toContain("inputs.measure_e14_only");
    expect(e14.if).not.toMatch(/push|pull_request|schedule/);
    // Không vào nhóm scratch: 10 ô chạy song song thật, mỗi ô Prometheus riêng
    expect(e14.concurrency).toBeUndefined();
    expect(e14["timeout-minutes"]).toBe(120);
    const dispatch = (
      workflow.on as {
        workflow_dispatch?: {
          inputs?: Record<string, { default?: unknown }>;
        };
      }
    ).workflow_dispatch;
    expect(dispatch?.inputs?.["measure_e14_only"]?.default).toBe(false);
    // Mặc định đúng một ô smoke; lượt đủ 10 ô truyền ma trận đầy đủ
    expect(dispatch?.inputs?.["e14_matrix"]?.default).toBe('[{"t":3,"v":2}]');
    const step = e14.steps.find((s) => s.run?.includes("e14-prom"));
    expect(step?.["timeout-minutes"]).toBe(100);
    expect(step?.run).toContain("--t=${{ matrix.cell.t }}");
    expect(step?.run).toContain("--v=${{ matrix.cell.v }}");
    expect(step?.run).toContain("--minutes=60");
    const upload = e14.steps.find((s) =>
      s.uses?.startsWith("actions/upload-artifact"),
    );
    expect(upload?.if).toBe("always()");
    expect(String(upload?.with?.["path"])).toContain(
      "docs/measurements/raw/E14-prom-*.json",
    );
    // Lượt E14-only không dựng database scratch ở job measure
    expect(job("measure").if).toContain("!inputs.measure_e14_only");
  });
});

/**
 * [Plan #63] Những điều lượt CI đầu tiên trên GitHub (run 37154337078, PR #1) cho thấy là chưa được canh.
 */
describe("Lượt CI đầu tiên (Plan #63)", () => {
  /** Hai job diễn tập ĐÚNG pipeline mà UDP sinh cho khách, nên chạy đúng nhãn runner của pipeline đó */
  const REHEARSALS = ["build-smoke", "signing-e2e"];
  const files = readdirSync(resolve(root, ".github/workflows")).filter((f) =>
    f.endsWith(".yml"),
  );

  it("job test: clone đủ lịch sử, và trần của bước test:scratch đủ cho cả bộ test", () => {
    const test = job("test");
    const checkout = test.steps.find((s) =>
      s.uses?.startsWith("actions/checkout"),
    );
    // Cổng thứ tự của adapter-core và I35 đọc lịch sử git — clone nông làm một cái đỏ sai, một cái xanh giả
    expect(checkout?.with?.["fetch-depth"]).toBe(0);
    const suite = test.steps.find((s) => s.run === "pnpm test:scratch");
    // ~64 phút đo/ước ở chú thích của chính bước đó; 40 phút cũ cắt bộ test giữa core-backend
    expect(suite?.["timeout-minutes"]).toBeGreaterThanOrEqual(90);
  });

  it("mọi job của mọi workflow khai nhãn runner; job của UDP ghim, hai job diễn tập theo nhãn của pipeline khách", () => {
    expect(files.length).toBeGreaterThanOrEqual(5);
    const floating: string[] = [];
    for (const file of files) {
      const wf = parse(
        readFileSync(resolve(root, ".github/workflows", file), "utf8"),
      ) as Workflow;
      for (const [name, j] of Object.entries(wf.jobs)) {
        const label = j["runs-on"];
        expect(label, `${file}/${name}`).toBeDefined();
        if (file === "ci.yml" && REHEARSALS.includes(name)) {
          expect(label, `${file}/${name}`).toBe(GITHUB_ACTIONS_RUNNER);
        } else if (label?.endsWith("-latest") === true) {
          floating.push(`${file}/${name}: ${label}`);
        }
      }
    }
    expect(floating).toEqual([]);
  });

  it("lượt của main (push, đêm) không bị huỷ — chỉ lượt PR bị lượt mới hơn thay", () => {
    expect(workflow.concurrency?.group).toContain("github.event_name");
    expect(workflow.concurrency?.["cancel-in-progress"]).toBe(
      "${{ github.event_name == 'pull_request' }}",
    );
  });

  it("kind dựng cụm bằng script kind-up — `up` là bí danh của pnpm update", () => {
    const rootPackage = JSON.parse(
      readFileSync(resolve(root, "package.json"), "utf8"),
    ) as { scripts: Record<string, string> };
    const deployPackage = JSON.parse(
      readFileSync(resolve(root, "deploy/package.json"), "utf8"),
    ) as { scripts: Record<string, string> };
    expect(rootPackage.scripts["deploy:up"]).toBe(
      "pnpm --filter @udp/deploy kind-up",
    );
    expect(deployPackage.scripts["kind-up"]).toBe("tsx src/up.ts");
    expect(indexOfRun(job("kind"), "pnpm deploy:up")).toBeGreaterThan(-1);
  });
});
