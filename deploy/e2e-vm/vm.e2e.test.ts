import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { flaggerGatePath } from "@udp/http/flagger-gate";
import { beforeAll, describe, expect, it } from "vitest";
import { NAMESPACE } from "../src/cluster.js";
import { expectInternalIdentityEnforced } from "../e2e/internal-identity-probe.js";
import {
  expectInternalPortsOnlyForCallers,
  expectPostgresOnlyForClients,
} from "../e2e/netpol-probe.js";
import { imagePullRef, OIDC_PATH, parseImageDigests } from "../src/vm.js";
import {
  api,
  call,
  eventually,
  kube,
  kubeAsync,
  login,
  newUser,
  openStream,
  register,
  startSink,
  vmTarget,
  type Session,
  type Target,
  type User,
} from "./support.js";

/**
 * **E2E của máy ảo** (Plan #52 QĐ-11) — trên máy diễn tập mà job `vm` của CI dựng bằng CHÍNH `bootstrap.sh` và
 * `release.sh`:
 *
 *   pnpm --filter @udp/deploy e2e:vm
 *
 * Mỗi kiểm tra là một điều mà chỉ một máy công khai thật mới lộ: Traefik + cert-manager phục vụ đúng host, cookie
 * `Secure` và CSRF qua HAI lớp proxy, bảng route theo tiền tố tới đúng service, đường nội bộ không ra ngoài, SSE
 * sống qua Traefik lâu hơn mọi hạn chờ mặc định, bản sao lưu khôi phục được. KHÔNG chạy trên máy thật
 * (`vmTarget` từ chối): nó đăng ký người dùng và khôi phục database.
 */

const here = dirname(fileURLToPath(import.meta.url));
const DEPLOY = resolve(here, "..");

let target: Target;
let owner: User;
let session: Session;

beforeAll(async () => {
  target = await vmTarget();
  owner = newUser("owner");
  session = await register(target, owner);
}, 240_000);

const isJson = (contentType: string | undefined): boolean =>
  contentType?.includes("application/json") === true ||
  contentType?.includes("application/problem+json") === true;

describe("đường vào công khai", () => {
  it("HTTP chuyển hướng VĨNH VIỄN sang HTTPS cùng host và cùng đường", async () => {
    const reply = await call(target, "GET", "/app/projects", {
      scheme: "http",
    });
    expect([301, 308]).toContain(reply.status);
    expect(reply.headers.location).toBe(`${target.origin}/app/projects`);
  });

  it("chứng chỉ do cert-manager cấp cho ĐÚNG host — kiểm tên như trình duyệt", async () => {
    const reply = await call(target, "GET", "/");
    expect(reply.peerAltNames).toContain(`DNS:${target.host}`);
  });

  it("Portal phục vụ SPA ở gốc và ở một đường sâu", async () => {
    for (const path of ["/", "/app/projects"]) {
      const reply = await call(target, "GET", path);
      expect(reply.status, path).toBe(200);
      expect(reply.headers["content-type"], path).toContain("text/html");
      expect(reply.body, path).toContain('id="root"');
    }
  });
});

describe("Portal + Service 1 qua HTTPS", () => {
  it("đăng ký rồi đăng nhập qua /api: cookie Secure, CSRF đi qua Traefik và nginx", async () => {
    for (const cookie of session.setCookies) {
      expect(cookie, cookie.split("=")[0]).toMatch(/;\s*Secure/i);
    }
    expect((await login(target, owner)).status).toBe(200);
    const projects = await api<{ projects: unknown[] }>(
      target,
      session,
      "GET",
      "/projects",
    );
    expect(projects.status).toBe(200);
    expect(Array.isArray(projects.body.projects)).toBe(true);
  });
});

describe("route theo tiền tố (QĐ-5)", () => {
  it("/sdk và /ofrep tới Service 2 — thiếu khoá là 401 JSON, không phải trang SPA", async () => {
    const sdk = await call(target, "GET", "/sdk/config");
    expect(sdk.status).toBe(401);
    expect(isJson(sdk.headers["content-type"])).toBe(true);
    const ofrep = await call(target, "POST", "/ofrep/v1/evaluate/flags/x", {
      body: JSON.stringify({ context: { targetingKey: "u" } }),
    });
    expect(ofrep.status).toBe(401);
    expect(isJson(ofrep.headers["content-type"])).toBe(true);
  });

  it("/oidc: discovery của issuer công khai và JWKS có khoá — cloud của khách đọc đúng hai đường này", async () => {
    const discovery = await call(
      target,
      "GET",
      `${OIDC_PATH}/.well-known/openid-configuration`,
    );
    expect(discovery.status).toBe(200);
    const doc = JSON.parse(discovery.body) as {
      issuer: string;
      jwks_uri: string;
    };
    expect(doc.issuer).toBe(`${target.origin}${OIDC_PATH}`);
    expect(doc.jwks_uri.startsWith(target.origin)).toBe(true);
    const jwks = await call(target, "GET", new URL(doc.jwks_uri).pathname);
    expect(jwks.status).toBe(200);
    expect(
      (JSON.parse(jwks.body) as { keys: unknown[] }).keys.length,
    ).toBeGreaterThan(0);
  });

  it("/webhooks/flagger tới Service 3 — session lạ, không token: bị từ chối bằng JSON", async () => {
    const reply = await call(
      target,
      "POST",
      flaggerGatePath("00000000-0000-4000-8000-000000000000", "rollback"),
      { body: JSON.stringify({ metadata: {} }) },
    );
    expect([401, 404]).toContain(reply.status);
    expect(isJson(reply.headers["content-type"])).toBe(true);
  });

  it("đường nội bộ, số đo và probe KHÔNG tới service nào — chỉ nhận trang SPA", async () => {
    for (const path of ["/internal/flags", "/metrics", "/healthz", "/readyz"]) {
      const reply = await call(target, "GET", path);
      expect(reply.headers["content-type"], path).toContain("text/html");
      expect(reply.body, path).not.toContain("# HELP");
    }
  });
});

describe("SSE qua Traefik", () => {
  it("stream của một khoá SDK thật sống quá 60 giây và nhận nhịp tim", async () => {
    const created = await api<{
      project: { id: string };
      environments: { id: string }[];
    }>(target, session, "POST", "/projects", {
      name: `e2e-vm-${String(Date.now())}`,
      creationMode: "CREATE_NEW",
      languageRuntime: "node",
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const env = created.body.environments[0];
    if (env === undefined) throw new Error("project mới không có environment");
    const key = await api<{ secretKey: string }>(
      target,
      session,
      "POST",
      `/projects/${created.body.project.id}/environments/${env.id}/keys`,
      { keyType: "SERVER", label: "e2e-vm" },
    );
    expect(key.status, JSON.stringify(key.body)).toBe(201);

    const stream = openStream(target, key.body.secretKey);
    try {
      expect(await stream.status).toBe(200);
      await eventually(
        () => (stream.events.length > 0 ? true : undefined),
        15_000,
        "event snapshot đầu tiên",
        200,
      );
      const before = stream.chunks();
      // Hạn chờ mặc định hay gặp của proxy là 60 giây; nhịp tim của Service 2 là 20 giây
      await new Promise((r) => setTimeout(r, 75_000));
      expect(stream.ended()).toBe(false);
      expect(stream.chunks()).toBeGreaterThan(before);
    } finally {
      stream.close();
    }
  }, 120_000);
});

describe("nguồn image của bản phát hành (sổ nợ vm-azure-real)", () => {
  it("có tệp digest thì pod chạy ĐÚNG digest GHCR đó; không có thì đúng tag build tại chỗ — không xanh giả", () => {
    const imagesFile = process.env["UDP_IMAGES_FILE"];
    const deployments = [
      "core-backend",
      "flag-service",
      "pd-controller",
      "portal",
    ];
    const specImage = (name: string): string =>
      kube.ask([
        "get",
        "deployment",
        name,
        "-n",
        NAMESPACE,
        "-o",
        "jsonpath={.spec.template.spec.containers[0].image}",
      ]) ?? "";
    const runningImageId = (name: string): string =>
      kube.ask([
        "get",
        "pods",
        "-n",
        NAMESPACE,
        "-l",
        `app.kubernetes.io/name=${name}`,
        "-o",
        "jsonpath={.items[0].status.containerStatuses[0].imageID}",
      ]) ?? "";
    if (
      imagesFile !== undefined &&
      imagesFile !== "" &&
      existsSync(imagesFile)
    ) {
      const digests = parseImageDigests(
        readFileSync(imagesFile, "utf8"),
        process.env["GITHUB_SHA"] ?? "",
      );
      for (const name of deployments) {
        const pinned = digests.get(`udp/${name}`);
        if (pinned === undefined) {
          throw new Error(`tệp digest thiếu udp/${name}`);
        }
        expect(specImage(name), name).toBe(imagePullRef(pinned));
        // imageID của CRI mang digest thật của image đang chạy — khớp digest là bằng chứng kéo GHCR,
        // không phải fallback lặng lẽ
        expect(runningImageId(name), name).toContain(pinned.digest);
      }
      return;
    }
    // Đường dự phòng (PR từ fork): image build tại chỗ với tag của commit
    for (const name of deployments) {
      expect(specImage(name), name).toMatch(
        new RegExp(`^udp/${name}:[0-9a-f]{12}$`),
      );
    }
  });
});

describe("Bảng điều khiển nền tảng (Plan #53 QĐ-6)", () => {
  it("máy có đủ tín hiệu qua RBAC chỉ-đọc: node (metrics-server của k3s), PVC PostgreSQL, CronJob sao lưu, chứng chỉ", async () => {
    // Nâng chủ project lên PLATFORM_ADMIN bằng owner của database qua socket trong pod (email do chính test sinh)
    kube.run([
      "exec",
      "-n",
      NAMESPACE,
      "postgres-0",
      "--",
      "psql",
      "--username=udp",
      "--dbname=udp",
      "--set=ON_ERROR_STOP=1",
      "--command",
      `UPDATE users SET platform_role = 'PLATFORM_ADMIN' WHERE email = '${owner.email}'`,
    ]);
    const platform = await eventually(
      async () => {
        const res = await api<{
          platform: {
            release: string | null;
            node: { state: string };
            postgresVolume: { state: string; capacityBytes?: number };
            backup: { state: string; schedule?: string };
            certificate: { state: string; name?: string; ready?: boolean };
          };
        }>(target, session, "GET", "/admin/platform");
        // metrics-server của k3s cần một chu kỳ scrape sau khi máy lên mới có số đo node
        return res.status === 200 && res.body.platform.node.state === "ok"
          ? res.body.platform
          : undefined;
      },
      180_000,
      "số đo node từ metrics-server",
    );
    expect(platform.release).toMatch(/^[0-9a-f]{12}$/);
    expect(platform.postgresVolume).toMatchObject({
      state: "ok",
      capacityBytes: 20 * 1024 ** 3,
    });
    expect(platform.backup).toMatchObject({
      state: "ok",
      schedule: "30 19 * * *",
    });
    expect(platform.certificate).toMatchObject({
      state: "ok",
      name: "udp-tls",
      ready: true,
    });
  }, 240_000);
});

describe("cổng nội bộ của Service 1 và Service 2 (Plan #66)", () => {
  it("k3s cưỡng chế: Service 3 tới cổng nội bộ, nhãn lạ và namespace khác thì không; cổng công khai không phục vụ /internal", async () => {
    await expectInternalPortsOnlyForCallers(kube, NAMESPACE);
  }, 900_000);
});

describe("danh tính bên gọi /internal (Plan #67)", () => {
  it("k3s: TokenReview và policy udp-internal-identity - đủ ba lớp thì qua; thiếu token, sai audience, mạo nhãn, quyền trong namespace thì không", async () => {
    await expectInternalIdentityEnforced(kube, NAMESPACE);
  }, 900_000);
});

describe("NetworkPolicy của PostgreSQL (Plan #65)", () => {
  it("k3s cưỡng chế: client của UDP nối được 5432, nhãn lạ và namespace khác thì không", async () => {
    await expectPostgresOnlyForClients(kube, NAMESPACE);
  }, 900_000);
});

/** Mã của proxy trước service (nginx của Portal, Traefik) khi phía sau chưa nhận kết nối */
const PROXY_NOT_READY = new Set([502, 503, 504]);

describe("sao lưu → khôi phục (QĐ-7)", () => {
  it("CronJob đẩy bản dump ra ngoài máy ở cả hai dạng đích; khôi phục đưa database về đúng lúc sao lưu", async () => {
    const sink = await startSink(target.settings.UDP_BACKUP_UPLOAD_URL);
    const dir = mkdtempSync(join(tmpdir(), "udp-restore-"));
    // [Plan #64 64f] Chờ BẤT ĐỒNG BỘ: bồn nhận sống trong chính tiến trình này. `kube.run` (spawnSync)
    // đứng yên event loop suốt `wait`, bồn không đọc được upload, job không bao giờ xong - lượt CI
    // `39024324636` đỏ đúng như thế, curl thoát 56 khi bồn đóng.
    const runBackupJob = async (label: string): Promise<void> => {
      const job = `udp-backup-e2e-${label}-${String(Date.now())}`;
      await kubeAsync.run([
        "create",
        "job",
        job,
        "--from=cronjob/udp-backup",
        "-n",
        NAMESPACE,
      ]);
      try {
        await kubeAsync.run([
          "wait",
          "--for=condition=complete",
          `job/${job}`,
          "-n",
          NAMESPACE,
          "--timeout=300s",
        ]);
      } catch (err) {
        // `wait --for=condition=complete` không thoát sớm khi job Failed và chỉ nói "timed out":
        // in log của mọi container để lượt đỏ tự nói lý do.
        console.error(
          // Theo nhãn chứ không `job/<tên>`: cách đó chỉ đọc MỘT pod và hỏng khi container chính chưa chạy
          // (init lỗi) - lượt 39510991936 chỉ in được "(không đọc được log của job)".
          kube.ask([
            "logs",
            "-l",
            `job-name=${job}`,
            "-n",
            NAMESPACE,
            "--all-containers",
            "--prefix",
            "--tail=50",
          ]) ?? "(không đọc được log của job)",
        );
        throw err;
      }
    };
    try {
      // Dạng prefix (cấu hình diễn tập): tên bản sao lưu nối vào sau URL, không header của Azure
      await runBackupJob("prefix");
      const [[name, first] = ["", { body: Buffer.alloc(0), headers: {} }]] = [
        ...sink.received,
      ];
      expect(name).toMatch(/^\/udp-[A-Z][a-z]{2}\.dump$/);
      expect(first.headers["x-ms-blob-type"]).toBeUndefined();
      const dump = first.body;
      // Chữ ký của định dạng custom của pg_dump
      expect(dump.subarray(0, 5).toString("latin1")).toBe("PGDMP");

      // Người dùng đăng ký SAU bản sao lưu phải biến mất sau khi khôi phục
      const later = newUser("after-backup");
      await register(target, later);
      expect((await login(target, later)).status).toBe(200);

      const file = join(dir, "udp.dump");
      writeFileSync(file, dump);
      const restore = spawnSync(
        "pnpm",
        ["exec", "tsx", "src/vm-restore.ts", file],
        {
          cwd: DEPLOY,
          stdio: "inherit",
        },
      );
      expect(restore.status).toBe(0);

      // `rollout status` báo xong khi pod Ready, nhưng endpoint của Service còn một nhịp nữa mới tới kube-proxy:
      // trong khoảng đó nginx của Portal (proxy `/api/`) gặp connection refused và trả 502 (lượt CI
      // `39495017234`: đăng nhập 50 ms sau rollout). Chỉ chờ qua mã của TẦNG PROXY - mọi mã khác là câu trả lời
      // thật của UDP và được khẳng định ngay.
      const afterRestore = (user: Parameters<typeof login>[1]) =>
        eventually(
          async () => {
            const reply = await login(target, user);
            return PROXY_NOT_READY.has(reply.status) ? undefined : reply;
          },
          60_000,
          "đăng nhập qua Traefik sau khôi phục",
          1_000,
        );
      expect((await afterRestore(owner)).status).toBe(200);
      expect((await afterRestore(later)).status).toBe(401);

      // Dạng azure-sas (máy Azure thật): tên blob chèn trước query SAS và PUT mang header BlockBlob —
      // bồn nhận đóng vai Azure Blob ở đúng hai điểm đó. Secret vá thẳng (bỏ qua schema vm.env vốn đòi
      // https + sig thật); job mới đọc secret mới lúc pod khởi động.
      const sinkUrl = new URL(target.settings.UDP_BACKUP_UPLOAD_URL);
      const azureUrl = `http://${sinkUrl.host}/udp-backup?sv=2024-11-04&sp=cw&sig=ci-fake-sas`;
      await kubeAsync.run([
        "patch",
        "secret",
        "udp-backup",
        "-n",
        NAMESPACE,
        "--type",
        "merge",
        "-p",
        JSON.stringify({
          stringData: {
            UDP_BACKUP_KIND: "azure-sas",
            UDP_BACKUP_UPLOAD_URL: azureUrl,
          },
        }),
      ]);
      await runBackupJob("azure");
      const azure = [...sink.received].find(([key]) =>
        key.startsWith("/udp-backup/"),
      );
      if (azure === undefined) {
        throw new Error("bồn nhận phải thấy PUT dạng azure-sas");
      }
      const [azurePath, azureUpload] = azure;
      expect(azurePath).toMatch(
        /^\/udp-backup\/udp-[A-Z][a-z]{2}\.dump\?sv=2024-11-04&sp=cw&sig=ci-fake-sas$/,
      );
      expect(azureUpload.headers["x-ms-blob-type"]).toBe("BlockBlob");
      expect(azureUpload.body.subarray(0, 5).toString("latin1")).toBe("PGDMP");
    } finally {
      rmSync(dir, { recursive: true, force: true });
      await sink.close();
    }
  }, 600_000);
});
