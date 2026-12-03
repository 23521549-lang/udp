import type { CreatedResourceKind } from "@udp/adapter-core";
import type { CloudFixture } from "@udp/adapter-core/testing";

/**
 * [I31] Hằng số kỳ vọng của lưới trên emulator AWS — **viết tay** từ §4.2, không
 * suy từ `awsPlan` (luật O-1 của fixture sim: kỳ vọng suy từ hiện thực thì một
 * adapter khai thiếu step vẫn xanh). Một test đơn vị đối chiếu bảng này với
 * `awsPlan` để lệch là test đỏ, nhưng bảng này là phía viết tay của phép đối
 * chiếu — sửa plan mà không sửa bảng thì đỏ, đúng ý định.
 *
 * Mười sáu step: mười NETWORK (VPC, bốn subnet hai tầng, IGW, EIP, NAT, hai
 * route table) và sáu CLUSTER (SG, hai IAM role, cluster, OIDC, nodegroup).
 */

export const MOTO_FIXTURE_STEPS: readonly {
  name: string;
  kind: CreatedResourceKind;
  step: "NETWORK" | "CLUSTER";
  dependsOn?: string;
}[] = [
  { name: "vpc", kind: "vpc", step: "NETWORK" },
  {
    name: "subnet-public-a",
    kind: "subnet",
    step: "NETWORK",
    dependsOn: "vpc",
  },
  {
    name: "subnet-public-b",
    kind: "subnet",
    step: "NETWORK",
    dependsOn: "vpc",
  },
  {
    name: "subnet-private-a",
    kind: "subnet",
    step: "NETWORK",
    dependsOn: "vpc",
  },
  {
    name: "subnet-private-b",
    kind: "subnet",
    step: "NETWORK",
    dependsOn: "vpc",
  },
  { name: "igw", kind: "internet-gateway", step: "NETWORK", dependsOn: "vpc" },
  { name: "eip", kind: "elastic-ip", step: "NETWORK" },
  {
    name: "nat",
    kind: "nat-gateway",
    step: "NETWORK",
    dependsOn: "subnet-public-a",
  },
  {
    name: "rtb-public",
    kind: "route-table",
    step: "NETWORK",
    dependsOn: "vpc",
  },
  {
    name: "rtb-private",
    kind: "route-table",
    step: "NETWORK",
    dependsOn: "vpc",
  },
  { name: "sg", kind: "security-group", step: "CLUSTER", dependsOn: "vpc" },
  { name: "iam-cluster", kind: "iam-role", step: "CLUSTER" },
  { name: "iam-node", kind: "iam-role", step: "CLUSTER" },
  {
    name: "cluster",
    kind: "cluster",
    step: "CLUSTER",
    dependsOn: "iam-cluster",
  },
  {
    name: "oidc",
    kind: "oidc-provider",
    step: "CLUSTER",
    dependsOn: "cluster",
  },
  {
    name: "nodegroup",
    kind: "nodegroup",
    step: "CLUSTER",
    dependsOn: "cluster",
  },
];

/** Step đại diện cho nhóm "mỗi điểm crash một lượt": có dependsOn, không phải step đầu */
export const MOTO_REPRESENTATIVE_STEP = "subnet-public-a";

export const MOTO_FIXTURE: CloudFixture = {
  expectedResourceCount: 16,
  expectedByKind: {
    vpc: 1,
    subnet: 4,
    "internet-gateway": 1,
    "elastic-ip": 1,
    "nat-gateway": 1,
    "route-table": 2,
    "security-group": 1,
    "iam-role": 2,
    cluster: 1,
    "oidc-provider": 1,
    nodegroup: 1,
  },
  expectedStepCount: 16,
};
