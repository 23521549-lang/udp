import type { Page } from "@playwright/test";

/**
 * Fixture API cho E2E trình duyệt thật (`portal-e2e`): dựng trạng thái và đọc trạng
 * thái máy chủ qua CHÍNH đường Portal dùng — proxy `/api` của nginx cụm kind, cookie
 * phiên + token CSRF như trình duyệt nhận. Thao tác được kiểm chứng thì đi bằng giao
 * diện; fixture chỉ chuẩn bị tiền đề (tắt flag trước khi bật bằng giao diện, tạo
 * rollout tới IN_PROGRESS) và khẳng định lớp máy chủ.
 *
 * Hằng seed chép từ `packages/db/src/seed-constants.ts` (nguồn duy nhất của seed):
 * Portal không phụ thuộc `@udp/db` nên không import được subpath đó; các giá trị này
 * là hằng công khai của môi trường dev dùng một lần, không phải credential thật.
 * Tên cookie CSRF và header chép từ `packages/config/src/constants.ts`
 * (`COOKIE_NAMES.csrfToken`, `CSRF_HEADER`) vì cùng lý do.
 */

export const BASE_URL =
  process.env["UDP_E2E_BASE_URL"] ?? "http://127.0.0.1:8080";

export const SEED_OWNER_EMAIL = "dev@udp.local";
export const SEED_DEV_PASSWORD = "udp12345678";
export const SEED_CHECKOUT_FLAG_KEY = "checkout-v2";

export const SEED_IDS = {
  project: "00000000-0000-4000-8000-000000000010",
  flagCheckoutV2: "00000000-0000-4000-8000-000000000022",
  variantCheckoutV2On: "00000000-0000-4000-8000-000000000045",
  variantCheckoutV2Off: "00000000-0000-4000-8000-000000000046",
  ruleCheckoutV2: "00000000-0000-4000-8000-000000000050",
} as const;

const CSRF_COOKIE = "udp_csrf";
const CSRF_HEADER = "X-CSRF-Token";

export interface Session {
  cookie: string;
  csrf: string;
}

/** Đăng nhập qua proxy `/api` — cùng đường trình duyệt đi, mặc định chủ project seed */
export async function loginApi(
  email: string = SEED_OWNER_EMAIL,
): Promise<Session> {
  const res = await fetch(`${BASE_URL}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: SEED_DEV_PASSWORD }),
  });
  if (!res.ok) throw new Error(`đăng nhập API → ${String(res.status)}`);
  const cookies = res.headers.getSetCookie().map((c) => c.split(";")[0] ?? "");
  const csrf = cookies
    .find((c) => c.startsWith(`${CSRF_COOKIE}=`))
    ?.slice(CSRF_COOKIE.length + 1);
  if (csrf === undefined) throw new Error("đăng nhập không đặt cookie CSRF");
  return { cookie: cookies.join("; "), csrf };
}

export interface Reply<T> {
  status: number;
  body: T;
}

/** Gọi API Service 1 qua Portal; body lỗi vẫn trả về để khẳng định in ra được */
export async function api<T>(
  session: Session,
  method: string,
  path: string,
  body?: unknown,
  extraHeaders: Record<string, string> = {},
): Promise<Reply<T>> {
  const res = await fetch(`${BASE_URL}/api/v1${path}`, {
    method,
    headers: {
      Cookie: session.cookie,
      [CSRF_HEADER]: session.csrf,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...extraHeaders,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return {
    status: res.status,
    body: (text === "" ? undefined : JSON.parse(text)) as T,
  };
}

/** Id của environment `dev` của project seed */
export async function devEnvId(session: Session): Promise<string> {
  const { status, body } = await api<{
    environments: { id: string; name: string }[];
  }>(session, "GET", `/projects/${SEED_IDS.project}/environments`);
  if (status !== 200) throw new Error(`liệt kê env → ${String(status)}`);
  const dev = body.environments.find((e) => e.name === "dev");
  if (dev === undefined) throw new Error("project seed không có env dev");
  return dev.id;
}

export interface FlagEnvState {
  configId: string;
  isEnabled: boolean;
  isTracked: boolean;
}

/** Trạng thái một flag ở một env, đọc qua API như Portal đọc */
export async function flagEnvState(
  session: Session,
  flagId: string,
  envId: string,
): Promise<FlagEnvState> {
  const { status, body } = await api<{
    envs: {
      environment: { id: string };
      configId: string;
      isEnabled: boolean;
      isTracked: boolean;
    }[];
  }>(session, "GET", `/projects/${SEED_IDS.project}/flags/${flagId}/envs`);
  if (status !== 200) throw new Error(`đọc env của flag → ${String(status)}`);
  const found = body.envs.find((e) => e.environment.id === envId);
  if (found === undefined) throw new Error("flag không có cấu hình ở env dev");
  return {
    configId: found.configId,
    isEnabled: found.isEnabled,
    isTracked: found.isTracked,
  };
}

/** Bật/tắt flag ở một env qua API — chỉ dùng để dựng tiền đề cho luồng giao diện */
export async function setFlagEnabled(
  session: Session,
  flagId: string,
  envId: string,
  isEnabled: boolean,
): Promise<void> {
  const { status } = await api(
    session,
    "PATCH",
    `/projects/${SEED_IDS.project}/flags/${flagId}/envs/${envId}`,
    { isEnabled },
  );
  if (status !== 200) throw new Error(`đặt isEnabled → ${String(status)}`);
}

/**
 * Trọng số phân phối của một rule theo variantId (tổng 100000) — lớp khẳng định máy
 * chủ của luồng rollback: sau rollback, variant đích về 0 và variant gốc về 100000.
 */
export async function ruleWeights(
  session: Session,
  flagId: string,
  envId: string,
  ruleId: string,
): Promise<Map<string, number>> {
  const { status, body } = await api<{
    rules: {
      id: string;
      serve:
        | { kind: "variant"; variantId: string }
        | {
            kind: "distribution";
            weights: { variantId: string; weight: number }[];
          };
    }[];
  }>(
    session,
    "GET",
    `/projects/${SEED_IDS.project}/flags/${flagId}/envs/${envId}/rules`,
  );
  if (status !== 200) throw new Error(`đọc rule → ${String(status)}`);
  const rule = body.rules.find((r) => r.id === ruleId);
  if (rule === undefined) throw new Error("không thấy rule đích của rollout");
  if (rule.serve.kind !== "distribution") {
    throw new Error("rule đích không ở dạng distribution");
  }
  return new Map(rule.serve.weights.map((w) => [w.variantId, w.weight]));
}

export interface RolloutState {
  id: string;
  status: string;
  currentTrafficPercentage: number;
}

/**
 * Tạo rollout FLAG_LEVEL CANARY trên flag canary của seed (bậc 20%, cùng hình với
 * lượt đo Mảnh 2 của chương trình cụm) và chờ tới IN_PROGRESS. Probe pha 1 đòi
 * Prometheus có series của workload `sample-app` trong namespace env dev — cụm mới
 * dựng cần vài giây để series xuất hiện, nên tạo lại khi probe chưa qua thay vì chờ
 * cố định.
 */
export async function createRolloutInProgress(
  session: Session,
  envId: string,
  configId: string,
): Promise<RolloutState> {
  const deadline = Date.now() + 180_000;
  let lastError = "";
  while (Date.now() < deadline) {
    const { status, body } = await api<{ rollout?: RolloutState }>(
      session,
      "POST",
      `/projects/${SEED_IDS.project}/rollouts`,
      {
        scope: "FLAG_LEVEL",
        strategy: "CANARY",
        envId,
        flagEnvConfigId: configId,
        targetingRuleId: SEED_IDS.ruleCheckoutV2,
        targetVariantId: SEED_IDS.variantCheckoutV2On,
        workloadName: "sample-app",
        stepPercent: 20,
      },
      { "Idempotency-Key": crypto.randomUUID() },
    );
    if (status === 201 && body.rollout !== undefined) {
      return waitRolloutStatus(session, body.rollout.id, "IN_PROGRESS");
    }
    lastError = `tạo rollout → ${String(status)} ${JSON.stringify(body)}`;
    await new Promise((resolve) => setTimeout(resolve, 5_000));
  }
  throw new Error(`tạo rollout quá trần 180 s: ${lastError}`);
}

/** Đọc trạng thái rollout qua API */
export async function rolloutState(
  session: Session,
  rolloutId: string,
): Promise<RolloutState> {
  const { status, body } = await api<{ rollout: RolloutState }>(
    session,
    "GET",
    `/projects/${SEED_IDS.project}/rollouts/${rolloutId}`,
  );
  if (status !== 200) throw new Error(`đọc rollout → ${String(status)}`);
  return body.rollout;
}

/** Chờ rollout tới một trạng thái, trần 180 s (gấp ~3 lần số đo Mảnh 2: 54,5 s) */
export async function waitRolloutStatus(
  session: Session,
  rolloutId: string,
  wanted: string,
): Promise<RolloutState> {
  const deadline = Date.now() + 180_000;
  let last: RolloutState | undefined;
  while (Date.now() < deadline) {
    last = await rolloutState(session, rolloutId);
    if (last.status === wanted) return last;
    await new Promise((resolve) => setTimeout(resolve, 3_000));
  }
  throw new Error(
    `rollout không tới ${wanted} trong 180 s (cuối: ${last?.status ?? "?"})`,
  );
}

/** Đăng nhập bằng giao diện như người dùng — tiền đề chung của luồng 2 và 3 */
export async function loginUi(page: Page): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill(SEED_OWNER_EMAIL);
  await page.getByLabel("Mật khẩu", { exact: true }).fill(SEED_DEV_PASSWORD);
  await page.getByRole("button", { name: "Đăng nhập" }).click();
  await page.waitForURL(/\/app\/home$/);
}

/**
 * Bơm lưu lượng thật vào sample-app của cụm: probe pha 1 của tạo rollout đòi
 * series HTTP của workload trong cửa sổ 300 s, và Service 3 cần đủ request hâm
 * nóng (100) trước bậc đầu — cụm mới dựng không ai gọi sample-app nên không có
 * series nào. Lưu lượng đi qua `kubectl port-forward` tới Service của sample-app
 * (cùng đường Mảnh 2 chương trình cụm đã đo), POST `/api/checkout` với
 * `x-user-id` xoay vòng để mỗi request đánh giá flag canary và gắn nhãn `ff`.
 */
export async function startSampleTraffic(): Promise<() => void> {
  const { spawn } = await import("node:child_process");
  const context = process.env["UDP_E2E_KUBE_CONTEXT"] ?? "kind-udp";
  const forward = spawn(
    "kubectl",
    [
      "--context",
      context,
      "-n",
      "udp-demo-service-000000-dev",
      "port-forward",
      "svc/sample-app",
      "13010:3010",
    ],
    { stdio: "ignore" },
  );
  const base = "http://127.0.0.1:13010";
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      const res = await fetch(`${base}/healthz`);
      if (res.ok) break;
    } catch {
      // port-forward chưa sẵn sàng
    }
    if (Date.now() > deadline) {
      forward.kill();
      throw new Error("port-forward tới sample-app không sẵn sàng trong 60 s");
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  let n = 0;
  const timer = setInterval(() => {
    n += 1;
    void fetch(`${base}/api/checkout`, {
      method: "POST",
      headers: { "x-user-id": `e2e-${String(n % 200)}` },
    }).catch(() => undefined);
  }, 100);
  return () => {
    clearInterval(timer);
    forward.kill();
  };
}
