import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CreateSubnetCommand,
  CreateVpcCommand,
  DescribeAvailabilityZonesCommand,
} from "@aws-sdk/client-ec2";
import { GetResourcesCommand } from "@aws-sdk/client-resource-groups-tagging-api";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { awsPlan } from "../../src/aws/plan.js";
import {
  createMotoControl,
  motoConfigFromEnv,
  motoCredentialFromEnv,
  MotoEmulatorLimitError,
  type MotoControl,
} from "../../src/testing/moto-control.js";
import {
  MOTO_FIXTURE,
  MOTO_FIXTURE_STEPS,
} from "../../src/testing/moto-fixture.js";

/**
 * [I31] Control trên emulator thật — chỉ chạy khi `UDP_EMULATOR_AWS_ENDPOINT`
 * đặt (job CI grid-moto và máy dev có Moto). Không có emulator thì bỏ qua có
 * chủ đích: cổng của mảnh này là lượt chạy trên Moto, không phải màu xanh giả.
 */

const HAS_MOTO = process.env.UDP_EMULATOR_AWS_ENDPOINT !== undefined;
const PROJECT = "11111111-1111-4111-8111-111111111111";

describe("moto-fixture — bảng viết tay khớp kế hoạch", () => {
  it("step của awsPlan đúng bảng fixture (lệch là đỏ)", () => {
    const planSteps = [...awsPlan.networkSteps, ...awsPlan.clusterSteps].map(
      (s) => `${s.phase}:${s.name}:${s.kind}`,
    );
    const fixtureSteps = MOTO_FIXTURE_STEPS.map(
      (s) => `${s.step}:${s.name}:${s.kind}`,
    );
    expect(planSteps).toEqual(fixtureSteps);
    expect(MOTO_FIXTURE.expectedStepCount).toBe(MOTO_FIXTURE_STEPS.length);
    expect(MOTO_FIXTURE.expectedResourceCount).toBe(MOTO_FIXTURE_STEPS.length);
  });
});

describe.skipIf(!HAS_MOTO)("moto-control — trên emulator thật", () => {
  let dir: string;
  let control: MotoControl;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "moto-control-"));
    const config = motoConfigFromEnv(process.env);
    control = createMotoControl({
      ...config,
      credential: motoCredentialFromEnv(process.env),
      faultPath: join(dir, "faults.json"),
      callsPath: join(dir, "calls.jsonl"),
      workerId: "w-control-test",
    });
    await control.reset();
  }, 120_000);

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("reset xong listAll không còn tài nguyên mang tag udp", async () => {
    const all = await control.listAll();
    expect(all.filter((r) => r.tags["udp.project"] !== undefined)).toEqual([]);
  }, 120_000);

  it("seedNoise: ba nhiễu cùng region thấy được, region khác không vào listAll", async () => {
    await control.seedNoise(PROJECT, "chu@vi-du.test");
    const all = await control.listAll();
    const tagged = all.filter((r) => r.tags["udp.project"] !== undefined);
    // other-project vpc + not-managed subnet; other-region vpc không thuộc region driver
    expect(tagged.map((r) => r.kind).sort()).toEqual(["subnet", "vpc"]);
    expect(all.some((r) => r.tags["udp.managed"] === "false")).toBe(true);
  }, 120_000);

  it("removeTag + deleteOutOfBand trên subnet thật", async () => {
    const clients = control.clientsFor(
      motoCredentialFromEnv(process.env),
      motoConfigFromEnv(process.env).region,
    );
    const vpc = await clients.ec2.send(
      new CreateVpcCommand({ CidrBlock: "10.50.0.0/16" }),
    );
    const vpcId = vpc.Vpc?.VpcId as string;
    const azs = await clients.ec2.send(
      new DescribeAvailabilityZonesCommand({}),
    );
    const subnet = await clients.ec2.send(
      new CreateSubnetCommand({
        VpcId: vpcId,
        CidrBlock: "10.50.1.0/24",
        AvailabilityZone: azs.AvailabilityZones?.[0]?.ZoneName,
        TagSpecifications: [
          {
            ResourceType: "subnet",
            Tags: [
              { Key: "udp.project", Value: PROJECT },
              { Key: "udp.key", Value: `${PROJECT}:NETWORK:subnet:subnet-x` },
            ],
          },
        ],
      }),
    );
    const subnetId = subnet.Subnet?.SubnetId as string;

    await control.removeTag(subnetId, "udp.key");
    const afterRemove = (await control.listAll()).find(
      (r) => r.id === subnetId,
    );
    expect(afterRemove?.tags["udp.key"]).toBeUndefined();
    expect(afterRemove?.tags["udp.project"]).toBe(PROJECT);

    await control.deleteOutOfBand(subnetId);
    expect((await control.listAll()).some((r) => r.id === subnetId)).toBe(
      false,
    );
  }, 180_000);

  it("failNthCall qua clientsFor: lần 1 throttle, lần 2 qua, calls ghi đủ", async () => {
    await control.reset();
    const config = motoConfigFromEnv(process.env);
    const clients = control.clientsFor(
      motoCredentialFromEnv(process.env),
      config.region,
    );
    await control.failNthCall("vpc", 1, "throttle");
    await expect(
      clients.ec2.send(new CreateVpcCommand({ CidrBlock: "10.51.0.0/16" })),
    ).rejects.toMatchObject({ name: "RequestLimitExceeded" });
    await expect(
      clients.ec2.send(new CreateVpcCommand({ CidrBlock: "10.51.0.0/16" })),
    ).resolves.toBeDefined();
    const calls = await control.calls();
    expect(
      calls.filter((c) => c.verb === "create" && c.kind === "vpc"),
    ).toHaveLength(2);
  }, 180_000);

  it("cửa sổ indeterminate: GetResources bị throttle tới khi tắt", async () => {
    const config = motoConfigFromEnv(process.env);
    const clients = control.clientsFor(
      motoCredentialFromEnv(process.env),
      config.region,
    );
    await control.setTagPropagationDelay(3_600_000);
    await expect(
      clients.tagging.send(new GetResourcesCommand({})),
    ).rejects.toMatchObject({ name: "RequestLimitExceeded" });
    await control.setTagPropagationDelay(0);
    await expect(
      clients.tagging.send(new GetResourcesCommand({})),
    ).resolves.toBeDefined();
  }, 180_000);

  it("seedK8sManaged ba kind đều mang dấu managedByK8s trong listAll", async () => {
    const clients = control.clientsFor(
      motoCredentialFromEnv(process.env),
      motoConfigFromEnv(process.env).region,
    );
    const vpc = await clients.ec2.send(
      new CreateVpcCommand({ CidrBlock: "10.52.0.0/16" }),
    );
    const vpcId = vpc.Vpc?.VpcId as string;
    const azs = await clients.ec2.send(
      new DescribeAvailabilityZonesCommand({}),
    );
    await clients.ec2.send(
      new CreateSubnetCommand({
        VpcId: vpcId,
        CidrBlock: "10.52.1.0/24",
        AvailabilityZone: azs.AvailabilityZones?.[0]?.ZoneName,
      }),
    );

    const lb = await control.seedK8sManaged({
      kind: "k8s-loadbalancer",
      clusterName: "udp-test",
      attachedTo: vpcId,
    });
    const eni = await control.seedK8sManaged({
      kind: "k8s-eni",
      clusterName: "udp-test",
      attachedTo: vpcId,
    });
    const vol = await control.seedK8sManaged({
      kind: "k8s-volume",
      clusterName: "udp-test",
      attachedTo: vpcId,
    });
    const all = await control.listAll();
    for (const seeded of [lb, eni, vol]) {
      const found = all.find((r) => r.id === seeded.id);
      expect(found?.managedByK8s, seeded.id).toBe(true);
    }
  }, 240_000);

  it("removeTag nodegroup ném giới hạn emulator tường minh (nodegroup thật)", async () => {
    const config = motoConfigFromEnv(process.env);
    const clients = control.clientsFor(
      motoCredentialFromEnv(process.env),
      config.region,
    );
    const vpc = await clients.ec2.send(
      new CreateVpcCommand({ CidrBlock: "10.53.0.0/16" }),
    );
    const vpcId = vpc.Vpc?.VpcId as string;
    const azs = await clients.ec2.send(
      new DescribeAvailabilityZonesCommand({}),
    );
    const subnetIds: string[] = [];
    for (const [i, az] of (azs.AvailabilityZones ?? []).slice(0, 2).entries()) {
      const s = await clients.ec2.send(
        new CreateSubnetCommand({
          VpcId: vpcId,
          CidrBlock: `10.53.${String(i + 1)}.0/24`,
          AvailabilityZone: az.ZoneName,
        }),
      );
      subnetIds.push(s.Subnet?.SubnetId as string);
    }
    const { CreateRoleCommand, AttachRolePolicyCommand } =
      await import("@aws-sdk/client-iam");
    const { CreateClusterCommand, CreateNodegroupCommand } =
      await import("@aws-sdk/client-eks");
    const trust = (service: string) =>
      JSON.stringify({
        Version: "2012-10-17",
        Statement: [
          {
            Effect: "Allow",
            Principal: { Service: service },
            Action: "sts:AssumeRole",
          },
        ],
      });
    const clusterRole = await clients.iam.send(
      new CreateRoleCommand({
        RoleName: "udp-test-cluster-role",
        Path: "/udp/",
        AssumeRolePolicyDocument: trust("eks.amazonaws.com"),
      }),
    );
    await clients.iam.send(
      new AttachRolePolicyCommand({
        RoleName: "udp-test-cluster-role",
        PolicyArn: "arn:aws:iam::aws:policy/AmazonEKSClusterPolicy",
      }),
    );
    const nodeRole = await clients.iam.send(
      new CreateRoleCommand({
        RoleName: "udp-test-node-role",
        Path: "/udp/",
        AssumeRolePolicyDocument: trust("ec2.amazonaws.com"),
      }),
    );
    await clients.iam.send(
      new AttachRolePolicyCommand({
        RoleName: "udp-test-node-role",
        PolicyArn: "arn:aws:iam::aws:policy/AmazonEKSWorkerNodePolicy",
      }),
    );

    await clients.eks.send(
      new CreateClusterCommand({
        name: "udp-test-cluster",
        roleArn: clusterRole.Role?.Arn as string,
        resourcesVpcConfig: { subnetIds },
        tags: {
          "udp.project": PROJECT,
          "udp.key": `${PROJECT}:CLUSTER:cluster:cluster`,
        },
      }),
    );
    await clients.eks.send(
      new CreateNodegroupCommand({
        clusterName: "udp-test-cluster",
        nodegroupName: "udp-test-ng",
        nodeRole: nodeRole.Role?.Arn as string,
        subnets: subnetIds,
        scalingConfig: { desiredSize: 1, minSize: 1, maxSize: 2 },
        tags: {
          "udp.project": PROJECT,
          "udp.key": `${PROJECT}:CLUSTER:nodegroup:nodegroup`,
        },
      }),
    );

    await expect(
      control.removeTag("udp-test-cluster/udp-test-ng", "udp.key"),
    ).rejects.toBeInstanceOf(MotoEmulatorLimitError);
    // Cluster thì gỡ được (EKS UntagResource hỗ trợ cluster trên Moto)
    await control.removeTag("udp-test-cluster", "udp.key");
    const cluster = (await control.listAll()).find((r) => r.kind === "cluster");
    expect(cluster?.tags["udp.key"]).toBeUndefined();
  }, 300_000);
});
