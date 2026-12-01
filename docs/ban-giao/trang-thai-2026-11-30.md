# Bàn giao - UDP, 30/11/2026

Tài liệu này đọc được mà không cần phiên làm việc nào. Nó thay `trang-thai-2026-10-23.md` ở vai "điểm bắt đầu cho
người tiếp theo"; tệp đó giữ nguyên phần Plan #67. Nguồn sự thật của thiết kế là `docs/UDP_design.md`; của phép đo là
`docs/measurements/` (nợ trong `kiem-chung-con-no.md`); của từng plan là `docs/plans/`.

**Trạng thái một câu:** Plan #68 (nhánh `p68-cluster-real`, PR #5 vào `main`) — `test:real` chạy `ClusterAccess`,
`TokenRequest` và RBAC ba SA trên API server thật (envtest ở máy dev, kind ở CI); **53 mục nợ kiểm chứng**, Plan #68
không thêm/không bớt mục nào, 4 mục thu hẹp kèm "đã trả một phần". Lượt CI của PR: run `46483006363` (xanh, 15m 23s, 30/11/2026 — cả 8 job success, gồm job `kind` với `test:real`); tiêu chí 1 của plan đã đủ. **Chưa gộp vào `main`.**

Quyền của phiên: được push các nhánh và gộp PR giữa các nhánh không phải `main`; **không** merge vào `main`.

---

## 1. Nhánh và PR

| Nhánh              | Đỉnh      | Vai                                                                                |
| ------------------ | --------- | ---------------------------------------------------------------------------------- |
| `main` (remote)    | `07346f1` | PR #1 đã gộp 30/11 (Plan #16–#67); lượt `push` đầu tiên đỏ ở `build-smoke` (mục 3) |
| `p68-cluster-real` | f87412e   | Plan #68, PR #5 vào `main` — chờ review/chủ repo gộp                               |

Nhánh đã rebase lên `main` `07346f1` (30/11, sạch không xung đột); commit tạm tiếng Việt `81559ae` đã loại, thay bằng
`179c471` đúng conventional. Bundle dự phòng trước rebase:
`~/workspace/your_files/udp-plan-64/p68-cluster-real-truoc-rebase-2026-11-30.bundle` (đã verify).
PR đích là `main` — plan ghi PR vào `p61-dong-goi` nhưng nhánh đó đã xóa 30/11.

## 2. Plan #68 - `ClusterAccess`, `TokenRequest`, RBAC trên API server thật (spec, plan: `docs/plans/plan68-*.md`)

| Commit    | Nội dung                                                                                                 |
| --------- | -------------------------------------------------------------------------------------------------------- |
| `c3f4077` | docs draft — spec + plan                                                                                 |
| `0b6f4f6` | docs vòng review 1 — phần trả một phần, vệ sinh token, bảng RBAC §12.2                                   |
| `3176c79` | docs đo namespace deletion + 403 shapes trên envtest                                                     |
| `7bf6ad0` | docs vòng review 2                                                                                       |
| `e53db5d` | 68a–d — bộ test `test:real`, `deploy/envtest/up.sh`, audit policy                                        |
| `8354d9c` | style — format audit policy                                                                              |
| `179c471` | kind audit (`deploy/src/kind-audit.ts`) + `deploy/kind/test-real.sh` + bước `test:real` trong job `kind` |
| `2e08d51` | sửa sau review — bịt rò token SA ở đường đỏ, `proxyService` chỉ kind, số dòng §12.2, `README.md` envtest |
| 435ea63   | 68e — sổ nợ 4 mục, thiết kế (D-P60, §4.6, §12.2, §13.3, §13.5, §16), chú thích `Sổ nợ:` trong test       |
| a17a8e2   | bàn giao này                                                                                             |

Những gì giờ đúng:

- Bộ test real tách đúng: `vitest.real.config.ts` chỉ gom `tests/real/**/*.real.test.ts`, cấu hình thường loại
  `tests/real/**` (cổng `vitest-include` canh). Ba biến `UDP_REAL_KUBE_API`/`UDP_REAL_KUBE_CA`/`UDP_REAL_KUBE_TOKEN`
  thiếu một thì test NÉM, không bỏ qua.
- `test:real` áp `bootstrapManifests` hai lần — lần hai không đổi nội dung; `probe` ⇒ `reachable` kèm
  `serverVersion`; `read` đối tượng không có ⇒ `null`; `delete` hai lần đều thành công; `patch` đối tượng
  không có ⇒ `ClusterCallFailedError` 404. Chỉ trên kind: NetworkPolicy kẹp của namespace env, `proxyService`
  tới Service ngoài `udp-system` bị 403.
- `TokenRequest` ba SA: payload có `jti`, `sub` đúng SA, `exp - iat` = 3600 giây; xin lại ĐÚNG mốc
  `expiresAt - skew` (1 rồi 2 lời gọi, cả hai token đều được API server nhận).
- RBAC §12.2: mọi ô "cố tình không được phép" đều bị API server từ chối; mọi ô bootstrap khai đều được cấp
  (SSAR từng ô, gửi thẳng bằng `fetch`, không `kubectl auth can-i`); SSRR khẳng định không quyền thừa (trừ quyền
  mặc định của mọi SA, đo bằng SA đối chứng); lời gọi thật cho core/apps — 403 đúng dạng RBAC; audit log mang
  đúng username của SA.
- Token không lộ: `::add-mask::` cho token quản trị tạm trong CI, `real.env` quyền 0600, audit policy mức
  `Metadata` (không thân request), `test-real.sh` grep đúng chuỗi token quản trị trong đầu ra test và audit log
  (0 lần khớp mới qua). Lỗi đã bịt ở vòng review: assertion đếm token SA chỉ assert trên con số, không đưa mảng
  JWT vào `expect` (khi đỏ, vitest in toàn bộ giá trị nhận được).

Những gì VẪN nợ (ghi trong sổ, không mục nào trả trọn):

- `watch`/410 Gone và 429 `Retry-After` — không consumer `watch`, không ép được 429 trên một node.
- `egressTransport` của Service 1 — chặn loopback nên không tới được kind hay envtest.
- Truy vấn thật qua `proxyService` tới Prometheus trong cluster — mới chỉ đo chiều âm (403).
- Lượt deploy đầy đủ qua mã nghiệp vụ rồi nhóm audit theo `(user, resource, verb)` — phép kiểm ở đợt này chỉ
  chứng minh cơ chế đối chiếu bằng audit log, không chứng minh toàn bộ lượt deploy.
- Token trong `audit_logs`/`cloud_credentials`/log Service 1 và `expiresAt` của route cấp token — đợt này chỉ
  kiểm đầu ra của tiến trình test và audit log của API server.

Hai điểm đã sửa cho đúng trong đợt này (không phải lỗi code mới):

- **D-P60:** §12.2 và §4.6 ghi `services/proxy` "chỉ trên service của nguồn metrics", sai với mã — bootstrap cấp
  cho mọi Service trong `udp-system` (thắt bằng `resourceNames` không làm được vì lúc bootstrap chưa biết tên
  Service của adapter). Bảo đảm còn lại là `proxyService` chỉ gọi được service trong `udp-system`.
- **§14 trong plan là lỗi trỏ:** §14 không có đoạn nào về I24/I25; nội dung đó nằm ở §13.3 (bảng bất biến, hàng
  I24/I25) — đã sửa ở §13.3, không thêm nội dung mới vào §14.

## 3. Lượt CI

- **PR #5, run `46483006363`:** success (15m 23s, 30/11/2026) — cả 8 job success: typecheck/lint/format, python provider (ruff, mypy, pytest), full test suite on a scratch database, I28, portal demo, signing e2e, kind (gồm `test:real`), vm.
- **Lượt `push` của `main` sau merge PR #1 — run `46465209202` (30/11 16:43 UTC): failure.** Chỉ `build-smoke`
  đỏ (6 matrix: dockerfile exit 127, node/python/dotnet/java-maven/go exit 1); các job còn lại không thấy lỗi trong
  phần đọc được (chỉ cảnh báo Node 20 deprecated). Đây là lượt `push` đầu tiên trên `main` nên `build-smoke` mới
  chạy lần đầu — trên PR #1 nó bị skip theo thiết kế. **Không phải do Plan #68** (nhánh p68 chưa chạm `build-smoke`),
  nhưng cần chẩn đoán riêng trước khi gộp PR tiếp theo: nếu `main` đỏ sẵn, cổng merge của PR #68 vẫn xanh được
  (PR không chạy `build-smoke`), song lượt `push` sau gộp sẽ lại đỏ.
- Cổng local 30/11 (VM này): typecheck `@udp/deploy` PASS; `kind-audit.test.ts` 4/4 PASS; design-lint
  `vitest-include` + `ci-entry-purity` 9/9 PASS; `debt-ledger` 7/7 PASS (sổ vẫn 53 mục); prettier + eslint trên
  file plan 68 đổi PASS. Typecheck `@udp/core-backend` và test `@udp/deploy` đỏ do môi trường VM (thiếu Prisma
  client, thiếu kubectl) — 0 lỗi trong file plan 68; CI GitHub mới là nguồn sự thật cho chúng. `test:real` không
  chạy được ở máy này ngoài envtest (không có kind/Docker).

## 4. Chưa chứng minh được, và việc tiếp

1. **Điền run id CI vào 4 bullet "Đã đo" của sổ nợ — ĐÃ XONG (commit này):** run `46483006363` đã điền vào cả 4 bullet; file bàn giao này cũng đã điền PR #5, SHA `f87412e`, run id; đã push thêm một commit lên PR.
2. **Chẩn đoán `build-smoke` đỏ trên `main`** (run `46465209202`) — ngoài phạm vi Plan #68, chưa có spec/plan.
3. **Chủ repo gộp PR #5 vào `main`** sau khi CI xanh (luật cứng: CI còn lỗi thì tuyệt đối không merge).
4. Kiểm thoái cấp R11 — ĐÃ ĐO (30/11/2026, số chi tiết ở `docs/plans/plan68-plan.md` §"Kiểm cuối (R9) và
   kiểm thoái cấp (R11)"): `deploy:up` kind trên CI có audit (run `46483006363`) 214 s vs không audit (run
   `46465209202`) 218 s — không chậm lại; E2E kind 249 s = 249 s; audit log envtest sau một lượt `test:real`
   đầy đủ là 562.564 byte (~0,54 MB), 616 dòng, 0 lần `eyJ` — nhỏ hơn nhiều so với trần 50 MB / 100 MB.
   Kết luận: không thoái cấp. Chưa đo được: kích thước audit log trên kind và E9 "không đổi".
5. `BASELINE` trong `rbac.real.test.ts` ghim cứng theo Kubernetes 1.35 (quyền mặc định của mọi SA trích từ nguồn
   1.35); nếu CI lên kind/k8s mới hơn và `system:basic-user` đổi, test SSRR của SA đối chứng đỏ dù RBAC của UDP
   vẫn đúng. Chưa xảy ra; khi xảy ra thì đo lại baseline theo version chạy thật.
6. 49 mục nợ còn lại, `sdk-publish-real` (tài khoản npm, PyPI của chủ repo).

## 5. Máy này

7,7 GiB RAM, 2 core. Không kubectl (cổng deploy/test cần kubectl chỉ chạy trên CI), không Docker/kind ở máy;
`test:real` ở máy chỉ chạy được trên envtest (`deploy/envtest/up.sh`, mỗi lượt phải chạy lại vì namespace kẹt
`Terminating`). Node 24, pnpm 9.12.0.
