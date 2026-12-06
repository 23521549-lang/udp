import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { envSchema } from "@udp/config/env-schema";
import { flaggerGatePath } from "@udp/http/flagger-gate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  generateSecrets,
  ghcrRepository,
  imageRefWithTag,
  NAMESPACE,
  SECRET_NAME,
} from "../src/cluster.js";
import {
  BACKUP_SECRET,
  backupSecretValues,
  backupUploadTarget,
  generateVmSecrets,
  HTTP_REDIRECT_INGRESS,
  imagePullRef,
  imageSource,
  issuerName,
  OIDC_PATH,
  parseImageDigests,
  parseVmSettings,
  PLACEHOLDER_HOST,
  PUBLIC_ROUTES,
  publicOrigin,
  recoveryMismatches,
  releaseKustomization,
  releaseTag,
  TLS_SECRET,
  VM_IMAGES,
  type ImageDigest,
  type VmSettings,
} from "../src/vm.js";
import {
  allContainersOf,
  byKind,
  effectiveEnv,
  named,
  podWorkloads,
  POD_KINDS,
  render,
  templateOf,
  workloads,
  type Resource,
} from "./kustomize.js";

/**
 * Plan #52 AC-1, AC-2 — bản phát hành của máy ảo dựng bằng `kubectl kustomize` THẬT từ overlay `vm` và
 * `releaseKustomization`, rồi kiểm những điều mà chỉ một máy công khai chạy lỗi mới lộ ra: cấu hình mà service từ
 * chối, một đường nội bộ ra Internet, giá trị giữ chỗ còn sót, chứng chỉ cho sai host, bản sao lưu không có quyền.
 * Cụm thật dựng ở job `vm` của CI.
 */

const here = dirname(fileURLToPath(import.meta.url));
const K8S = resolve(here, "../k8s");
const SHA = "0123456789abcdef0123456789abcdef01234567";
const SETTINGS_TEXT = [
  "UDP_PUBLIC_HOST=udp-demo.duckdns.org",
  "ACME_EMAIL=ops@example.com",
  "UDP_BACKUP_UPLOAD_URL=https://objectstorage.ap-singapore-1.oraclecloud.com/p/tok/n/ns/b/udp-backup/o/",
].join("\n");
const settings = parseVmSettings(SETTINGS_TEXT);

/** Digest giả nhưng đúng dạng, sinh từ tên image — bản phát hành chính kéo GHCR theo digest (vm-azure-real) */
const fakeDigest = (name: string): string =>
  `sha256:${createHash("sha256").update(name).digest("hex")}`;
const DIGESTS: ImageDigest[] = VM_IMAGES.map((image) => ({
  name: image.name,
  repository: ghcrRepository(image, "23521549-lang"),
  digest: fakeDigest(image.name),
}));
const DIGESTS_TEXT = JSON.stringify({ sha: SHA, images: DIGESTS });

const tempDirs: string[] = [];
afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

const posix = (path: string): string => path.replaceAll("\\", "/");

function renderRelease(
  s: VmSettings,
  // `null` = đường dự phòng build tại chỗ (tag của commit); mặc định là đường chính kéo GHCR theo digest
  imageDigests: ReadonlyMap<string, ImageDigest> | null = parseImageDigests(
    DIGESTS_TEXT,
    SHA,
  ),
): { docs: Resource[]; text: string } {
  const dir = mkdtempSync(join(K8S, ".release-"));
  tempDirs.push(dir);
  const kustomization = releaseKustomization({
    sha: SHA,
    settings: s,
    overlay: posix(relative(dir, join(K8S, "overlays/vm"))),
    components: posix(relative(dir, join(K8S, "components"))),
    ...(imageDigests === null ? {} : { imageDigests }),
  });
  writeFileSync(
    join(dir, "kustomization.yaml"),
    JSON.stringify(kustomization, null, 2),
  );
  return render(dir);
}

interface IngressSpec {
  ingressClassName: string;
  tls: { hosts: string[]; secretName: string }[];
  rules: {
    host: string;
    http: {
      paths: {
        path: string;
        pathType: string;
        backend: { service: { name: string; port: { name: string } } };
      }[];
    };
  }[];
}

const ingressOf = (docs: readonly Resource[]): Resource =>
  named(docs, "Ingress", "udp");
const ingressSpec = (docs: readonly Resource[]): IngressSpec =>
  ingressOf(docs).spec as unknown as IngressSpec;

/** Service nhận một đường theo luật `Prefix` của Ingress: tiền tố khớp theo phần tử, dài nhất thắng */
function routeFor(docs: readonly Resource[], path: string): string {
  const paths = ingressSpec(docs).rules[0]?.http.paths ?? [];
  const matches = paths.filter(
    (p) => p.path === "/" || path === p.path || path.startsWith(`${p.path}/`),
  );
  matches.sort((a, b) => b.path.length - a.path.length);
  return matches[0]?.backend.service.name ?? "(không route)";
}

describe("vm.env (Plan #52 QĐ-4)", () => {
  it("tệp tối thiểu đọc được; issuer mặc định là Let's Encrypt thật", () => {
    expect(settings.TLS_ISSUER).toBe("letsencrypt");
    expect(publicOrigin(settings)).toBe("https://udp-demo.duckdns.org");
  });

  it("từ chối host có scheme, cổng, chữ hoa, dấu chấm cuối, một nhãn, hay còn là giá trị giữ chỗ", () => {
    for (const host of [
      "https://udp.example.com",
      "udp.example.com:443",
      "UDP.example.com",
      "udp.example.com.",
      "localhost",
      PLACEHOLDER_HOST,
    ]) {
      expect(
        () =>
          parseVmSettings(SETTINGS_TEXT.replace("udp-demo.duckdns.org", host)),
        host,
      ).toThrow("UDP_PUBLIC_HOST");
    }
  });

  it("từ chối đích sao lưu không kết thúc bằng `/` hay không phải http(s), và tên biến gõ sai", () => {
    expect(() => parseVmSettings(SETTINGS_TEXT.replace(/o\/$/, "o"))).toThrow(
      "UDP_BACKUP_UPLOAD_URL",
    );
    expect(() =>
      parseVmSettings(
        SETTINGS_TEXT.replace("https://objectstorage", "ftp://objectstorage"),
      ),
    ).toThrow("UDP_BACKUP_UPLOAD_URL");
    expect(() =>
      parseVmSettings(`${SETTINGS_TEXT}\nTLS_ISSUR=self-signed`),
    ).toThrow();
  });

  it("dạng azure-sas: container + SAS qua https thì đọc được; thiếu sig, http, hay `/` cuối đều bị chặn", () => {
    const azure = (url: string): string =>
      SETTINGS_TEXT.replace(
        "UDP_BACKUP_UPLOAD_URL=https://objectstorage.ap-singapore-1.oraclecloud.com/p/tok/n/ns/b/udp-backup/o/",
        `UDP_BACKUP_KIND=azure-sas\nUDP_BACKUP_UPLOAD_URL=${url}`,
      );
    const ok = parseVmSettings(
      azure(
        "https://udpbackup.blob.core.windows.net/udp-backup?sv=2024-11-04&sp=cw&sig=abc",
      ),
    );
    expect(ok.UDP_BACKUP_KIND).toBe("azure-sas");
    expect(backupUploadTarget(ok, "udp-Mon.dump")).toBe(
      "https://udpbackup.blob.core.windows.net/udp-backup/udp-Mon.dump?sv=2024-11-04&sp=cw&sig=abc",
    );
    for (const bad of [
      "https://udpbackup.blob.core.windows.net/udp-backup",
      "http://udpbackup.blob.core.windows.net/udp-backup?sp=cw&sig=abc",
      "https://udpbackup.blob.core.windows.net/udp-backup/?sp=cw&sig=abc",
      // SAS chỉ-đọc, sig rỗng, và SAS cấp blob đều phải đỏ ngay ở schema
      "https://udpbackup.blob.core.windows.net/udp-backup?sp=r&sig=abc",
      "https://udpbackup.blob.core.windows.net/udp-backup?sp=cw&sig=",
      "https://udpbackup.blob.core.windows.net/udp-backup?sr=b&sp=cw&sig=abc",
    ]) {
      expect(() => parseVmSettings(azure(bad)), bad).toThrow(
        "UDP_BACKUP_UPLOAD_URL",
      );
    }
    // Dạng mặc định vẫn là prefix và URL Oracle cũ vẫn đọc được
    expect(settings.UDP_BACKUP_KIND).toBe("prefix");
    expect(backupUploadTarget(settings, "udp-Mon.dump")).toBe(
      "https://objectstorage.ap-singapore-1.oraclecloud.com/p/tok/n/ns/b/udp-backup/o/udp-Mon.dump",
    );
    expect(backupSecretValues(ok)).toEqual({
      UDP_BACKUP_UPLOAD_URL:
        "https://udpbackup.blob.core.windows.net/udp-backup?sv=2024-11-04&sp=cw&sig=abc",
      UDP_BACKUP_KIND: "azure-sas",
    });
  });

  it("khoá khôi phục phải đúng dạng mà service đòi — KEK sai độ dài bị chặn TRƯỚC khi vào Secret", () => {
    expect(() => parseVmSettings(`${SETTINGS_TEXT}\nUDP_KEK_V1=AAAA`)).toThrow(
      "UDP_KEK_V1",
    );
  });
});

describe("releaseTag (Plan #52 QĐ-3)", () => {
  it("12 ký tự đầu của SHA đầy đủ; từ chối SHA rút gọn, chữ hoa hay không phải hex", () => {
    expect(releaseTag(SHA)).toBe("0123456789ab");
    for (const bad of [
      SHA.slice(0, 12),
      SHA.toUpperCase(),
      `${SHA.slice(1)}g`,
    ]) {
      expect(() => releaseTag(bad), bad).toThrow("SHA");
    }
  });
});

describe("digest image GHCR (sổ nợ vm-azure-real)", () => {
  it("kho GHCR suy từ tên image và owner chữ thường", () => {
    expect(ghcrRepository(VM_IMAGES[0]!, "23521549-Lang")).toBe(
      "ghcr.io/23521549-lang/udp-core-backend",
    );
  });

  it("tệp digest đúng commit và đủ bộ image thì đọc được, kéo theo repository@digest", () => {
    const parsed = parseImageDigests(DIGESTS_TEXT, SHA);
    expect(parsed.size).toBe(VM_IMAGES.length);
    expect(imagePullRef(parsed.get("udp/portal")!)).toBe(
      `ghcr.io/23521549-lang/udp-portal@${fakeDigest("udp/portal")}`,
    );
  });

  it("từ chối tệp của commit khác, thiếu/thừa image, digest hay kho sai dạng", () => {
    expect(() => parseImageDigests(DIGESTS_TEXT, "f".repeat(40))).toThrow(
      "commit",
    );
    const missing = JSON.stringify({ sha: SHA, images: DIGESTS.slice(1) });
    expect(() => parseImageDigests(missing, SHA)).toThrow("thiếu");
    const extra = JSON.stringify({
      sha: SHA,
      images: [
        ...DIGESTS,
        {
          name: "udp/sample-app",
          repository: "ghcr.io/23521549-lang/udp-sample-app",
          digest: fakeDigest("udp/sample-app"),
        },
      ],
    });
    expect(() => parseImageDigests(extra, SHA)).toThrow("thừa");
    const badDigest = JSON.stringify({
      sha: SHA,
      images: DIGESTS.map((d, i) =>
        i === 0 ? { ...d, digest: "sha256:xyz" } : d,
      ),
    });
    expect(() => parseImageDigests(badDigest, SHA)).toThrow("không hợp lệ");
    const badRepo = JSON.stringify({
      sha: SHA,
      images: DIGESTS.map((d, i) =>
        i === 0 ? { ...d, repository: "docker.io/udp/core-backend" } : d,
      ),
    });
    expect(() => parseImageDigests(badRepo, SHA)).toThrow("không hợp lệ");
  });

  it("từ chối tệp tráo kho giữa hai image, trộn owner, hay trùng tên image", () => {
    const byName = new Map(DIGESTS.map((d) => [d.name, d]));
    const portal = byName.get("udp/portal")!;
    const core = byName.get("udp/core-backend")!;
    const swapped = JSON.stringify({
      sha: SHA,
      images: DIGESTS.map((d) =>
        d.name === "udp/portal"
          ? { ...d, repository: core.repository, digest: core.digest }
          : d.name === "udp/core-backend"
            ? { ...d, repository: portal.repository, digest: portal.digest }
            : d,
      ),
    });
    expect(() => parseImageDigests(swapped, SHA)).toThrow("kho đúng là");
    const mixedOwner = JSON.stringify({
      sha: SHA,
      images: DIGESTS.map((d, i) =>
        i === 0
          ? { ...d, repository: d.repository.replace("23521549-lang", "ke-la") }
          : d,
      ),
    });
    expect(() => parseImageDigests(mixedOwner, SHA)).toThrow("nhiều owner");
    const duplicated = JSON.stringify({
      sha: SHA,
      images: [...DIGESTS.slice(1), DIGESTS[1]],
    });
    expect(() => parseImageDigests(duplicated, SHA)).toThrow("thiếu");
  });

  it("không có digest thì bản phát hành dùng tag của commit — đường dự phòng build tại chỗ", () => {
    const { docs } = renderRelease(settings, null);
    const images = [...workloads(docs), ...byKind(docs, "CronJob")]
      .flatMap(allContainersOf)
      .map((c) => c.image);
    expect(new Set(images.filter((i) => i.startsWith("udp/")))).toEqual(
      new Set(VM_IMAGES.map((i) => imageRefWithTag(i, releaseTag(SHA)))),
    );
  });

  it("nguồn image: GHCR chỉ khi có digest VÀ kéo được; còn lại build tại chỗ", () => {
    const digests = parseImageDigests(DIGESTS_TEXT, SHA);
    expect(imageSource(digests, true)).toBe("ghcr");
    expect(imageSource(digests, false)).toBe("local");
    expect(imageSource(undefined, true)).toBe("local");
    expect(imageSource(undefined, false)).toBe("local");
  });
});

describe("bí mật của máy ảo (Plan #52 QĐ-7, QĐ-8)", () => {
  it("bộ của #49 cộng khoá ký OIDC; khoá khôi phục trong vm.env thay khoá sinh mới", () => {
    const fresh = generateVmSecrets(settings);
    expect(Object.keys(fresh).sort()).toEqual(
      [...Object.keys(generateSecrets()), "UDP_OIDC_SIGNING_KEY"].sort(),
    );
    const kek = Buffer.alloc(32, 7).toString("base64");
    const recovered = generateVmSecrets(
      parseVmSettings(`${SETTINGS_TEXT}\nUDP_KEK_V1=${kek}`),
    );
    expect(recovered["UDP_KEK_V1"]).toBe(kek);
  });

  it("khoá khôi phục KHÁC Secret đang chạy được báo ra; trùng hay chưa có thì im", () => {
    const kek = Buffer.alloc(32, 7).toString("base64");
    const withKek = parseVmSettings(`${SETTINGS_TEXT}\nUDP_KEK_V1=${kek}`);
    expect(recoveryMismatches(settings, () => "khác")).toEqual([]);
    expect(recoveryMismatches(withKek, () => null)).toEqual([]);
    expect(recoveryMismatches(withKek, () => kek)).toEqual([]);
    expect(recoveryMismatches(withKek, () => "khác")).toEqual(["UDP_KEK_V1"]);
  });
});

describe("bản phát hành vm — Let's Encrypt (Plan #52 AC-1)", () => {
  let docs: Resource[];
  let text: string;
  const secrets: Record<string, Record<string, string>> = {
    [SECRET_NAME]: generateVmSecrets(settings),
    [BACKUP_SECRET]: backupSecretValues(settings),
  };
  const host = settings.UDP_PUBLIC_HOST;
  const origin = publicOrigin(settings);

  beforeAll(() => {
    ({ docs, text } = renderRelease(settings));
  });

  it("không còn giá trị giữ chỗ nào", () => {
    expect(text).not.toContain(PLACEHOLDER_HOST);
  });

  it("cấu hình TỪNG service qua CHÍNH envSchema, với URL công khai của máy", () => {
    const parsers = [
      ...["core-backend", "flag-service", "pd-controller"].map(
        (name) => ["Deployment", name] as const,
      ),
      ["Job", "udp-migrate"] as const,
    ];
    for (const [kind, name] of parsers) {
      const parsed = envSchema.safeParse(
        effectiveEnv(docs, name, secrets, kind),
      );
      expect(
        parsed.success
          ? []
          : parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`),
        name,
      ).toEqual([]);
    }
    const s1 = effectiveEnv(docs, "core-backend", secrets);
    expect(s1["CORS_ORIGIN"]).toBe(origin);
    expect(s1["COOKIE_SECURE"]).toBe("true");
    expect(s1["UDP_OIDC_ISSUER"]).toBe(`${origin}${OIDC_PATH}`);
    expect(s1["PD_CONTROLLER_WEBHOOK_URL"]).toBe(origin);
    expect(s1["MANAGED_CLOUDS"]).toBe("");
    // [Plan #53 QĐ-6] Bảng điều khiển nền tảng hiện CHÍNH tag image của bản này
    expect(s1["UDP_RELEASE"]).toBe(releaseTag(SHA));
  });

  it("số proxy tin cậy đúng đường của từng service: S1 sau Traefik + nginx, S2 sau Traefik", () => {
    expect(
      effectiveEnv(docs, "core-backend", secrets)["TRUST_PROXY_HOPS"],
    ).toBe("2");
    expect(
      effectiveEnv(docs, "flag-service", secrets)["TRUST_PROXY_HOPS"],
    ).toBe("1");
  });

  it("image của UDP đúng bộ của máy ảo, ghim theo digest GHCR; image ngoài đều ghim phiên bản", () => {
    const images = [...workloads(docs), ...byKind(docs, "CronJob")]
      .flatMap(allContainersOf)
      .map((c) => c.image);
    expect(new Set(images.filter((i) => i.startsWith("ghcr.io/")))).toEqual(
      new Set(DIGESTS.map((d) => imagePullRef(d))),
    );
    expect(images.some((i) => i.startsWith("udp/"))).toBe(false);
    for (const image of images) {
      expect(image, image).toMatch(/:[^:/]+$|@sha256:[0-9a-f]{64}$/);
      expect(image, image).not.toMatch(/:latest$/);
    }
  });

  it("không dữ liệu demo trên máy công khai: không seed, không sample-app, không namespace nào khác", () => {
    const migrate = allContainersOf(named(docs, "Job", "udp-migrate"))[0];
    expect(migrate?.env?.find((e) => e.name === "UDP_SEED")?.value).toBe(
      "false",
    );
    expect(docs.some((d) => d.metadata.name === "sample-app")).toBe(false);
    expect(byKind(docs, "Namespace").map((n) => n.metadata.name)).toEqual([
      NAMESPACE,
    ]);
  });

  it("Ingress: đúng host, TLS cho host đó bằng issuer đã chọn, đúng bảng route công khai", () => {
    const spec = ingressSpec(docs);
    expect(spec.ingressClassName).toBe("traefik");
    expect(spec.rules.map((r) => r.host)).toEqual([host]);
    expect(spec.tls).toEqual([{ hosts: [host], secretName: TLS_SECRET }]);
    const issuer =
      ingressOf(docs).metadata.annotations?.["cert-manager.io/cluster-issuer"];
    expect(issuer).toBe(issuerName("letsencrypt"));
    expect(
      byKind(docs, "ClusterIssuer").some((i) => i.metadata.name === issuer),
    ).toBe(true);
    const routes = (spec.rules[0]?.http.paths ?? []).map((p) => ({
      prefix: p.path,
      service: p.backend.service.name,
      pathType: p.pathType,
    }));
    const key = (r: { prefix: string }): string => r.prefix;
    expect([...routes].sort((a, b) => key(a).localeCompare(key(b)))).toEqual(
      [...PUBLIC_ROUTES]
        .map((r) => ({ ...r, pathType: "Prefix" }))
        .sort((a, b) => key(a).localeCompare(key(b))),
    );
  });

  it("mỗi backend của hai Ingress là một Service có thật với cổng mang đúng tên", () => {
    const paths = byKind(docs, "Ingress").flatMap(
      (i) => (i.spec as unknown as IngressSpec).rules[0]?.http.paths ?? [],
    );
    expect(paths.length).toBeGreaterThan(PUBLIC_ROUTES.length);
    for (const p of paths) {
      const service = named(docs, "Service", p.backend.service.name);
      const ports = (service.spec as { ports: { name: string }[] }).ports;
      expect(
        ports.some((port) => port.name === p.backend.service.port.name),
        p.path,
      ).toBe(true);
    }
  });

  it("đường công khai tới đúng service; đường nội bộ, số đo và probe KHÔNG tới service nào ngoài Portal", () => {
    const issuerPath = new URL(
      effectiveEnv(docs, "core-backend", secrets)["UDP_OIDC_ISSUER"] ?? "",
    ).pathname;
    const expected: Record<string, string> = {
      "/api/v1/auth/login": "portal",
      "/sdk/config": "flag-service",
      "/sdk/stream": "flag-service",
      "/ofrep/v1/evaluate/flags/checkout": "flag-service",
      // Hậu tố cố định của OpenID Discovery §4 sau issuer mà S1 phục vụ
      [`${issuerPath}/.well-known/openid-configuration`]: "core-backend",
      // Đường mà S1 ghi vào Canary của Flagger (packages/http/src/flagger-gate.ts)
      [flaggerGatePath("session-1", "confirm-promotion")]: "pd-controller",
      "/internal/flags": "portal",
      "/internal/clusters/x/token": "portal",
      "/metrics": "portal",
      "/healthz": "portal",
      "/readyz": "portal",
      "/sdkx": "portal",
    };
    for (const [path, service] of Object.entries(expected)) {
      expect(routeFor(docs, path), path).toBe(service);
    }
  });

  it("Ingress công khai chỉ trên HTTPS; HTTP là một Ingress riêng, cùng host, chỉ để chuyển hướng", () => {
    const entrypoints = "traefik.ingress.kubernetes.io/router.entrypoints";
    expect(ingressOf(docs).metadata.annotations?.[entrypoints]).toBe(
      "websecure",
    );
    const http = named(docs, "Ingress", HTTP_REDIRECT_INGRESS);
    const spec = http.spec as unknown as IngressSpec;
    expect(http.metadata.annotations?.[entrypoints]).toBe("web");
    // Có `tls` là Traefik chỉ nhận TLS — HTTP sẽ 404 thay vì chuyển hướng
    expect(spec.tls).toBeUndefined();
    expect(spec.rules.map((r) => r.host)).toEqual([host]);
    expect(spec.rules[0]?.http.paths.map((p) => p.path)).toEqual(["/"]);
    const ref =
      http.metadata.annotations?.[
        "traefik.ingress.kubernetes.io/router.middlewares"
      ] ?? "";
    const middleware = named(docs, "Middleware", "redirect-https");
    expect(ref).toBe(
      `${middleware.metadata.namespace ?? ""}-${middleware.metadata.name}@kubernetescrd`,
    );
    expect(
      (middleware.spec as { redirectScheme: { scheme: string } }).redirectScheme
        .scheme,
    ).toBe("https");
  });

  it("issuer ACME mang email của máy; bản phát hành Let's Encrypt không kèm CA tự ký", () => {
    const acme = byKind(docs, "ClusterIssuer").filter(
      (i) => i.metadata.labels?.["udp.io/acme"] === "true",
    );
    expect(acme.map((i) => i.metadata.name).sort()).toEqual([
      "udp-letsencrypt",
      "udp-letsencrypt-staging",
    ]);
    for (const issuer of acme) {
      expect(
        (issuer.spec as { acme: { email: string } }).acme.email,
        issuer.metadata.name,
      ).toBe(settings.ACME_EMAIL);
      expect(issuer.metadata.namespace).toBeUndefined();
    }
    expect(
      byKind(docs, "ClusterIssuer").some(
        (i) => i.metadata.name === issuerName("self-signed"),
      ),
    ).toBe(false);
  });

  it("Traefik giữ IP của khách (externalTrafficPolicy Local) — rate limit đếm theo IP", () => {
    const config = named(docs, "HelmChartConfig", "traefik");
    expect(config.metadata.namespace).toBe("kube-system");
    const values = parse(
      (config.spec as { valuesContent: string }).valuesContent,
    ) as { service: { spec: { externalTrafficPolicy: string } } };
    expect(values.service.spec.externalTrafficPolicy).toBe("Local");
  });

  it("sao lưu: hằng ngày, không chồng lượt, không root, pg_dump CÙNG bản với server, bí mật có thật", () => {
    const cron = named(docs, "CronJob", "udp-backup");
    const spec = cron.spec as { schedule: string; concurrencyPolicy: string };
    expect(spec.schedule).toMatch(/^\d+ \d+ \* \* \*$/);
    expect(spec.concurrencyPolicy).toBe("Forbid");
    expect(templateOf(cron).spec.securityContext?.runAsNonRoot).toBe(true);
    const [dump, upload] = allContainersOf(cron);
    const server = allContainersOf(named(docs, "StatefulSet", "postgres"))[0];
    expect(dump?.image).toBe(server?.image);
    expect(upload?.command?.join(" ")).toContain("${UDP_BACKUP_UPLOAD_URL}");
    // Dạng azure-sas phải mang header BlockBlob và chèn tên blob trước query; dạng prefix nối tên vào sau
    const command = upload?.command?.join("\n") ?? "";
    expect(command).toContain('case "$UDP_BACKUP_KIND" in');
    expect(command).toContain("x-ms-blob-type: BlockBlob");
    expect(command).toContain('"$base/$name?$query"');
    expect(command).toContain('"${UDP_BACKUP_UPLOAD_URL}$name"');
    expect(
      upload?.env?.find((e) => e.name === "UDP_BACKUP_KIND")?.valueFrom
        ?.secretKeyRef,
    ).toEqual({ name: BACKUP_SECRET, key: "UDP_BACKUP_KIND" });
    for (const c of allContainersOf(cron)) {
      for (const e of c.env ?? []) {
        const ref = e.valueFrom?.secretKeyRef;
        if (ref === undefined) continue;
        expect(
          Object.keys(secrets[ref.name] ?? {}),
          `${ref.name}/${ref.key}`,
        ).toContain(ref.key);
      }
    }
  });

  /**
   * [Plan #63 QĐ-5] Kubelet tiêm `<SERVICE>_PORT=tcp://…` của mọi Service cùng namespace vào mọi pod, và Service
   * `core-backend` trùng tiền tố với khoá cổng `CORE_BACKEND_PORT` của `@udp/config` — ba service chết ở lượt CI đầu.
   * Ô env schema ở trên mô hình hoá lớp đó (`effectiveEnv`); ô này giữ cờ ở MỌI pod và đếm, để một workload thêm sau
   * mà quên cờ (hay một kind mới mang pod template) thì đỏ.
   */
  it("mọi pod tắt biến service link; đủ tám workload, không kind nào khác mang pod template", () => {
    const pods = podWorkloads(docs);
    expect(pods.map((w) => `${w.kind}/${w.metadata.name}`).sort()).toEqual([
      "CronJob/udp-backup",
      "Deployment/core-backend",
      "Deployment/flag-service",
      "Deployment/pd-controller",
      "Deployment/portal",
      "Deployment/prometheus",
      "Job/udp-migrate",
      "StatefulSet/postgres",
    ]);
    for (const w of pods) {
      expect(templateOf(w).spec.enableServiceLinks, w.metadata.name).toBe(
        false,
      );
    }
    const templated = docs.filter((d) => {
      const spec = d.spec as
        { template?: unknown; jobTemplate?: unknown } | undefined;
      return spec?.template !== undefined || spec?.jobTemplate !== undefined;
    });
    expect(templated.filter((d) => !POD_KINDS.includes(d.kind))).toEqual([]);
  });

  it("mọi container kể cả init có request/limit; pod của UDP và của sao lưu không chạy root", () => {
    for (const w of [...workloads(docs), ...byKind(docs, "CronJob")]) {
      for (const c of allContainersOf(w)) {
        const where = `${w.metadata.name}/${c.name}`;
        expect(c.resources?.requests, where).toBeDefined();
        expect(c.resources?.limits, where).toBeDefined();
      }
      const ours = allContainersOf(w).some(
        (c) =>
          c.image.startsWith("udp/") ||
          c.image.startsWith("ghcr.io/") ||
          w.kind === "CronJob",
      );
      if (ours) {
        expect(
          templateOf(w).spec.securityContext?.runAsNonRoot,
          w.metadata.name,
        ).toBe(true);
      }
    }
  });

  it("PostgreSQL có chỗ cho dữ liệu sống lâu", () => {
    const templates = (
      named(docs, "StatefulSet", "postgres").spec as {
        volumeClaimTemplates: {
          spec: { resources: { requests: { storage: string } } };
        }[];
      }
    ).volumeClaimTemplates;
    expect(templates[0]?.spec.resources.requests.storage).toBe("20Gi");
  });

  it("tài nguyên có namespace đều ở udp, trừ cấu hình Traefik của k3s", () => {
    const clusterScoped = [
      "Namespace",
      "ClusterRole",
      "ClusterRoleBinding",
      "ClusterIssuer",
      // [Plan #67]
      "ValidatingAdmissionPolicy",
      "ValidatingAdmissionPolicyBinding",
    ];
    const outside = docs.filter(
      (d) =>
        !clusterScoped.includes(d.kind) &&
        d.kind !== "HelmChartConfig" &&
        d.metadata.namespace !== NAMESPACE,
    );
    expect(outside.map((d) => `${d.kind}/${d.metadata.name}`)).toEqual([]);
  });
});

describe("bản phát hành vm — CA tự ký của lượt CI (Plan #52 QĐ-11)", () => {
  it("chỉ khi được chọn: CA tự ký có mặt và Ingress xin chứng chỉ từ nó", () => {
    const selfSigned = parseVmSettings(
      `${SETTINGS_TEXT}\nTLS_ISSUER=self-signed`,
    );
    const { docs } = renderRelease(selfSigned);
    expect(
      ingressOf(docs).metadata.annotations?.["cert-manager.io/cluster-issuer"],
    ).toBe(issuerName("self-signed"));
    expect(
      byKind(docs, "ClusterIssuer").some(
        (i) => i.metadata.name === issuerName("self-signed"),
      ),
    ).toBe(true);
    const ca = named(docs, "Certificate", "udp-self-signed-ca");
    expect(ca.metadata.namespace).toBe("cert-manager");
    expect((ca.spec as { isCA: boolean }).isCA).toBe(true);
    // Lượt CI không đăng ký tài khoản ACME nào với Let's Encrypt
    expect(
      byKind(docs, "ClusterIssuer").some((i) => "acme" in (i.spec ?? {})),
    ).toBe(false);
  });

  it("bản phát hành kèm ĐÚNG MỘT component issuer theo lựa chọn", () => {
    const input = { sha: SHA, overlay: "../overlays/vm", components: "../c" };
    const componentsOf = (issuer: VmSettings["TLS_ISSUER"]): unknown =>
      releaseKustomization({
        ...input,
        settings: { ...settings, TLS_ISSUER: issuer },
      })["components"];
    expect(componentsOf("letsencrypt")).toEqual(["../c/letsencrypt"]);
    expect(componentsOf("letsencrypt-staging")).toEqual(["../c/letsencrypt"]);
    expect(componentsOf("self-signed")).toEqual(["../c/self-signed-tls"]);
  });
});
