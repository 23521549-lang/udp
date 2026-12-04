import { DescribeAddressesCommand } from "@aws-sdk/client-ec2";
import {
  DescribeClusterCommand,
  DescribeNodegroupCommand,
  ListClustersCommand,
  ListNodegroupsCommand,
} from "@aws-sdk/client-eks";
import {
  ListOpenIDConnectProvidersCommand,
  ListOpenIDConnectProviderTagsCommand,
  ListRolesCommand,
  ListRoleTagsCommand,
} from "@aws-sdk/client-iam";
import { GetResourcesCommand } from "@aws-sdk/client-resource-groups-tagging-api";
import {
  parseIdempotencyKey,
  type CreatedResource,
  type CreatedResourceKind,
} from "@udp/adapter-core";
import type { AwsClients } from "./clients.js";
import { parseArn } from "./arn.js";
import { aws, awsOrNull } from "./errors.js";
import { UDP_IAM_PATH } from "./resources/identity.js";
import { tagsFromList } from "./tags.js";

/**
 * Tìm tài nguyên theo tag, ĐỦ mọi trang. Lỗi ở bất kỳ trang nào là ném — một danh sách
 * thiếu trang trông giống hệt "cloud không có gì", và runner sẽ tạo lại (§4.2 v4.10).
 *
 * Bốn nguồn: Resource Groups Tagging API (EC2, ELB — theo region), IAM (toàn cục, quét
 * trong path `/udp/`), EKS-native (cluster/nodegroup qua List + Describe của chính
 * EKS) và EC2-native cho elastic-ip (`DescribeAddresses`, tag nằm ngay trong đáp án).
 * EKS-native là nguồn duy nhất cho hai kind EKS: tagging API nhất quán cuối nên
 * một tag vừa gắn có thể chưa thấy (cửa sổ K2b), còn Describe trả tag ngay; emulator
 * Moto cũng không gom EKS vào chỉ mục tagging (probe I31 03/12/2026). Elastic-ip
 * hỏi cả hai nguồn EC2 và khử trùng theo id: tagging API là nguồn chính trên AWS
 * thật, còn `DescribeAddresses` nhất quán mạnh và là đường duy nhất emulator Moto
 * chỉ mục được EIP (probe I31 04/12/2026: GetResources trả [] cho EIP đã gắn tag).
 */

const IAM_KINDS: readonly CreatedResourceKind[] = ["iam-role", "oidc-provider"];
const EKS_KINDS: readonly CreatedResourceKind[] = ["cluster", "nodegroup"];

/** `createdAt` của tài nguyên TÌM THẤY: API tag không trả thời điểm tạo, nên là lúc phát hiện */
const discovered = (
  kind: CreatedResourceKind,
  id: string,
  region: string,
  tags: Record<string, string>,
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

async function fromTaggingApi(
  c: AwsClients,
  region: string,
  key: string,
  value: string,
): Promise<CreatedResource[]> {
  const out: CreatedResource[] = [];
  let token: string | undefined;
  do {
    const page = await aws(() =>
      c.tagging.send(
        new GetResourcesCommand({
          TagFilters: [{ Key: key, Values: [value] }],
          ...(token === undefined ? {} : { PaginationToken: token }),
        }),
      ),
    );
    for (const mapping of page.ResourceTagMappingList ?? []) {
      const parsed =
        mapping.ResourceARN === undefined
          ? null
          : parseArn(mapping.ResourceARN);
      if (parsed === null) continue;
      out.push(
        discovered(
          parsed.kind,
          parsed.id,
          parsed.region === "" ? region : parsed.region,
          tagsFromList(mapping.Tags),
        ),
      );
    }
    token =
      page.PaginationToken === undefined || page.PaginationToken === ""
        ? undefined
        : page.PaginationToken;
  } while (token !== undefined);
  return out;
}

/**
 * Nguồn EKS-native: liệt kê mọi cluster (đủ trang), Describe từng cluster và từng
 * nodegroup để đọc tag. Describe trả not-found nghĩa là tài nguyên vừa bị xoá giữa
 * chừng quét — bỏ qua; lỗi khác ném lên (lookup thành indeterminate, không vắng giả).
 * `ListNodegroups` trên cluster vừa bị xoá cũng not-found ⇒ bỏ qua cụm đó.
 */
async function fromEksNative(
  c: AwsClients,
  region: string,
  key: string,
  value: string,
): Promise<CreatedResource[]> {
  const out: CreatedResource[] = [];
  const clusterNames: string[] = [];
  let clusterToken: string | undefined;
  do {
    const page = await aws(() =>
      c.eks.send(
        new ListClustersCommand(
          clusterToken === undefined ? {} : { nextToken: clusterToken },
        ),
      ),
    );
    clusterNames.push(...(page.clusters ?? []));
    clusterToken =
      page.nextToken === undefined || page.nextToken === ""
        ? undefined
        : page.nextToken;
  } while (clusterToken !== undefined);

  for (const clusterName of clusterNames) {
    const described = await awsOrNull(() =>
      c.eks.send(new DescribeClusterCommand({ name: clusterName })),
    );
    if (described?.cluster !== undefined) {
      const tags = described.cluster.tags ?? {};
      if (tags[key] === value)
        out.push(discovered("cluster", clusterName, region, tags));
    }
    let ngToken: string | undefined;
    do {
      const page = await awsOrNull(() =>
        c.eks.send(
          new ListNodegroupsCommand({
            clusterName,
            ...(ngToken === undefined ? {} : { nextToken: ngToken }),
          }),
        ),
      );
      if (page === null) break;
      for (const ngName of page.nodegroups ?? []) {
        const ng = await awsOrNull(() =>
          c.eks.send(
            new DescribeNodegroupCommand({
              clusterName,
              nodegroupName: ngName,
            }),
          ),
        );
        if (ng?.nodegroup === undefined) continue;
        const tags = ng.nodegroup.tags ?? {};
        if (tags[key] === value)
          out.push(
            discovered("nodegroup", `${clusterName}/${ngName}`, region, tags),
          );
      }
      ngToken =
        page.nextToken === undefined || page.nextToken === ""
          ? undefined
          : page.nextToken;
    } while (ngToken !== undefined);
  }
  return out;
}

/**
 * Nguồn EC2-native cho elastic-ip: `DescribeAddresses` liệt kê mọi EIP của region
 * kèm tag ngay trong đáp án, lọc theo tag phía client. API không phân trang — số
 * EIP một tài khoản nhỏ (giới hạn mặc định 5/region) nên một lời gọi là đủ. Lỗi
 * ném lên như mọi nguồn khác: một danh sách thiếu trông giống "cloud rỗng".
 */
async function fromEipNative(
  c: AwsClients,
  region: string,
  key: string,
  value: string,
): Promise<CreatedResource[]> {
  const page = await aws(() => c.ec2.send(new DescribeAddressesCommand({})));
  const out: CreatedResource[] = [];
  for (const address of page.Addresses ?? []) {
    const id = address.AllocationId;
    if (id === undefined) continue;
    const tags = tagsFromList(address.Tags);
    if (tags[key] === value)
      out.push(discovered("elastic-ip", id, region, tags));
  }
  return out;
}

async function iamRoles(
  c: AwsClients,
  key: string,
  value: string,
): Promise<CreatedResource[]> {
  const out: CreatedResource[] = [];
  let marker: string | undefined;
  do {
    const page = await aws(() =>
      c.iam.send(
        new ListRolesCommand({
          PathPrefix: UDP_IAM_PATH,
          ...(marker === undefined ? {} : { Marker: marker }),
        }),
      ),
    );
    for (const role of page.Roles ?? []) {
      const roleName = role.RoleName;
      const arn = role.Arn;
      if (roleName === undefined || arn === undefined) continue;
      const tags = await aws(() =>
        c.iam.send(new ListRoleTagsCommand({ RoleName: roleName })),
      );
      const map = tagsFromList(tags.Tags);
      if (map[key] === value)
        out.push(discovered("iam-role", arn, "global", map));
    }
    marker = page.IsTruncated === true ? page.Marker : undefined;
  } while (marker !== undefined);
  return out;
}

async function oidcProviders(
  c: AwsClients,
  key: string,
  value: string,
): Promise<CreatedResource[]> {
  const list = await aws(() =>
    c.iam.send(new ListOpenIDConnectProvidersCommand({})),
  );
  const out: CreatedResource[] = [];
  for (const provider of list.OpenIDConnectProviderList ?? []) {
    const arn = provider.Arn;
    if (arn === undefined) continue;
    const tags = await aws(() =>
      c.iam.send(
        new ListOpenIDConnectProviderTagsCommand({
          OpenIDConnectProviderArn: arn,
        }),
      ),
    );
    const map = tagsFromList(tags.Tags);
    if (map[key] === value) {
      out.push(discovered("oidc-provider", arn, "global", map));
    }
  }
  return out;
}

/**
 * Tra theo `udp.key` biết trước kind (khoá chứa kind) ⇒ chỉ hỏi đúng một nguồn; tra theo
 * khoá khác (`udp.project`) ⇒ hỏi cả ba nguồn. Ở lượt quét toàn cục, hai kind EKS lấy từ
 * nguồn EKS-native (Describe là sự thật hiện tại) và bị loại khỏi kết quả tagging API —
 * tagging nhất quán cuối có thể trả bản cũ hoặc thiếu, và trùng lặp hai nguồn làm sổ
 * dựng lại đếm hai lần.
 */
export async function findAwsByTag(
  c: AwsClients,
  region: string,
  key: string,
  value: string,
): Promise<CreatedResource[]> {
  const kind = key === "udp.key" ? parseIdempotencyKey(value)?.kind : undefined;
  const wantsIam = kind === undefined || IAM_KINDS.includes(kind);
  const wantsEks = kind === undefined || EKS_KINDS.includes(kind);
  const wantsEip = kind === undefined || kind === "elastic-ip";
  const wantsTagging =
    kind === undefined ||
    (!IAM_KINDS.includes(kind) && !EKS_KINDS.includes(kind));
  const found: CreatedResource[] = [];
  if (wantsTagging) {
    const tagged = await fromTaggingApi(c, region, key, value);
    found.push(
      ...(kind === undefined
        ? tagged.filter((r) => !EKS_KINDS.includes(r.kind))
        : tagged),
    );
  }
  if (wantsEip) found.push(...(await fromEipNative(c, region, key, value)));
  if (wantsEks) found.push(...(await fromEksNative(c, region, key, value)));
  if (wantsIam && (kind === undefined || kind === "iam-role")) {
    found.push(...(await iamRoles(c, key, value)));
  }
  if (wantsIam && (kind === undefined || kind === "oidc-provider")) {
    found.push(...(await oidcProviders(c, key, value)));
  }
  // Elastic-ip có thể xuất hiện ở cả tagging API lẫn nguồn EC2-native (AWS thật):
  // khử trùng theo kind:id để sổ dựng lại không đếm hai lần.
  const seen = new Set<string>();
  return found.filter((r) => {
    const dedupeKey = `${r.kind}:${r.id}`;
    if (seen.has(dedupeKey)) return false;
    seen.add(dedupeKey);
    return true;
  });
}
