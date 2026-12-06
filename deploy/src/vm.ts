import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { base64Key, rsaPrivateKeyBase64Pem } from "@udp/config/env-schema";
import { z } from "zod";
import { generateSecrets, ghcrRepository, IMAGES } from "./cluster.js";

/**
 * Hằng và cấu hình của UDP trên máy ảo công khai (Plan #52; máy thật là Azure B2s_v2 theo sổ nợ `vm-azure-real`,
 * k3s một node) — MỘT nơi cho script phát hành, khôi phục, chẩn đoán, E2E và test của overlay `vm`.
 */

/** Context của kubeconfig riêng mà `deploy/vm/bootstrap.sh` viết — mọi lệnh kubectl của máy ảo ghim nó */
export const VM_CONTEXT = "udp-vm";
export const VM_KUBECONFIG = join(homedir(), ".kube", "udp-vm.yaml");
export const VM_KUBECTL_PIN: readonly string[] = [
  "--kubeconfig",
  VM_KUBECONFIG,
  "--context",
  VM_CONTEXT,
];

/** Cấu hình theo máy (QĐ-4) — `bootstrap.sh` tạo mẫu, người vận hành điền; không bao giờ nằm trong repo */
export const VM_SETTINGS_PATH =
  process.env["UDP_VM_SETTINGS"] ?? join(homedir(), "udp", "vm.env");

/** URL của đích sao lưu chỉ-ghi (QĐ-7) — tách khỏi `udp-secrets` vì người vận hành xoay nó */
export const BACKUP_SECRET = "udp-backup";
export const TLS_SECRET = "udp-tls";
export const INGRESS_NAME = "udp";
/** Ingress chỉ-HTTP chỉ để chuyển hướng sang HTTPS — Traefik không cho Ingress có `tls` nhận HTTP */
export const HTTP_REDIRECT_INGRESS = "udp-http";

/** Giá trị giữ chỗ của overlay; bản phát hành thay bằng giá trị của máy — còn sót là test đỏ */
export const PLACEHOLDER_HOST = "udp.invalid";

/** Issuer OIDC của Service 1 nằm dưới tiền tố này — Ingress route nó về S1 (QĐ-5) */
export const OIDC_PATH = "/oidc";

/** Bề mặt công khai DUY NHẤT (QĐ-5): tiền tố → Service. `/internal`, `/metrics`, probe và Prometheus không có ở đây */
export const PUBLIC_ROUTES: readonly { prefix: string; service: string }[] = [
  { prefix: "/", service: "portal" },
  { prefix: "/sdk", service: "flag-service" },
  { prefix: "/ofrep", service: "flag-service" },
  { prefix: OIDC_PATH, service: "core-backend" },
  { prefix: "/webhooks/flagger", service: "pd-controller" },
];

export const TLS_ISSUERS = [
  "letsencrypt",
  "letsencrypt-staging",
  "self-signed",
] as const;
export type TlsIssuer = (typeof TLS_ISSUERS)[number];

/** Tên ClusterIssuer của overlay/component cho một lựa chọn trong `vm.env` */
export const issuerName = (issuer: TlsIssuer): string => `udp-${issuer}`;

/** Bộ image của máy ảo: như #49 trừ `sample-app` — không chạy đồ thí nghiệm trên máy công khai (QĐ-6) */
export const VM_IMAGES = IMAGES.filter((i) => i.name !== "udp/sample-app");

/** Tên miền có ít nhất hai nhãn, chữ thường, kết thúc bằng một nhãn chữ — không scheme, cổng hay dấu chấm cuối */
const HOSTNAME =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/**
 * Dạng đích sao lưu (QĐ-7; `azure-sas` thêm ở sổ nợ `vm-azure-real`):
 * - `prefix`: URL là tiền tố kết thúc bằng `/`, tên bản sao lưu nối vào sau (Oracle PAR, bồn nhận của CI).
 * - `azure-sas`: URL là container Azure Blob kèm SAS chỉ-ghi ở query — tên blob chèn TRƯỚC dấu `?` và
 *   lệnh tải phải mang header `x-ms-blob-type: BlockBlob`.
 * Tường minh bằng biến riêng, không suy từ hình dạng URL: một URL lạ phải đỏ ở schema, không lặng lẽ đi
 * đường khác.
 */
export const BACKUP_KINDS = ["prefix", "azure-sas"] as const;
export type BackupKind = (typeof BACKUP_KINDS)[number];

export const vmSettingsSchema = z
  .object({
    UDP_PUBLIC_HOST: z
      .string()
      .regex(HOSTNAME, "tên miền chữ thường, không scheme/cổng/dấu chấm cuối")
      .refine(
        (v) => v !== PLACEHOLDER_HOST,
        "chưa điền — vẫn là giá trị giữ chỗ",
      ),
    ACME_EMAIL: z.string().email(),
    TLS_ISSUER: z.enum(TLS_ISSUERS).default("letsencrypt"),
    UDP_BACKUP_KIND: z.enum(BACKUP_KINDS).default("prefix"),
    UDP_BACKUP_UPLOAD_URL: z
      .string()
      .url()
      .refine((v) => /^https?:$/.test(new URL(v).protocol), "phải là http(s)"),
    /** Khôi phục trên máy mới (QĐ-7): KEK cũ, để credential đã mã hoá trong bản dump giải được */
    UDP_KEK_V1: base64Key(32).optional(),
    UDP_OIDC_SIGNING_KEY: rsaPrivateKeyBase64Pem().optional(),
  })
  .strict()
  .superRefine((settings, ctx) => {
    const url = new URL(settings.UDP_BACKUP_UPLOAD_URL);
    const fail = (message: string): void => {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["UDP_BACKUP_UPLOAD_URL"],
        message,
      });
    };
    if (settings.UDP_BACKUP_KIND === "prefix") {
      if (!settings.UDP_BACKUP_UPLOAD_URL.endsWith("/")) {
        fail(
          "dạng prefix phải kết thúc bằng `/` — tên bản sao lưu nối vào sau",
        );
      }
      if (url.search !== "") {
        fail(
          "dạng prefix không mang query — tên bản sao lưu nối vào sau dấu `/` cuối",
        );
      }
      return;
    }
    // azure-sas: container + SAS. SAS là bí mật chỉ-ghi đi qua HTTPS; thiếu `sig=` là URL container trần
    // (tải lên sẽ bị Azure từ chối), còn `/` ở cuối đường dẫn là dạng prefix trá hình. Quyền phải đủ tạo +
    // ghi (`c` cho blob mới, `w` cho ghi đè bản xoay vòng) — SAS chỉ-đọc lọt qua schema là sao lưu hỏng
    // lặng lẽ lúc 02:30 thay vì đỏ lúc điền vm.env.
    if (url.protocol !== "https:") fail("dạng azure-sas phải là https");
    if ((url.searchParams.get("sig") ?? "") === "") {
      fail("dạng azure-sas phải mang SAS ở query (thiếu `sig=`)");
    }
    const permissions = url.searchParams.get("sp") ?? "";
    if (!permissions.includes("c") || !permissions.includes("w")) {
      fail("SAS phải có quyền tạo + ghi (`sp` chứa `c` và `w`)");
    }
    const resource = url.searchParams.get("sr");
    if (resource !== null && resource !== "c") {
      fail("SAS phải cấp cho container (`sr=c`), không phải một blob");
    }
    if (url.pathname.endsWith("/")) {
      fail(
        "dạng azure-sas trỏ tới container, không kết thúc bằng `/` — tên blob chèn trước dấu `?`",
      );
    }
  });

export type VmSettings = z.infer<typeof vmSettingsSchema>;

/** Đọc `vm.env` (định dạng dotenv); gõ sai tên biến hay thiếu biến ⇒ ném với danh sách lỗi */
export function parseVmSettings(text: string): VmSettings {
  const parsed = vmSettingsSchema.safeParse(parseEnv(text));
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  ${i.path.join(".") || "(tệp)"}: ${i.message}`)
      .join("\n");
    throw new Error(`Cấu hình máy ảo không hợp lệ:\n${issues}`);
  }
  return parsed.data;
}

export function readVmSettings(path: string = VM_SETTINGS_PATH): VmSettings {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    throw new Error(
      `Không đọc được ${path} — chạy deploy/vm/bootstrap.sh rồi điền tệp đó (deploy/README.md)`,
    );
  }
  return parseVmSettings(text);
}

/** Tag bất biến của một bản phát hành (QĐ-3): 12 ký tự đầu của commit */
export function releaseTag(sha: string): string {
  if (!/^[0-9a-f]{40}$/.test(sha)) {
    throw new Error(`cần SHA đầy đủ 40 ký tự hex của commit, nhận "${sha}"`);
  }
  return sha.slice(0, 12);
}

/**
 * Image của một bản phát hành trên GHCR (sổ nợ `vm-azure-real`): runner GitHub build + đẩy, máy ảo chỉ kéo
 * theo digest. `name` là tên trong manifest (`udp/core-backend`); `repository` là kho GHCR của chính image đó.
 */
export interface ImageDigest {
  name: string;
  repository: string;
  digest: string;
}

const DIGEST = /^sha256:[0-9a-f]{64}$/;
const GHCR_REPOSITORY = /^ghcr\.io\/[a-z0-9][a-z0-9._-]*\/udp-[a-z0-9-]+$/;

const imageDigestsSchema = z
  .object({
    sha: z.string().regex(/^[0-9a-f]{40}$/),
    images: z.array(
      z
        .object({
          name: z.string(),
          repository: z.string().regex(GHCR_REPOSITORY),
          digest: z.string().regex(DIGEST),
        })
        .strict(),
    ),
  })
  .strict();

/**
 * Đọc tệp digest mà bước build trên runner ghi (`deploy/src/build-images.ts`) — máy ảo nhận nó qua SSH cùng mã
 * nguồn. Tệp phải thuộc ĐÚNG commit đang phát hành, phủ ĐÚNG bộ image của máy ảo, và mỗi `repository` phải là
 * kho GHCR của CHÍNH image đó dưới MỘT owner duy nhất: tệp bị trộn/tráo (build lỗi, sửa tay, tệp của bản
 * build khác cùng sha) mà qua được thì pod chạy nhầm image của service khác.
 */
export function parseImageDigests(
  text: string,
  sha: string,
): Map<string, ImageDigest> {
  let parsed: z.infer<typeof imageDigestsSchema>;
  try {
    parsed = imageDigestsSchema.parse(JSON.parse(text) as unknown);
  } catch (err) {
    throw new Error(
      `Tệp digest image không hợp lệ: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (parsed.sha !== sha) {
    throw new Error(
      `Tệp digest thuộc commit ${parsed.sha}, bản phát hành là ${sha} — build lại image cho đúng commit`,
    );
  }
  const byName = new Map(parsed.images.map((i) => [i.name, i]));
  const wanted = VM_IMAGES.map((i) => i.name);
  const missing = wanted.filter((name) => !byName.has(name));
  const extra = [...byName.keys()].filter((name) => !wanted.includes(name));
  if (
    parsed.images.length !== wanted.length ||
    byName.size !== wanted.length ||
    missing.length > 0 ||
    extra.length > 0
  ) {
    throw new Error(
      `Tệp digest không phủ đúng bộ image của máy ảo (thiếu: ${missing.join(", ") || "—"}; thừa: ${extra.join(", ") || "—"})`,
    );
  }
  const owners = new Set(
    parsed.images.map((i) => i.repository.split("/")[1] ?? ""),
  );
  if (owners.size !== 1) {
    throw new Error(
      `Tệp digest trộn nhiều owner GHCR (${[...owners].join(", ")}) — một bản build chỉ có một owner`,
    );
  }
  const owner = [...owners][0] ?? "";
  for (const spec of VM_IMAGES) {
    const pinned = byName.get(spec.name);
    if (
      pinned === undefined ||
      pinned.repository !== ghcrRepository(spec, owner)
    ) {
      throw new Error(
        `Tệp digest gán ${spec.name} vào kho ${pinned?.repository ?? "(thiếu)"} — kho đúng là ${ghcrRepository(spec, owner)}`,
      );
    }
  }
  return byName;
}

/** Tham chiếu kéo image theo digest — ghim đúng byte mà runner đã đẩy, không theo tag có thể bị ghi đè */
export const imagePullRef = (image: ImageDigest): string =>
  `${image.repository}@${image.digest}`;

/**
 * Nguồn image của một bản phát hành: kéo GHCR theo digest khi có tệp digest VÀ kéo được; mọi trường hợp còn
 * lại build tại chỗ trên máy. GHCR không tới được không được giết phát hành — máy B2s_v2 build chậm nhưng build
 * được, và bản cũ vẫn đang chạy trong lúc đó.
 */
export function imageSource(
  digests: ReadonlyMap<string, ImageDigest> | undefined,
  pullOk: boolean,
): "ghcr" | "local" {
  return digests !== undefined && pullOk ? "ghcr" : "local";
}

export const publicOrigin = (settings: VmSettings): string =>
  `https://${settings.UDP_PUBLIC_HOST}`;

function newOidcSigningKey(): string {
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  return Buffer.from(privateKey, "utf8").toString("base64");
}

/** Khoá mà `vm.env` được phép đặt sẵn cho Secret — chỉ dùng khi Secret còn chưa có khoá đó */
export const RECOVERY_KEYS = ["UDP_KEK_V1", "UDP_OIDC_SIGNING_KEY"] as const;

/**
 * Bộ bí mật của máy ảo (QĐ-8): bộ của #49 cộng khoá ký OIDC (issuer công khai, QĐ-5); khoá khôi phục trong
 * `vm.env` thay khoá sinh mới.
 */
export function generateVmSecrets(
  settings: VmSettings,
): Record<string, string> {
  const secrets: Record<string, string> = {
    ...generateSecrets(),
    UDP_OIDC_SIGNING_KEY: newOidcSigningKey(),
  };
  for (const key of RECOVERY_KEYS) {
    const value = settings[key];
    if (value !== undefined) secrets[key] = value;
  }
  return secrets;
}

/**
 * Khoá khôi phục mà `vm.env` đặt KHÁC giá trị Secret đang chạy. Đặt KEK vào `vm.env` sau khi Secret đã có sẽ bị
 * bỏ qua trong im lặng (Secret không bao giờ bị ghi đè) — người khôi phục tưởng credential giải được mà không.
 */
export function recoveryMismatches(
  settings: VmSettings,
  current: (key: string) => string | null,
): string[] {
  return RECOVERY_KEYS.filter((key) => {
    const wanted = settings[key];
    if (wanted === undefined) return false;
    const running = current(key);
    return running !== null && running !== wanted;
  });
}

export const backupSecretValues = (
  settings: VmSettings,
): Record<string, string> => ({
  UDP_BACKUP_UPLOAD_URL: settings.UDP_BACKUP_UPLOAD_URL,
  UDP_BACKUP_KIND: settings.UDP_BACKUP_KIND,
});

/**
 * URL tải một bản sao lưu lên đích đã cấu hình — CÙNG luật với lệnh shell trong overlay `backup.yaml`:
 * `prefix` nối tên vào sau; `azure-sas` chèn tên blob trước query SAS. Hàm thuần để test ghim cả hai dạng;
 * lệnh shell trong CronJob là bản sao duy nhất được phép lệch là không.
 */
export function backupUploadTarget(
  settings: VmSettings,
  fileName: string,
): string {
  if (settings.UDP_BACKUP_KIND === "prefix") {
    return `${settings.UDP_BACKUP_UPLOAD_URL}${fileName}`;
  }
  const url = new URL(settings.UDP_BACKUP_UPLOAD_URL);
  return `${url.origin}${url.pathname}/${fileName}${url.search}`;
}

export interface ReleaseInput {
  sha: string;
  settings: VmSettings;
  /** Đường tương đối từ thư mục bản phát hành tới `deploy/k8s/overlays/vm` */
  overlay: string;
  /** Đường tương đối từ thư mục bản phát hành tới `deploy/k8s/components` */
  components: string;
  /**
   * Digest GHCR của từng image (đường chính: runner build, máy kéo). Vắng mặt ⇒ image build tại chỗ trên máy
   * với tag của commit — đường dự phòng khi GHCR không tới được.
   */
  imageDigests?: ReadonlyMap<string, ImageDigest>;
}

/** Component mang ClusterIssuer của một lựa chọn TLS — bản phát hành kèm đúng MỘT */
export const issuerComponent = (issuer: TlsIssuer): string =>
  issuer === "self-signed" ? "self-signed-tls" : "letsencrypt";

/**
 * Kustomization của MỘT bản phát hành (QĐ-4) — hàm thuần, ghi ra dạng JSON (JSON là YAML hợp lệ):
 * image theo digest GHCR (hay tag của commit ở đường dự phòng build tại chỗ), cấu hình theo host, host của
 * Ingress thay giá trị giữ chỗ, và đúng một component issuer — email ACME chỉ khi đó là Let's Encrypt.
 */
export function releaseKustomization(
  input: ReleaseInput,
): Record<string, unknown> {
  const { settings } = input;
  const host = settings.UDP_PUBLIC_HOST;
  const origin = publicOrigin(settings);
  const tag = releaseTag(input.sha);
  const digests = input.imageDigests;
  const ops = (list: readonly Record<string, unknown>[]): string =>
    JSON.stringify(list);
  const acme = settings.TLS_ISSUER !== "self-signed";
  return {
    apiVersion: "kustomize.config.k8s.io/v1beta1",
    kind: "Kustomization",
    resources: [input.overlay],
    components: [`${input.components}/${issuerComponent(settings.TLS_ISSUER)}`],
    images: VM_IMAGES.map((image) => {
      const pinned = digests?.get(image.name);
      return pinned === undefined
        ? { name: image.name, newTag: tag }
        : {
            name: image.name,
            newName: pinned.repository,
            digest: pinned.digest,
          };
    }),
    configMapGenerator: [
      {
        name: "udp-config",
        behavior: "merge",
        literals: [
          `CORS_ORIGIN=${origin}`,
          `COOKIE_DOMAIN=${host}`,
          `UDP_OIDC_ISSUER=${origin}${OIDC_PATH}`,
          `PD_CONTROLLER_WEBHOOK_URL=${origin}`,
          // [Plan #53 QĐ-6] Bảng điều khiển nền tảng hiện bản đang chạy — chính tag image của bản này
          `UDP_RELEASE=${tag}`,
        ],
      },
    ],
    patches: [
      {
        target: { kind: "Ingress", name: INGRESS_NAME },
        patch: ops([
          { op: "replace", path: "/spec/rules/0/host", value: host },
          { op: "replace", path: "/spec/tls/0/hosts/0", value: host },
          {
            op: "replace",
            path: "/metadata/annotations/cert-manager.io~1cluster-issuer",
            value: issuerName(settings.TLS_ISSUER),
          },
        ]),
      },
      {
        target: { kind: "Ingress", name: HTTP_REDIRECT_INGRESS },
        patch: ops([
          { op: "replace", path: "/spec/rules/0/host", value: host },
        ]),
      },
      ...(acme
        ? [
            {
              target: {
                kind: "ClusterIssuer",
                labelSelector: "udp.io/acme=true",
              },
              patch: ops([
                {
                  op: "replace",
                  path: "/spec/acme/email",
                  value: settings.ACME_EMAIL,
                },
              ]),
            },
          ]
        : []),
    ],
  };
}
