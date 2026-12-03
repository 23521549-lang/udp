import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  motoMiddleware,
  readCalls,
  readFaultState,
  writeFaultState,
} from "../../src/testing/moto-faults.js";

/**
 * [I31] Bơm lỗi phía driver — kiểm thuần, không cần emulator: middleware là một
 * hàm (next) => (args), nên mọi tính chất của nó kiểm được bằng next giả.
 */

const schema = (command: string) => [9, "com.amazonaws.ec2", command, 0];

describe("moto-faults — bơm lỗi phía driver", () => {
  let dir: string;
  let faultPath: string;
  let callsPath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "moto-faults-"));
    faultPath = join(dir, "faults.json");
    callsPath = join(dir, "calls.jsonl");
    writeFaultState(faultPath, { faults: [], indeterminateWindow: false });
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const run = async (
    command: string,
    input: unknown = {},
    next: () => Promise<string> = () => Promise.resolve("ok"),
  ): Promise<string> => {
    const mw = motoMiddleware({ faultPath, callsPath, workerId: "w-test" });
    return mw(next as never)({ schema: schema(command), input } as never);
  };

  it("không gài lỗi thì lời gọi đi qua và được ghi nhật ký", async () => {
    await expect(
      run("CreateVpc", {
        TagSpecifications: [
          { Tags: [{ Key: "udp.key", Value: "p:NETWORK:vpc:vpc" }] },
        ],
      }),
    ).resolves.toBe("ok");
    const calls = readCalls(callsPath);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      verb: "create",
      kind: "vpc",
      workerId: "w-test",
      idempotencyKey: "p:NETWORK:vpc:vpc",
    });
  });

  it("failNthCall permanent4xx: lần thứ n ném NatGatewayLimitExceeded, lần sau qua", async () => {
    writeFaultState(faultPath, {
      faults: [{ kind: "nat-gateway", n: 1, fault: "permanent4xx", seen: 0 }],
      indeterminateWindow: false,
    });
    await expect(run("CreateNatGateway")).rejects.toMatchObject({
      name: "NatGatewayLimitExceeded",
      $metadata: { httpStatusCode: 400 },
    });
    await expect(run("CreateNatGateway")).resolves.toBe("ok");
  });

  it("bộ đếm sống qua thực thể middleware khác (cha gài, con vấp, cha đi tiếp)", async () => {
    writeFaultState(faultPath, {
      faults: [{ kind: "vpc", n: 2, fault: "throttle", seen: 0 }],
      indeterminateWindow: false,
    });
    await expect(run("CreateVpc")).resolves.toBe("ok");
    // Thực thể mới = tiến trình khác đọc cùng file
    await expect(run("CreateVpc")).rejects.toMatchObject({
      name: "RequestLimitExceeded",
    });
    await expect(run("CreateVpc")).resolves.toBe("ok");
    expect(readFaultState(faultPath).faults[0]?.seen).toBe(3);
  });

  it("commit-then-timeout: next ĐÃ chạy rồi mới ném RequestTimeout", async () => {
    writeFaultState(faultPath, {
      faults: [{ kind: "subnet", n: 1, fault: "commit-then-timeout", seen: 0 }],
      indeterminateWindow: false,
    });
    let executed = false;
    await expect(
      run("CreateSubnet", {}, () => {
        executed = true;
        return Promise.resolve("ok");
      }),
    ).rejects.toMatchObject({ name: "RequestTimeout" });
    expect(executed).toBe(true);
  });

  it("transient5xx ném InternalError 500; throttle ném RequestLimitExceeded", async () => {
    writeFaultState(faultPath, {
      faults: [{ kind: "vpc", n: 1, fault: "transient5xx", seen: 0 }],
      indeterminateWindow: false,
    });
    await expect(run("CreateVpc")).rejects.toMatchObject({
      name: "InternalError",
      $metadata: { httpStatusCode: 500 },
    });
  });

  it("cửa sổ indeterminate: tra cứu theo tag bị throttle, tạo và describe-by-id không", async () => {
    writeFaultState(faultPath, { faults: [], indeterminateWindow: true });
    await expect(run("GetResources")).rejects.toMatchObject({
      name: "RequestLimitExceeded",
    });
    await expect(run("ListClusters")).rejects.toMatchObject({
      name: "RequestLimitExceeded",
    });
    await expect(run("DescribeVpcs")).resolves.toBe("ok");
    await expect(run("CreateVpc")).resolves.toBe("ok");
  });

  it("lệnh không phải create không bị đếm vào failNthCall", async () => {
    writeFaultState(faultPath, {
      faults: [{ kind: "vpc", n: 1, fault: "permanent4xx", seen: 0 }],
      indeterminateWindow: false,
    });
    await expect(run("DescribeVpcs")).resolves.toBe("ok");
    await expect(run("CreateVpc")).rejects.toMatchObject({
      name: "InvalidParameterValue",
    });
  });
});
