# Đề xuất: bước E3 vào job `measure` (E3-quiet + E3-stats trên runner CI)

Ngày: 01/12/2026. Trạng thái: soạn sẵn, thi công sau khi Phase 1 (job measure) gộp vào main.
Cơ sở duyệt: ủy quyền duyệt hộ 7/11/2026 + lệnh thường trực 10/11 (đề xuất theo quy trình, rủi ro loop xuống thấp).

## 1. Thay đổi gì

Thêm chế độ `--e3` cho `scratch-measure` và một bước CI tương ứng trong job
`measure`: chạy `e3 --rounds 5` (E3-quiet, có S2 trên database scratch), rồi
hai nhánh `e3 --report-stats=off/on --rounds 5 --skip-remote` (E3-stats) trong
cùng một phiên, artifact `E3-*.json`.

## 2. Phương án đã cân nhắc

Tiêu chí so sánh (viết trước): (i) tiền đề của sổ nợ có thỏa không ("≥ 4 GiB
RAM trống… hoặc runner CI" — sổ nợ ghi rõ runner CI là tiền đề hợp lệ);
(ii) hai nhánh E3-stats có chạy cùng phiên, xen kẽ trạng thái máy không;
(iii) không làm chậm CI thường; (iv) số đo có tự kiểm độ yên (p50 lệch < 20%)
để kết luận đứng được.

- **Phương án A (chọn): bước `--e3` trong job `measure` hiện có.** Runner
  ubuntu-24.04 (4 vCPU, 16 GiB) thỏa tiền đề "runner CI"; hai nhánh stats chạy
  liên tiếp trong cùng một bước, cùng một runner, cách nhau ~2 phút — đúng yêu
  cầu "cùng một phiên"; job chỉ chạy tay nên CI thường không chậm; tiêu chí
  p50 lệch < 20% của E3-quiet tự kiểm độ yên của runner, đỏ thì kết luận là
  "runner chưa đủ yên" chứ không phải số sai lặng.
- **Phương án B (loại): đo trên VM của trợ lý.** Đã đo 30/11: máy nhiễu (load
  tới 29 trên 2 core, p50 lệch 53,7%/79,6%) — không kết luận được. Loại theo
  tiêu chí (i).
- **Phương án C (loại): chờ máy Windows của Thuận yên rồi đo tay.** Tiền đề
  thỏa được nhưng phụ thuộc lịch của Thuận và không lặp lại được bằng một lệnh
  dispatch; sổ nợ cho phép runner CI nên không cần chờ. Loại theo (iii) tính
  lặp lại.

## 3. Đã tham khảo ai

Khuôn job `measure` Phase 1 (scratch-measure + artifact raw/), khuôn bước
E4-segment Phase 2 (`--segment`). Mượn: cùng wrapper, cùng cơ chế artifact,
cùng kỷ luật "số chỉ xong khi commit vào raw/". Khác: E3-stats hai nhánh phải
chạy liên tiếp trong một bước (không tách hai bước CI, vì hai bước có thể
cách nhau bởi hàng đợi — vẫn cùng runner nhưng phiên bị cắt; một bước giữ
chúng cách nhau đúng thời gian chạy nhánh đầu).

## 4. Bằng chứng

- Đã kiểm nguồn: sổ nợ mục E3-quiet/E3-stats (tiền đề "hoặc runner CI", lệnh,
  thanh Đạt) — đọc nguyên văn 01/12/2026.
- Đã chạy thử: E3 local 30/11 (cả hai nhánh) — máy nhiễu, không kết luận;
  chứng minh script chạy được và định dạng raw đúng.
- Giả thuyết: runner CI đủ yên cho p50 lệch < 20% — cách kiểm: chính tiêu chí
  Đạt của E3-quiet trong lần dispatch đầu; không đạt thì ghi thật "runner chưa
  đủ yên" và quay lại phương án C, không nới ngưỡng.

## 5. Rủi ro mới sinh ra

- R1: runner nhiễu làm E3-stats chênh > 10% giả → kết luận sai về R21.
  Giảm: tiêu chí E3-quiet (p50 lệch < 20%) chạy CÙNG bước làm chứng độ yên;
  nếu E3-quiet không đạt độ yên thì số E3-stats của lượt đó không dùng để kết
  luận (ghi rõ trong sổ nợ khi commit raw). Dấu hiệu theo dõi: `freeMemoryGiB`
  - độ lệch p50 trong raw. Hạn kiểm: lần dispatch đầu.
- R2: bước E3 kéo dài job measure. Giảm: trần riêng 30 phút (E3-quiet ~5 phút
  - 2×2 phút stats + dựng database), job timeout tăng tương ứng. Mức: thấp.
- R3: `--skip-remote` bỏ qua S2 nên nhánh stats không cần database — nhưng
  wrapper vẫn dựng scratch (thừa ~2 phút). Chấp nhận: một đường chạy duy nhất,
  không thêm nhánh code riêng cho "không database".

Mọi rủi ro còn lại đều thấp.

## 6. Chạm vào đâu và rút lui thế nào

- `packages/db/scripts/scratch-measure.ts`: thêm chế độ `--e3` (ba lệnh đo).
- `.github/workflows/ci.yml`: thêm bước E3 (timeout 30), artifact `E3-*.json`,
  job timeout 270 → 300.
- `deploy/tests/ci-workflow.test.ts`: khẳng định bước E3 tồn tại + thứ tự.
- Sổ nợ: ghi kết quả sau dispatch (mục E3-quiet, E3-stats), giữ 53 mục.
- Rút lui: nhánh riêng; revert là về trạng thái cũ. Không chạm mã sản phẩm.
