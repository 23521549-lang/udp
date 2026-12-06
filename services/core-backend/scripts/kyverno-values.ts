import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AdapterFixture, SignedImages } from "@udp/adapter-core";
import {
  CONTRACT_SYSTEM_NAMESPACE,
  domainContractEnv,
} from "@udp/adapter-core/testing";
import bcrypt from "bcryptjs";
import { dockerConfigOf } from "../src/modules/adapter-base/registry-pull.js";

/**
 * [Chương trình cụm kind + Prometheus thật, Mảnh 4] Chuẩn bị của harness đo `kyverno-admission-real`:
 * values Helm sinh từ CHÍNH adapter Kyverno của sản phẩm và khoá đăng nhập registry của lượt.
 *
 *   tsx scripts/kyverno-values.ts values --public-key <cosign.pub> --out-dir <dir>
 *   tsx scripts/kyverno-values.ts htpasswd --out-dir <dir>
 *
 * `values` chạy `adapter.deploy` trên cụm giả của bộ hợp đồng (`domainContractEnv`) với
 * `signedImages` của lượt rồi đọc ConfigMap `<release>-values` — đúng mẫu `valuesOf`/`policiesOf`
 * trong `contract.test.ts` của adapter. Values vì thế là values sản phẩm thật, không phải một bản
 * chép tay có thể lệch. `CONTRACT_SYSTEM_NAMESPACE` là `udp-system` (kiểm trong test kèm theo) nên
 * danh sách miễn trừ nhúng trong values khớp namespace hệ thống của cụm đo.
 *
 * `htpasswd` sinh mật khẩu ngẫu nhiên của lượt và băm bcrypt cho zot: docs zot (mục htpasswd) nói
 * bcrypt là thuật toán DUY NHẤT zot nhận cho htpasswd, và `bcryptjs` đã là dependency của package
 * này (đường mật khẩu người dùng) nên không thêm dependency nào. Mật khẩu chỉ nằm trong tệp 0600
 * của lượt; script không in nó ra.
 */

export const KYVERNO_REPOSITORY = "kind-registry:5000/udp-e2e";
export const REGISTRY_USER = "udp-e2e";
export const REGISTRY_HOST = "kind-registry:5000";

/** Cấu hình adapter của lượt đo — đúng fixture của `contract.test.ts` (Audit, một bản sao) */
export const KYVERNO_CONFIG = {
  podSecurityStandard: "baseline",
  validationFailureAction: "Audit",
  replicas: 1,
} as const;

/**
 * Adapter Kyverno nạp `@udp/config` gốc (qua `adapter-base/helm.ts`), mà gốc đó parse env lúc nạp
 * module và ném khi thiếu biến. Harness chạy trên runner không có `.env`, và lượt deploy ở đây chỉ
 * chạm cụm GIẢ — không database, không mã hoá gì. Nên trước khi import động adapter, điền biến
 * còn thiếu bằng giá trị giả sinh ngẫu nhiên tại chỗ (không hard-code credential nào); biến đã có
 * sẵn trong môi trường (job test của CI) giữ nguyên.
 */
function ensureHarnessEnv(): void {
  const dummyDb = "postgresql://u:p@127.0.0.1:5432/db";
  const fill = (name: string, value: string): void => {
    if (process.env[name] === undefined) process.env[name] = value;
  };
  for (const name of [
    "DATABASE_URL",
    "DATABASE_URL_DIRECT",
    "DATABASE_URL_S1",
    "DATABASE_URL_S2",
    "DATABASE_URL_S3",
    "DATABASE_URL_S2_DIRECT",
    "DATABASE_URL_S3_DIRECT",
  ]) {
    fill(name, dummyDb);
  }
  fill("INTERNAL_SERVICE_SECRET", randomBytes(32).toString("hex"));
  fill("JWT_ACCESS_SECRET", randomBytes(32).toString("hex"));
  fill("JWT_REFRESH_SECRET", randomBytes(32).toString("hex"));
  fill("UDP_KEK_V1", randomBytes(32).toString("base64"));
  fill("FLAG_SERVICE_URL", "http://127.0.0.1:3002");
  fill("CORE_BACKEND_URL", "http://127.0.0.1:3001");
  fill("PROMETHEUS_URL", "http://127.0.0.1:9090");
  fill("CORS_ORIGIN", "http://127.0.0.1:5173");
  fill("NODE_ENV", "test");
}

async function fixture(): Promise<AdapterFixture> {
  const { HELM_IGNORED_PREFIXES, helmDriftMutations } =
    await import("../src/modules/adapter-base/contract-fixtures.js");
  return {
    validConfig: { ...KYVERNO_CONFIG },
    invalidConfigs: [
      { podSecurityStandard: "privileged" },
      { validationFailureAction: "Deny" },
    ],
    externalHosts: [],
    quotaDimensions: [],
    ignoredLabelPrefixes: HELM_IGNORED_PREFIXES,
    driftMutations: helmDriftMutations("udp-kyverno", {
      companions: ["udp-kyverno-policies"],
    }),
  };
}

export interface KyvernoClusterValues {
  engine: Record<string, unknown>;
  policies: Record<string, unknown>;
}

/** Values của hai release cho một PEM khoá công khai của lượt — đọc lại từ cụm giả sau `deploy` */
export async function kyvernoClusterValues(
  publicKeyPem: string,
): Promise<KyvernoClusterValues> {
  const signedImages: SignedImages = {
    repository: KYVERNO_REPOSITORY,
    publicKeys: [publicKeyPem],
    registryKind: "other",
  };
  ensureHarnessEnv();
  const adapter = (
    await import("../src/modules/policy-adapter/kyverno/index.js")
  ).default;
  const env = domainContractEnv(await fixture(), { signedImages });
  const result = await adapter.deploy(env.context(), { ...KYVERNO_CONFIG });
  if (result.status !== "SUCCESS") {
    throw new Error(
      `adapter Kyverno deploy không thành công trên cụm giả: ${JSON.stringify(result)}`,
    );
  }
  const client = await env.cluster.getClient("tooling");
  const valuesOf = async (
    releaseName: string,
  ): Promise<Record<string, unknown>> => {
    const cm = await client.read<{ values?: Record<string, unknown> }>("get", {
      apiVersion: "v1",
      kind: "ConfigMap",
      namespace: CONTRACT_SYSTEM_NAMESPACE,
      name: `${releaseName}-values`,
    });
    if (cm?.values === undefined) {
      throw new Error(`thiếu ConfigMap ${releaseName}-values sau deploy`);
    }
    return cm.values;
  };
  return {
    engine: await valuesOf("udp-kyverno"),
    policies: await valuesOf("udp-kyverno-policies"),
  };
}

/** Một dòng htpasswd bcrypt — định dạng `htpasswd -B` của zot (`$2a$`/`$2b$` đều qua bộ kiểm Go) */
export function htpasswdLine(username: string, password: string): string {
  return `${username}:${bcrypt.hashSync(password, 10)}`;
}

export interface RegistryCredentialFiles {
  htpasswd: string;
  passwordFile: string;
  dockerConfig: string;
}

/** Sinh mật khẩu của lượt và ghi htpasswd + dockerconfig (0600) vào thư mục lượt */
export function writeRegistryCredential(
  outDir: string,
): RegistryCredentialFiles {
  mkdirSync(outDir, { recursive: true });
  chmodSync(outDir, 0o700);
  const password = randomBytes(24).toString("base64url");
  const htpasswd = join(outDir, "htpasswd");
  const passwordFile = join(outDir, "registry-password.txt");
  const dockerConfig = join(outDir, "dockerconfig.json");
  writeFileSync(htpasswd, `${htpasswdLine(REGISTRY_USER, password)}\n`, {
    mode: 0o600,
  });
  chmodSync(htpasswd, 0o600);
  writeFileSync(passwordFile, password, { mode: 0o600 });
  chmodSync(passwordFile, 0o600);
  writeFileSync(
    dockerConfig,
    dockerConfigOf([
      { server: REGISTRY_HOST, username: REGISTRY_USER, password },
    ]),
    { mode: 0o600 },
  );
  chmodSync(dockerConfig, 0o600);
  return { htpasswd, passwordFile, dockerConfig };
}

function argValue(args: readonly string[], name: string): string {
  const at = args.indexOf(name);
  const value = at === -1 ? undefined : args[at + 1];
  if (value === undefined) throw new Error(`thiếu ${name} <giá trị>`);
  return value;
}

async function main(): Promise<void> {
  const [mode, ...args] = process.argv.slice(2);
  if (mode === "values") {
    const publicKeyPem = readFileSync(argValue(args, "--public-key"), "utf8");
    const outDir = argValue(args, "--out-dir");
    mkdirSync(outDir, { recursive: true });
    const values = await kyvernoClusterValues(publicKeyPem);
    for (const [file, body] of [
      ["udp-kyverno.values.json", values.engine],
      ["udp-kyverno-policies.values.json", values.policies],
    ] as const) {
      const path = join(outDir, file);
      writeFileSync(path, `${JSON.stringify(body, null, 2)}\n`, {
        mode: 0o600,
      });
      chmodSync(path, 0o600);
    }
    process.stdout.write(`values: ${outDir}\n`);
    return;
  }
  if (mode === "htpasswd") {
    const files = writeRegistryCredential(argValue(args, "--out-dir"));
    process.stdout.write(`htpasswd: ${files.htpasswd}\n`);
    return;
  }
  throw new Error(
    "chế độ: values --public-key <pem> --out-dir <dir> | htpasswd --out-dir <dir>",
  );
}

const invokedAsScript =
  process.argv[1]?.endsWith("kyverno-values.ts") === true ||
  process.argv[1]?.endsWith("kyverno-values.js") === true;
if (invokedAsScript) {
  await main();
}
