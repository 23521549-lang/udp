# Plan #68 - Kế hoạch: `ClusterAccess`, `TokenRequest` và RBAC ba ServiceAccount trên API server thật

Spec: `docs/plans/plan68-spec.md`. Nhánh `p68-cluster-real` tách từ `p61-dong-goi` (`944476b`), PR vào `p61-dong-goi`.

Chạm bộ test, cấu hình vitest, script envtest, cấu hình cụm kind (audit, chỉ khi bật), job `kind` của CI, sổ nợ và thiết
kế; KHÔNG đổi mã sản phẩm trừ khi API server thật lộ ra một hình lỗi mà hiện thực giả không có (khi đó sửa giả trước,
rồi mã - luật của sổ nợ `I32-cluster`). Là bằng chứng cho I24, I25 và đụng cụm của CI ⇒ trên ngưỡng R2: ba vòng QA.

**Nối tiếp (R3):** Plan #67 (envtest ở máy). Giữ nguyên: `bootstrapManifests`, `createDirectClusterAccess`,
`tokenRequestSource` và mọi test giả của chúng; `deploy/kind/cluster.yaml`; E2E của kind và máy ảo; 53 mục của sổ nợ.

**Mốc lùi (R10):** `944476b`. Mỗi đợt một commit.

---

## 68a. Đích chạy, quyền, và rào chắn token

- **Làm gì:**
  - `vitest.real.config.ts` (include `tests/real/**/*.real.test.ts`, chạy tuần tự), lệnh `test:real`;
    `vitest.config.ts` thường thêm `exclude: tests/real/**`; cổng `vitest-include` khẳng định cả hai.
  - `tests/real/target.ts`: đọc ba biến, thiếu ⇒ ném; dựng `caPinnedTransport`; sinh id project ngẫu nhiên; dọn.
  - `deploy/envtest/up.sh`: `setup-envtest` theo phiên bản truyền vào, khoá ký + issuer của SA, `--authorization-mode=RBAC`,
    audit policy (tệp trong repo), in ba biến ra MỘT tệp quyền 0600 (không ra màn hình).
  - Bước CI: SA `udp-real-admin` + ClusterRoleBinding `cluster-admin` tạm, `kubectl create token`, `::add-mask::`, chạy
    `test:real` trong cùng bước, dọn SA ở `always()`.
- **Ở đâu:** `services/core-backend/{vitest.config.ts,vitest.real.config.ts,package.json,tests/real/target.ts}`,
  `deploy/envtest/{up.sh,audit-policy.yaml,README.md}`, `packages/design-lint/tests/{vitest-include,ci-entry-purity}.test.ts`.

## 68b. `I32-cluster` + `clusteraccess-direct`

- **Làm gì:** bootstrap hai lần bằng `adminTokenSource`, so nội dung `spec`/`rules`/`data`; `probe`; `read` 404 ⇒ `null`;
  `delete` hai lần; `patch` không có ⇒ 404 ném. Chỉ kind (biến `UDP_REAL_KUBE_HAS_NODES=1`): NetworkPolicy của namespace
  env bằng phép kẹp (pod env khác bị chặn, pod cùng env qua), `proxyService` tới Service `prometheus` của UDP.
- **Ở đâu:** `tests/real/cluster-access.real.test.ts`.

## 68c. `I24-cluster` (một phần)

- **Làm gì:** payload token ba SA (`jti`, `sub`, `exp - iat` = 3600); `createDirectClusterAccess` với `now` tiêm vào quanh
  mốc `expiresAt - DEFAULT_REFRESH_SKEW_MS` THẬT ⇒ đếm TokenRequest (1 rồi 2), token mới được API server nhận; token không
  có trong `JSON.stringify(access)` hay lỗi ném ra; reporter của `test:real` ghi ra tệp tạm, bước CI grep tiền tố token
  (`eyJ`) trong tệp đó và trong audit log rồi xoá.
- **Ở đâu:** `tests/real/token-request.real.test.ts`, bước CI.

## 68d. `I25-cluster` (một phần)

- **Làm gì:** bảng "bị cấm" chép từ cột "Cố tình không được phép" của §12.2 thành hằng trong test (kèm số dòng của thiết
  kế); "được phép" từ `bootstrapManifests`; SSRR từng SA không vượt "được phép"; SSAR mọi ô; lời gọi thật cho core/apps,
  403 phải có `reason: Forbidden` và thông điệp RBAC; audit log: lời ghi của lượt mang đúng username.
- **Ở đâu:** `tests/real/rbac.real.test.ts`; `deploy/src/kind-audit.ts` sinh cấu hình cụm có audit khi `UDP_KIND_AUDIT=1`.

## 68e. CI, sổ nợ, thiết kế

- **Làm gì:** bước `test:real` trong job `kind` (với `UDP_KIND_AUDIT=1` ở bước `deploy:up`); sổ nợ: bốn mục thu hẹp +
  "đã trả một phần", trường **Lệnh** của `I32-cluster` thành `test:real`, số mục giữ 53; thiết kế §4.6, §12.2, §13.5,
  §14 (I24, I25), §16; chú thích mã trỏ tới bốn mã nợ; bàn giao.
- **Ở đâu:** `.github/workflows/ci.yml`, `docs/measurements/kiem-chung-con-no.md`, `docs/UDP_design.md`.

## Kiểm cuối (R9) và kiểm thoái cấp (R11)

`test:real` xanh trên envtest ở máy và trên kind ở CI; `test` thường của core-backend không đổi số tệp; `@udp/deploy`,
`@udp/design-lint` xanh; cả 8 job CI xanh. Kiểm thoái cấp: thời gian `deploy:up` và kích thước audit log khi bật (đo, ghi
vào plan); E9 và E2E của kind không đổi.

Đã đo thoái cấp R11 (30/11/2026):

- `deploy:up` kind trên CI: CÓ audit (run `46483006363`, PR #5) 214 s vs KHÔNG audit (run `46465209202`,
  push `main`) 218 s — không chậm lại (chênh 4 s là nhiễu; mỗi điều kiện chỉ n=1; bước "dọn đĩa runner" không
  liên quan đã lệch 47 s giữa hai lượt).
- E2E kind: 249 s = 249 s, không đổi. `test:real` ở run có audit: 67 s.
- Audit log envtest (`kube-apiserver` 1.35.0 + etcd 3.5.16, đúng policy Metadata của plan): sau một lượt
  `test:real` đầy đủ (3 file, 11 passed / 2 skipped) = 562.564 byte (~0,54 MB), 616 dòng (phần `test:real`
  đóng góp +386.201 byte / +409 dòng); 0 lần xuất hiện tiền tố `eyJ` (không ghi token). Nhỏ hơn nhiều so
  với trần 50 MB (envtest) / 100 MB (kind).
- Thời gian up envtest: có audit 22 s / 40 s, không audit 41 s — nằm trong phương sai.
- Chưa đo được: (a) kích thước audit log trên kind (CI không ghi lại, cụm xóa sau job — cần thêm bước đo vào
  workflow hoặc máy có Docker engine); (b) E9 "không đổi" (E9 bị skip theo thiết kế ở cả hai run so sánh;
  chỉ đo được sau khi Plan #68 merge, từ lượt chạy đêm).
- Phát hiện phụ (chỉ quan sát, không sửa ở đây): `deploy/envtest/up.sh` có 2 lỗi nhỏ — (1) vòng chờ
  `/readyz` không kiểm thất bại; (2) `stop()` kill theo pidfile nhưng không chờ nên apiserver cũ giữ cổng 16443.
- Kết luận: không thoái cấp — bật audit không làm chậm `deploy:up` hay E2E, audit log nhỏ hơn nhiều so với trần.

## Giả định phải đo (R6)

1. `kube-apiserver` của envtest cấp `TokenRequest` (cần `--service-account-issuer`, khoá ký) và trả `jti`.
2. kind nhận audit policy qua `kubeadmConfigPatches` (`apiServer.extraArgs`, `extraVolumes`) + `extraMounts` trên node
   image của kind v0.31; tệp log đọc được bằng `docker exec`.
3. `SelfSubjectAccessReview` với token của SA phản ánh đúng RBAC kể cả cho CRD chưa cài (Argo, Flagger).
4. Xoá namespace trên envtest (không có controller namespace) kẹt `Terminating` - dọn phải chịu được.
5. Quota admission trả 403 khác RBAC 403 ở `Status.reason`/thông điệp.
6. Phiên bản Kubernetes thật của node kind trong CI (không ghim ở repo).

Đã đo (23/10, `kube-apiserver` 1.35.0 envtest ở máy):

- (1) ĐÚNG: `TokenRequest` cho `udp-system/udp-tooling` trả token có `jti`, `sub` đúng SA, `exp - iat` = 3600.
- (3) ĐÚNG khi gửi `SelfSubjectAccessReview` thẳng tới API (group `argoproj.io`, CRD không cài): `get rollouts` có,
  `patch rollouts` không, `patch rollouts/status` có. BẪY: `kubectl auth can-i` trả `no` cho cả ba - kubectl dò tài
  nguyên qua discovery, tài nguyên chưa cài thì dịch sai. Bộ test gửi SSAR bằng `fetch`, không dùng `can-i`.
- (4) Namespace xoá trên envtest kẹt `Terminating` (không có controller namespace); xoá lần hai vẫn trả thành công -
  phần dọn chịu được, và trên envtest không dựa vào việc namespace biến mất.
- (5) Chưa tái hiện 403 của quota: tạo Service trong namespace có ResourceQuota (envtest, không controller) vẫn thành
  công. 403 của RBAC: `reason: Forbidden`, thông điệp `... cannot <verb> resource "<r>" ...` - bộ test đòi đúng dạng đó.
- (6) Node image của kind v0.31 trong CI là `kindest/node:v1.35.0` (log của job `kind`, run `39642205055`).

## Ba vòng QA đã bẻ gì

- **A (thiết kế):** không mục nợ nào trả trọn, và cổng `debt-ledger` đòi đủ bốn mã + 53 mục ⇒ giữ mục, thu hẹp, "đã trả
  một phần"; `I25` của 68d là phép lặp (test tự chọn token rồi thấy đúng token đó trong audit) ⇒ chỉ nửa "API server
  cưỡng chế"; `I24` "xin trước hạn" phải đi qua `ClusterAccess` với `now` tiêm vào; bộ test thường sẽ gom `tests/real`
  ⇒ loại trừ + cổng; ba đường lộ token (in ra, `expect` in giá trị, audit mức Request) ⇒ mask, không in, Metadata; ví dụ
  "`udp-traffic` đọc Deployment" sai với §12.2 và bảng "bị cấm" dựng từ bootstrap là vòng tròn ⇒ lấy từ §12.2 + SSRR;
  `watch` không có consumer và 410 nằm trong thân 200; quota admission 403 giả làm RBAC 403; CRD chưa cài trả 404 ⇒ SSAR;
  `egressTransport` chặn loopback; NetworkPolicy env đo được trên kind; audit chỉ khi bật, không sửa `cluster.yaml`;
  `trusted-deploy-cluster` cần đường sản phẩm ⇒ đợt riêng.
- **B (mã và plan):** `tests/real` không được import `cluster-runtime.ts` (chuỗi `egress.ts` → `@udp/http` → kiểm env) ⇒ phần
  dọn tự viết bằng `ClusterAccess`; `proxyService` luôn dùng token `traffic`, mà `traffic` chỉ có `services/proxy` trong
  `udp-system` ⇒ chỉ đo chiều âm (403 tới Prometheus ở `udp`); §12.2 ghi `services/proxy` "chỉ service nguồn metrics" nhưng
  bootstrap cấp cho mọi Service của `udp-system` - thắt bằng `resourceNames` không làm được vì lúc bootstrap chưa biết tên
  Service của adapter ⇒ sửa §12.2 cho đúng mã, quyết định D-P60; ba tệp dùng chung `udp-system` tên cố định và envtest kẹt
  `Terminating` ⇒ bootstrap MỘT lần trong `globalSetup`, `provide` chỉ id project và namespace (không token); `exclude`
  của vitest thay mặc định ⇒ `configDefaults.exclude`; `ENTRY_GLOBS` thêm `tests/real/*.ts` và cấu hình real; 403 cần
  thân trả lời ⇒ transport bọc đọc `res.clone()`; SSAR có trường `subresource` riêng, SSRR theo namespace và phải trừ quyền
  mặc định của mọi SA (đo bằng SA đối chứng), `incomplete` phải `false`; bộ so nội dung theo từng kind (10 kind); tiền tố
  `eyJ` trùng `EMPTY_DOCKER_CONFIG` ⇒ grep đúng token bằng `grep -cF`; sổ nợ không có tiền lệ "đã trả một phần" dạng
  blockquote ⇒ gạch đầu dòng `- **Đã đo (…):**` kèm `**Vì sao VẪN nợ:**`; cấu hình audit sinh ở `deploy/src/kind-audit.ts`,
  `extraArgs` của kubeadm v1beta4 là danh sách; đọc audit qua `UDP_REAL_AUDIT=file:…|docker:…|off` bắt buộc khai.
