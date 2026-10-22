# Plan #68 - Spec: `ClusterAccess`, `TokenRequest` và RBAC ba ServiceAccount trên API server Kubernetes thật

Ba mục của sổ nợ kiểm chứng ghi "cần cụm thật" cho một thứ mà chỉ API server trả lời được, không cần kubelet hay cloud:
`I32-cluster` (`ClusterAccess` chế độ `direct` gặp hình lỗi thật), `I24-cluster` (`TokenRequest` thật cấp hạn một giờ, token
không xuống đâu cả), `I25-cluster` (API server - không phải mã của UDP - từ chối khi một identity vượt quyền). CI đã dựng
một cụm kind ở mỗi lượt (`kind` job), và Plan #67 cho thấy `kube-apiserver` cùng phiên bản chạy được ở máy (envtest)
mà không cần Docker. Đợt này trả ba mục đó bằng chính mã sản phẩm: `bootstrapManifests`, `createDirectClusterAccess`,
`tokenRequestSource`.

## 1. Hiện trạng - đo trên mã ở `p61-dong-goi` sau Plan #67

| Khẳng định                                                                 | Bằng chứng                                                                              |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `ClusterAccess` chỉ được kiểm bằng transport giả                           | `packages/cluster-access/tests/direct.test.ts`; `testing.ts` ghi "không mô phỏng RBAC"  |
| Bootstrap là hàm THUẦN, kiểm bằng đọc manifest (`rbacProblems`)            | `services/core-backend/src/modules/cluster/bootstrap.ts`                                |
| `tokenRequestSource` xin `expirationSeconds: 3600`; hạn thật do API server | `packages/cluster-access/src/token-source.ts`                                           |
| Sổ nợ ghi lệnh `cluster-access.real` - tệp CHƯA CÓ                         | `docs/measurements/kiem-chung-con-no.md`, mục `I32-cluster`                             |
| Cụm kind của CI xác thực admin bằng chứng chỉ client, không bằng Bearer    | `kind` sinh kubeconfig `kubernetes-admin`; transport của `ClusterAccess` chỉ nói Bearer |

## 2. Thiết kế (bản nháp - ba vòng QA sẽ bẻ)

**Một bộ test "real", một đích, hai nơi chạy.** `services/core-backend/tests/real/cluster.real.test.ts` (cấu hình vitest
riêng, ngoài `test` thường) đọc ba biến: địa chỉ API server, CA, và một Bearer token có quyền bootstrap. Thiếu biến thì
bỏ qua có lý do, không xanh giả: lệnh `test:real` đòi đủ cả ba và thoát khác 0 khi thiếu. Nơi chạy:

- CI, job `kind`, sau `pnpm deploy:up`: token lấy bằng `kubectl create token` cho một ServiceAccount quản trị tạm, CA
  và địa chỉ từ kubeconfig của kind.
- Máy dev: `kube-apiserver` + etcd của envtest (script khởi động trong repo), cùng phiên bản với node image của kind.

**Những gì đo.**

- `I32`: áp `bootstrapManifests` bằng `adminTokenSource` (server-side apply, hai lần ⇒ cùng trạng thái); `probe` trả
  `reachable` kèm `serverVersion`; `read` đối tượng không có ⇒ `null`; `write("delete")` hai lần ⇒ cả hai thành công;
  hình lỗi thật của 403, 404, 409, 422 khớp những gì `ClusterCallFailedError` và bộ giả dựng.
- `issuerKeys` trên cụm thật: đọc `/.well-known/openid-configuration` rồi `/openid/v1/jwks` bằng token `udp-tooling`
  (quyền mặc định `system:service-account-issuer-discovery`), và một token do chính API server đó cấp kiểm được bằng
  khoá đó - hai trong bốn câu của `trusted-deploy-cluster` ((c) `jti`, (d) chuỗi `iss`) cho kind và k3s; EKS, AKS, GKE
  vẫn nợ.
- `watch` trả đúng hình mà mã đọc; `proxyService` tới một Service thật trong cụm (chỉ kind - envtest không có pod).
- `I24`: `tokenRequestSource` cho ba SA: `exp - iat` của token đúng 3600 giây; lần xin thứ hai trước hạn trả token khác;
  token không nằm trong bất kỳ chuỗi nào mà `ClusterAccess` lộ ra (`JSON.stringify`, lỗi ném ra).
- `I25`: với token của TỪNG SA, mỗi quyền §12.2 thử một lần cho phép và một lần bị cấm (ví dụ `udp-traffic` đọc
  Deployment được nhưng `patch` spec bị 403; `udp-tooling` không đụng Deployment của tenant); bảng dựng từ
  `bootstrapManifests`, không chép tay. Audit log của API server (bật trên envtest và trên kind qua cấu hình cụm) xác
  nhận từng lời ghi mang đúng SA.

## 3. Không làm, và vì sao

- `helm-real`, `portal-e2e`, `I34-cluster`: cần kubelet, chart thật hay trình duyệt - mỗi mục một đợt riêng.
- Cụm cloud (`I31-*`, `trusted-deploy-real`): cần tài khoản của chủ repo.

## 4. Tiêu chí nghiệm thu (nháp)

1. `test:real` xanh trên envtest ở máy và trên kind ở CI; thiếu biến thì thoát khác 0.
2. Sổ nợ: `I32-cluster`, `I24-cluster`, `I25-cluster` chuyển sang "đã trả", kèm số đo và lượt CI.
