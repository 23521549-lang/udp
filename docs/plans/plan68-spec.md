# Plan #68 - Spec: `ClusterAccess`, `TokenRequest` và RBAC ba ServiceAccount trên API server Kubernetes thật

Bốn mục của sổ nợ kiểm chứng (`I32-cluster`, `clusteraccess-direct`, `I24-cluster`, `I25-cluster`) đòi một API server
thật cho những câu mà transport giả không trả lời được. CI đã dựng một cụm kind ở mỗi lượt (job `kind`), và Plan #67
cho thấy `kube-apiserver` cùng phiên bản chạy được ở máy (envtest) mà không cần Docker. Đợt này đo những phần trả được
trên hai đích đó bằng chính mã sản phẩm - `bootstrapManifests`, `createDirectClusterAccess`, `tokenRequestSource` - và
ghi rõ phần nào VẪN nợ. Không mục nào được trả trọn (QA vòng A): mỗi mục giữ nguyên trong sổ, thu hẹp thành phần còn
nợ, kèm một đoạn "đã trả một phần" có số đo và run id (cổng `debt-ledger` đòi đủ bốn mã và 53 mục).

## 1. Hiện trạng - đo trên mã ở `944476b`

| Khẳng định                                                                         | Bằng chứng                                                                             |
| ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `ClusterAccess` chỉ được kiểm bằng transport giả                                   | `packages/cluster-access/tests/direct.test.ts`; `testing.ts` ghi "không mô phỏng RBAC" |
| Bootstrap là hàm THUẦN, kiểm bằng đọc manifest (`rbacProblems`)                    | `services/core-backend/src/modules/cluster/bootstrap.ts`                               |
| Làm mới token trước hạn là logic của `ClusterAccess` (`refreshSkewMs`, `now`)      | `packages/cluster-access/src/direct.ts` (`tokenFor`)                                   |
| `egressTransport` của Service 1 chặn loopback - không tới được kind hay envtest    | `services/core-backend/src/modules/cluster/cluster-runtime.ts`                         |
| Bộ test thường của core-backend gom mọi `tests/**/*.test.ts`                       | `services/core-backend/vitest.config.ts`                                               |
| `kubectl auth can-i` trả sai cho tài nguyên chưa có trong discovery (CRD chưa cài) | đo 23/10 trên envtest - SSAR gửi thẳng thì đúng (plan, mục R6)                         |
| Không sản phẩm nào gọi `read("watch")`; nó gọi `res.json()` trên một luồng         | `direct.ts`; grep `"watch"` ngoài test                                                 |

## 2. Thiết kế

**Một bộ test "real", hai nơi chạy.** `services/core-backend/tests/real/*.real.test.ts`, cấu hình vitest riêng
(`vitest.real.config.ts`, lệnh `test:real`); cấu hình thường LOẠI `tests/real/**` và cổng `vitest-include` khẳng định
điều đó. Ba biến `UDP_REAL_KUBE_API`, `UDP_REAL_KUBE_CA` (base64), `UDP_REAL_KUBE_TOKEN` (Bearer có quyền bootstrap):
thiếu một thì bộ test NÉM, không bỏ qua. Transport là `caPinnedTransport` (đường của Service 3); đường `egressTransport`
của Service 1 không tới được loopback và giữ là nợ.

- CI, job `kind`, sau `deploy:up`: ServiceAccount quản trị tạm (`cluster-admin`), `kubectl create token`, CA và địa chỉ
  từ kubeconfig. Token chỉ đi vào biến môi trường của đúng lệnh test trong cùng bước, đã `::add-mask::`, không bao giờ
  in, không ghi `GITHUB_ENV`.
- Máy dev: `deploy/envtest/up.sh` - `kube-apiserver` + etcd của `setup-envtest`, `--authorization-mode=RBAC`, khoá ký
  và issuer của ServiceAccount, audit log; phiên bản lấy từ API server của kind trong CI (in ra ở bước `test:real`).

**Mỗi tenant một lượt, không giẫm cụm của UDP.** Project giả có id ngẫu nhiên mỗi lượt ⇒ namespace env riêng; dọn ở
cuối bằng cách xoá namespace env và namespace `udp-system` (ba SA và Role trong đó đi theo khi namespace bị xoá trên
kind; trên envtest namespace kẹt `Terminating` vì không có controller namespace — đã đo, plan R6(4) — nên lượt sau phải
chạy lại `up.sh`, `globalSetup` ném lỗi rõ ràng ngay đầu nếu còn kẹt). Không dùng namespace của seed (`SAMPLE_NAMESPACE`)
mà E9 đọc sau đó.

**Những gì đo, theo từng mục nợ.**

- `I32-cluster` (gốc + `clusteraccess-direct`): áp `bootstrapManifests` hai lần bằng `adminTokenSource` - lần hai không
  đổi `spec`/`rules` của đối tượng nào (so nội dung, không so `resourceVersion`: controller quota ghi `status`); `probe`
  ⇒ `reachable` kèm `serverVersion`; `read` đối tượng không có ⇒ `null`; `delete` hai lần ⇒ cả hai thành công; `patch`
  đối tượng không có ⇒ `ClusterCallFailedError` 404. Trên kind thêm: NetworkPolicy mặc định của namespace env (pod ở
  env khác không tới, pod cùng env tới - mẫu kẹp của Plan #65); `proxyService` tới một Service thật. KHÔNG đo, ghi rõ:
  `watch` (không consumer; luồng và 410 nằm trong thân 200), 429 `Retry-After` (không ép được trên một node).
- `I24-cluster` (một phần): `tokenRequestSource` cho ba SA ⇒ payload có `jti`, `sub` đúng SA, `exp - iat` = 3600;
  `createDirectClusterAccess` với `now` tiêm vào và `expiresAt` THẬT: trước mốc `expiresAt - skew` dùng lại token, qua
  mốc xin token mới (đếm lời gọi TokenRequest qua transport bọc), cả hai token API server đều nhận. Token không có trong
  `JSON.stringify(access)`, thông điệp lỗi ném ra, hay đầu ra của tiến trình test (reporter ghi ra tệp tạm, grep, xoá).
  VẪN nợ: `audit_logs`, `cloud_credentials`, log của Service 1, `expiresAt` của `POST /internal/clusters/:id/token`.
- `I25-cluster` (một phần - nửa "API server cưỡng chế"): bảng "bị cấm" lấy từ cột "Cố tình không được phép" của §12.2,
  KHÔNG dựng lại từ `bootstrapManifests` (vòng tròn); bảng "được phép" từ `bootstrapManifests`, và
  `SelfSubjectRulesReview` của từng SA khẳng định bootstrap không cấp gì ngoài bảng đó. SSAR gửi thẳng cho mọi ô; lời
  gọi thật cho tài nguyên core/apps, và một 403 chỉ tính khi `Status.reason` là `Forbidden` VÀ thông điệp đến từ RBAC
  (quota admission cũng trả 403). Ô của CRD chưa cài (Argo, Flagger) chỉ đo bằng SSAR - gọi thật trả 404. Audit log
  (envtest; kind khi `UDP_KIND_AUDIT=1`): mỗi lời ghi của lượt mang đúng username của SA - xác nhận CƠ CHẾ bằng chứng
  hoạt động. VẪN nợ: lượt deploy đầy đủ qua mã nghiệp vụ, nhóm audit theo (user, resource, verb) như §14.

**Audit policy không chứa token.** `serviceaccounts/token` và `tokenreviews` chỉ ở mức `Metadata` (thân của chúng mang
token); phần còn lại `Metadata`, có `maxsize`. Trên kind: cấu hình cụm sinh khi `UDP_KIND_AUDIT=1`, tệp `cluster.yaml`
dùng chung không đổi; đọc log bằng `docker exec`.

## 3. Không làm, và vì sao

- `trusted-deploy-cluster` (c), (d): đi đúng đường sản phẩm cần `verifyTrustedDeploy` (nạp env của Service 1) và một
  token có audience của webhook - một đợt riêng.
- `helm-real`, `portal-e2e`, `I34-cluster`, cụm cloud: mỗi mục một đợt; cloud cần tài khoản của chủ repo.

## 4. Tiêu chí nghiệm thu

1. `test:real` xanh trên envtest ở máy và trên kind ở CI; thiếu biến ⇒ thoát khác 0; `test` thường không chạy nó.
2. Không token nào trong log CI hay audit log (một phép grep trong chính job).
3. Sổ nợ giữ 53 mục; bốn mục thu hẹp kèm "đã trả một phần"; thiết kế §4.6, §12.2, §13.5, §14 (I24, I25 - không I32
   bất biến drift), §16 nói đúng phần đã đo.
