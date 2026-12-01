# Đề xuất: bảng gộp theo ngày cho câu đọc stale (leo thang phương án C)

Ngày: 01/12/2026. Mục sổ nợ: `stale-perf` (`docs/measurements/kiem-chung-con-no.md`).
Đây là bước leo thang đã đăng ký trước trong đề xuất stale-perf cùng ngày
(`de-xuat-stale-perf-2026-12-01.md`): phương án B (song song hoá + index phủ,
PR #13) không đạt thanh p95 ≤ 500 ms trên CI nên chuyển sang phương án C.

## 1. Thay đổi gì — một câu

Thêm bảng `flag_evaluation_stats_daily` (một hàng cho mỗi
(flag, environment, variant, ngày UTC), duy trì trong cùng câu ghi với bảng
giờ) và viết lại `staleAggregatesOf` để các ngày trọn đọc từ bảng ngày, chỉ
ba ngày chứa ngưỡng (30/14/7 ngày) đọc ở độ phân giải giờ — kết quả trùng
khớp tuyệt đối với câu đọc hiện tại.

## 2. Phương án đã cân nhắc

Tiêu chí so sánh viết trước khi so: (a) p95 `/flags/stale` trên CI ở
864 000 hàng ≤ 500 ms với biên an toàn ≥ 2×; (b) kết quả phân loại stale
không đổi một bit so với câu đọc hiện tại; (c) không đổi ngữ nghĩa sản phẩm
(ngưỡng 30/14/7 ngày tính theo giờ chính xác như cũ); (d) chi phí ghi thêm
trên đường ingest đo được và nhỏ; (e) rút lui được bằng một PR đảo ngược.

- **Phương án B (đã làm, PR #13)**: song song hoá 5 câu đọc + index phủ
  5 cột. Đo CI: dispatch `46743589684` p95 838,7 ms (vòng đi-về database
  58,3 ms — hình học suy giảm), dispatch `46758406718` p95 659,4 ms ở vòng
  đi-về 2,6 ms. Cả hai đều trên ngưỡng; câu gộp quét 864 000 hàng vẫn là
  phần chi phối. Bị loại bởi số đo, đúng verdict đã đăng ký.
- **Phương án C (CHỌN)**: bảng gộp theo ngày như mô tả ở mục 1. Hàng quét:
  3 ngày biên × 1 200 nhóm × 24 giờ + ~28 ngày × 1 200 hàng ngày ≈ 92 000
  hàng thay vì 864 000. Đo tại chỗ trên database probe đúng hình migration
  (864 000 hàng): câu gộp 447 ms → ~175 ms; hai câu đọc cho kết quả trùng
  khớp tuyệt đối trên 1 201 nhóm, kể cả hàng đếm 0 và hàng nằm đúng giờ
  ngưỡng (bằng chứng mục 4).
- **Phương án D — căn ngưỡng theo ngày** (settled 14 ngày thành 14 ngày
  lịch trọn): câu đọc chỉ còn bảng ngày, nhanh hơn C một chút, nhưng đổi
  ngữ nghĩa phân loại (flag được coi là settled sớm/muộn tới 24 giờ so với
  hiện tại). Đây là thay đổi hành vi sản phẩm, thuộc quyền quyết của chủ dự
  án, không tự làm trong một PR hiệu năng. Bị loại.
- **Phương án E — cache phản hồi `/flags/stale`**: đã loại từ đề xuất
  trước (làm phép đo mất nghĩa, dữ liệu cũ tới 60 giây ở màn hình dọn dẹp).

## 3. Đã tham khảo ai

- Chính repo này: `stats.rollup.job.ts` đã gộp hàng giờ quá 92 ngày thành
  hàng 00:00 UTC trong cùng bảng (retention, D8) — phương án C mượn đúng
  kỷ luật ngày UTC của job đó (`date_trunc('day', bucket_hour, 'UTC')`),
  nhưng duy trì bảng ngày cho MỌI ngày ngay tại ingest thay vì chờ 92 ngày,
  vì cửa sổ stale chỉ dài 30 ngày.
- Mẫu materialized aggregate duy trì tại ghi (write-time rollup) là cách
  chuẩn cho bài toán "đếm theo cửa sổ trượt trên bảng sự kiện theo giờ":
  trả chi phí ghi nhỏ, đều, để câu đọc không quét toàn bộ lịch sử. Khác
  biệt cần thiết ở đây: ba ngưỡng không căn theo ngày nên ba ngày biên vẫn
  phải đọc hàng giờ — phần "giờ ở biên" giữ ngữ nghĩa cũ chính xác.

## 4. Bằng chứng

- **Đã chạy thử (CI, hai dispatch stale-only trên `095fe44`)**: p95
  838,7 ms (run `46743589684`, vòng đi-về 58,3 ms) và 659,4 ms (run
  `46758406718`, vòng đi-về 2,6 ms, p50 374,5 ms, p99 1 453,9 ms);
  `rowsSeeded` = 864 000 cả hai lượt; `listStats` p95 439,2 / 87,8 ms.
  File raw: `stale-perf-20261201-2120.json`, `stale-perf-20261201-2223.json`.
  Kết luận: phương án B không đạt thanh đã đăng ký (p95 ≤ 500 ms) ngay cả
  ở hình học database nhanh hơn lượt đo gốc.
- **Đã chạy thử (tại chỗ, database probe `stale_probe2`, 864 000 hàng đúng
  hình seed của sổ nợ + hàng biên chèn thêm)**: câu đọc mới cho kết quả
  `EXCEPT` hai chiều = 0 hàng khác biệt so với câu đọc hiện tại trên
  1 201 nhóm; nhóm biên kiểm tay đúng từng con số (hàng ở giờ cắt của
  ngưỡng bị loại đúng, hàng đếm 0 không kéo `lastEvaluatedAt`, nhóm toàn
  đếm 0 không xuất hiện). `EXPLAIN ANALYZE`: câu cũ 447 ms (Index Only
  Scan 864 002 hàng, 14 415 buffer) → câu mới ~175 ms (92 402 hàng,
  HashAggregate). Số tại chỗ không chuyển thẳng sang CI được; nó chứng
  minh cơ chế (ít hàng hơn 9,4 lần) và tính đúng, verdict cuối vẫn là
  dispatch CI sau khi gộp.
- **Đã kiểm nguồn (đọc code tại `095fe44`)**: `staleAggregatesOf`
  (`stats.repository.ts:387`) là câu quét duy nhất còn lại trên đường
  stale; `upsertStatsSql` là một câu ghi duy nhất cho bảng giờ nên bảng
  ngày duy trì được trong cùng câu, cùng transaction, không thêm vòng
  đi-về; job rollup retention chỉ chạm hàng > 92 ngày nên không giao
  thoa với ba ngày biên (≤ 30 ngày); quyền vai: `udp_s1` SELECT,
  `udp_s2` SELECT/INSERT/UPDATE/DELETE trên bảng giờ (migration
  `20260908083000`) — bảng ngày nhận đúng bộ quyền đó.
- **Giả thuyết**: p95 CI sau C rơi vào khoảng 200–300 ms (suy từ tỉ lệ
  hàng quét và phần chi phí còn lại của route ~90 ms đo ở dispatch
  `46758406718`). Cách kiểm: dispatch stale-only sau khi gộp, đọc
  `rowsSeeded` + p95 từ file raw, áp thanh 500 ms như cũ.

## 5. Rủi ro mới sinh ra

- **R1 — Bảng ngày lệch khỏi bảng giờ** (mức: trung bình nếu xảy ra, vì
  phân loại stale sai âm thầm). Giảm: duy trì trong cùng một câu SQL với
  câu ghi giờ (một transaction, không có đường ghi nào khác vào bảng giờ
  ngoài `upsertStatsSql` và job rollup retention — job rollup chỉ gộp
  hàng > 92 ngày đã có mặt trong bảng ngày từ ingest nên không cộng đôi);
  backfill migration gộp từ bảng giờ tại thời điểm áp; test tích hợp
  khẳng định bảng ngày khớp bảng giờ sau một lô ghi qua nhiều ngày và
  `staleAggregatesOf` khớp phép tính tay trên fixture có giờ biên.
  Dấu hiệu theo dõi: test tích hợp đỏ; hạn kiểm: CI của PR này.
- **R2 — Chi phí ghi ingest tăng** (mức: thấp). Một upsert thêm cho mỗi
  nhóm-ngày trong lô (≤ số nhóm-giờ của lô). Giảm: cùng một câu SQL,
  không thêm vòng đi-về; khóa hàng theo thứ tự cố định như câu ghi giờ
  để tránh deadlock giữa hai replica. Dấu hiệu: test tích hợp
  `evalstat-upsert` và `sdk-stats` vẫn xanh; không có ngưỡng đo riêng
  cho ingest trong sổ nợ.
- **R3 — Backfill trên bảng giờ lớn ở production** (mức: thấp ở quy mô
  hiện tại). Một câu `INSERT ... SELECT ... GROUP BY` chạy trong
  migration; ở 864 000 hàng tại chỗ chạy dưới 4 giây. Nếu bảng giờ
  production lớn hơn nhiều bậc, migration chậm tương ứng — ghi nhận,
  không chặn vì hệ thống chưa có dữ liệu production ở quy mô đó.
- **R4 — `last_bucket_hour` sai khi có hàng đếm 0** (mức: thấp). Giảm:
  cột cho phép NULL, chỉ hàng `eval_count > 0` mới nâng nó
  (`max(...) FILTER`, `GREATEST` bỏ qua NULL); câu đọc lọc
  `eval_count > 0` ở cả hai bảng nên hàng ngày toàn đếm 0 không xuất
  hiện — đã kiểm ở probe.
- **R5 — Planner trên CI chọn kế hoạch khác tại chỗ** (mức: thấp).
  Hàng quét giảm 9,4 lần là cơ chế không phụ thuộc kế hoạch; dispatch
  sau gộp là trọng tài cuối.

## 6. Chạm vào đâu và rút lui thế nào

- `packages/db/prisma/schema.prisma`: model `FlagEvaluationStatDaily` +
  quan hệ ngược trên `FeatureFlag`, `Environment`.
- `packages/db/prisma/migrations/20261201230000_stats_daily_rollup/`:
  tạo bảng + index + khóa ngoại + cấp quyền hai vai + backfill.
- `services/flag-service/src/modules/stats/stats.repository.ts`:
  `upsertStatsSql` thêm CTE ghi bảng ngày; `staleAggregatesOf` viết lại
  (biên ngày tính ở JS theo UTC, ba nhánh giờ + một nhánh ngày hợp bằng
  `UNION ALL`, phần tổng hợp giữ nguyên).
- `services/core-backend/scripts/measure-stale.ts`: sau khi dựng hàng giờ
  bằng INSERT trực tiếp (đi vòng qua ingest), chạy cùng câu backfill để
  bảng ngày phản ánh đúng điều ingest sẽ duy trì, rồi `VACUUM (ANALYZE)`
  cả hai bảng. `rowsSeeded` vẫn là số hàng giờ (864 000).
- Test: mở rộng `evalstat-upsert.integration.test.ts` (bảng ngày sau lô
  ghi) và thêm test cho `staleAggregatesOf` trên fixture giờ biên
  (file test tích hợp stats hiện có phù hợp nhất).
- Rút lui: đảo ngược PR (bảng ngày bị bỏ, câu đọc quay về quét bảng giờ);
  dữ liệu bảng giờ không bị chạm nên không mất gì. Index phủ của PR #13 bị
  bỏ trong cùng migration này: hai dispatch sau PR #13 cho thấy nó làm câu
  đọc chậm hơn trên CI (659,4 ms ở vòng đi-về 2,6 ms so với 513,8 ms không
  index ở vòng đi-về 13,9 ms) — đúng cơ chế planner chọn index-only scan
  một luồng đã ghi trong sổ nợ từ trước; ba nhánh giờ của câu đọc mới đi
  qua index `bucket_hour` sẵn có.
