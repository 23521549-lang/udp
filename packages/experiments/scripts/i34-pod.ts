import {
  OpenFeature,
  ProviderEvents,
  type EvaluationDetails,
} from "@openfeature/server-sdk";
import { UDPFeatureFlagProvider } from "@udp/openfeature-provider";

/**
 * **I34-cluster** — nửa trong pod của phép đo mất mạng trong cluster thật (mục nợ
 * `I34-cluster`): provider chạy trong pod, host trỏ qua Service trong cluster
 * (`flag-service.udp.svc.cluster.local`), đánh giá 20 lần/giây và in mỗi lần
 * đánh giá thành một dòng JSON trên stdout để driver
 * (`services/core-backend/tests/cluster/i34-cluster.cluster.test.ts`) đọc qua
 * `kubectl logs` và chấm verdict. Việc ngắt mạng (NetworkPolicy chặn egress,
 * scale Service 2 về 0) và ghi thay đổi qua writer ngoài vùng policy là của
 * driver — script này chỉ đánh giá và ghi lại, đúng hình học của harness
 * `i34.ts` cục bộ (hố đen + Service 2 chết) nhưng ở hình học thật có DNS và
 * kube-proxy.
 *
 * Chạy trong image `udp/sample-app` (image có sẵn provider + SDK), mount qua
 * ConfigMap vào `/repo/apps/sample-app/i34-harness/`:
 *   node --import tsx /repo/apps/sample-app/i34-harness/i34-pod.ts
 *
 * Biến môi trường: `UDP_FLAG_HOST`, `UDP_SDK_KEY` (từ Secret), `I34_FLAG_KEY`
 * (mặc định `f0`), `I34_STALE_AFTER_SECONDS` (mặc định 120),
 * `I34_EVALUATE_EVERY_MS` (mặc định 50). Script không bao giờ in SDK key.
 */

const host = process.env["UDP_FLAG_HOST"] ?? "";
const sdkKey = process.env["UDP_SDK_KEY"] ?? "";
const flagKey = process.env["I34_FLAG_KEY"] ?? "f0";
const staleAfterSeconds = Number(
  process.env["I34_STALE_AFTER_SECONDS"] ?? "120",
);
const evaluateEveryMs = Number(process.env["I34_EVALUATE_EVERY_MS"] ?? "50");

if (host === "" || sdkKey === "") {
  console.error("thiếu UDP_FLAG_HOST hoặc UDP_SDK_KEY");
  process.exit(2);
}

const emit = (line: Record<string, unknown>): void => {
  process.stdout.write(`${JSON.stringify(line)}\n`);
};

emit({ type: "boot", at: Date.now(), host, flagKey, staleAfterSeconds });

const provider = new UDPFeatureFlagProvider({
  host,
  sdkKey,
  staleAfterSeconds,
  // Ghim TẮT như harness i34 cục bộ: một `POST /sdk/stats` treo trong lúc ngắt
  // mạng chỉ thêm nhiễu vào mốc thời gian đang đo
  reportStats: false,
});

try {
  await OpenFeature.setProviderAndWait("i34-cluster", provider);
  emit({ type: "boot-ready", at: Date.now() });
} catch {
  // Service 2 chưa tới được lúc khởi động: provider tự thử nền và phát READY
  // khi có cấu hình (đúng đường Golden Path của sample-app); driver chờ mẫu
  // khoẻ trước khi ngắt nên các lần đánh giá chưa sẵn sàng không vào verdict
  emit({ type: "boot-wait", at: Date.now() });
}

const client = OpenFeature.getClient("i34-cluster");
for (const [event, name] of [
  [ProviderEvents.Ready, "READY"],
  [ProviderEvents.Stale, "STALE"],
  [ProviderEvents.Error, "ERROR"],
  [ProviderEvents.ConfigurationChanged, "CONFIGURATION_CHANGED"],
] as const) {
  client.addHandler(event, () =>
    emit({ type: "event", at: Date.now(), event: name }),
  );
}

let samples = 0;
const evaluator = setInterval(() => {
  const at = Date.now();
  client
    .getBooleanDetails(flagKey, false, {
      targetingKey: `u-${String(at % 997)}`,
    })
    .then((d: EvaluationDetails<boolean>) => {
      samples += 1;
      emit({
        type: "sample",
        at,
        value: d.value,
        reason: d.reason ?? null,
        stale: d.flagMetadata["stale"] === true,
        error: d.errorCode ?? null,
      });
    })
    .catch((err: unknown) => {
      samples += 1;
      emit({
        type: "sample",
        at,
        value: false,
        reason: null,
        stale: false,
        error: String(err),
      });
    });
}, evaluateEveryMs);

let stopping = false;
const shutdown = (): void => {
  if (stopping) return;
  stopping = true;
  clearInterval(evaluator);
  emit({ type: "done", at: Date.now(), samples });
  OpenFeature.close()
    .catch(() => undefined)
    .finally(() => process.exit(0));
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
