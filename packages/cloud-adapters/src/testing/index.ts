/** Chỉ cho test: cổng mô phỏng trên SimCloud để chạy bộ hợp đồng Cloud với kế hoạch thật */
export { createSimGateway } from "./sim-gateway.js";
export type { SimGatewayOptions } from "./sim-gateway.js";

/** [I31] Driver emulator AWS (Moto): control trên SDK thật + bơm lỗi phía driver */
export {
  createMotoControl,
  motoConfigFromEnv,
  motoCredentialFromEnv,
  MotoEmulatorLimitError,
} from "./moto-control.js";
export type {
  MotoConfig,
  MotoControl,
  MotoControlOptions,
} from "./moto-control.js";
export {
  MOTO_FIXTURE,
  MOTO_FIXTURE_STEPS,
  MOTO_REPRESENTATIVE_STEP,
} from "./moto-fixture.js";
