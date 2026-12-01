# Đề xuất Phase 2 — cờ `--write=segment` cho E4 (mục nợ E4-segment)

Ngày: 01/12/2026. Trạng thái: **đã duyệt hộ** theo ủy quyền 07/11/2026 (đề xuất thỏa yêu cầu, tạo theo quy
trình: checklist 6 dòng, bằng chứng mức 2, rủi ro đã loop xuống thấp, không thoái cấp). Số ô 36 đã được
Thuận quyết ở R6 (30/11/2026). Tiêu chí Đạt của E4-segment trong sổ nợ **không đổi**; đề xuất này chỉ
quyết cách harness tạo được điều kiện mà tiêu chí mô tả.

## Checklist 6 dòng

1. **Thay đổi gì** — Thêm đường ghi segment vào `packages/experiments/scripts/e4.ts`
   (`--write=segment --segment-bytes=1024,1048576,4194304 --envs=1,5,10`): fixture là project
   1/5/10 environment, một segment dựng đúng byte theo thước `octet_length(conditions::text)`, flag
   `f0` có rule SEGMENT trỏ tới segment đó. Đo 36 ô (3 env × 3 cỡ × 2 mode × 2 notify, 50 lần/ô):
   độ trễ, byte trên dây, truy vấn mỗi lần — như đường ghi flag. Mỗi lần chạy ghi thêm byte của lô
   delta (tính từ `config_change_log`) và đường đi thật (delta hay snapshot, đọc từ metric SSE).
   Thêm phép đo phụ "burst" ở mode delta: đóng băng replica giữ stream (SIGSTOP), hai lần PUT qua
   replica thứ hai, mở băng — tạo lô hai dòng để kiểm nhánh `too-large` (V22). Thêm bước chạy vào
   job `measure` của CI (xếp sau Phase 1), sửa "~30 phút" trong sổ nợ thành số đúng.

2. **Phương án đã cân nhắc** — Tiêu chí so viết trước: tạo được lô > 8 MiB một cách xác định; đi qua
   đường ghi thật; không sửa mã sản phẩm chỉ để đo; đúng kịch bản V22 (replica tụt lại rồi đuổi kịp).
   - **(a) Đóng băng replica bằng SIGSTOP (CHỌN):** hai PUT qua replica B trong lúc replica A đóng
     băng ⇒ lô của A đúng hai dòng, xác định. Đúng kịch bản production của V22.
   - **(b) Chỉ assert "too-large ⟺ lô > 8 MiB" trên lô tự nhiên (bị loại):** lô tự nhiên luôn một
     dòng — `maxDeltaBytes` = 2 × trần segment được đặt đúng để một lần sửa ở trần luôn đi delta
     (chú thích ở `constants.ts`). V22 không bao giờ được kiểm; tiêu chí Đạt không đạt được.
   - **(c) Chèn dòng trực tiếp vào `config_change_log` (bị loại):** bỏ qua đường ghi thật và phải tự
     dựng lại `config_hash` — đo bản sao chép logic của harness, không đo sản phẩm.
   - **(d) Thêm env knob cho poll interval (bị loại):** sửa mã sản phẩm chỉ để đo; đóng băng replica
     đạt cùng kết quả mà không chạm mã sản phẩm.

3. **Đã tham khảo** — `changefeed-budget.integration.test.ts` (ngân sách lô cưỡng chế trong SQL; ba
   dòng ~3 MB ⇒ TOO_LARGE); mục `segment-cap-perf` (cách dựng segment ở đúng trần: 5 434 userId ký
   tự BMP 3 byte = 4 194 304 B theo thước jsonb); `e9.ts` + `src/e9.ts` (khuôn helper thuần có test
   riêng); draft `e4-segment-flags.diff` (ba TODO của nó đã được giải quyết bằng đọc code — xem
   Bằng chứng).

4. **Bằng chứng** — Mức 2 (đã kiểm nguồn, đọc code tại `1682a6d`):
   - Byte của lô = Σ `octet_length(payload::text)` các dòng sau con trỏ, theo từng environment
     (`deltasSql` trong `change-feed.interface.ts`); vượt 8 388 608 ⇒ `TOO_LARGE`.
   - Một dòng `segment.updated` ở trần ≈ 4 194 364 B (payload `{segment}` bọc conditions
     4 194 304 B): một dòng đi delta, hai dòng = 8 388 728 B > trần ⇒ TOO_LARGE.
   - Watcher không gọi `breaker.recordFallback` cho `TOO_LARGE`/`BULK_CHANGE`
     (`version.watcher.ts`); `changefeed_fallback_total` chỉ tăng qua `recordFallback`
     (`circuit-breaker.ts`) ⇒ bộ đếm đứng yên + một thay đổi nhỏ sau đó vẫn đi delta là bằng chứng
     breaker không mở.
   - Provider phát `f0` trong `flagsChanged` khi segment mà f0 trỏ tới đổi (`changedKeys`,
     `store.ts`) ⇒ điều kiện chờ sự kiện của harness giữ nguyên.
   - Dựng segment đúng byte: tổng jsonb::text của `{all: [], userIds}` = 24 + Σ byte từng id +
     4 × số id (khớp đúng số của segment-cap-perf: 24 + 4 172 544 + 21 736 = 4 194 304).
     `userIdsMax` = 10 000, `userIdMaxLength` = 256 ⇒ cỡ 4 MiB cần ký tự BMP 3 byte.
   - Provider chỉ hủy stream sau 50 giây không byte (heartbeat 20 s × 2,5) ≫ thời gian đóng băng
     (~10 s cho hai PUT ở trần).
   - Giả thuyết (kiểm khi chạy local trước CI): thời gian một PUT ở trần trên hình học CI; vòng
     poll đầu tiên sau mở băng thấy đúng hai dòng.

5. **Rủi ro mới sinh ra** — Mọi rủi ro còn lại đều thấp:
   - SIGSTOP chỉ có trên Linux. Giảm: burst chỉ chạy khi nền tảng hỗ trợ; không hỗ trợ thì ghi rõ
     vào result là bỏ qua — số chính thức của E4-segment là hình học CI (Linux) nên không mất bằng
     chứng. Dấu hiệu theo dõi: trường `burst` trong raw JSON.
   - PUT ở trần chậm (đo dev-geometry: transaction 6 435 ms trung vị) làm sự kiện vượt hạn chờ
     15 s của đường flag. Giảm: hạn chờ sự kiện 60 s ở mode segment, ghi vào `method` của result.
   - `config_change_log` phình ~45 MiB mỗi ô lớn. Giảm: xoá dòng theo (environment, version ≤ mốc
     cuối ô) ngay sau mỗi ô; `dispose()` của fixture xoá phần còn lại.
   - CI chạy lâu (~105 phút cho 36 ô). Giảm: timeout bước 150 phút, job `measure` 240 phút.
   - Đóng băng làm provider reconnect ⇒ mất lô hai dòng. Giảm: đóng băng ≪ 50 s; kiểm chứng local
     (ô 1 KiB × 1 env) trước khi lên CI; dấu hiệu: `snapshot` byte tăng bất thường ở lần chạy
     thường (không phải burst).

6. **Chạm vào đâu và rút lui** — `packages/experiments/scripts/e4.ts` (thêm nhánh segment, đường ghi
   flag không đổi logic); `packages/experiments/src/segment-size.ts` (mới: dựng conditions đúng
   byte + phân loại đường đi, hàm thuần) + `packages/experiments/tests/segment-size.test.ts`;
   `packages/test-support/src/service.ts` (thêm `pid()` vào `RunningService`, cộng thêm thuần);
   `.github/workflows/ci.yml` (bước segment trong job `measure`, sau khi Phase 1 merge);
   `docs/measurements/kiem-chung-con-no.md` (sửa "~30 phút", ghi phương pháp burst vào mục
   E4-segment). Rút lui: nhánh riêng `feat/e4-segment`, chỉ merge khi cổng xanh; revert commit là
   về trạng thái cũ, không có migration hay thay đổi dữ liệu bền nào.

## Thứ tự làm (loop nhỏ trong loop lớn)

1. Helper thuần (dựng byte + phân loại đường đi) + test đơn vị → cổng xanh.
2. `pid()` trong test-support + đường segment trong `e4.ts` (fixture, cell, burst) → cổng xanh.
3. Kiểm chứng local trên Postgres của VM (dựng DB scratch + migrate + seed): ô 1 KiB × 1 env,
   vài lần chạy + một burst — phải thấy delta ở lần thường, TOO_LARGE ở burst 4 MiB thu nhỏ
   (kiểm cơ chế bằng hai PUT 4 MiB nếu máy chịu được, không thì 1 MiB × burst hai dòng vẫn delta
   đúng kỳ vọng của bất đẳng thức).
4. Bước CI trong job `measure` (sau Phase 1 merge) → dispatch → đọc raw → ghi sổ nợ.
