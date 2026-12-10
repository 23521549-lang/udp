import { spawn, type ChildProcess } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Hạ tầng điều phối dùng chung cho các harness đo cần tiến trình thật trên
 * runner (E5-CI, E14-prom): spawn tiến trình con có thu output, chờ health,
 * dựng Prometheus bằng compose dev. Mẫu gốc là điều phối trong `e6.ts` —
 * harness đó đã có verdict nên không refactor vào đây; module này phục vụ
 * các harness mới để chúng không sao chép lẫn nhau.
 */

export const ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../..",
);

export const sleep = (ms: number): Promise<void> =>
  new Promise((r) => setTimeout(r, ms));

export interface Managed {
  name: string;
  child: ChildProcess;
  output(): string;
  alive(): boolean;
  /** Chờ tiến trình kết thúc; trả mã thoát (null khi bị giết bằng tín hiệu) */
  exited(): Promise<number | null>;
  stop(): Promise<void>;
}

export function spawnManaged(
  name: string,
  command: string,
  args: string[],
  cwd: string,
  childEnv: NodeJS.ProcessEnv,
): Managed {
  const child = spawn(command, args, {
    cwd,
    env: childEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  const record = (chunk: Buffer): void => {
    out += chunk.toString();
    if (out.length > 400_000) out = out.slice(-400_000);
  };
  child.stdout.on("data", record);
  child.stderr.on("data", record);
  let exitCode: number | null | undefined;
  const exitPromise = new Promise<number | null>((done) => {
    child.once("exit", (code) => {
      exitCode = code;
      done(code);
    });
  });
  const hasExited = (): boolean => exitCode !== undefined;
  return {
    name,
    child,
    output: () => out,
    alive: () => !hasExited(),
    exited: () => exitPromise,
    async stop() {
      if (hasExited()) return;
      child.kill("SIGTERM");
      await Promise.race([exitPromise, sleep(5_000)]);
      if (!hasExited()) child.kill("SIGKILL");
    },
  };
}

export async function waitHealth(
  url: string,
  label: string,
  managed: Managed,
): Promise<void> {
  const deadline = Date.now() + 120_000;
  for (;;) {
    if (!managed.alive()) {
      throw new Error(`${label} thoát sớm:\n${managed.output()}`);
    }
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2_000) });
      if (res.ok) return;
    } catch {
      // chưa lên
    }
    if (Date.now() > deadline) {
      throw new Error(`${label} không lên trong 120s:\n${managed.output()}`);
    }
    await sleep(500);
  }
}

export function runSync(
  command: string,
  args: string[],
  cwd: string,
): Promise<{ code: number; out: string }> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (c: Buffer) => (out += c.toString()));
    child.stderr.on("data", (c: Buffer) => (out += c.toString()));
    child.once("error", reject);
    child.once("exit", (code) => resolvePromise({ code: code ?? 1, out }));
  });
}

/** Dựng Prometheus của compose dev và chờ `/-/ready` (mẫu e6.ts) */
export async function startPrometheus(prometheusUrl: string): Promise<void> {
  const compose = await runSync(
    "docker",
    ["compose", "-f", "docker-compose.dev.yml", "up", "-d", "prometheus"],
    ROOT,
  );
  if (compose.code !== 0) {
    throw new Error(`docker compose up prometheus hỏng:\n${compose.out}`);
  }
  const deadline = Date.now() + 120_000;
  for (;;) {
    try {
      const res = await fetch(`${prometheusUrl}/-/ready`);
      if (res.ok) return;
    } catch {
      // chưa lên
    }
    if (Date.now() > deadline)
      throw new Error("Prometheus không ready trong 120s");
    await sleep(1_000);
  }
}

export async function stopPrometheus(): Promise<void> {
  await runSync(
    "docker",
    ["compose", "-f", "docker-compose.dev.yml", "down"],
    ROOT,
  ).catch(() => undefined);
}

export async function prometheusJson(
  prometheusUrl: string,
  path: string,
): Promise<unknown> {
  const res = await fetch(`${prometheusUrl}${path}`);
  if (!res.ok) throw new Error(`Prometheus ${path} → ${String(res.status)}`);
  return res.json();
}

interface PromVector {
  data: {
    result: { metric: Record<string, string>; value: [number, string] }[];
  };
}

/** Giá trị vô hướng của một truy vấn tức thời; `undefined` khi không có series */
export async function promScalar(
  prometheusUrl: string,
  query: string,
): Promise<number | undefined> {
  const body = (await prometheusJson(
    prometheusUrl,
    `/api/v1/query?query=${encodeURIComponent(query)}`,
  )) as PromVector;
  const raw = body.data.result[0]?.value[1];
  return raw === undefined ? undefined : Number(raw);
}
