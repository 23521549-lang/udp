# Plan #68 - Kế hoạch: `ClusterAccess`, `TokenRequest` và RBAC ba ServiceAccount trên API server thật

Spec: `docs/plans/plan68-spec.md`. Nhánh `p68-cluster-real` tách từ `p61-dong-goi` (`944476b`), PR vào `p61-dong-goi`.

Chạm bộ test, cấu hình cụm kind (audit log), job `kind` của CI và sổ nợ; KHÔNG đổi mã sản phẩm trừ khi API server thật
lộ ra một hình lỗi mà hiện thực giả không có (khi đó sửa giả trước, rồi mã - luật của sổ nợ `I32-cluster`). Đổi cấu hình
cụm của CI và là bằng chứng cho bất biến bảo mật I24, I25 ⇒ trên ngưỡng R2: ba vòng QA lần lượt.

**Nối tiếp (R3):** Plan #67 (envtest ở máy). Giữ nguyên: `bootstrapManifests`, `createDirectClusterAccess`,
`tokenRequestSource` và mọi test giả của chúng; E2E của kind và máy ảo.

**Mốc lùi (R10):** `944476b`. Mỗi đợt một commit.

---

## 68a. Đích chạy và cách lấy quyền

- **Làm gì:** cấu hình vitest `vitest.real.config.ts` của `@udp/core-backend` (include `tests/real/**`), lệnh
  `test:real`; bộ test đọc `UDP_REAL_KUBE_API`, `UDP_REAL_KUBE_CA` (base64), `UDP_REAL_KUBE_TOKEN` - thiếu một ⇒ ném ngay,
  không bỏ qua. Script `deploy/envtest/up.sh`: tải `kube-apiserver` + etcd bằng `setup-envtest` cùng phiên bản node
  image của kind, bật audit log, sinh token quản trị, in ba biến. Script cho CI: ServiceAccount quản trị tạm trong cụm
  kind, `kubectl create token`, CA và địa chỉ từ kubeconfig.
- **Ở đâu:** `services/core-backend/{vitest.real.config.ts,package.json}`, `deploy/envtest/`, `deploy/src/`.

## 68b. `I32` - `ClusterAccess` gặp API server thật

- **Làm gì:** áp `bootstrapManifests` hai lần bằng `adminTokenSource` (trạng thái giống nhau); `probe`; `read` 404 ⇒
  `null`; `delete` hai lần; `patch` đối tượng không có ⇒ ném `ClusterCallFailedError` 404; `apply` lần hai không đổi
  `resourceVersion`; `watch`; `issuerKeys` và kiểm một token của chính cụm bằng khoá đó; `proxyService` (chỉ khi có pod).
- **Ở đâu:** `services/core-backend/tests/real/cluster-access.real.test.ts`.

## 68c. `I24` - `TokenRequest` thật

- **Làm gì:** `tokenRequestSource` cho ba SA: giải mã payload (không kiểm chữ ký ở đây - 68b đã kiểm) ⇒ `exp - iat` =
  3600, `sub` đúng SA, có `jti`; hai lần xin ⇒ hai token khác; token không có trong `JSON.stringify(access)` hay thông
  điệp của lỗi ném ra.
- **Ở đâu:** `tests/real/token-request.real.test.ts`.

## 68d. `I25` - API server từ chối khi identity vượt quyền

- **Làm gì:** từ `bootstrapManifests` dựng bảng (identity, verb, resource, namespace) được phép; với token của TỪNG SA,
  `SelfSubjectAccessReview` cho mọi ô được phép (yes) và cho cùng verb trên tài nguyên của identity khác (no); ba lời gọi
  thật qua `getClient` (ghi được một ConfigMap trong namespace env bằng `workload`; `traffic` patch spec Deployment ⇒ 403;
  `tooling` đụng Deployment tenant ⇒ 403). Audit log: mọi lời ghi của lượt mang đúng username của SA đã dùng.
- **Ở đâu:** `tests/real/rbac.real.test.ts`; `deploy/kind/cluster.yaml` (audit policy + mount).

## 68e. CI và sổ nợ

- **Làm gì:** bước `test:real` trong job `kind` sau `deploy:up`; đọc audit log của node kind; sổ nợ chuyển `I32-cluster`,
  `I24-cluster`, `I25-cluster` sang "đã trả" (kind, envtest), `trusted-deploy-cluster` ghi phần đã đo; thiết kế: dòng
  tương ứng ở §13.5, §14; bàn giao.
- **Ở đâu:** `.github/workflows/ci.yml`, `docs/measurements/kiem-chung-con-no.md`, `docs/UDP_design.md`.

## Kiểm cuối (R9) và kiểm thoái cấp (R11)

`test:real` xanh trên envtest ở máy và trên kind ở CI; `@udp/cluster-access`, `@udp/core-backend` (unit) và `@udp/deploy`
không đổi kết quả; cả 8 job CI xanh. Kiểm thoái cấp: audit log không làm cụm kind chậm hay hết đĩa trong job.

## Giả định phải đo (R6)

1. `kube-apiserver` của envtest cấp `TokenRequest` (cần `--service-account-issuer`, khoá ký) và trả `jti`.
2. kind nhận audit policy qua `kubeadmConfigPatches` + `extraMounts` trên node image 1.35; tệp log đọc được từ runner.
3. `SelfSubjectAccessReview` với token của SA phản ánh đúng RBAC kể cả cho CRD chưa cài (Argo, Flagger).
