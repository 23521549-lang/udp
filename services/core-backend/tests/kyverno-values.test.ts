import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONTRACT_SYSTEM_NAMESPACE } from "@udp/adapter-core/testing";
import bcrypt from "bcryptjs";
import { describe, expect, it } from "vitest";
import {
  htpasswdLine,
  KYVERNO_REPOSITORY,
  kyvernoClusterValues,
  REGISTRY_HOST,
  REGISTRY_USER,
  writeRegistryCredential,
} from "../scripts/kyverno-values.js";

/**
 * [Mảnh 4] Values Helm của cụm đo Kyverno phải là values của CHÍNH adapter: một ImageValidatingPolicy
 * với mọi trường mà cổng M4 đọc lại từ cụm, và danh sách miễn trừ theo `udp-system`. htpasswd phải
 * là bcrypt (thuật toán duy nhất zot nhận) và mật khẩu không lộ ngoài tệp 0600 của lượt.
 */

const PEM = [
  "-----BEGIN PUBLIC KEY-----",
  "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEa",
  "-----END PUBLIC KEY-----",
  "",
].join("\n");

describe("kyverno-values: values sinh từ adapter", () => {
  it("CONTRACT_SYSTEM_NAMESPACE là udp-system — miễn trừ trong values khớp cụm đo", () => {
    expect(CONTRACT_SYSTEM_NAMESPACE).toBe("udp-system");
  });

  it("hai release có values; engine một bản sao admission", async () => {
    const values = await kyvernoClusterValues(PEM);
    expect(values.engine).toMatchObject({
      admissionController: { replicas: 1 },
    });
    expect(values.policies).toMatchObject({
      policyType: "ValidatingPolicy",
      podSecurityStandard: "baseline",
      validationFailureAction: "Audit",
      failurePolicy: "Ignore",
      vpolExclude: {
        excludeNamespaces: ["udp-system", "kube-system", "udp-build"],
      },
    });
  });

  it("customPolicies đúng một policy với các trường cổng M4 đọc lại", async () => {
    const values = await kyvernoClusterValues(PEM);
    const policies = values.policies["customPolicies"] as Record<
      string,
      unknown
    >[];
    expect(policies).toHaveLength(1);
    const policy = policies[0] as {
      metadata: { name: string };
      spec: {
        validationConfigurations: Record<string, unknown>;
        credentials: { secrets: string[] };
        matchConstraints: {
          namespaceSelector: {
            matchExpressions: { key: string; operator: string }[];
          };
        };
        matchImageReferences: { glob: string }[];
        attestors: { cosign: { key: { data: string } } }[];
      };
    };
    expect(policy.metadata.name).toBe("udp-require-signed-images");
    expect(policy.spec.validationConfigurations).toEqual({
      required: true,
      verifyDigest: true,
      mutateDigest: false,
    });
    expect(policy.spec.credentials.secrets).toEqual(["udp-registry-pull"]);
    expect(
      policy.spec.matchConstraints.namespaceSelector.matchExpressions,
    ).toEqual([{ key: "udp.environment", operator: "Exists" }]);
    expect(policy.spec.matchImageReferences.map((r) => r.glob)).toEqual([
      KYVERNO_REPOSITORY,
      `${KYVERNO_REPOSITORY}:*`,
      `${KYVERNO_REPOSITORY}@*`,
    ]);
    expect(policy.spec.attestors[0]?.cosign.key.data).toBe(PEM);
  });
});

describe("kyverno-values: khoá registry của lượt", () => {
  it("htpasswd là bcrypt và kiểm lại được bằng mật khẩu", () => {
    const line = htpasswdLine(REGISTRY_USER, "mat-khau-luot-nay");
    const [user, hash] = line.split(":", 2);
    expect(user).toBe(REGISTRY_USER);
    expect(hash).toMatch(/^\$2[aby]\$/);
    expect(bcrypt.compareSync("mat-khau-luot-nay", hash ?? "")).toBe(true);
    expect(bcrypt.compareSync("sai-mat-khau", hash ?? "")).toBe(false);
  });

  it("ghi htpasswd, mật khẩu và dockerconfig ở quyền 0600, server đúng chuỗi registry", () => {
    const dir = mkdtempSync(join(tmpdir(), "udp-kyverno-values-test-"));
    try {
      const files = writeRegistryCredential(dir);
      for (const file of [
        files.htpasswd,
        files.passwordFile,
        files.dockerConfig,
      ]) {
        expect(statSync(file).mode & 0o777).toBe(0o600);
      }
      const password = readFileSync(files.passwordFile, "utf8");
      expect(password.length).toBeGreaterThanOrEqual(24);
      const hash = readFileSync(files.htpasswd, "utf8").trim().split(":")[1];
      expect(bcrypt.compareSync(password, hash ?? "")).toBe(true);
      const config = JSON.parse(readFileSync(files.dockerConfig, "utf8")) as {
        auths: Record<string, { username: string; auth: string }>;
      };
      expect(Object.keys(config.auths)).toEqual([REGISTRY_HOST]);
      expect(config.auths[REGISTRY_HOST]?.username).toBe(REGISTRY_USER);
      expect(
        Buffer.from(config.auths[REGISTRY_HOST]?.auth ?? "", "base64").toString(
          "utf8",
        ),
      ).toBe(`${REGISTRY_USER}:${password}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
