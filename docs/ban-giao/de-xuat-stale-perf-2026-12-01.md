# Đề xuất: đưa `/flags/stale` xuống dưới ngưỡng 500 ms (mục nợ stale-perf)

Ngày: 01/12/2026. Tự duyệt hộ theo ủy quyền 7/11 (bằng chứng hai mức đầu, rủi ro đã loop xuống thấp).

## 1. Thay đổi gì — một câu

Song song hoá các câu đọc độc lập trong `staleFlags` (Service 2), thêm `INCLUDE (eval_count)`
vào index duy nhất của `flag_evaluation_stats` để câu gộp đi index-only scan, và thêm chế độ
`--stale-only` cho `scratch-measure` để đo lại trên CI trong ~10 phút thay vì ~70.

## 2. Phương án đã cân nhắc

Tiêu chí so (viết trước khi so): (a) p95 `/flags/stale` trên CI ≤ 500 ms với biên an toàn
≥ 10%; (b) không đổi kết quả phân loại stale/archive; (c) không tăng chi phí ghi telemetry
đáng kể; (d) rút lui được bằng một migration ngược; (e) ít mã mới nhất đạt được (a).

- **A. Chỉ song song hoá 5 câu đọc S2.** Tiết kiệm ~3 vòng RTT ≈ 40 ms (RTT CI đo được
  13,9 ms). p95 dự kiến ~470 ms — đạt nhưng biên mỏng, một lượt CI nhiễu là rớt lại.
  Thua tiêu chí (a) về biên.
- **B. A + index phủ `INCLUDE (eval_count)` (CHỌN).** Câu gộp hiện quét 864 000 hàng qua
  bitmap heap scan (index duy nhất + heap). Index phủ cho index-only scan: đọc ~1/3 số
  buffer, không chạm heap. Chi phí ghi: index lớn thêm ~7 MB ở 864 000 hàng, đường ghi
  upsert không đổi. Rút lui: migration tạo lại index cũ.
- **C. A + bảng gộp theo ngày riêng cho cửa sổ stale** (giữ hàng giờ cho ngày biên để
  chính xác tuyệt đối). Quét 864 000 → ~65 000 hàng, chắc chắn đạt biên lớn. Nhưng thêm
  bảng + migration + backfill + đường ghi kép + đường đọc lai + test tương đương — nặng
  nhất, giữ làm bước leo thang nếu B không đủ.
- **Bị loại:** cache phản hồi stale 60 s (làm phép đo mất ý nghĩa, ngưỡng đo chi phí route
  thật); hạ ngưỡng 500 ms (đổi giao thức, thuộc quyền Thuận); thêm index thường
  `(flag_id, environment_id, variant_key, bucket_hour, eval_count)` dạng cột khoá thứ năm
  (đổi tính duy nhất, sai); `SET LOCAL max_parallel_workers_per_gather` (instance CI chia
  sẻ CPU, không chắc có worker trống).

## 3. Đã tham khảo ai

Sổ nợ mục `stale-perf` (23/09/2026): index phủ từng bị bác vì planner chọn index-only
scan 370 ms thua parallel seq scan 260 ms — trên máy dev đĩa nhanh, 3 worker. Bối cảnh CI
khác: database scratch dùng chung instance, buffer ấm sau 200 lượt đo, chi phí nằm ở số
buffer đọc và CPU gộp chứ không phải đĩa. Mượn kết luận cũ làm cảnh báo (planner có thể
chọn kế hoạch chậm hơn trên máy nhiều worker) nhưng không mượn nguyên verdict: đo lại
trên chính hình học CI bằng dispatch, verdict đăng ký trước.

## 4. Bằng chứng

- **Đã chạy thử (CI):** dispatch 46710386629, commit `6f8339c`, round-trip 13,9 ms,
  `rowsSeeded` = 864 000: `/flags/stale` p50 457,7 ms, p95 513,8 ms, p99 592,8 ms
  (200 mẫu, `raw/stale-perf-20261201-1910.json`); `/flags?include=stats` p95 220,3 ms.
  Phân bố mẫu stale: đa số 450–465 ms, đuôi 537–711 ms — chi phí nền ~455 ms cộng nhiễu.
- **Đã chạy thử (local):** dựng bảng đúng hình migration + 864 000 hàng, `VACUUM ANALYZE`,
  `EXPLAIN (ANALYZE, BUFFERS)` câu `staleAggregatesOf`: Parallel Bitmap Heap Scan trên
  index duy nhất, bitmap index scan đọc 11 544 buffer index + heap 22 158 buffer (máy VM
  chậm, số tuyệt đối không chuyển sang CI được; hình kế hoạch và tỉ lệ buffer thì có).
  Ép seq scan: chậm hơn bitmap trên cùng máy.
- **Đã kiểm nguồn:** `stats.service.ts` chạy 5 câu đọc TUẦN TỰ (chú thích chủ đích: pool
  S2 5 khe dùng chung `/sdk/config`); `hourlyDays = 92` nên cửa sổ 30 ngày ở production
  cũng toàn hàng giờ — phép đo trung thực, rollup retention không cứu được cửa sổ này.
- **Giả thuyết:** index-only scan trên CI cắt phần quét đủ để p95 xuống ≤ 450 ms. Kiểm
  bằng dispatch `--stale-only` sau khi gộp; không đạt thì leo thang phương án C.

## 5. Rủi ro mới sinh ra

- **R1 — planner chọn index-only nhưng chậm hơn trên instance nhiều worker** (đã thấy ở
  dev 23/09). Mức: trung bình → đã loop: verdict đăng ký trước bằng dispatch CI; nếu p95
  không cải thiện, migration ngược bỏ INCLUDE (một file) và chuyển phương án C. Dấu hiệu
  theo dõi: p95 dispatch đầu tiên sau gộp.
- **R2 — song song hoá chiếm pool S2, `/sdk/config` chậm thoáng qua.** Mức: thấp. Ba câu
  chạy song song chỉ gồm 1 câu dài (gộp, vốn đã giữ 1 khe ~300 ms) + 2 câu ngắn; tổng
  thời gian chiếm pool giảm so với tuần tự. Dấu hiệu: test hiện có của stats + đo E4
  không đổi (E4 đo đường config, chạy lại trong dispatch đầy đủ sau).
- **R3 — migration tạo lại index duy nhất khoá bảng ghi telemetry.** Mức: thấp. Tạo index
  mới bằng `CREATE UNIQUE INDEX` thường trên bảng 864 000 hàng là giây; production bảng
  lớn hơn nhưng vẫn là thao tác một lần lúc deploy, migration chạy trong migrate job
  trước khi service lên. Dùng `CONCURRENTLY` không được trong transaction của Prisma
  migrate — chấp nhận khoá ngắn, ghi rõ trong migration.
- **R4 — kết quả phân loại đổi do song song hoá.** Mức: thấp. Các câu đọc độc lập, cùng
  một `asOf`; thứ tự ghép kết quả giữ nguyên. Test stats hiện có + test tương đương
  (chạy staleFlags trước/sau trên cùng fixture) canh.

## 6. Chạm vào đâu và rút lui thế nào

- `services/flag-service/src/modules/stats/stats.service.ts` — `staleFlags`: hai đợt
  `Promise.all` (candidates + firstReportAt; rồi aggregates + coverage + liveRollouts).
- `packages/db/prisma/migrations/<mới>/migration.sql` — bỏ index duy nhất cũ, tạo lại
  cùng 4 cột khoá + `INCLUDE (eval_count)`; `schema.prisma` cập nhật tương ứng nếu
  Prisma mô tả index này.
- `packages/db/scripts/scratch-measure.ts` — cờ `--stale-only` (chỉ migrate + seed +
  stale), khẳng định trong `deploy/tests/ci-workflow.test.ts` không đổi (bước đo giữ
  nguyên lệnh mặc định).
- Rút lui: revert commit service + migration ngược tạo lại index cũ; số đo CI của bản
  revert là bằng chứng đóng vòng.
