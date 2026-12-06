import {
  appendFileSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import type { CreatedResourceKind } from "@udp/adapter-core";
import type {
  CloudCallRecord,
  InjectedFaultClass,
} from "@udp/adapter-core/testing";

/**
 * [I31] Bơm lỗi phía driver cho lưới khôi phục trên emulator AWS (Moto).
 *
 * `CloudControl.failNthCall` và cửa sổ `indeterminate` của K2b không có API tương
 * ứng trên một cloud thật: chúng là tác động ngoài luồng của KHÁCH và của mạng.
 * Driver thực hiện chúng bằng middleware SDK phía client — cùng vị trí mà một
 * blip mạng thật sẽ xuất hiện — ném lỗi đúng hình AWS (`NatGatewayLimitExceeded`,
 * `RequestLimitExceeded`, `InternalError`, `RequestTimeout`) để `classifyAwsError`
 * của adapter phân loại như trên AWS thật.
 *
 * Trạng thái bơm lỗi nằm trong một FILE dùng chung giữa tiến trình cha và tiến
 * trình con của lưới tầng 2: cha gài lỗi, con là kẻ phải vấp lỗi, và bộ đếm phải
 * sống qua cái chết `kill -9` của con (lỗi `n = 1` đã tiêu thụ thì lượt cha đi
 * qua). Cha và con không bao giờ gọi cloud đồng thời (cha chờ con), nên đọc-ghi
 * file tuần tự là đủ; ghi qua file tạm + rename để `kill -9` giữa lúc ghi không
 * để lại JSON nửa vời.
 */

export interface MotoFault {
  kind: CreatedResourceKind;
  /** Lời gọi `create` thứ n của kind này (đếm từ 1, như SimCloud) */
  n: number;
  fault: InjectedFaultClass;
  /** Đã thấy bao nhiêu lời gọi create của kind này */
  seen: number;
}

export interface MotoFaultState {
  faults: MotoFault[];
  /**
   * Cửa sổ indeterminate (K2b): khi bật, mọi lời gọi tra cứu theo tag ném
   * `RequestLimitExceeded` — adapter đọc là `indeterminate`, không vắng giả.
   * Emulator không có núm "lan truyền tag chậm"; đây là cùng một hợp đồng quan
   * sát được (lookup không kết luận được) qua đúng đường phân loại lỗi thật.
   */
  indeterminateWindow: boolean;
}

export const emptyFaultState = (): MotoFaultState => ({
  faults: [],
  indeterminateWindow: false,
});

export function readFaultState(path: string): MotoFaultState {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as MotoFaultState;
    return {
      faults: Array.isArray(parsed.faults) ? parsed.faults : [],
      indeterminateWindow: parsed.indeterminateWindow === true,
    };
  } catch {
    return emptyFaultState();
  }
}

export function writeFaultState(path: string, state: MotoFaultState): void {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(state));
  renameSync(tmp, path);
}

/** Lệnh tạo tài nguyên ⇒ kind của nó; chỉ các lệnh này bị đếm cho `failNthCall` */
const CREATE_KIND: Readonly<Record<string, CreatedResourceKind>> = {
  CreateVpc: "vpc",
  CreateSubnet: "subnet",
  CreateInternetGateway: "internet-gateway",
  AllocateAddress: "elastic-ip",
  CreateNatGateway: "nat-gateway",
  CreateRouteTable: "route-table",
  CreateSecurityGroup: "security-group",
  CreateRole: "iam-role",
  CreateCluster: "cluster",
  CreateOpenIDConnectProvider: "oidc-provider",
  CreateNodegroup: "nodegroup",
  CreateAddon: "addon",
};

/** Lệnh tra cứu theo tag — bị throttle khi cửa sổ indeterminate mở */
const DISCOVERY_COMMANDS: ReadonlySet<string> = new Set([
  "GetResources",
  "ListClusters",
  "ListNodegroups",
  "DescribeCluster",
  "DescribeNodegroup",
  "ListRoles",
  "ListRoleTags",
  "ListOpenIDConnectProviders",
  "ListOpenIDConnectProviderTags",
]);

const DELETE_PREFIXES = [
  "Delete",
  "Release",
  "Detach",
  "Disassociate",
  "Untag",
];

/** Lỗi đúng hình AWS SDK v3: chỉ `name` + `$metadata.httpStatusCode` là thứ adapter đọc */
const awsShaped = (name: string, status: number): Error => {
  const err = new Error(name) as Error & {
    $metadata: { httpStatusCode: number };
  };
  err.name = name;
  err.$metadata = { httpStatusCode: status };
  return err;
};

const faultError = (
  fault: InjectedFaultClass,
  kind: CreatedResourceKind,
): Error => {
  switch (fault) {
    case "throttle":
      return awsShaped("RequestLimitExceeded", 400);
    case "transient5xx":
      return awsShaped("InternalError", 500);
    case "permanent4xx":
      return kind === "nat-gateway"
        ? awsShaped("NatGatewayLimitExceeded", 400)
        : awsShaped("InvalidParameterValue", 400);
    case "commit-then-timeout":
      return awsShaped("RequestTimeout", 408);
  }
};

const verbOf = (command: string): string => {
  if (command in CREATE_KIND) return "create";
  if (DELETE_PREFIXES.some((p) => command.startsWith(p))) return "delete";
  if (
    DISCOVERY_COMMANDS.has(command) ||
    command.startsWith("Describe") ||
    command.startsWith("Get") ||
    command.startsWith("List")
  )
    return "lookup";
  if (command.startsWith("Tag") || command === "CreateTags") return "tag";
  return "other";
};

/** `udp.key` trong input của lệnh tạo, nếu có — oracle thứ tự của hợp đồng */
const idempotencyKeyOf = (input: unknown): string | undefined => {
  const obj = input as {
    TagSpecifications?: { Tags?: { Key?: string; Value?: string }[] }[];
    Tags?: { Key?: string; Value?: string }[];
    tags?: Record<string, string>;
  } | null;
  if (obj === null || typeof obj !== "object") return undefined;
  for (const spec of obj.TagSpecifications ?? []) {
    const hit = spec.Tags?.find((t) => t.Key === "udp.key");
    if (hit?.Value !== undefined) return hit.Value;
  }
  const fromTags = obj.Tags?.find((t) => t.Key === "udp.key");
  if (fromTags?.Value !== undefined) return fromTags.Value;
  return obj.tags?.["udp.key"];
};

export interface MotoMiddlewareOptions {
  faultPath: string;
  callsPath: string;
  /** Danh tính worker ghi vào nhật ký lời gọi (K9 đọc nó) */
  workerId: string;
}

/**
 * Middleware SDK: đếm lời gọi create, ném lỗi đã gài, throttle tra cứu khi cửa
 * sổ indeterminate mở, và ghi nhật ký lời gọi có thứ tự vào `callsPath`.
 *
 * Tên lệnh lấy từ `args.schema[2]` của smithy schema-serde (`[9, namespace,
 * "CreateVpc", …]`) — đã kiểm bằng probe trên SDK hiện tại; không parse body.
 */
export function motoMiddleware(options: MotoMiddlewareOptions) {
  return <T>(
      next: (args: { schema?: unknown; input?: unknown }) => Promise<T>,
    ) =>
    async (args: { schema?: unknown; input?: unknown }): Promise<T> => {
      const schema = args.schema;
      const command =
        Array.isArray(schema) && typeof schema[2] === "string"
          ? schema[2]
          : "unknown";
      const kind = CREATE_KIND[command];
      const state = readFaultState(options.faultPath);

      const record = (verb: string): void => {
        const key = idempotencyKeyOf(args.input);
        const line: CloudCallRecord & { command: string } = {
          at: Date.now(),
          verb,
          kind: kind ?? "unknown",
          workerId: options.workerId,
          command,
          ...(key === undefined ? {} : { idempotencyKey: key }),
        };
        appendFileSync(options.callsPath, `${JSON.stringify(line)}\n`);
      };

      if (state.indeterminateWindow && DISCOVERY_COMMANDS.has(command)) {
        record("lookup");
        throw awsShaped("RequestLimitExceeded", 400);
      }

      if (kind !== undefined) {
        let armed: MotoFault | undefined;
        for (const f of state.faults) {
          if (f.kind !== kind) continue;
          f.seen += 1;
          if (f.seen === f.n) armed = f;
        }
        writeFaultState(options.faultPath, state);
        record("create");
        if (armed !== undefined) {
          if (armed.fault === "commit-then-timeout") {
            await next(args);
            throw faultError(armed.fault, kind);
          }
          throw faultError(armed.fault, kind);
        }
        return next(args);
      }

      record(verbOf(command));
      return next(args);
    };
}

/** Gắn middleware lên mọi client của một bộ `AwsClients` */
export function applyMotoMiddleware(
  clients: readonly {
    middlewareStack: { add: (m: never, o: never) => void };
  }[],
  options: MotoMiddlewareOptions,
): void {
  const mw = motoMiddleware(options);
  for (const client of clients) {
    client.middlewareStack.add(
      mw as never,
      {
        step: "build",
        name: "udp-moto-faults",
        priority: "high",
      } as never,
    );
  }
}

export function readCalls(path: string): CloudCallRecord[] {
  try {
    return readFileSync(path, "utf8")
      .split("\n")
      .filter((l) => l.trim() !== "")
      .map((l) => {
        const parsed = JSON.parse(l) as CloudCallRecord;
        return {
          at: parsed.at,
          verb: parsed.verb,
          kind: parsed.kind,
          workerId: parsed.workerId,
          ...(parsed.idempotencyKey === undefined
            ? {}
            : { idempotencyKey: parsed.idempotencyKey }),
        };
      });
  } catch {
    return [];
  }
}
