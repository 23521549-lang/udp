import { writeFileSync } from "node:fs";
import {
  CreateNetworkInterfaceCommand,
  CreateSubnetCommand,
  CreateVolumeCommand,
  CreateVpcCommand,
  DeleteInternetGatewayCommand,
  DeleteNatGatewayCommand,
  DeleteNetworkInterfaceCommand,
  DeleteRouteTableCommand,
  DeleteSecurityGroupCommand,
  DeleteSubnetCommand,
  DeleteTagsCommand,
  DeleteVolumeCommand,
  DeleteVpcCommand,
  DescribeAddressesCommand,
  DescribeAvailabilityZonesCommand,
  DescribeInternetGatewaysCommand,
  DescribeNatGatewaysCommand,
  DescribeNetworkInterfacesCommand,
  DescribeRouteTablesCommand,
  DescribeSecurityGroupsCommand,
  DescribeSubnetsCommand,
  DescribeTagsCommand,
  DescribeVolumesCommand,
  DescribeVpcsCommand,
  DetachInternetGatewayCommand,
  DisassociateRouteTableCommand,
  ReleaseAddressCommand,
} from "@aws-sdk/client-ec2";
import {
  CreateLoadBalancerCommand,
  DeleteLoadBalancerCommand,
  DescribeLoadBalancersCommand,
  DescribeTagsCommand as ElbDescribeTagsCommand,
  RemoveTagsCommand as ElbRemoveTagsCommand,
} from "@aws-sdk/client-elastic-load-balancing-v2";
import {
  DeleteClusterCommand,
  DeleteNodegroupCommand,
  DescribeClusterCommand,
  DescribeNodegroupCommand,
  ListClustersCommand,
  ListNodegroupsCommand,
  UntagResourceCommand,
} from "@aws-sdk/client-eks";
import {
  DeleteOpenIDConnectProviderCommand,
  DeleteRoleCommand,
  DetachRolePolicyCommand,
  ListAttachedRolePoliciesCommand,
  ListOpenIDConnectProvidersCommand,
  ListOpenIDConnectProviderTagsCommand,
  ListRolesCommand,
  ListRoleTagsCommand,
  UntagOpenIDConnectProviderCommand,
  UntagRoleCommand,
} from "@aws-sdk/client-iam";
import { GetCallerIdentityCommand } from "@aws-sdk/client-sts";
import {
  SecretBuffer,
  type CreatedResource,
  type CreatedResourceKind,
  type ResolvedCredential,
} from "@udp/adapter-core";
import type {
  CloudCallRecord,
  CloudControl,
  InjectedFaultClass,
} from "@udp/adapter-core/testing";
import { awsClientsFor, type AwsClients } from "../aws/clients.js";
import { aws } from "../aws/errors.js";
import { roleNameOf, UDP_IAM_PATH } from "../aws/resources/identity.js";
import { tagsFromList } from "../aws/tags.js";
import {
  applyMotoMiddleware,
  readCalls,
  readFaultState,
  writeFaultState,
} from "./moto-faults.js";

/**
 * [I31] `CloudControl` trên SDK AWS thật, trỏ vào emulator Moto — cửa hậu tác
 * động ngoài luồng của lưới khôi phục khi driver là `moto` (§13.2: "trên
 * emulator AWS nó là SDK cloud thật, nên thân test không đổi một dòng").
 *
 * Hai bộ client tách bạch: client của ADAPTER mang middleware bơm lỗi
 * (`moto-faults.ts`), client của CONTROL thì không — lời gọi của khách sửa
 * ngoài luồng không được đếm vào nhật ký của adapter và không được vấp lỗi đã
 * gài cho adapter.
 *
 * Giới hạn emulator đã đo (phân loại (b) của I31, probe 03/12/2026): Moto
 * không gỡ được tag của nodegroup (`UntagResource` trả
 * `ResourceNotFoundException`, tagging API trả "Service not yet supported")
 * nên `removeTag` cho kind đó ném `MotoEmulatorLimitError` tường minh thay vì
 * giả vờ đã gỡ. AWS thật hỗ trợ `eks:UntagResource` cho nodegroup.
 */

export class MotoEmulatorLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MotoEmulatorLimitError";
  }
}

export interface MotoConfig {
  endpoint: string;
  region: string;
}

/** Cấu hình emulator từ môi trường; endpoint/region có mặc định, credential thì không */
export function motoConfigFromEnv(
  env: Record<string, string | undefined>,
): MotoConfig {
  return {
    endpoint: env.UDP_EMULATOR_AWS_ENDPOINT ?? "http://127.0.0.1:5000",
    region: env.UDP_EMULATOR_AWS_REGION ?? "ap-southeast-1",
  };
}

/**
 * Credential emulator từ môi trường — fail-closed: thiếu là ném, không mặc
 * định. CI sinh ngẫu nhiên + mask; `accessKeyId` phải ≥ 16 ký tự vì
 * `awsSessionSchema` cưỡng chế, nên kiểm ngay ở đây với thông điệp rõ.
 *
 * Payload dựng từ hai chuỗi env, KHÔNG từ một object đã đưa cho SDK client:
 * SDK gắn thêm `$source` vào object credential nó nhận (đã đo 03/12/2026) và
 * schema strict sẽ từ chối payload đó.
 */
export function motoCredentialFromEnv(
  env: Record<string, string | undefined>,
): ResolvedCredential {
  const accessKeyId = env.UDP_EMULATOR_AWS_ACCESS_KEY_ID;
  const secretAccessKey = env.UDP_EMULATOR_AWS_SECRET_ACCESS_KEY;
  if (accessKeyId === undefined || secretAccessKey === undefined) {
    throw new Error(
      "driver moto cần UDP_EMULATOR_AWS_ACCESS_KEY_ID và UDP_EMULATOR_AWS_SECRET_ACCESS_KEY",
    );
  }
  if (accessKeyId.length < 16) {
    throw new Error(
      "UDP_EMULATOR_AWS_ACCESS_KEY_ID phải ≥ 16 ký tự (awsSessionSchema)",
    );
  }
  const payload = new SecretBuffer(
    JSON.stringify({ accessKeyId, secretAccessKey }),
  );
  return {
    provider: "aws",
    mode: "BYOC",
    authKind: "AWS_KEY",
    payload,
    expiresAt: new Date(Date.now() + 3_600_000),
    dispose: () => {
      payload.dispose();
    },
  };
}

export interface MotoControlOptions {
  endpoint: string;
  region: string;
  credential: ResolvedCredential;
  faultPath: string;
  callsPath: string;
  workerId: string;
}

export interface MotoControl extends CloudControl {
  /** Nhà máy client cho adapter: cùng credential/endpoint, CÓ middleware bơm lỗi */
  clientsFor(credential: ResolvedCredential, region: string): AwsClients;
  /** Xoá sạch emulator + trạng thái bơm lỗi (mỗi ô lưới một lượt) */
  reset(): Promise<void>;
}

const EC2_TAG_KINDS: readonly CreatedResourceKind[] = [
  "vpc",
  "subnet",
  "internet-gateway",
  "elastic-ip",
  "nat-gateway",
  "route-table",
  "security-group",
  "k8s-volume",
  "k8s-eni",
];

export function createMotoControl(options: MotoControlOptions): MotoControl {
  const clean = awsClientsFor(options.credential, options.region, {
    endpoint: options.endpoint,
  });
  let accountId: string | undefined;

  const clientsFor = (
    credential: ResolvedCredential,
    region: string,
  ): AwsClients => {
    const clients = awsClientsFor(credential, region, {
      endpoint: options.endpoint,
    });
    applyMotoMiddleware(
      [
        clients.ec2,
        clients.eks,
        clients.iam,
        clients.sts,
        clients.tagging,
        clients.elb,
      ],
      {
        faultPath: options.faultPath,
        callsPath: options.callsPath,
        workerId: options.workerId,
      },
    );
    return clients;
  };

  const account = async (): Promise<string> => {
    if (accountId === undefined) {
      const res = await aws(() =>
        clean.sts.send(new GetCallerIdentityCommand({})),
      );
      accountId = res.Account ?? "123456789012";
    }
    return accountId;
  };

  const discovered = (
    kind: CreatedResourceKind,
    id: string,
    tags: Record<string, string>,
    region: string = options.region,
  ): CreatedResource => ({
    kind,
    id,
    provider: "aws",
    region,
    createdAt: new Date().toISOString(),
    tags,
    ...(Object.keys(tags).some((k) => k.startsWith("kubernetes.io/cluster/")) &&
    tags["udp.key"] === undefined
      ? { managedByK8s: true }
      : {}),
  });

  /** Tag EC2 theo resource-id, một lượt DescribeTags cho mọi id */
  const ec2TagsById = async (): Promise<
    Map<string, Record<string, string>>
  > => {
    const res = await aws(() => clean.ec2.send(new DescribeTagsCommand({})));
    const map = new Map<string, Record<string, string>>();
    for (const tag of res.Tags ?? []) {
      if (tag.ResourceId === undefined || tag.Key === undefined) continue;
      const entry = map.get(tag.ResourceId) ?? {};
      entry[tag.Key] = tag.Value ?? "";
      map.set(tag.ResourceId, entry);
    }
    return map;
  };

  const listAll = async (): Promise<CreatedResource[]> => {
    const out: CreatedResource[] = [];
    const tagsById = await ec2TagsById();
    const tagsOf = (id: string | undefined): Record<string, string> =>
      id === undefined ? {} : (tagsById.get(id) ?? {});

    const vpcs = await aws(() => clean.ec2.send(new DescribeVpcsCommand({})));
    for (const v of vpcs.Vpcs ?? [])
      if (v.VpcId !== undefined)
        out.push(discovered("vpc", v.VpcId, tagsOf(v.VpcId)));
    const subnets = await aws(() =>
      clean.ec2.send(new DescribeSubnetsCommand({})),
    );
    for (const s of subnets.Subnets ?? [])
      if (s.SubnetId !== undefined)
        out.push(discovered("subnet", s.SubnetId, tagsOf(s.SubnetId)));
    const igws = await aws(() =>
      clean.ec2.send(new DescribeInternetGatewaysCommand({})),
    );
    for (const g of igws.InternetGateways ?? [])
      if (g.InternetGatewayId !== undefined)
        out.push(
          discovered(
            "internet-gateway",
            g.InternetGatewayId,
            tagsOf(g.InternetGatewayId),
          ),
        );
    const addrs = await aws(() =>
      clean.ec2.send(new DescribeAddressesCommand({})),
    );
    for (const a of addrs.Addresses ?? [])
      if (a.AllocationId !== undefined)
        out.push(
          discovered("elastic-ip", a.AllocationId, tagsFromList(a.Tags)),
        );
    const nats = await aws(() =>
      clean.ec2.send(new DescribeNatGatewaysCommand({})),
    );
    for (const n of nats.NatGateways ?? [])
      if (n.NatGatewayId !== undefined && n.State !== "deleted")
        out.push(
          discovered("nat-gateway", n.NatGatewayId, tagsFromList(n.Tags)),
        );
    const rtbs = await aws(() =>
      clean.ec2.send(new DescribeRouteTablesCommand({})),
    );
    for (const r of rtbs.RouteTables ?? [])
      if (r.RouteTableId !== undefined)
        out.push(
          discovered("route-table", r.RouteTableId, tagsOf(r.RouteTableId)),
        );
    const sgs = await aws(() =>
      clean.ec2.send(new DescribeSecurityGroupsCommand({})),
    );
    for (const g of sgs.SecurityGroups ?? [])
      if (g.GroupId !== undefined)
        out.push(discovered("security-group", g.GroupId, tagsOf(g.GroupId)));
    const vols = await aws(() =>
      clean.ec2.send(new DescribeVolumesCommand({})),
    );
    for (const v of vols.Volumes ?? [])
      if (v.VolumeId !== undefined)
        out.push(discovered("k8s-volume", v.VolumeId, tagsFromList(v.Tags)));
    const enis = await aws(() =>
      clean.ec2.send(new DescribeNetworkInterfacesCommand({})),
    );
    for (const e of enis.NetworkInterfaces ?? [])
      if (e.NetworkInterfaceId !== undefined)
        out.push(
          discovered("k8s-eni", e.NetworkInterfaceId, tagsFromList(e.TagSet)),
        );

    const lbs = await aws(() =>
      clean.elb.send(new DescribeLoadBalancersCommand({})),
    );
    for (const lb of lbs.LoadBalancers ?? []) {
      if (lb.LoadBalancerArn === undefined) continue;
      const t = await aws(() =>
        clean.elb.send(
          new ElbDescribeTagsCommand({
            ResourceArns: [lb.LoadBalancerArn as string],
          }),
        ),
      );
      out.push(
        discovered(
          "k8s-loadbalancer",
          lb.LoadBalancerArn,
          tagsFromList(t.TagDescriptions?.[0]?.Tags),
        ),
      );
    }

    let marker: string | undefined;
    do {
      const page = await aws(() =>
        clean.iam.send(
          new ListRolesCommand({
            PathPrefix: UDP_IAM_PATH,
            ...(marker === undefined ? {} : { Marker: marker }),
          }),
        ),
      );
      for (const role of page.Roles ?? []) {
        if (role.RoleName === undefined || role.Arn === undefined) continue;
        const t = await aws(() =>
          clean.iam.send(new ListRoleTagsCommand({ RoleName: role.RoleName })),
        );
        out.push(
          discovered("iam-role", role.Arn, tagsFromList(t.Tags), "global"),
        );
      }
      marker = page.IsTruncated === true ? page.Marker : undefined;
    } while (marker !== undefined);

    const oidcs = await aws(() =>
      clean.iam.send(new ListOpenIDConnectProvidersCommand({})),
    );
    for (const p of oidcs.OpenIDConnectProviderList ?? []) {
      if (p.Arn === undefined) continue;
      const t = await aws(() =>
        clean.iam.send(
          new ListOpenIDConnectProviderTagsCommand({
            OpenIDConnectProviderArn: p.Arn,
          }),
        ),
      );
      out.push(
        discovered("oidc-provider", p.Arn, tagsFromList(t.Tags), "global"),
      );
    }

    const clusterNames: string[] = [];
    let cToken: string | undefined;
    do {
      const page = await aws(() =>
        clean.eks.send(
          new ListClustersCommand(
            cToken === undefined ? {} : { nextToken: cToken },
          ),
        ),
      );
      clusterNames.push(...(page.clusters ?? []));
      cToken =
        page.nextToken === undefined || page.nextToken === ""
          ? undefined
          : page.nextToken;
    } while (cToken !== undefined);
    for (const name of clusterNames) {
      const described = await aws(() =>
        clean.eks.send(new DescribeClusterCommand({ name })),
      );
      out.push(discovered("cluster", name, described.cluster?.tags ?? {}));
      const ngs = await aws(() =>
        clean.eks.send(new ListNodegroupsCommand({ clusterName: name })),
      );
      for (const ngName of ngs.nodegroups ?? []) {
        const ng = await aws(() =>
          clean.eks.send(
            new DescribeNodegroupCommand({
              clusterName: name,
              nodegroupName: ngName,
            }),
          ),
        );
        out.push(
          discovered(
            "nodegroup",
            `${name}/${ngName}`,
            ng.nodegroup?.tags ?? {},
          ),
        );
      }
    }
    return out;
  };

  const findById = async (resourceId: string): Promise<CreatedResource> => {
    const all = await listAll();
    const hit = all.find((r) => r.id === resourceId);
    if (hit === undefined)
      throw new Error(
        `control: không thấy tài nguyên ${resourceId} trên emulator`,
      );
    return hit;
  };

  const removeTag = async (
    resourceId: string,
    tagKey: string,
  ): Promise<void> => {
    const target = await findById(resourceId);
    if (EC2_TAG_KINDS.includes(target.kind)) {
      await aws(() =>
        clean.ec2.send(
          new DeleteTagsCommand({
            Resources: [resourceId],
            Tags: [{ Key: tagKey }],
          }),
        ),
      );
      return;
    }
    switch (target.kind) {
      case "iam-role":
        await aws(() =>
          clean.iam.send(
            new UntagRoleCommand({
              RoleName: roleNameOf(resourceId),
              TagKeys: [tagKey],
            }),
          ),
        );
        return;
      case "oidc-provider":
        await aws(() =>
          clean.iam.send(
            new UntagOpenIDConnectProviderCommand({
              OpenIDConnectProviderArn: resourceId,
              TagKeys: [tagKey],
            }),
          ),
        );
        return;
      case "cluster": {
        const arn = `arn:aws:eks:${options.region}:${await account()}:cluster/${resourceId}`;
        await aws(() =>
          clean.eks.send(
            new UntagResourceCommand({ resourceArn: arn, tagKeys: [tagKey] }),
          ),
        );
        return;
      }
      case "k8s-loadbalancer":
        await aws(() =>
          clean.elb.send(
            new ElbRemoveTagsCommand({
              ResourceArns: [resourceId],
              TagKeys: [tagKey],
            }),
          ),
        );
        return;
      case "nodegroup":
        throw new MotoEmulatorLimitError(
          "Moto không gỡ được tag của nodegroup (UntagResource → ResourceNotFoundException; probe I31 F2) — giới hạn emulator (b), AWS thật hỗ trợ eks:UntagResource",
        );
      default:
        throw new Error(`control: removeTag chưa hỗ trợ kind ${target.kind}`);
    }
  };

  const deleteOutOfBand = async (resourceId: string): Promise<void> => {
    const target = await findById(resourceId);
    switch (target.kind) {
      case "subnet":
        await aws(() =>
          clean.ec2.send(new DeleteSubnetCommand({ SubnetId: resourceId })),
        );
        return;
      case "internet-gateway": {
        const described = await aws(() =>
          clean.ec2.send(
            new DescribeInternetGatewaysCommand({
              InternetGatewayIds: [resourceId],
            }),
          ),
        );
        for (const att of described.InternetGateways?.[0]?.Attachments ?? []) {
          if (att.VpcId !== undefined)
            await aws(() =>
              clean.ec2.send(
                new DetachInternetGatewayCommand({
                  InternetGatewayId: resourceId,
                  VpcId: att.VpcId,
                }),
              ),
            );
        }
        await aws(() =>
          clean.ec2.send(
            new DeleteInternetGatewayCommand({ InternetGatewayId: resourceId }),
          ),
        );
        return;
      }
      case "elastic-ip":
        await aws(() =>
          clean.ec2.send(
            new ReleaseAddressCommand({ AllocationId: resourceId }),
          ),
        );
        return;
      case "nat-gateway":
        await aws(() =>
          clean.ec2.send(
            new DeleteNatGatewayCommand({ NatGatewayId: resourceId }),
          ),
        );
        return;
      case "route-table": {
        const described = await aws(() =>
          clean.ec2.send(
            new DescribeRouteTablesCommand({ RouteTableIds: [resourceId] }),
          ),
        );
        for (const assoc of described.RouteTables?.[0]?.Associations ?? []) {
          if (
            assoc.Main !== true &&
            assoc.RouteTableAssociationId !== undefined
          ) {
            await aws(() =>
              clean.ec2.send(
                new DisassociateRouteTableCommand({
                  AssociationId: assoc.RouteTableAssociationId,
                }),
              ),
            );
          }
        }
        await aws(() =>
          clean.ec2.send(
            new DeleteRouteTableCommand({ RouteTableId: resourceId }),
          ),
        );
        return;
      }
      case "security-group":
        await aws(() =>
          clean.ec2.send(
            new DeleteSecurityGroupCommand({ GroupId: resourceId }),
          ),
        );
        return;
      case "vpc": {
        const subnets = await aws(() =>
          clean.ec2.send(
            new DescribeSubnetsCommand({
              Filters: [{ Name: "vpc-id", Values: [resourceId] }],
            }),
          ),
        );
        for (const s of subnets.Subnets ?? [])
          if (s.SubnetId !== undefined)
            await aws(() =>
              clean.ec2.send(new DeleteSubnetCommand({ SubnetId: s.SubnetId })),
            );
        const igws = await aws(() =>
          clean.ec2.send(
            new DescribeInternetGatewaysCommand({
              Filters: [{ Name: "attachment.vpc-id", Values: [resourceId] }],
            }),
          ),
        );
        for (const g of igws.InternetGateways ?? []) {
          if (g.InternetGatewayId === undefined) continue;
          await aws(() =>
            clean.ec2.send(
              new DetachInternetGatewayCommand({
                InternetGatewayId: g.InternetGatewayId,
                VpcId: resourceId,
              }),
            ),
          );
          await aws(() =>
            clean.ec2.send(
              new DeleteInternetGatewayCommand({
                InternetGatewayId: g.InternetGatewayId,
              }),
            ),
          );
        }
        await aws(() =>
          clean.ec2.send(new DeleteVpcCommand({ VpcId: resourceId })),
        );
        return;
      }
      case "iam-role": {
        const roleName = roleNameOf(resourceId);
        const attached = await aws(() =>
          clean.iam.send(
            new ListAttachedRolePoliciesCommand({ RoleName: roleName }),
          ),
        );
        for (const p of attached.AttachedPolicies ?? [])
          if (p.PolicyArn !== undefined)
            await aws(() =>
              clean.iam.send(
                new DetachRolePolicyCommand({
                  RoleName: roleName,
                  PolicyArn: p.PolicyArn,
                }),
              ),
            );
        await aws(() =>
          clean.iam.send(new DeleteRoleCommand({ RoleName: roleName })),
        );
        return;
      }
      case "oidc-provider":
        await aws(() =>
          clean.iam.send(
            new DeleteOpenIDConnectProviderCommand({
              OpenIDConnectProviderArn: resourceId,
            }),
          ),
        );
        return;
      case "cluster":
        await aws(() =>
          clean.eks.send(new DeleteClusterCommand({ name: resourceId })),
        );
        return;
      case "nodegroup": {
        const [clusterName, nodegroupName] = resourceId.split("/");
        await aws(() =>
          clean.eks.send(
            new DeleteNodegroupCommand({
              clusterName: clusterName ?? "",
              nodegroupName: nodegroupName ?? "",
            }),
          ),
        );
        return;
      }
      case "k8s-loadbalancer":
        await aws(() =>
          clean.elb.send(
            new DeleteLoadBalancerCommand({ LoadBalancerArn: resourceId }),
          ),
        );
        return;
      case "k8s-volume":
        await aws(() =>
          clean.ec2.send(new DeleteVolumeCommand({ VolumeId: resourceId })),
        );
        return;
      case "k8s-eni":
        await aws(() =>
          clean.ec2.send(
            new DeleteNetworkInterfaceCommand({
              NetworkInterfaceId: resourceId,
            }),
          ),
        );
        return;
      default:
        throw new Error(
          `control: deleteOutOfBand chưa hỗ trợ kind ${target.kind}`,
        );
    }
  };

  const seedNoise = async (projectId: string, owner: string): Promise<void> => {
    const tagSpec = (tags: Record<string, string>) => [
      {
        ResourceType: "vpc" as const,
        Tags: Object.entries(tags).map(([Key, Value]) => ({ Key, Value })),
      },
    ];
    await aws(() =>
      clean.ec2.send(
        new CreateVpcCommand({
          CidrBlock: "10.99.0.0/16",
          TagSpecifications: tagSpec({
            "udp.project": "99999999-9999-4999-8999-999999999999",
            "udp.key": "khac:NETWORK:vpc:vpc",
            "udp.owner": owner,
            "udp.managed": "true",
          }),
        }),
      ),
    );
    const customer = await aws(() =>
      clean.ec2.send(new CreateVpcCommand({ CidrBlock: "10.98.0.0/16" })),
    );
    const customerVpc = customer.Vpc?.VpcId;
    if (customerVpc !== undefined) {
      const azs = await aws(() =>
        clean.ec2.send(new DescribeAvailabilityZonesCommand({})),
      );
      const az = azs.AvailabilityZones?.[0]?.ZoneName;
      await aws(() =>
        clean.ec2.send(
          new CreateSubnetCommand({
            VpcId: customerVpc,
            CidrBlock: "10.98.1.0/24",
            ...(az === undefined ? {} : { AvailabilityZone: az }),
            TagSpecifications: [
              {
                ResourceType: "subnet",
                Tags: [
                  { Key: "udp.project", Value: projectId },
                  { Key: "udp.managed", Value: "false" },
                ],
              },
            ],
          }),
        ),
      );
    }
    // Nhiễu region khác: cùng credential, client region us-east-1
    const other = awsClientsFor(options.credential, "us-east-1", {
      endpoint: options.endpoint,
    });
    await aws(() =>
      other.ec2.send(
        new CreateVpcCommand({
          CidrBlock: "10.97.0.0/16",
          TagSpecifications: tagSpec({
            "udp.project": projectId,
            "udp.key": `${projectId}:NETWORK:vpc:vpc`,
            "udp.owner": owner,
            "udp.managed": "true",
          }),
        }),
      ),
    );
  };

  const seedK8sManaged = async (args: {
    kind: "k8s-loadbalancer" | "k8s-eni" | "k8s-volume";
    clusterName: string;
    attachedTo: string;
  }): Promise<CreatedResource> => {
    const tags = { [`kubernetes.io/cluster/${args.clusterName}`]: "owned" };
    const subnets = await aws(() =>
      clean.ec2.send(
        new DescribeSubnetsCommand({
          Filters: [{ Name: "vpc-id", Values: [args.attachedTo] }],
        }),
      ),
    );
    const subnet = subnets.Subnets?.[0];
    if (subnet?.SubnetId === undefined)
      throw new Error(
        `control: seedK8sManaged không thấy subnet nào của VPC ${args.attachedTo}`,
      );
    const subnetId = subnet.SubnetId;
    switch (args.kind) {
      case "k8s-loadbalancer": {
        const res = await aws(() =>
          clean.elb.send(
            new CreateLoadBalancerCommand({
              Name: `k8s-${args.clusterName}`.slice(0, 32),
              Subnets: [subnetId],
              Type: "network",
              Tags: Object.entries(tags).map(([Key, Value]) => ({
                Key,
                Value,
              })),
            }),
          ),
        );
        const arn = res.LoadBalancers?.[0]?.LoadBalancerArn;
        if (arn === undefined)
          throw new Error("control: CreateLoadBalancer không trả ARN");
        return discovered("k8s-loadbalancer", arn, tags);
      }
      case "k8s-eni": {
        const res = await aws(() =>
          clean.ec2.send(
            new CreateNetworkInterfaceCommand({
              SubnetId: subnet.SubnetId,
              TagSpecifications: [
                {
                  ResourceType: "network-interface",
                  Tags: Object.entries(tags).map(([Key, Value]) => ({
                    Key,
                    Value,
                  })),
                },
              ],
            }),
          ),
        );
        const id = res.NetworkInterface?.NetworkInterfaceId;
        if (id === undefined)
          throw new Error("control: CreateNetworkInterface không trả id");
        return discovered("k8s-eni", id, tags);
      }
      case "k8s-volume": {
        const res = await aws(() =>
          clean.ec2.send(
            new CreateVolumeCommand({
              AvailabilityZone: subnet.AvailabilityZone ?? `${options.region}a`,
              Size: 1,
              TagSpecifications: [
                {
                  ResourceType: "volume",
                  Tags: Object.entries(tags).map(([Key, Value]) => ({
                    Key,
                    Value,
                  })),
                },
              ],
            }),
          ),
        );
        const id = res.VolumeId;
        if (id === undefined)
          throw new Error("control: CreateVolume không trả id");
        return discovered("k8s-volume", id, tags);
      }
    }
  };

  return {
    clientsFor,
    async reset(): Promise<void> {
      const res = await fetch(`${options.endpoint}/moto-api/reset`, {
        method: "POST",
      });
      if (!res.ok) throw new Error(`moto reset trả ${String(res.status)}`);
      writeFaultState(options.faultPath, {
        faults: [],
        indeterminateWindow: false,
      });
      writeFileSync(options.callsPath, "");
    },
    removeTag,
    deleteOutOfBand,
    async failNthCall(
      kind: CreatedResourceKind,
      n: number,
      fault: InjectedFaultClass,
    ): Promise<void> {
      const state = readFaultState(options.faultPath);
      state.faults.push({ kind, n, fault, seen: 0 });
      writeFaultState(options.faultPath, state);
    },
    async setTagPropagationDelay(ms: number): Promise<void> {
      const state = readFaultState(options.faultPath);
      state.indeterminateWindow = ms > 0;
      writeFaultState(options.faultPath, state);
    },
    listAll,
    async calls(): Promise<CloudCallRecord[]> {
      return readCalls(options.callsPath);
    },
    seedNoise,
    seedK8sManaged,
  };
}
