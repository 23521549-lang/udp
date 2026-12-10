# Sổ nợ kiểm chứng — phép đo cần hạ tầng chưa có trên máy đo

Mỗi mục là một phép đo đã có harness và đã được thiết kế, nhưng CHƯA chạy được (hoặc
chưa chạy được ở hình học chính thức) vì thiếu hạ tầng: cluster, Prometheus, máy
rảnh, hình học CI. Một phép đo chỉ được tính là XONG khi chạy thật và kết quả nằm
trong `raw/`. Báo cáo tiến độ tách bạch hai con số: đã đo thật (bảng ở `README.md`)
và đang chờ ở đây.

Máy đo hiện tại (22/09/2026): Windows 11, i7-12650H, 7,7 GiB RAM (thường chỉ trống
0,4–1,5 GiB, có lúc phân trang nặng), Docker tắt, không có k6/Prometheus/cluster;
database Supabase `ap-southeast-1`.

Mỗi mục có **sáu** trường: vì sao nợ, tiền đề, lệnh, dấu hiệu đạt / không đạt, tài
nguyên tối thiểu, và **ảnh hưởng tới kết luận nào**. Trường thứ sáu là trường quan
trọng nhất của một sổ nợ: nó nói món nợ này làm câu nào trong luận văn yếu đi, nên
đọc sổ là biết ngay điều gì đang được tuyên bố mà chưa được đo.

**Số mục hiện tại: 53.** Con số này được một phép kiểm của `design-lint` đối chiếu
với số mục đếm được trong chính tệp, và đối chiếu với hai nơi khác trích mã nợ:
`docs/UDP_design.md` (§16, dạng `Sổ nợ: \`mã\``) và chú thích trong mã nguồn (cùng
dạng). Một mã nợ được nhắc ở hai nơi kia mà không có mục ở đây là một lời hứa không
có địa chỉ.

---

## E2 — provisioning time theo từng cloud

- **Vì sao nợ:** [Plan #50] E2 đo thời gian dựng network / cluster / domain trên BA cloud thật (§14.1), mà
  yêu cầu cứng của dự án là chi phí hạ tầng đúng 0 (D-P37): EKS, GKE và AKS đều tính tiền theo giờ, và
  không bản giả lập nào (LocalStack, kind) có thời gian dựng của control plane thật. Harness chưa viết: số
  đo phụ thuộc hoàn toàn vào nhà cung cấp, nên viết nó trước khi có tài khoản là viết mò.
- **Tiền đề:** ba tài khoản cloud có ngân sách (hoặc credit), quyền dựng VPC + cluster; chấp nhận chi phí
  — tức một quyết định của người dùng thay đổi yêu cầu chi phí 0.
- **Runbook:** (1) viết `packages/experiments/scripts/e2.ts` gọi Luồng 2 qua API thật của Service 1 cho một
  project mới trên mỗi cloud, ghi mốc bắt đầu/kết thúc của từng `ProvisionStep` (network / cluster /
  domain) từ event store; (2) 3 lần mỗi cloud, cùng cấu hình; (3) teardown sau mỗi lần và xác nhận
  `provisioned_resources` rỗng (I31) trước lần sau.
- **Đạt:** 9 lần hoàn tất; báo trung vị và khoảng biến thiên từng pha, tách riêng chi phí `lookup()`
  (§4.5). **Không đạt:** lần nào không hội tụ ⇒ báo cáo như kết quả, không chạy lại cho tới khi xanh.
- **Tài nguyên:** ba cluster nhỏ nhất của từng cloud, mỗi lần ~20–40 phút; tiền thật.
- **Ảnh hưởng tới kết luận:** số nền "dựng hạ tầng mất bao lâu" và phần so sánh ba Cloud Adapter. Không
  đóng góp nào (C1–C3) dựa vào E2 (§14.1 "Bản đồ phép đo theo đóng góp"), nên luận văn trình bày Luồng 2
  bằng test tích hợp và lưới crash (I31-localstack), không bằng số thời gian.

## E3-quiet — độ trễ đánh giá trên máy rảnh

- **Vì sao VẪN nợ:** không còn — đã đo trên runner CI và **ĐẠT** cả hai thanh
  (02/12/2026, dưới đây).
- **Đã đo (02/12/2026, runner CI, run `46966618469`, commit `0aac4e9`, RAM trống
  lúc bắt đầu 14,4 GiB, 4 luồng; `raw/E3-quiet-20261202-2047.json`):** 9 ô
  (1/10/100 flag × 1/10/50 rule, 5 vòng × 20 000 lần mỗi ô) — p99 SDK
  19,7–36,0 µs, mọi ô dưới thanh 1 000 µs; p50 SDK của từng vòng lệch nhau tối
  đa 13,6% (ô 10 flag × 50 rule: 12,068–13,711 µs), dưới thanh 20% — **ĐẠT**.
  Số chính thức: p50 SDK gộp 10,4–13,6 µs theo ô, p99 lõi trần ≤ 10,4 µs,
  thông lượng SDK 59 221–76 980 lần/giây. Đối chứng remote OFREP cùng lượt:
  p50 71,54 ms, p99 73,51 ms (400 mẫu, gồm tra SDK key trong database;
  round-trip database của lượt 64,3 ms).
- **Tiền đề:** ≥ 4 GiB RAM trống, không phân trang (`\Memory\Pages/sec` < 100), đóng
  trình duyệt/IDE nặng; hoặc runner CI.
- **Lệnh:** `pnpm --filter @udp/experiments e3 --rounds 5` (trên CI: bước E3 của
  job `measure`, `scratch-measure --e3`, chạy nhánh này trước hai nhánh
  E3-stats trong cùng một phiên).
- **Đạt:** mọi ô p99 SDK < 1 000 µs; p50 của từng vòng lệch nhau < 20%.
  **Không đạt:** bất kỳ ô nào p99 SDK ≥ 1 000 µs trên máy yên ⇒ "< 1 ms" bị bác bỏ.
- **Tài nguyên:** 1 tiến trình Node + 1 Service 2 (~300 MiB); bước E3 trên CI
  (nhánh này cộng hai nhánh E3-stats) chạy 3 phút 45 giây ở lượt verdict.
- **Ảnh hưởng tới kết luận:** số µs chính thức của **E3** đã có từ máy yên:
  kết luận "đánh giá cục bộ dưới 1 ms" đứng bằng số đo trên runner CI
  (p99 SDK cao nhất 36,0 µs), và con số nêu trong luận văn lấy từ tệp
  `E3-quiet-20261202-2047.json` thay cho số máy dev ngày 22/09/2026.

## E3-stats — độ trễ đánh giá khi `reportStats` BẬT (ngưỡng hồi quy R21)

- **Vì sao VẪN nợ:** không còn — hai nhánh đã đo trong cùng một phiên trên
  runner CI và **ĐẠT** ngưỡng R21 ở mọi ô (02/12/2026, dưới đây).
- **Đã đo (02/12/2026, cùng run `46966618469` và cùng bước CI với E3-quiet,
  commit `0aac4e9`; nhánh tắt `raw/E3-stats-off-20261202-2047.json` ghi lúc
  20:47:41Z, nhánh bật `raw/E3-stats-on-20261202-2048.json` ghi lúc
  20:48:12Z):** E3-quiet cùng bước đạt độ yên (p50 từng vòng lệch tối đa
  13,6%) nên số stats của lượt này được dùng để kết luận. Mọi ô: p50 SDK khi
  bật ≤ khi tắt × 1,10 (tỉ số bật/tắt 0,967–1,007, cao nhất ở ô 10 flag ×
  50 rule) và p99 SDK khi bật ≤ khi tắt × 1,10 (tỉ số 0,881–1,032, cao nhất
  ở ô 100 flag × 1 rule) — **ĐẠT R21**. Ghi thật một nhiễu của lượt: nhánh
  tắt ở ô 100 flag × 50 rule có vòng 4 p50 SDK 21,413 µs (bốn vòng còn lại
  13,250–15,975 µs), làm p50 từng vòng của riêng ô đó lệch 61,6%; thanh R21
  chấm trên p50/p99 gộp 100 000 mẫu nên ô này vẫn đạt với biên rộng (bật
  14,252 µs ≤ tắt 14,743 µs × 1,10; p99 bật 28,724 µs ≤ tắt 32,580 µs ×
  1,10), và nhiễu nằm ở nhánh tắt chứ không che một hồi quy của nhánh bật.
  Tên tệp trong artifact của run bị wrapper đổi tên chồng hậu tố (log:
  `E3-quiet-…` thành `E3-stats-on-stats-off-quiet-…`, nhánh tắt giữ tên trần);
  ba tệp commit vào `raw/` mang tên nhánh đúng dự định
  (`E3-quiet-…`, `E3-stats-off-…`, `E3-stats-on-…`), nội dung nguyên byte,
  nhánh của mỗi tệp đọc từ `method.reportStats` và trường `at` trong chính
  tệp; wrapper đã sửa để lượt sau không chồng hậu tố nữa.
- **Tiền đề:** như E3-quiet (≥ 4 GiB RAM trống, không phân trang, không IDE nặng),
  và hai nhánh phải chạy TRONG CÙNG một phiên, xen kẽ, không khởi động lại máy
  giữa hai lần — nếu không thì phần chênh đo được là chênh giữa hai trạng thái máy.
- **Lệnh:** hai lần chạy cùng tham số, chỉ khác một cờ:
  `pnpm --filter @udp/experiments e3 -- --report-stats=off --rounds 5 --skip-remote`
  rồi `pnpm --filter @udp/experiments e3 -- --report-stats=on --rounds 5 --skip-remote`
  (mặc định của cờ là `off`, đúng điều kiện đo của Plan 22; `method.reportStats`
  trong file `raw/E3-*.json` ghi nhánh nào).
- **Đạt:** với MỌI ô của lưới, p99 SDK khi bật ≤ p99 SDK khi tắt × 1,10 (R21), và
  p50 SDK khi bật ≤ p50 khi tắt × 1,10. **Không đạt:** ô nào vượt 10% ⇒ dừng, không
  bật `reportStats` mặc định cho tới khi đường nóng được sửa (hướng kế tiếp đã có:
  mảng đếm theo CHỈ SỐ variant dựng sẵn trong `prepared`, bỏ hẳn tra cứu theo
  chuỗi variant).
- **Tài nguyên:** 1 tiến trình Node (`--skip-remote` nên không cần Service 2 và
  không truy vấn database); số thật của lượt verdict: ~33 giây nhánh tắt và
  ~31 giây nhánh bật trên runner CI với `--rounds 5`.
- **Ảnh hưởng tới kết luận:** ngưỡng hồi quy **R21**. Nó KHÔNG treo quyết định "có bật `reportStats` mặc định":
  sản phẩm đã bật mặc định từ v4.9 (`provider.ts`: chỉ `reportStats === false` mới tắt; §6.8 "mặc định bật"), và
  **[04/10/2026] quyết định đó được giữ**, với ba lý do và một điều kiện đảo lại.
  Lý do: (1) đường nóng được canh bằng **cấu trúc**, và phép canh đó đã kiểm lại trên mã — `record` chỉ `Map.get`/
  `Map.set` trên hai tầng `Map<flagKey, Map<variant, number>>`, không nối chuỗi khoá, và nó chạy SAU khi
  `ResolutionDetails` đã dựng xong trong `try/catch` riêng (`stats.ts`); (2) trần là trần CỨNG — 10 000 cặp
  (flag, variant) rồi NGỪNG đếm, at-most-once, và không gửi request nào khi bộ đếm rỗng; (3) tắt mặc định làm màn
  "Dọn flag" của Portal (`flags/cleanup`, một phần vòng đời flag của C1) **rỗng với mọi người không tự bật** — đó
  là một thoái cấp của một đóng góp đã ship, không phải một phép an toàn.
  Điều kiện đảo lại: ô nào của lưới vượt 10% ⇒ đổi bộ đếm sang **mảng theo CHỈ SỐ variant** dựng sẵn trong
  `prepared` (bỏ hẳn tra cứu theo chuỗi variant) TRƯỚC, rồi đo lại; nếu vẫn vượt thì mới tắt mặc định.
  Câu trước ở chỗ này — _"chưa đo thì mặc định phải là TẮT"_ — được viết ở `ce96a9f` (24/09), **sau** commit
  `b8a40ed` đã ship mặc định BẬT cùng ngày, nên nó là một điều kiện mà sản phẩm chưa bao giờ thoả. Giữ nguyên nó là
  để sổ nợ nói sai về sản phẩm — đúng thứ sổ này tồn tại để chống.
  **[02/12/2026] Số đo đã có và đạt:** điều kiện đảo lại không kích hoạt, quyết
  định giữ mặc định bật nay đứng trên cả cấu trúc lẫn số đo R21 của lượt
  `46966618469`.

## E4-ci — lan truyền cấu hình ở hình học CI

- **Vì sao VẪN nợ:** không còn — mục này đã trả xong ở hình học CI (số dưới đây).
  Phần segment của E4 nằm ở mục `E4-segment` riêng.
- **Đã đo (01/12/2026, runner CI cùng vùng với database, run 46710386629, commit
  `6f8339c`, round-trip database 13,9 ms; `raw/E4-20261201-1904.json`):** 12/12 ô
  đủ 100 lần, `timeouts` = 0 mọi ô — **ĐẠT**. Độ trễ sau commit (`afterCommitMs`
  p50): NOTIFY bật 40,5–69,5 ms; NOTIFY tắt 288–415 ms (chu kỳ poll 500 ms).
  Byte mỗi lần đổi: nhánh delta 361 B hằng số ở cả ba cỡ (1/10/100 flag), nhánh
  snapshot 348 → 1 753 → 15 884 B — câu "delta rẻ hơn snapshot" đứng ở hình học
  chính thức. Truy vấn mỗi lần đổi ~13–15, truy vấn rỗi ~1,8/s mọi ô.
- **Tiền đề:** runner cùng vùng với database (project `udp-ci`, us-east-1) — một job
  `workflow_dispatch` (CI hoàn tất là #26) với secret đã có.
- **Lệnh:** `pnpm --filter @udp/experiments e4 --runs 100 --baseline 120`
- **Đạt:** 12 ô đủ 100 lần, `timeouts` = 0; báo cáo p50/p99 từng ô, truy vấn và byte
  mỗi lần. **Không đạt:** ô nào có `timeouts` > 0 ⇒ điều tra trước khi dùng số.
- **Tài nguyên:** 1 Service 2 mỗi lúc (~300 MiB), ~50 phút.
- **Ảnh hưởng tới kết luận:** số chính thức của **E4** đã có ở hình học CI; kết luận
  NOTIFY/delta trong luận văn nêu được bằng số này thay cho số dev-geometry.

## E4-segment — lan truyền cấu hình khi delta mang payload segment

- **Vì sao VẪN nợ:** không còn — đã đo ở hình học CI và **ĐẠT** mọi thanh
  (02–03/12/2026, dưới đây).
- **Đã đo (02–03/12/2026, runner CI, run `46972080715`, commit `0aac4e9`,
  round-trip database 57,9 ms; `raw/E4-segment-20261202-2128.json`,
  `complete: true`):** 36/36 ô (segment 1 KiB/1 MiB/4 MiB × project 1/5/10
  environment × mode snapshot/delta × NOTIFY bật/tắt), mỗi ô 50 lần,
  `timeouts` = 0 mọi ô, `pathMismatches` = 0, `fallbackDeltaTotal` = 0,
  `hashMismatchDeltaTotal` = 0 — **ĐẠT**. Ô 1 KiB ở mode delta đi DELTA
  50/50 ở mọi tổ hợp environment/NOTIFY, byte SDK trung vị 1 277 B, nhỏ hơn
  snapshot cùng ô (1 651 B). Ô 4 MiB: một lần ghi có lô 4 194 363 B, dưới
  ngân sách 8 MiB, nên đi delta 50/50 đúng luật ngân sách; phép đo phụ
  burst (SIGSTOP replica giữ stream, hai PUT segment qua replica thứ hai
  cùng cấu hình, rồi SIGCONT) dồn lô thành 8 388 726 B, vượt 8 MiB
  (8 388 608 B) đúng 118 B, và cả 6 ô delta 4 MiB (1/5/10 environment ×
  NOTIFY bật/tắt) đều rơi về snapshot với `logTooLarge: true`,
  `fallbackDelta: 0`, `breakerClosed: true` — lần rơi `too-large` không gọi
  `breaker.recordFallback` (V22 đứng, mạch không mở). Burst khớp kỳ vọng ở
  cả 18 ô delta (`pathMatches: true`, `freezeTooLong: false`,
  `timedOut: false`; thời gian đóng băng 1 674–9 925 ms, dưới ngưỡng 40 s
  làm bằng chứng burst mất giá trị). Độ trễ p50 theo cỡ segment: 1 KiB
  1 007–3 060 ms; 1 MiB 1 654–3 971 ms; 4 MiB 2 797–5 370 ms (p99 cao nhất
  12 352 ms ở ô 4 MiB × 1 environment, delta, NOTIFY bật). Truy vấn mỗi lần
  đổi (trung vị) tăng theo số environment: ~13–16 ở 1 environment, ~26–28
  ở 5, ~40–43 ở 10; truy vấn rỗi ~1,7/giây mọi ô. Byte trên dây đọc thật:
  delta segment mang payload đầy đủ nên ở cỡ lớn nó chỉ rẻ hơn snapshot
  đúng phần khung sự kiện (1 MiB: 1 047 447 B so với 1 047 821 B; 4 MiB:
  4 189 025 B so với 4 189 399 B, chênh 374 B) — câu "delta rẻ hơn
  snapshot" có độ lớn thật ở payload nhỏ, còn ở đầu nặng giá trị của delta
  nằm ở ngưỡng ngân sách và đường rơi `too-large`, không nằm ở byte.
- **Tiền đề:** như E4-ci (runner cùng vùng với database, một job `workflow_dispatch`
  khi CI xong ở #26). Harness cần thêm một trục: lần ghi là `PUT /internal/segments/:id`
  thay vì `PATCH /internal/flag-envs/:id`, trên project 1/5/10 environment × segment
  1 KiB / 1 MiB / ở ĐÚNG trần 4 MiB (`octet_length(conditions::text)`, dựng theo
  đúng cách của `segment-cap-perf` bên dưới).
- **Lệnh:** `pnpm --filter @udp/experiments e4 --write=segment --runs 50 --baseline 120 --segment-bytes=1024,1048576,4194304 --envs=1,5,10`
  (trên CI: bước segment của job `measure`, `scratch-measure --segment`;
  lượt verdict dispatch riêng segment-only sau khi PR #20 nâng trần bước lên
  210 phút — lượt đầu `46874274143` chạm trần cũ 150 phút ở 34/36 ô nên
  không có raw hoàn chỉnh để chấm).
- **Đạt:** mọi ô có `timeouts` = 0; ô 1 KiB đi bằng DELTA ở chế độ `delta`; ô 4 MiB ×
  10 environment rơi về snapshot với lý do `too-large` ĐÚNG khi tổng `payload` của lô
  vượt 8 MiB, và lần rơi đó KHÔNG gọi `breaker.recordFallback` (V22,
  `version.watcher.ts`); byte trên dây của nhánh delta ở ô 1 KiB nhỏ hơn nhánh
  snapshot cùng ô. **Không đạt:** ô nào có `timeouts` > 0; hoặc `too-large` mở mạch
  breaker ⇒ dừng và sửa code, vì khi đó ba lần sửa segment lớn liên tiếp tắt tầng 2
  của environment đó 5 phút cho MỌI thay đổi khác (hồi quy D2); hoặc ô 4 MiB làm
  transaction ghi vượt `TRANSACTION_BUDGET.timeout` — đó là `segment-cap-perf`, không
  phải phép đo này, nên hai mục phải được đọc cùng nhau.
- **Tài nguyên:** 1 Service 2 mỗi lúc (~300 MiB) và tới ~45 MiB dữ liệu tạm cho mỗi ô
  lớn (4 MiB × 10 environment nằm trong `config_change_log`, giữ 7 ngày) — phải xoá
  theo ID ngay sau khi đo, như `segment-cap-perf` đã làm, chứ không chờ job dọn.
  Số thật của lượt verdict: bước segment chạy 200 phút 26 giây
  (21:27:14Z–00:47:40Z), nhịp ô 3,9–7,9 phút/ô theo log từng ô — trần bước
  210 phút của PR #20 còn dư ~9,5 phút, và ước "~30 phút" cũ thấp hơn số
  thật gần bảy lần.
- **Ảnh hưởng tới kết luận:** phạm vi của kết luận **E4** nay phủ cả đầu nặng
  của trục payload: ngưỡng `maxDeltaBytes` xử lý đúng trường hợp nó được đặt
  ra để xử lý (lô burst vượt 8 MiB rơi về snapshot `too-large` mà không mở
  mạch breaker), và kết luận byte phải đọc kèm cỡ payload: delta rẻ hơn
  snapshot rõ rệt ở 1 KiB, còn ở 4 MiB chênh lệch chỉ là 374 B vì delta
  segment mang payload đầy đủ.

## E5 — MTTD/MTTR của auto-rollback (ba nhánh)

- **Vì sao VẪN nợ:** nhánh **flag-level đã đo đủ và ĐẠT** (10/12/2026, dưới
  đây); còn nợ **hai nhánh service-level** (udp-driven và tool-driven) —
  chúng cần một cluster có Argo Rollouts/Flagger (mục
  `service-level-cluster`). [Plan #51] Executor SERVICE_LEVEL đã có. Câu
  "chặn bởi code" trong `E5-preregistration.md` là trạng thái LÚC ĐĂNG KÝ —
  tệp đó không sửa (sửa là một amendment).
- **Đã đo nhánh flag-level (10/12/2026, runner CI ubuntu-24.04, database
  scratch cùng vùng, commit `a7032d5`, đăng ký trước đóng băng
  `preregistrationCommit` `6af4709f49a8` ở mọi raw; smoke run `48522948059`
  đạt trước verdict và tính vào 10 lần của ô 5xx theo quyết của chủ dự án
  10/12; run đủ: 5xx `48565038379`, partial `48588415349`, latency
  `48601713726` (job đo bị hủy do tranh slot hàng đợi scratch ở attempt 1,
  rerun job ở attempt 2), negative-control `48625628556`;
  `raw/E5-20261210-*.json` + `raw/E5-cell-<ô>-20261210-*.json`):**
  **41/41 lần hợp lệ, 0 lần bị loại** — 5xx 11 lần (gồm smoke), partial 10,
  latency 10, negative-control 10; mọi lần `clock.stable = true`, đủ
  `marks.t3`, rollback 41/41. Số flag-level (median, IQR):
  - **5xx:** MTTD 82,1 s (scrape_lag 4,9 + detect 16,4 + streak_confirm
    60,8), MTTR 0,40 s, blast servedOn 545 (ước 577, tỉ số 0,94).
  - **partial:** MTTD 93,3 s (12,2 + 16,4 + 64,8), MTTR 1,87 s, blast 304
    (ước 666 — ước tính theo tỉ lệ đầy đủ hai instance, trong khi lỗi chỉ ở
    instance 3011 nên servedOn chỉ đếm nhóm `on` của instance bị bơm; tỉ số
    0,46 phản ánh hình học một instance, không phải lệch mô hình).
  - **latency:** MTTD 124,2 s (2,3 + 57,5 + 64,4) — dài hơn 5xx 42,1 s, dự
    đoán đăng ký trước là khoảng một nửa thời gian tăng dần (30 s) cộng lấp
    cửa sổ p99; MTTR 1,96 s, blast 818 (ước 883, tỉ số 0,93).
  - **negative-control:** rollback 10/10 đúng dự đoán §6 của đăng ký trước
    (ngưỡng tuyệt đối nên lỗi dùng chung vẫn làm canary vượt ngưỡng); tỉ lệ
    lỗi người dùng trước/sau quyết định chênh median 0,91 điểm % (8/10 lần
    ≤ 2 điểm %, max 3,60 điểm %) — rollback vô ích với lỗi không nằm trong
    nhánh flag, là giới hạn của C1 và được báo cáo như vậy.
  - Đối chiếu giả thuyết phía flag-level: H1′ streak_confirm median
    60,4–64,8 s ở bốn ô, khớp dự đoán ≈60 s (trong biên bác bỏ 15 s); H2 phía
    flag-level MTTR median 0,26–1,96 s; H3 phía flag-level tỉ số blast/ước
    0,93–0,94 ở các ô lỗi hai instance. **So sánh ba nhánh của H1/H2/H3 chưa
    kết luận được** — cần số service-level.
- **Tiền đề:** `docs/measurements/E5-preregistration.md` đã commit và không sửa (harness
  tự kiểm); `pnpm dev:infra` (Prometheus); `pnpm db:seed` rồi
  `pnpm --filter @udp/flag-service rehash`; ≥ 2,5 GiB RAM trống.
- **Runbook nhánh flag-level:**
  1. `pnpm dev:infra`; `pnpm dev:core`, `pnpm dev:flags`, `pnpm dev:pd`.
  2. Hai sample-app (cùng `apps/sample-app/.env`, trong đó `CHAOS_ENABLED=true`;
     biến môi trường của tiến trình thắng `.env`): bash
     `PORT=3010 pnpm --filter @udp/sample-app start` và `PORT=3011 …`; PowerShell
     `$env:PORT=3010; pnpm --filter @udp/sample-app start` (mỗi instance một cửa sổ).
  3. Tải chia đều hai instance, chạy trước ≥ 5 phút cho probe pha 1:
     `pnpm --filter @udp/sample-app load --base http://127.0.0.1:3010,http://127.0.0.1:3011 --rps 50 --duration 14400 --users 1000`
  4. Tạo rollout đúng tham số đăng ký trước (in ra id session):
     `pnpm --filter @udp/experiments e5-setup --password <mật khẩu dev seed in ra>`
  5. Một lần đo:
     `pnpm --filter @udp/experiments e5 --session <id> --fault "error-rate?p=0.3&scope=flag-on" --cell 5xx`
     (ô partial: `--app http://127.0.0.1:3011`; ô latency:
     `--fault "latency?ms=800&rampSeconds=60&scope=flag-on"`; đối chứng âm:
     `--fault "error-rate?p=0.3&scope=shared" --cell negative-control`).
  6. Rollback đưa rule về baseline 0% — lặp lại từ bước 4 cho lần sau.
- **Đạt:** ≥ 10 kết quả mỗi ô trong `raw/E5-*.json`, cùng `preregistrationCommit`,
  `clock.stable = true`. **Không đạt / loại:** `clock.stable = false`, `marks.t3` thiếu,
  session không ROLLBACK trong 20 phút — giữ file, ghi lý do loại ở `README.md`.
- **Tài nguyên:** ~2,5 GiB RAM (Prometheus, 3 service, 2 app, tải); lượt đủ
  flag-level trên CI: job đo mỗi ô ~47–56 phút, tổng 5 lượt dispatch
  E14 + E5 ≈ 1.557 phút runner, tiền thật 0 (repo public).
- **Ảnh hưởng tới kết luận:** đóng góp **C1** đã có số phía flag-level:
  MTTD 82–124 s tùy ô (streak_confirm ≈60 s chiếm phần lớn — đánh đổi cửa sổ
  không chồng lấn của H1′), MTTR dưới 2 s, blast radius tỉ lệ với
  MTTD + MTTR như H3 dự đoán phía flag-level, và giới hạn đối chứng âm đã
  đo được (rollback không giúp lỗi dùng chung). **So sánh** với Flagger/Argo
  Rollouts (hai nhánh service-level) là phần chưa có số — chờ
  `service-level-cluster`.

## service-level-cluster — rollout SERVICE_LEVEL trên cluster có Argo Rollouts / Flagger thật

- **Vì sao nợ:** [Plan #51] Service 1 ghi `Rollout`/`Canary` và Service 3 promote/abort qua
  `rollouts/status` (hay trả lời gate của Flagger) đều đã có test — trên cụm GIẢ (`FakeCluster`:
  merge patch, 409 theo `resourceVersion`, subresource status). Chưa có lần chạy nào với controller
  thật: hình CR đúng tài liệu của Argo Rollouts/Flagger nhưng chưa được chính chúng chấp nhận; RBAC
  `rollouts/status: patch` của `udp-traffic` chưa được API server thật xác nhận là ĐỦ cho promote.
  Cụm kind của CI không giúp được: route token của S1 cần một cluster do Cloud Adapter dựng.
- **Tiền đề:** một cluster mà `ClusterAccess` chế độ `direct` vào được (cùng tiền đề với
  `I32-cluster`), đã bootstrap ba SA (§12.2); Istio + Argo Rollouts (hoặc một mesh + Flagger)
  bật qua domain; Prometheus scrape workload mang `service_version`; `PD_CONTROLLER_WEBHOOK_URL`
  trỏ Service 3 mà cluster gọi tới được (Flagger).
- **Runbook:** (1) deploy workload qua Luồng 3 (Argo: workload là `Rollout` có
  `trafficRouting.istio`; Flagger: `Deployment` + `Canary` đã `Initialized`); (2) tạo rollout
  SERVICE_LEVEL ở Portal cho mỗi ô làm được của ma trận §7.2 (6 ô Argo, 4 ô Flagger); (3) theo dõi
  tới DONE; lặp lại với tải lỗi (`CHAOS_ENABLED`) để thấy ROLLBACK; (4) bật audit log của API server
  và lọc theo `udp-traffic`.
- **Đạt:** mọi ô làm được tới DONE không can thiệp tay; một lần promote udp-driven = đúng MỘT bậc
  của Rollout; ROLLBACK đưa traffic về phiên bản cũ; audit log chỉ có `patch rollouts/status` và
  `virtualservices` từ `udp-traffic` (I25). **Không đạt:** API server trả 403 cho patch status
  (RBAC thiếu), Rollout kẹt `pause: {}` sau promote, Flagger không gọi gate.
- **Tài nguyên:** một cluster ≥ 3 node nhỏ + Istio (~2 GiB) + Argo Rollouts/Flagger; tiền thật nếu
  là cloud (trái D-P37) — hoặc một cluster tự dựng có API endpoint cho S1.
- **Ảnh hưởng tới kết luận:** hai nhánh service-level của **E5** (so C1 với Flagger/Argo) và câu
  "UDP điều khiển được Argo Rollouts/Flagger mà không tranh control loop" (ADR-01, I4, I5) — hôm
  nay là bảo đảm của mã và test trên cụm giả, chưa phải của một lần chạy.

## E6 — gai lỗi thoáng qua không gây rollback

- **Vì sao VẪN nợ:** không còn — đã đo trên runner CI và **ĐẠT** (04/12/2026,
  dưới đây).
- **Đã đo (04/12/2026, runner CI ubuntu-24.04, database scratch cùng vùng,
  commit `ce19546`, đăng ký trước `E6-preregistration.md` đóng băng từ cùng
  commit; smoke run `47206305102` đạt cổng sức khỏe trước verdict; tay 1 run
  `47252837766`, tay 2 run `47293324374`; `raw/E6-arm1-20261204-0621.json` +
  `raw/E6-arm2-20261204-0825.json`):** tay 1 đối chứng
  (`maxConsecutiveBreaches = 1`): 20/20 lần hợp lệ rollback do phân tích —
  đối chứng đạt (21 lần thử; một lần không hợp lệ vì intent dọn dẹp nhận 409
  khi session đã FAILED bởi chính rollback phân tích, đã thay thế theo luật
  đăng ký). Tay 2 (`maxConsecutiveBreaches = 2`): **0/20 rollback do phân
  tích trong 20/20 lần hợp lệ — ĐẠT** (Wilson 95%: [0; 0,161]). Pha đo được:
  tick breach đầu ở T0 + 30,1–31,6 s ở cả hai tay, luôn sau lúc gai tắt
  (10,3–10,7 s); tay 2 có tick breach thứ hai ở T0 + 61,3–62,6 s ở 18/20 lần
  nhưng streak giữ 1 (chưa đủ 60 s tách cửa sổ) và không tick breach thứ ba —
  khớp mô hình đuôi cửa sổ của đăng ký trước §1. Trôi đồng hồ ≤ 1 ms mọi lần;
  round-trip database tay 1 57,2 ms, tay 2 26,6 ms. Phân loại từng lần đã
  kiểm lại độc lập từ tick trong raw: khớp 41/41 lần thử.
- **Tiền đề:** như E5; rollout tạo với `maxConsecutiveBreaches` 1 và 2 theo
  file đăng ký riêng `E6-preregistration.md` (đóng băng từ commit đầu chứa
  file; harness từ chối chạy khi file chưa commit hoặc đang sửa dở).
- **Lệnh:** CI dispatch `measure_e6_only=true` với `e6_arm` 1|2 (smoke:
  `e6_smoke=true`); tại chỗ: `pnpm --filter @udp/experiments e6-setup --arm
<1|2>` rồi `pnpm --filter @udp/experiments e6 --arm <1|2>` (tham số và vòng
  đời một lần chạy: đăng ký trước §2–3).
- **Đạt:** `maxConsecutiveBreaches = 2` ⇒ KHÔNG rollback ở cả 20/20 lần hợp
  lệ, với tay đối chứng = 1 rollback ≥ 19/20 (đối chứng hỏng thì phép đo
  không hợp lệ). **Không đạt:** ≥ 1 rollback ở 2.
- **Tài nguyên:** runner CI; bước đo tay 1 ~58 phút, tay 2 ~145 phút.
- **Ảnh hưởng tới kết luận:** đối chứng ÂM của C1 đã có số: câu
  "auto-rollback không nhạy quá mức" đứng bằng 0/20 ở
  `maxConsecutiveBreaches = 2` đối chứng với 20/20 ở = 1. Giới hạn phải nêu
  cùng con số: cận trên Wilson 95% là 16,1% (n = 20), và cơ chế bảo vệ đo
  được là pha — tick breach đầu rơi sau lúc gai tắt nhờ nhịp phân tích 30 s
  cộng độ trễ scrape, nên tick thứ hai không đủ 60 s tách cửa sổ để thành
  streak 2; ngưỡng z-test vẫn không có sàn `minErrors` như đăng ký trước đã
  ghi.

## E9 — tài nguyên tiêu thụ của UDP

- **Vì sao VẪN nợ:** nhánh 1 000 SDK nối SSE đã đo xong và kết quả đã nằm trong `raw/` (bullet "Đã đo" dưới
  đây). Phần chưa đo: nhánh **100 rollout đồng thời** chưa có harness — trần `MAX_TRACKED_FLAGS_PER_ENV = 3`
  (§6.6) buộc ≥ 34 environment, mỗi cái một workload có lưu lượng để qua probe pha 1 — hơn 34 pod ứng dụng
  mẫu cộng tải, quá sức runner miễn phí 7 GiB. Hai điểm ADR-05 hẹn "đo ở E9" (nhược điểm 7: CPU của
  `config_hash` ở env hàng nghìn flag; nhược điểm 10: khoá toàn cục của `NOTIFY` dưới tải ghi) cũng chưa có
  pha: cần một env lớn và một luồng ghi đều mà seed không có.
- **Đã đo (30/11/2026, kind một node trên runner CI, run 46508469338, commit `ff75fe9`):**
  `raw/E9-20261130-2058.json`: `streams.snapshots` = 1 000, `aliveAtEnd` = 1 000, mở đủ trong 10,1 giây,
  `rejected429` = 0, `errors` = 0, `reconnects` = 0. Mọi container có `cpuMillicoresMean` khác `null` ở cả
  hai pha: flag-service pha rỗi 6,7 mCPU / 115 MiB → pha SSE 24,6 mCPU / 134,3 MiB; node 131 → 150,1 mCPU;
  `flagServiceKiBPerStream` = 19,8 KiB/stream. Trước đó harness chỉ mở được 998/1 000 stream (429): sample-app
  giữ 2 stream SSE bằng cùng SERVER key seed duy nhất nên bucket đồng thời 1 000/khoá còn 998 cho E9 — sửa
  bằng hai SERVER key seed chia 500/500 (PR #7), không đổi trần sản phẩm.
- **Tiền đề:** nhánh rollout và hai pha ADR-05: một máy ≥ 16 GiB có Docker (runner lớn hơn là trả tiền — trái D-P37).
- **Lệnh:** CI chạy `pnpm --filter @udp/experiments e9` sau `pnpm deploy:up`; tải artifact `E9-<run_id>`
  (`gh run download <run_id> -n E9-<run_id> -D docs/measurements/raw`) rồi commit nó.
- **Đạt:** `streams.snapshots` = 1 000 và `aliveAtEnd` = 1 000; mọi container của ba service có
  `cpuMillicoresMean` khác `null` ở cả hai pha (không restart giữa pha). **Không đạt:** harness thoát mã
  1 khi không mở đủ 1 000 stream — không ghi số; `aliveAtEnd` < 1 000 ⇒ điều tra trước khi dùng số.
- **Tài nguyên:** cụm kind của `deploy:up` (~2,5 GiB) + 1 tiến trình Node giữ 1 000 socket; ~8 phút.
- **Ảnh hưởng tới kết luận:** câu "UDP vận hành được trên một máy nhỏ" (§14.1 "tính khả thi vận hành") nay có
  số của nhánh 1 000 stream (19,8 KiB/stream ở flag-service, node 150,1 mCPU ở pha SSE). Hai giảm thiểu của
  ADR-05 (nhược điểm 7 và 10) và nhánh 100 rollout vẫn chưa có số — luận văn chỉ nêu được `requests`/`limits`
  đã khai trong manifest cho các phần đó, một con số về cấu hình, không về hệ thống.

## E14-prometheus — dung lượng TSDB và scrape duration

- **Vì sao VẪN nợ:** không còn — đã đo phía Prometheus trên runner CI và
  **ĐẠT** (10/12/2026, dưới đây).
- **Đã đo (10/12/2026, runner CI ubuntu-24.04, mỗi ô một Prometheus riêng
  cùng runner, commit `a7032d5`, run `48552962140`, 10 ô T ∈ {0,1,2,3,50} ×
  V ∈ {2,4}, tải 20 rps trong 3.600 s mỗi ô, 0 request lỗi;
  `raw/E14-prom-T{t}V{v}-20261210-1308.json`):** series của app trong head
  Prometheus khớp công thức R·S·M·(B+3)·(1+T·V) (R=10, S=2, M=1, B=10, nền
  260 series) **lệch 0% ở cả 10/10 ô** — từ 260 (T=0) tới 52.260 (T=50,
  V=4); `scrape_samples_scraped` bằng đúng số series app từng ô. Head series
  tổng dư cố định 815 series ở mọi ô, giải thích đủ từng phần: Prometheus tự
  đo 790, job udp-services 15, 10 series scrape của chính job sample-app —
  không có nhãn gắn thêm ngoài dự kiến. `scrape_duration_seconds` trung bình
  theo cửa sổ: 1,8 ms (T=0) → 5,9 ms (T=3,V=2) → 77,6 ms (T=50,V=2) →
  152,3 ms (T=50,V=4), max 279,9 ms — vẫn dưới 2% chu kỳ scrape 15 s ở ô
  nặng nhất. `prometheus_tsdb_storage_blocks_bytes` = 0 ở cả 10 ô sau đúng
  1 giờ: head chưa nén thành block (Prometheus nén sau ~2 giờ) nên dung
  lượng tại mốc 1 giờ nằm ở head/WAL — raw ghi `headStats` từng ô (T=50,V=4:
  53.075 series, 108.181 chunk) làm số dung lượng tại mốc đo; verdict xét
  trên head series + scrape duration + headStats như đã ghi trong raw.
- **Tiền đề:** `pnpm dev:infra`; một app E14 cố định (T, V) chạy tải ổn định.
- **Lệnh:** CI dispatch `measure_e14_only=true` với `e14_matrix` 10 ô (mặc
  định một ô smoke T=3,V=2); tại chỗ:
  `pnpm --filter @udp/experiments e14-prom --t=<T> --v=<V> --minutes=60`.
- **Đo:** `prometheus_tsdb_head_series`, `prometheus_tsdb_storage_blocks_bytes`,
  `scrape_duration_seconds{job="sample-app"}` sau 1 giờ mỗi ô.
- **Đạt:** head series khớp công thức R·S·M·(B+3)·(1+T·V) (đã khớp phía app).
  **Không đạt:** lệch > 1% ⇒ điều tra nhãn Prometheus gắn thêm.
- **Tài nguyên:** Prometheus ~500 MiB–2 GiB tuỳ T; lượt đủ 10 ô ≈ 609 phút
  runner song song, tường ~61 phút.
- **Ảnh hưởng tới kết luận:** phần chi phí quan sát của **E14** đã đủ số hai
  phía: cardinality phía Prometheus bằng đúng công thức phía app (lệch 0%),
  và scrape duration ở cardinality lớn nhất của lưới (52.260 series) vẫn chỉ
  ~152 ms trung bình — chi phí scrape không phải nút thắt ở quy mô lưới này.
  Giới hạn phải nêu cùng con số: dung lượng block nén dài hạn chưa đo (mốc
  1 giờ chưa có block); số dung lượng tại mốc đo là headStats trong raw.

## I34-cluster — mất mạng trong cluster thật

- **Vì sao VẪN nợ:** không còn — đã đo trên cụm kind thật (Calico, NetworkPolicy có
  hiệu lực thật) và **ĐẠT** cả hai pha (số dưới đây).
- **Đã đo (03/12/2026, job CI `cluster-metrics` bước cổng mảnh 3;
  `raw/cluster-m3-20261203-1327.json`):** pha 1 — NetworkPolicy chặn egress của pod
  provider trong 300 s: 5 990 lần đánh giá trong lúc ngắt, **0 sai/lỗi**, STALE ở
  114,8 s, hội tụ 3,1 s sau khi khôi phục (ngưỡng 80 s). Pha 2 — Service 2 chết
  (scale về 0) trong 300 s: 6 100 lần đánh giá, **0 sai/lỗi**, STALE ở 119,2 s, hội
  tụ 9,8 s. `pass = true` cả hai pha; probe xác nhận việc cắt và việc khôi phục là
  thật ở cả hai pha.
- **Tiền đề:** cụm kind một node có Calico, Service 2 và pod provider trong cụm.
- **Lệnh:** job CI `cluster-metrics`, bước cổng mảnh 3 (harness I34 cluster-mode,
  ngắt 300 s bằng NetworkPolicy và bằng scale Service 2 về 0).
- **Đạt:** `pass = true` ở cả hai pha. **Không đạt:** bất kỳ lần đánh giá sai/lỗi
  trong lúc ngắt, hoặc không hội tụ trong ngưỡng.
- **Tài nguyên:** runner CI (kind một node).
- **Ảnh hưởng tới kết luận:** bất biến **I34** nay đứng ở hình học thật — mất mạng
  trong cluster có thêm DNS và kube-proxy so với bản hố đen cục bộ, và cả hai pha
  vẫn 0 lần đánh giá sai.

## stale-perf — p95 của `/flags/stale` và `/flags?include=stats` ở 864 000 hàng

- **Vì sao VẪN nợ:** không còn — bảng gộp theo ngày (PR #15) đã đo ở hình
  học chính thức và **ĐẠT** cả hai route (02/12/2026, dưới đây).
- **Đã đo (23/09/2026, 864 000 hàng = 200 flag × 3 env × 2 variant × 30 ngày × 24 giờ,
  `VACUUM (ANALYZE)` xong, mỗi câu 6 lần):**

  | Truy vấn                                                                                  | `Execution Time` (DB) | Tổng thời gian từ máy đo (trung vị) |
  | ----------------------------------------------------------------------------------------- | --------------------- | ----------------------------------- |
  | `staleAggregatesOf` (3 cửa sổ, `GROUP BY flag/env/variant`)                               | 260 ms                | 320 ms                              |
  | `summarySeriesOf` (100 flag, 14 ngày, 1 env)                                              | 163 ms                | 213 ms                              |
  | `firstReportAtOf` (`ORDER BY bucket_hour LIMIT 1`)                                        | 0,06 ms               | 53 ms                               |
  | `staleCandidatesOf` / `liveRolloutsOf` / `environmentTelemetryOf` / `recentEvaluationsOf` | ≤ 0,9 ms              | 53–57 ms                            |

  Cộng lại: `/internal/stale-flags` ≈ **262 ms DB, ~538 ms từ máy đo**;
  `/internal/flag-stats/summary` ≈ **163 ms DB, ~213 ms từ máy đo**.

- **`staleAggregatesOf` đã được sửa, không còn là phần đắt (23/09/2026):** lần đo đầu
  cho câu này 479 ms, và chẩn đoán "không index nào rút ngắn được" là ĐÚNG nhưng
  chưa đủ — chi phí không nằm ở lần quét mà ở KHOÁ GỘP. `GROUP BY 1, 2, 3` trỏ vào
  cột kết quả, tức vào `flag_id::text`/`environment_id::text`, nên mỗi hàng phải
  dựng hai chuỗi 37 byte chỉ để băm. Gộp theo cột `uuid` gốc rồi ép `::text` ở
  1 200 hàng kết quả cho cùng các nhóm ấy (`uuid → text` là đơn ánh) — cùng phân
  hoạch, cùng giá trị, `ORDER BY` giữ nguyên trên cột kết quả nên thứ tự hàng cũng
  y nguyên (đã đối chiếu 1 200 hàng: khớp cả giá trị lẫn thứ tự). Đo xen kẽ V-trước
  / V-sau trong CÙNG một phiên, 12 lần mỗi bên + 3 lần `EXPLAIN (ANALYZE, BUFFERS)`:

  | Câu                        | `Execution Time` (DB, trung vị) | Từ máy đo (trung vị) |
  | -------------------------- | ------------------------------- | -------------------- |
  | `GROUP BY 1, 2, 3` (trước) | 382 ms                          | 446 ms               |
  | `GROUP BY` cột gốc (sau)   | 260 ms                          | 320 ms               |

  Kế hoạch vẫn là `Parallel Seq Scan` + `HashAggregate`, nhưng `width` của hàng vào
  bộ gộp giảm 83 ⇒ 51 byte và lần quét giảm 174 ⇒ 89 ms.

- **Index phủ: ĐÃ THỬ, ĐÃ ĐO, BỊ BÁC — đừng thêm.** Dựng thật
  `(flag_id, environment_id, variant_key, bucket_hour, eval_count)` (64 MB, heap 84 MB)
  và `VACUUM` cho visibility map: Postgres chuyển sang `Index Only Scan` sạch
  (`Heap Fetches: 54`) nhưng chạy MỘT LUỒNG mất **370 ms**, tệ hơn `Parallel Seq Scan`
  260 ms — `max_parallel_workers_per_gather` = 1 vẫn cho lần quét heap thêm một
  worker. Và planner TƯỞNG index rẻ hơn (cost 29 186 < 32 355), nên hễ index tồn tại
  là nó tự chọn kế hoạch chậm hơn. Đường GHI đo cùng phiên (lô 500 hàng, đúng câu
  `upsertStatsSql`): 23 ms DB / 101 ms từ máy đo (nhánh INSERT), 89 ms (nhánh UPDATE)
  — KHÔNG đổi, vì phương án được chọn không thêm index nào, chỉ sửa một dòng
  `GROUP BY`. Không migration, không chi phí ghi, không nợ.

- **Kết luận tạm:** `/flags?include=stats` đạt ngưỡng ở cả hai hình học. `/flags/stale`
  giờ tốn 262 ms DB, tức còn **238 ms dự phòng** trong ngân sách 500 ms cho HTTP và
  mạng trên hình học triển khai (service cùng vùng với database) — đạt với dự phòng
  47%. Phần còn thiếu khi đo TỪ VIỆT NAM (~538 ms) là 5 × ~55 ms RTT tới Singapore,
  thuộc tính của máy đo chứ không của mã. Hướng "đọc Cleanup Center từ hàng rollup
  theo ngày" KHÔNG còn cần thiết và đã rút khỏi bàn.
- **Đã đo (01/12/2026, runner CI cùng vùng với database, run 46710386629, commit
  `6f8339c`, round-trip 13,9 ms, `rowsSeeded` đúng 864 000, 200 lần mỗi route;
  `raw/stale-perf-20261201-1910.json`):** `/flags?include=stats` p95 **220,3 ms —
  ĐẠT**; `/flags/stale` p50 457,7 ms, p95 **513,8 ms — CHƯA ĐẠT** ngưỡng 500 ms
  (vượt 2,8%; p99 592,8 ms, max 711,3 ms). Dự phòng 238 ms dự đoán từ số SQL
  (262 ms DB) không thành hiện thực ở đầu-cuối HTTP trên database scratch CI:
  phần ngoài SQL tốn ~195 ms ở p50. Mục này còn nợ đúng phần `/flags/stale`:
  chẩn đoán phần chênh (kế hoạch truy vấn trên database scratch, số truy vấn
  tuần tự của route, xử lý HTTP) rồi sửa và đo lại.
- **Đã đo (01/12/2026, sau PR #13 — song song hoá 5 câu đọc của `staleFlags`
  và index phủ 5 cột; hai dispatch stale-only trên `095fe44`, `rowsSeeded`
  đúng 864 000 cả hai):** run `46743589684` (`raw/stale-perf-20261201-2120.json`,
  round-trip 58,3 ms): `/flags/stale` p95 **838,7 ms**, `/flags?include=stats`
  p95 439,2 ms — hình học database suy giảm (round-trip gấp 4,2 lần lượt gốc)
  nên lượt này không so được. Run `46758406718`
  (`raw/stale-perf-20261201-2223.json`, round-trip 2,6 ms — nhanh hơn lượt
  gốc): `/flags/stale` p50 374,5 ms, p95 **659,4 ms — CHƯA ĐẠT** (p99
  1 453,9 ms); `/flags?include=stats` p95 87,8 ms — ĐẠT. Song song hoá có
  tác dụng (route stats nhanh hơn 2,5 lần) nhưng câu gộp quét 864 000 hàng
  vẫn chi phối route stale, và index phủ làm nó chậm hơn như cảnh báo cũ
  trong sổ này đã ghi (planner chọn index-only scan một luồng). Verdict đã
  đăng ký trước khi sửa: p95 ≤ 500 ms thì đóng mục, không thì leo thang
  bảng gộp theo ngày — đã leo thang (đề xuất
  `docs/ban-giao/de-xuat-stale-daily-rollup-2026-12-01.md`); index phủ bị
  bỏ trong cùng thay đổi đó.
- **Đã đo (02/12/2026, sau PR #15 — bảng `flag_evaluation_stats_daily` duy
  trì trong cùng câu ghi, câu đọc chỉ quét hàng giờ ở ba ngày chứa ngưỡng;
  ba dispatch stale-only trên `e6bbe00`, `rowsSeeded` đúng 864 000 cả ba):**
  run `46806584528` cho `/flags/stale` p95 **107,3 ms** nhưng script đo chết
  ở phép đo thứ hai vì 429 (limiter chung 300 request/60 s; route nhanh hơn
  làm request dồn trong một cửa sổ) nên không có file raw — script đã sửa
  chờ hết một cửa sổ giữa hai phép đo (PR #16). Run `46823257913`
  (`raw/stale-perf-20261202-0628.json`, round-trip 68,4 ms): stale p95
  569,3 ms, stats p95 552,7 ms — hình học suy giảm (round-trip gấp 26 lần
  lượt verdict), không so được. Run `46830207364`
  (`raw/stale-perf-20261202-0722.json`, round-trip 2,6 ms — bằng lượt
  2223): `/flags/stale` p50 108,1 ms, p95 **136,6 ms — ĐẠT** (p99 150,8
  ms); `/flags?include=stats` p50 139,8 ms, p95 **158,4 ms — ĐẠT**. So
  cùng hình học 2,6 ms: stale 659,4 → 136,6 ms (nhanh hơn 4,8 lần); câu
  gộp không còn quét 864 000 hàng giờ mà đọc ngày trọn từ bảng ngày
  (~36 000 hàng) cộng ba ngày biên ở độ phân giải giờ.
- **Tiền đề:** runner cùng vùng với database (project `udp-ci`, như E4-ci) và một
  công cụ lấy phân vị HTTP.
- **Lệnh:** dựng dữ liệu bằng 30 câu (mỗi câu một ngày) trên một project dùng-một-lần:
  `INSERT INTO flag_evaluation_stats (id, flag_id, environment_id, variant_key,
eval_count, bucket_hour) SELECT gen_random_uuid(), f.id, e.id, v.k, 1 + (h % 7),
date_trunc('hour', now()) - make_interval(days => $d) + make_interval(hours => h)
FROM feature_flags f JOIN environments e ON e.project_id = f.project_id
CROSS JOIN (VALUES ('on'), ('off')) v(k) CROSS JOIN generate_series(0, 23) h
WHERE f.project_id = $p;` rồi `VACUUM (ANALYZE) flag_evaluation_stats;` — tổng ~75 giây.
  Sau đó đo 200 lần `GET /api/v1/projects/:id/flags/stale` và
  `GET /api/v1/projects/:id/flags?include=stats&envId=…` với VIEWER.
- **Đạt:** p95 ≤ 500 ms cho CẢ HAI route. **Không đạt:** `/flags/stale` > 500 ms trên
  hình học triển khai ⇒ điều tra phần HTTP và 5 lần round trip tuần tự TRƯỚC (DB chỉ
  còn 262 ms trong ngân sách 500 ms); chỉ mở lại quyết định "đọc Cleanup Center từ
  hàng rollup theo ngày" nếu chính SQL vượt ngân sách.
- **Tài nguyên:** ~110 MB dữ liệu tạm trong database (đã xoá sau khi đo: 0 hàng còn
  lại), 1 tiến trình Node cho mỗi service.
- **Ảnh hưởng tới kết luận:** ngưỡng p95 của hai endpoint danh sách ở quy mô 864 000 hàng, tức câu "Portal vẫn dùng được khi project lớn".

## segment-cap-perf — đường ghi segment khi project ở TRẦN 4 MiB với 10 environment

- **Vì sao VẪN nợ:** không còn — đã đo ở hình học triển khai và **ĐẠT** cả hai
  ngưỡng (03/12/2026, dưới đây). Trước đó: hai phần sửa của [v4.10] đưa ngưỡng PUT
  về ĐẠT ngay trên máy đo ở Việt Nam, nhưng "tạo flag < 2 s" vẫn không đạt ở hình
  học WAN (3 608 ms, ~1,7 s trong đó là 34 lượt đi về × ~50 ms RTT) — con số chính
  thức phải chờ hình học cùng vùng, và nay đã có.
- **Đã đo chính thức (03/12/2026, runner CI, run `47175751539`, commit `ccea90c`,
  round-trip database 1,8 ms trung vị 5 mẫu; `raw/segment-cap-perf-20261203-1843.json`):**
  hai lượt độc lập × (5 PUT đổi một ký tự + 5 `snapshotOf` + 5 POST flag) = 10 mẫu
  mỗi số, trên database scratch cùng vùng của job `measure`. Khẳng định cơ học
  đạt toàn bộ: SQL `octet_length` đúng 4 194 304 B trước đo và sau lưu ở cả hai
  lượt, 10/10 PUT trả 200 với đúng 10 dòng outbox `segment.updated` mỗi PUT, bộ
  lấy mẫu thấy transaction mọi PUT, transaction không vượt cả lần gọi.

  | Phép đo                                              | Chính thức (trung vị [biên]) | Ngưỡng   | Kết quả |
  | ---------------------------------------------------- | ---------------------------- | -------- | ------- |
  | (a) transaction của MỘT `PUT /internal/segments/:id` | **1 136 ms** [1 088–1 196]   | < 10 s   | **ĐẠT** |
  | (a') cả lần gọi PUT — chặn trên của transaction      | 1 283 ms [1 243–1 330]       | không có | —       |
  | (b) event loop S2 bị chặn trong một PUT (`max`)      | 35,3 ms [33,0–42,2]          | không có | —       |
  | (b') `mean` của cùng cửa sổ đó                       | 6,5 ms [6,4–6,7]             | không có | —       |
  | (c) `snapshotOf` MỘT environment ở trần              | 69,6 ms [66,4–77,0]          | không có | —       |
  | (d) transaction của MỘT `POST /internal/flags`       | **271 ms** [257–301]         | < 2 s    | **ĐẠT** |
  | (d') cả lần gọi POST flag                            | 300 ms [287–318]             | không có | —       |

  So với bảng SAU tháng 9 trên WAN: (a) 6 435 → 1 136 ms và (d) 3 608 → 271 ms —
  phần chênh đúng là độ trễ + băng thông của hình học đo cũ như mô hình `3N + 4`
  đã dự báo (ở round-trip 1,8 ms, 34 lượt đi về chỉ còn ~61 ms). (c) 891 → 70 ms
  cùng lý do: `json_agg` segment tính trên server không còn phải truyền 4 MiB về
  qua WAN. Verdict gắn với round-trip của lượt: runner biến động vị trí (các lượt
  đo cùng vùng trước từng thấy 2,6 / 13,9 / 57,9 ms); ở 56,6 ms riêng phần đi về
  của (d) đã ~1,9 s, nên biên của (d) hẹp lại theo round-trip — số chính thức ở
  đây là số của hình học triển khai như sổ nợ đòi, không phải bảo đảm cho mọi
  runner.

  **Script là bản dựng lại — ghi rõ để cân trọng lượng bằng chứng:** script gốc của
  lần đo 23/09/2026 đã mất (bằng chứng tìm kiếm 02/12/2026: quét nội dung khắp
  `D:\code`, TEMP/Documents/Desktop và thư mục scratchpad đều không còn phiên
  tháng 9). Bản dựng lại `services/flag-service/scripts/measure-segment-cap.ts`
  theo đúng công thức trường **Lệnh** của mục này (Thuận duyệt lệch giao thức
  03/12/2026), ngưỡng và hình học fixture giữ nguyên tuyệt đối. Lượt dispatch đầu
  (run `47094181309`, round-trip 56,6 ms) chết ở trần 15 phút không ghi được raw:
  bộ lấy mẫu của bản dựng lại dùng `setInterval` 40 ms không chờ mẫu trước xong,
  một kết nối `pg` xếp hàng truy vấn chồng nhau nên khi RTT > 40 ms hàng đợi phình
  vô hạn. Sửa tối thiểu đã duyệt 03/12/2026: bỏ tick khi một mẫu đang chạy (nhịp
  hiệu dụng max(40 ms, RTT), ghi ở `samplerCadenceMs` từng phép đo trong raw —
  lượt verdict này RTT mẫu ~2,7 ms nên nhịp ~40 ms như công thức gốc), vẫn một
  kết nối riêng. Kiểm chứng chống tái diễn tại chỗ qua proxy chèn trễ RTT 123 ms:
  bản cũ khoảng cách hai PUT liên tiếp phình 60 s → 183 s rồi bị giết ở trần
  300 s; bản sửa xong cả hai lượt trong 2 phút 39 giây, nhịp hiệu dụng ổn định
  148–158 ms ở cả 20 phép đo.

- **Hình học "ở đúng trần":** trần đo bằng `octet_length(conditions::text)` của jsonb
  (`segment.repository.ts` `payloadBytesOf`, F6/F7). Con số đó dài hơn canonical JSON
  đúng bằng tổng số dấu `,` và `:` (Postgres in thêm một khoảng trắng sau mỗi dấu), nên
  "project ở đúng trần" là 4 194 304 B theo thước ấy: một segment 5 434 userId ký tự BMP
  3 byte (5 432 id dài 256 + 2 id dài 128) = canonical 4 188 868 B, `jsonb::text`
  4 194 304 B. **[v4.10] Đã sửa một lệch thước mà lần đo này phát hiện:** chú thích của
  `SEGMENT.maxProjectBytes` và của `segmentPayloadBytesOf` nói trần đo trên canonical
  JSON trong khi cưỡng chế lại đo trên jsonb, nên một segment có canonical ĐÚNG bằng
  trần vẫn nhận 422 `QUOTA_EXCEEDED` (đã gặp thật ở lần dựng dữ liệu đầu tiên: "sẽ là
  4 199 747 byte"). Sửa ở phía RẺ — phần chữ: thước chính thức là `jsonb::text`, và
  `segmentPayloadBytesOf` được khai đúng vai của nó là CHẶN DƯỚI để từ chối sớm ngoài
  transaction. Không hạ `SEGMENT.maxProjectBytes`, không đổi một dòng cưỡng chế nào.
- **Đã sửa gì (23/09/2026, [v4.10]) — hai phần đúng như "Hướng sửa" của lần đo đầu:**
  1. `snapshot-row.ts` nhận `SnapshotOptions.segments`: khi bên gọi đã có danh sách
     segment của project thì câu lệnh bỏ hẳn subquery segment. Ba hàm dựng `stateOf`
     (`stateFor`, `segmentStateFor`, `unchangedStateOf`) đọc danh sách ở environment
     ĐẦU TIÊN rồi dùng lại cho mọi environment sau. Hash không đổi từng bit: câu lệnh
     lọc `WHERE s.project_id = e.project_id`, giống nhau ở mọi environment của project,
     và bước 1 của ADR-05 đã khoá mọi environment nên không lần ghi segment nào chen
     vào giữa được.
  2. `outbox.ts` bước 4: khi `payload` giống nhau ở mọi environment (đúng với
     `segment.updated`, và với `flag.created`), ghi bằng MỘT câu
     `INSERT ... SELECT ... FROM unnest(env_ids, versions)` — đẩy payload lên dây một
     lần thay vì N. Payload khác nhau thì vẫn một câu cho mỗi environment. Payload
     trùng nội dung giữ cùng MỘT chuỗi trong bộ nhớ, để bước 3 không giữ 40 MiB chuỗi
     sống trong lúc đang khoá cả project.
- **Đã đo (23/09/2026; project 10 environment, 1 segment ở đúng trần; TRƯỚC: 5 mẫu mỗi
  số, SAU: 10 mẫu mỗi số từ hai lần chạy độc lập trên đúng mã đã chốt; cùng script,
  cùng máy, cùng cách đo — transaction bằng `max(now() - xact_start)` trên
  `pg_stat_activity` lấy mẫu mỗi 40 ms từ một kết nối riêng, event loop bằng
  `monitorEventLoopDelay({resolution: 5})` trong CHÍNH tiến trình chạy app Service 2):**

  | Phép đo                                              | TRƯỚC (trung vị [biên])   | SAU (trung vị [biên])      | Ngưỡng   | Kết quả                     |
  | ---------------------------------------------------- | ------------------------- | -------------------------- | -------- | --------------------------- |
  | (a) transaction của MỘT `PUT /internal/segments/:id` | 19 443 ms [17 841–19 961] | **6 435 ms** [5 905–9 334] | < 10 s   | **ĐẠT** (3,02 ×; 10/10 mẫu) |
  | (a') cả lần gọi PUT — chặn trên của transaction      | 20 802 ms [19 332–21 412] | 8 053 ms [7 313–11 670]    | không có | —                           |
  | (b) event loop S2 bị chặn trong một PUT (`max`)      | 62,0 ms [53,3–66,6]       | 184,3 ms [108,9–546,8]     | không có | TĂNG — xem ghi chú          |
  | (b') `mean` của cùng cửa sổ đó                       | 10,3 ms                   | 13,3 ms [11,4–15,8]        | không có | bằng nền của máy (13 ms)    |
  | (c) `snapshotOf` MỘT environment ở trần              | 1 044 ms [661–1 327]      | 891 ms [572–6 547]         | không có | KHÔNG ĐỔI (đúng dự đoán)    |
  | (d) transaction của MỘT `POST /internal/flags`       | 15 383 ms [13 435–17 591] | **3 608 ms** [2 794–4 325] | < 2 s    | **KHÔNG ĐẠT** (1,80 ×)      |
  | (d') cả lần gọi POST flag                            | 15 545 ms [13 654–17 735] | 3 799 ms [2 969–4 481]     | không có | —                           |

  `POST /internal/segments` (tạo segment ở trần): 18 202 ms transaction trước, 6 090 và
  5 531 ms sau (một mẫu mỗi lần chạy).

  Ba ghi chú đọc thẳng từ số, không làm tròn theo hướng có lợi:

  - (b) **tăng thật, và giải thích được**: tổng CPU mỗi lần ghi không đổi (vẫn 10 lần
    dựng + băm snapshot của 10 environment, mỗi cái mang cả 4 MiB segment), nhưng
    transaction ngắn đi 3 lần nên cùng lượng CPU ấy bị nén vào cửa sổ ngắn hơn: các
    khoảng NHÀN vì đang chờ I/O — thứ trước đây chen giữa 10 lần INSERT 4 MiB — đã mất.
    `mean` vẫn bằng nền của máy lúc không làm gì (13 ms), nên đây là đỉnh GC, không phải
    một vòng lặp chặn mới. Không có ngưỡng cho (b); ghi ra vì nó là một đánh đổi thật.
  - (c) **không đổi là ĐÚNG**: `snapshotOf` một environment không nằm trong đường fan-out
    nên không có gì để dùng lại — nó vẫn là một câu lệnh mang cả 4 MiB về. Mẫu 6 547 ms
    là một lần máy đo bị treo (event loop max 1 096 ms trong cùng cửa sổ), giữ trong biên
    thay vì lọc đi.
  - (d) **vẫn không đạt, không có cách nào đọc khác đi**: 3 608 ms so với ngưỡng 2 s.

- **Chi phí còn lại đi đâu (mô hình, cùng số đo thành phần của lần đo đầu):** một lần ghi
  fan-out N = 10 environment tốn `3N + 4` lượt đi về (10 × `UPDATE` version, 10 ×
  `stateOf`, 10 × `UPDATE` hash, 1 × INSERT outbox gộp, `NOTIFY`, COMMIT) ≈ 34 lượt ×
  ~50 ms RTT ≈ **1,7 s** — phần này là ĐỘ TRỄ MẠNG, không rút được bằng code trên hình
  học đo. Cộng 1 lần đọc segment ở trần (~900 ms, còn 9 environment chỉ ~62 ms mỗi cái),
  ~0,5 s CPU băm, và với PUT thì thêm 2 lần `targetOf` kéo 4 MiB `conditions` về JS,
  `UPDATE segments` 4 MiB, 1 dòng outbox 4 MiB (~336 ms, trước là 10 dòng). Tổng khớp
  với 6,4 s (PUT) và 3,6 s (tạo flag) đo được.
- **Tiền đề để đo lại:** runner cùng vùng với database (project `udp-ci`, us-east-1 — như
  E4-ci). Ở đó 34 lượt × ~1 ms ≈ 34 ms thay cho 1,7 s, và `json_agg` segment tính trên
  server đo được 95,8 ms khi không phải qua WAN (so với 948,8 ms có truyền về) — nên cả
  hai ngưỡng dự kiến đạt rộng. **Đã thực hiện 03/12/2026** (run `47175751539`,
  round-trip 1,8 ms): dự kiến đúng, cả hai ngưỡng đạt rộng.
- **Nếu hình học triển khai vẫn không đủ, bước tiếp theo (CHƯA làm, chưa cần cho ngưỡng
  nào hôm nay):** gộp bước 1 thành hai câu — một `SELECT ... FOR UPDATE` có `ORDER BY id`
  (giữ nguyên thứ tự khoá tất định), rồi một `UPDATE ... FROM unnest ... RETURNING` — và
  bước 3 thành một câu `UPDATE ... FROM unnest(ids, hashes)` ⇒ `3N + 4` lượt còn
  khoảng `N + 6`. KHÔNG dùng lại chuỗi canonical của phần segment giữa các environment
  để bớt CPU băm: `config_hash` là băm của snapshot TỪNG environment (R02, I15a) và mọi
  cách chia sẻ đầu vào hàm băm phải chứng minh lại "cùng từng bit" của I15c. Và KHÔNG hạ
  `SEGMENT.maxProjectBytes` — lý lẽ cũ giữ nguyên: muốn đưa (a) xuống dưới 10 s bằng trần
  thì phải hạ tới ~2 MiB, mà dưới 2 600 024 B thì segment ASCII lớn nhất theo trần từng
  segment không còn lưu được vào một project trống.
- **Lệnh:** `pnpm --filter @udp/flag-service measure:segment-cap` (script dựng lại
  trong repo, xem khối đo chính thức ở trên; lượt chính thức dispatch
  `gh workflow run ci.yml -f measure_segment_cap_only=true` trên database scratch
  cùng vùng). Công thức gốc mà bản dựng lại theo: một project 10
  environment và một segment có `octet_length(conditions::text)` đúng
  `SEGMENT.maxProjectBytes` (5 432 userId dài 256 ký tự BMP 3 byte + 2 userId dài 128);
  gọi `PUT /internal/segments/:id?projectId=...` trên app Service 2 TRONG TIẾN TRÌNH (để
  `monitorEventLoopDelay` đo đúng event loop của S2), 5 lần, mỗi lần đổi nội dung một ký
  tự để đi qua cả nhánh kiểm rollout; lấy thời gian transaction bằng
  `SELECT max(extract(epoch from (now() - xact_start))) FROM pg_stat_activity` trên MỘT
  kết nối riêng (`pg`, xoá `sslmode` khỏi URL, `ssl: {rejectUnauthorized: false}`), lấy
  mẫu mỗi 40 ms (bỏ tick khi một mẫu đang chạy — lệch giao thức đã duyệt 03/12/2026,
  nhịp hiệu dụng ghi trong raw); rồi `snapshotOf` 5 lần và `POST /internal/flags` 5 lần,
  hai lượt độc lập.
- **Đạt:** transaction của PUT segment < 10 s VÀ tạo flag < 2 s, trên hình học triển khai.
  **Trạng thái hôm nay: ĐẠT cả hai** (03/12/2026, run `47175751539`, round-trip
  1,8 ms): PUT 1 136 ms trung vị (mẫu xấu nhất 1 196 ms — dự phòng tới
  `TRANSACTION_BUDGET.timeout` = 20 000 ms là ~18,8 giây), tạo flag 271 ms trung
  vị (mẫu xấu nhất 301 ms). Mục này đóng; số tháng 9 trên WAN giữ nguyên ở trên
  làm lịch sử của hình học đo cũ.
- **Tài nguyên:** 1 tiến trình Node (app S2 in-process), chạy được với ~0,9 GiB RAM trống
  và không phân trang; ~3 phút cho một lần chạy đầy đủ tại chỗ; lượt chính thức trên
  CI bước đo xong trong ~1 phút (raw ghi 18:43:13Z, bước bắt đầu 18:42:23Z) trong
  trần bước 15 phút. Fixture dọn bằng `disposeProject` trong `finally`, database
  scratch bị xoá cuối job. Lần đo tháng 9 đã dọn sạch sau mỗi lần chạy (3
  lần đo, mỗi lần xoá theo ID): 0 project `p76*`, 0 flag `p76-*`, 0 segment còn lại của
  phép đo, 0 dòng `config_change_log` của outbox `segment.updated`, 0 dòng `audit_logs`
  `segment.*`, `danglingSegmentRules` = 0; số đếm toàn bảng TRƯỚC = SAU (projects 8,
  environments 17, segments 1, config_change_log 4, audit_logs 4, feature_flags 6).
- **Ảnh hưởng tới kết luận:** trần 4 MiB của segment: nó được cưỡng chế bằng CHECK và bằng phép kiểm, và ĐƯỜNG GHI ở đúng trần đó nay đã được đo cùng ngân sách transaction trên hình học triển khai — cả hai ngưỡng đạt rộng (PUT 1 136 ms so với ngân sách 20 000 ms; tạo flag 271 ms so với 2 s).

---

# Plan #24 — Adapter framework

Mười tám mục dưới đây đến từ một chỗ duy nhất: **hợp đồng adapter được thiết kế để
chạy trên cloud thật và cluster thật, còn máy đo không có cả hai.** Điều đó loại bỏ
**phép đo** và **lần chạy lại trên hạ tầng thật**, không loại bỏ một luật, một ô hay
một phương thức nào — mọi hành vi đều đã chạy trên cloud mô phỏng (§13.2) và trên
`ClusterAccess` giả, với lưới K1..K10 ở hai tầng và bộ hợp đồng 42 phép cho bốn
adapter.

## I31-localstack — lưới K1..K10 trên LocalStack

- **Vì sao VẪN nợ:** không còn — lưới đã chạy trên emulator AWS độc lập (Moto)
  và đạt (số dưới đây). Mã mục giữ tên `I31-localstack` theo lệch giao thức đã
  duyệt 03/12/2026: LocalStack từ bản 2026.03 bắt auth token và gói free chỉ
  phi thương mại, nên emulator thay thế là Moto server mode 5.2.6 (MIT, ghim
  version + hash trong `emulator-requirements.txt`).
- **Đã đo (04/12/2026, job `grid-moto` trên runner CI, run 47275001253 attempt
  7, head `3b425ee`, Moto 5.2.6, database scratch; `raw/I31-moto-20261204-1053.json`,
  sha256 `faf4329e4b18…`):** 50/51 ô xanh, 0 đỏ, 1 skipped (ô `.tmp` chỉ thuộc
  driver sim) — **ĐẠT**. K3 xanh 16/16 step gồm K3@eip; K10a xanh 16/16 step;
  K1, K2, K4, K5, K6, K7, K8, K8b, K9, K10b, ô indeterminate, O-3 và 3 meta-test
  đều xanh, mỗi ô có lượt `PrismaLedger` thật (meta-test canh). Tổng thời gian
  lưới 192,7 s; trần moto chốt 560 s (số đo lớn nhất trong hai lượt CI 369 s ×
  1,5, QĐ-23). Hai sửa discovery đi
  kèm, đều có probe + test đơn vị: EKS-native (`ListClusters`/`ListNodegroups`
  - `Describe*`) vì Moto không chỉ mục EKS vào tagging API, và EIP-native
    (`DescribeAddresses` + lọc tag, khử trùng theo id) vì Moto không chỉ mục
    elastic-ip — cả hai phân loại (b) khoảng trống emulator; trên AWS thật
    tagging API trả cả hai loại nên hành vi thật không đổi. Giới hạn (b) còn
    lại, không chặn verdict: không gỡ được tag nodegroup trên Moto nên
    K7/K8@nodegroup không dựng được tiền đề (AWS thật gỡ được qua
    `UntagResource`; ô đó vẫn đo trên sim và chờ `I31-aws`), và
    `ListNodegroups` trên cluster vắng trả 500 thay `ResourceNotFoundException`
    (adapter phân loại indeterminate, lưới vẫn hội tụ).
- **Tiền đề:** Moto server mode ở `UDP_EMULATOR_AWS_ENDPOINT` + database
  scratch — job CI `grid-moto` dựng cả hai; máy dev tự chạy `moto_server`
  theo `services/core-backend/tests/helpers/emulator-requirements.txt`.
- **Lệnh:** `pnpm --filter @udp/db grid-moto` (hợp đồng control trên emulator +
  lưới tầng 2 với `UDP_CLOUD_DRIVER=moto`).
- **Đạt:** cả 10 điểm crash cho cùng kết cục như trên cloud mô phỏng, và mỗi ô
  có ít nhất một lượt `PrismaLedger` thật — đạt ở lượt trên. **Không đạt:** ô
  nào lệch ⇒ chỗ lệch là một hành vi cloud mà mô phỏng đoán sai, và nó phải
  được sửa vào mô phỏng chứ không vào adapter (trừ lệch phân loại (b) emulator
  thiếu, ghi giới hạn như trên).
- **Tài nguyên:** 1 tiến trình Moto (Python) + 1 tiến trình Node + database
  scratch; lưới 192,7 s trên runner CI.
- **Ảnh hưởng tới kết luận:** độ trung thực của **I31** và của **E15** nay đứng
  trên một hiện thực cloud độc lập: máy trạng thái khôi phục đúng không chỉ
  theo đặc tả hành vi cloud của sim mà trên API AWS của emulator. Phần còn chờ
  cloud thật nằm ở `I31-aws`, `I31-gcp`, `I31-azure`.

## I31-aws — lưới K1..K10 trên AWS thật

- **Vì sao nợ:** cần tài khoản AWS có ngân sách; một lượt lưới tạo và xoá VPC, NAT
  gateway, EKS cluster và nodegroup. [v4.11] Adapter AWS THẬT đã có
  (`@udp/cloud-adapters/aws`: qua 38/38 phép hợp đồng trên SimCloud, cổng SDK kiểm ở
  tầng command) — phần còn nợ chỉ là chạy nó trên tài khoản thật.
- **Tiền đề:** tài khoản AWS + hạn mức chi + credential có đủ 14 quyền mà
  `preflightPermissions` liệt kê.
- **Lệnh:** như `I31-localstack` với `UDP_CLOUD_DRIVER=aws`.
- **Đạt:** 10 điểm crash cho cùng kết cục; sau mỗi ô, `orphan-scan` trả về rỗng.
  **Không đạt:** còn tài nguyên mồ côi sau teardown ⇒ đó là tiền thật của khách, và
  nó là lỗi nặng nhất mà hợp đồng adapter có thể có.
- **Tài nguyên:** ~2 USD/lượt (NAT gateway theo giờ là phần đắt nhất) + 1 tiến trình
  Node.
- **Ảnh hưởng tới kết luận:** **C3** ở dạng mạnh nhất của nó, và cả hình dạng tag
  `kubernetes.io/cluster/*` mà `k8s-managed-discovery` đang nợ.

## I31-gcp — lưới K1..K10 và một vòng đời GKE trên GCP thật

- **Vì sao nợ:** cần một project GCP có billing. [v4.11, Plan #26 P3] Adapter GCP THẬT
  đã có (`@udp/cloud-adapters/gcp`: qua 38/38 phép hợp đồng trên SimCloud với tính chất
  gắn label ĐÚNG của GCP — chỉ cluster có label; cổng REST kiểm bằng Google giả ở tầng
  request; đổi token `GCP_WIF`/`GCP_KEY` kiểm chữ ký JWT thật). Thứ HTTP giả không kiểm
  được: hình dạng operation thật của Compute, thời gian tạo GKE, và việc Workload
  Identity Federation của khách chấp nhận token OIDC do UDP ký (sau P5).
- **Tiền đề:** project GCP + billing + service account có đủ quyền mà
  `GCP_REQUIRED_PERMISSIONS` liệt kê; Compute, Container, IAM, IAM Credentials, STS và
  Cloud Resource Manager API đã bật.
- **Lệnh:** như `I31-localstack` với `UDP_CLOUD_DRIVER=gcp`.
- **Đạt:** 10 điểm crash cho cùng kết cục; sau mỗi ô, `orphan-scan` trả về rỗng; label
  đọc lại từ GKE giải mã về đúng tag chuẩn. **Không đạt:** còn tài nguyên mồ côi, hoặc
  Google từ chối một label mà `gcpLabelCodec.problems` cho qua.
- **Tài nguyên:** ~1,5 USD/lượt (phí quản lý cluster GKE + Cloud NAT theo giờ) + 1 tiến
  trình Node.
- **Ảnh hưởng tới kết luận:** **C3** trên cloud thứ hai — bằng chứng rằng lõi điều phối
  không mang giả định riêng của AWS (tag lúc tạo, id do cloud cấp).

## I31-azure — lưới K1..K10 và một vòng đời AKS trên Azure thật

- **Vì sao nợ:** cần một subscription Azure có ngân sách. [v4.11, Plan #26 P4] Adapter
  Azure THẬT đã có (`@udp/cloud-adapters/azure`: qua 38/38 phép hợp đồng trên SimCloud;
  cổng ARM kiểm bằng ARM giả ở tầng request — không PUT đè, gỡ NAT khỏi subnet trước khi
  xoá, phân trang `nextLink` chỉ trên host ARM; đổi token `AZURE_FEDERATED` /
  `AZURE_SECRET` / IMDS). Thứ ARM giả không kiểm được: độ trễ lan truyền của managed
  identity sang Entra ID (role assignment có thể nhận `PrincipalNotFound` vài chục giây
  đầu — cổng phân loại là `dependency`), thời gian tạo AKS, và việc app registration của
  khách chấp nhận token OIDC do UDP ký (sau P5).
- **Tiền đề:** subscription + một resource group dành cho UDP; service principal có
  Contributor, Role Based Access Control Administrator (giới hạn ở Network Contributor)
  và Azure Kubernetes Service RBAC Cluster Admin trên resource group — đủ các quyền mà
  `AZURE_REQUIRED_PERMISSIONS` liệt kê; provider `Microsoft.ContainerService`,
  `Microsoft.Network`, `Microsoft.ManagedIdentity` đã đăng ký.
- **Lệnh:** như `I31-localstack` với `UDP_CLOUD_DRIVER=azure`.
- **Đạt:** 10 điểm crash cho cùng kết cục; sau mỗi ô, `orphan-scan` trả về rỗng — kể cả
  node resource group `MC_*` do AKS sinh. **Không đạt:** còn tài nguyên mồ côi, hoặc
  teardown dừng ở NAT gateway/Public IP vì "đang dùng".
- **Tài nguyên:** ~1,5 USD/lượt (AKS tier Standard + NAT gateway theo giờ) + 1 tiến
  trình Node.
- **Ảnh hưởng tới kết luận:** **C3** trên cloud thứ ba — nơi tạo là PUT tạo-hoặc-cập-nhật
  và mọi DELETE là bất đồng bộ, hai tính chất mà AWS và GCP không có ở cùng dạng.

## E15 — đối chứng Terraform và Pulumi trên cùng lưới

- **Vì sao nợ:** phép đo cần hai binary (`terraform`, `pulumi`) và một cloud chạy
  được lưới, tức nó bị chặn sau `I31-localstack` hoặc `I31-aws`.
- **Tiền đề:** như trên, cộng cùng một hạ tầng đích được mô tả bằng ba cách (UDP
  adapter, HCL, Pulumi TypeScript) — ba bản mô tả phải tương đương, và việc chứng
  minh chúng tương đương là một phần của phép đo.
- **Lệnh:** `pnpm --filter @udp/experiments e15` (script CHƯA CÓ).
- **Đạt:** với mỗi điểm crash, ghi lại: có khôi phục tự động được không, có cần can
  thiệp tay không, và có tạo trùng tài nguyên không. **Không đạt:** không có ngưỡng
  đạt/không đạt — E15 là một MA TRẬN, và một ô mà UDP xử lý kém hơn Terraform là một
  kết quả phải báo cáo, không phải một test đỏ.
- **Tài nguyên:** như `I31-*` + hai binary.
- **Ảnh hưởng tới kết luận:** **C3** chuyển từ một lập luận ("state file không biết
  đủ") thành một vị trí có số liệu. Thiếu E15 thì luận điểm vẫn đứng bằng lý lẽ và
  bằng lưới của chính UDP, nhưng không có đối chứng ngoài.

## I32-cluster — `ClusterAccess` trên cluster Kubernetes thật

- **Vì sao VẪN nợ:** đường xác thực, bộ nhớ đệm token và `objectPath` đã chạy thật
  (bullet "Đã đo" dưới đây). Phần chưa đo: hình dạng lỗi thật của API server khi
  `watch` hết hạn (410 Gone) và khi bị giới hạn (429 kèm `Retry-After`) — không có
  consumer `watch` trong mã sản phẩm và không ép được 429 trên một node; `egressTransport`
  của Service 1 chặn loopback nên không tới được kind hay envtest. Phần
  `proxyService` đã đo xong cả hai chiều (bullet dưới đây).
- **Đã đo (23/10/2026, envtest `kube-apiserver` 1.35.0 ở máy; kind `kindest/node:v1.35.0`, run 46483006363):** `test:real`
  (`cluster-access.real.test.ts`, Plan #68) áp `bootstrapManifests` hai lần bằng
  `adminTokenSource` — lần hai không đổi `spec`/`rules` của đối tượng nào (so nội dung,
  không so `resourceVersion`); `probe` ⇒ `reachable` kèm `serverVersion`; `read` đối
  tượng không có ⇒ `null`; `delete` hai lần ⇒ cả hai thành công; `patch` đối tượng
  không có ⇒ `ClusterCallFailedError` 404. Chỉ trên kind (`UDP_REAL_KUBE_HAS_NODES=1`):
  NetworkPolicy của namespace env — pod cùng env tới được, pod env khác thì không
  (phép kẹp); `proxyService` tới Service `prometheus` ở namespace `udp` bị API server
  trả 403 vì `traffic` chỉ có `services/proxy` trong `udp-system`.
- **Đã đo thêm (03/12/2026, job CI `cluster-metrics` bước cổng mảnh 1;
  `raw/cluster-m1-20261203-0625.json`):** truy vấn thật qua `proxyService` tới
  Prometheus trong `udp-system` trả **200** kèm dữ liệu thật của workload, và cùng
  đường đó ra ngoài `udp-system` bị **403** (phép kẹp hai chiều, verdict
  `proxyServiceReal: true`). Phần thu hồi token rồi dựng lại truy cập của mở rộng
  Plan #39 dưới đây **chưa** đo trong lượt này và vẫn nằm trong mục này.
- **Tiền đề:** `kind` hoặc `k3d` một node (~3 GiB RAM) + Docker.
- **Lệnh:** `pnpm --filter @udp/core-backend test:real` (`vitest.real.config.ts`,
  `services/core-backend/tests/real/cluster-access.real.test.ts`). Máy dev chạy
  `deploy/envtest/up.sh` trước để có API server; CI chạy trong job `kind`
  (`bash deploy/kind/test-real.sh`).
- **Đạt:** `probe` trả `reachable: true` kèm `serverVersion`; `read` trên đối tượng
  không tồn tại trả `null` chứ không ném; `write("delete")` hai lần liên tiếp đều
  thành công (idempotent). **Không đạt:** bất kỳ lời gọi nào ném với một hình lỗi mà
  hiện thực giả không dựng được ⇒ thêm hình đó vào fake trước khi sửa code.
- **Tài nguyên:** Docker + kind (~3 GiB) + 1 tiến trình Node.
- **Ảnh hưởng tới kết luận:** **ADR-06** và bất biến **I24** (bound token 1 giờ,
  không bao giờ xuống đĩa). Cùng mã nợ `clusteraccess-direct` được nhắc trong
  `cluster-access.ts`.
- **[v4.11, Plan #28] Mở rộng:** trên cùng cluster đó, chạy thêm ba thứ mà Plan #28 chỉ
  kiểm được bằng transport giả tầng HTTP: (1) `egressTransport` — undici `Agent` tin CA
  của chính cluster, qua egress guard; (2) `tokenRequestSource` — `TokenRequest` thật cho
  từng SA, và API server TỪ CHỐI khi SA `udp-traffic` sửa `deployments` (I25); (3)
  `bootstrapManifests` áp bằng server-side apply hai lần liên tiếp ⇒ lần hai không đổi gì,
  NetworkPolicy chặn pod env khác gọi vào. Đạt: cả ba; không đạt: bất kỳ Role nào bị API
  server từ chối lúc áp ⇒ bảng §12.2 thiếu quyền mà test thuần không thấy.
- **[v4.11, Plan #39] Mở rộng:** Service 1 đo Prometheus trong cluster thay Service 3 qua
  `proxyService` (`createMetricsFor` + `ClusterAccessCache`, D-P30). Trên cluster đó: cài
  `prometheus-grafana`, gọi `POST /internal/environments/:envId/metrics` ⇒ mẫu `hasData: true`
  đúng series của workload; thu hồi token (xoá SA rồi tạo lại) ⇒ lời đo kế tiếp 401, bản nhớ bị
  bỏ, lời sau nữa dựng lại truy cập và có dữ liệu. Không đạt: `services/proxy` bị RBAC từ chối
  cho `udp-traffic` ⇒ §12.2 thiếu quyền trên service của nguồn metrics.
- **[v4.11, Plan #40] Mở rộng:** thêm rồi bớt một environment trên project đang chạy (job
  `ENVIRONMENT_APPLY`). Đạt: namespace mới có NetworkPolicy, ResourceQuota, `udp-registry-pull`;
  instance database theo env mới chạy; bớt env thì instance Helm của nó biến mất khỏi `udp-system`
  (kho `<release>-instances`) và namespace bị xoá. Không đạt: xoá namespace bị từ chối với token
  quản trị của cloud ⇒ đổi đường xoá.

## E16 — ma trận drift, đối chứng Helm và Argo CD

- **Vì sao nợ:** ba trong bốn thứ E16 đo đã có số trên thế giới mô phỏng (có phát
  hiện được không, diff có chỉ đúng chỗ không, hành vi mặc định là báo cáo hay tự ghi
  đè — xem `day2-drift.test.ts`, lưới 5 sửa đổi + ô âm). Hai thứ còn thiếu cần cluster
  thật: **độ trễ phát hiện**, và lưới trên đối tượng THẬT do chart render ra
  (Deployment, image tag) thay vì trên đối tượng tương đương mà adapter tự ghi.
- **Tiền đề:** cluster (`I32-cluster`) + Argo CD (~1,5 GiB thêm) + Helm.
- **Lệnh:** `pnpm --filter @udp/experiments e16` (script CHƯA CÓ).
- **Đạt:** với mỗi loại sửa đổi, ba cơ chế được ghi: phát hiện/không, độ trễ, và hành
  vi mặc định. **Không đạt:** không có ngưỡng — E16 là phép đo, và điều nó phải cho
  thấy là **một lựa chọn có vị trí**: Argo CD tự sync, Helm chỉ biết khi có người chạy
  `diff`, UDP phát hiện mà không tự sửa.
- **Tài nguyên:** cluster (~3 GiB) + Argo CD (~1,5 GiB) + Helm — **cần**; Prometheus thì **không** (E16 đo cơ chế phát hiện trôi, không đo metrics). Bản trước của dòng này đọc được thành "cluster + Argo CD + Prometheus đều không cần", tức ngược hẳn `Tiền đề` ngay trên nó.
- **Ảnh hưởng tới kết luận:** nửa Domain Adapter của **C3** và chiều (a) của **I32**
  ở dạng mạnh nhất. Chiều (c) ("không bao giờ tự sửa") KHÔNG nợ: nó được cưỡng chế ba
  tầng và có phép kiểm ba chu kỳ trên database thật.

## I25-cluster — audit log của API server

- **Vì sao VẪN nợ:** nửa "API server cưỡng chế" đã đo được ở mức từng lời gọi (bullet
  "Đã đo" dưới đây), và cơ chế đối chiếu bằng audit log đã xác nhận hoạt động (dòng audit
  mang đúng username của SA). Phần chưa đo: một lượt deploy đầy đủ qua mã nghiệp vụ
  rồi nhóm audit theo `(user, resource, verb)` như §14 — phép kiểm ở đợt này là phép
  lặp ở một điểm: test tự chọn token rồi thấy đúng token đó trong audit, nên nó chỉ
  chứng minh cơ chế, không chứng minh toàn bộ lượt deploy.
- **Đã đo (23/10/2026, envtest `kube-apiserver` 1.35.0; kind `kindest/node:v1.35.0`, run 46483006363):**
  `test:real` (`rbac.real.test.ts`, Plan #68): bảng "bị cấm" chép từ cột "Cố tình không
  được phép" của §12.2 — mọi ô đều bị API server từ chối; bảng "được phép" từ
  `bootstrapManifests` — mọi ô đều được cấp (SSAR từng ô); `SelfSubjectRulesReview`
  của từng SA khẳng định bootstrap không cấp gì ngoài bảng đó (trừ quyền mặc định của
  mọi SA, đo bằng SA đối chứng); lời gọi thật cho tài nguyên core/apps — workload ghi
  được ConfigMap ở env, traffic `patch` Deployment và tooling tạo Deployment đều bị
  RBAC 403 (`Status.reason` = `Forbidden`, thông điệp đúng dạng RBAC); ô của CRD chưa
  cài (Argo, Flagger) chỉ đo bằng SSAR — gọi thật trả 404; audit log: dòng ghi của lượt
  mang đúng username của SA (mẫu kiểm: workload `create` ConfigMap ⇒ 201, traffic
  `patch` Deployment ⇒ 403).
- **Tiền đề:** cluster có audit policy bật, ghi ra file đọc được.
- **Lệnh:** chạy một lượt deploy đầy đủ rồi `grep` audit log theo `user.username`.
- **Đạt:** mọi dòng ghi của lượt deploy mang đúng SA `udp-tooling`; không dòng nào
  mang `udp-workload` hay `udp-traffic`. **Không đạt:** một dòng sai SA ⇒ có một
  đường trong mã nghiệp vụ lấy client bằng identity khác, và nó không lộ ra ở test
  đơn vị.
- **Tài nguyên:** cluster (~3 GiB).
- **Ảnh hưởng tới kết luận:** **I25**, và qua đó là mô hình multi-tenancy của §12.

## I24-cluster — `TokenRequest` thật

- **Vì sao VẪN nợ:** không còn — cả hai phép còn lại đã đo trên đường thật và
  **ĐẠT** (04/12/2026, dưới đây): token vắng mặt trong `audit_logs`,
  `cloud_credentials`, `provisioning_jobs`, toàn bộ cột text/json của schema
  `public` và log Service 1; `expiresAt` của route cấp token bằng đúng `exp`
  của JWT (`exp - iat` = 3600 giây).
- **Đã đo (01/12/2026, envtest `kube-apiserver` 1.35.0; kind CI run 46667947917):**
  test thứ tư của `token-request.real.test.ts` cấp token cho cả ba SA, dùng một
  token qua `ClusterAccess`, chờ tới khi audit log của API server ghi đủ số sự kiện
  `subresource=token` tương ứng (tối đa 30 giây) rồi khẳng định không token nào đã
  cấp — và cả token quản trị — xuất hiện trong bất kỳ dòng audit log nào (khẳng
  định chỉ trên boolean; `readAudit` vắng mặt thì test ném lỗi thay vì xanh lặng).
  Kiểm độc lập ngoài test trên envtest sau một lượt `test:real` đầy đủ: audit log
  554 637 byte, 608 dòng, 0 lần xuất hiện `eyJ`, 15 sự kiện `subresource=token`.
- **Đã đo (23/10/2026, envtest `kube-apiserver` 1.35.0; kind `kindest/node:v1.35.0`, run 46483006363):**
  `test:real` (`token-request.real.test.ts`, Plan #68): `tokenRequestSource` cho cả ba
  SA ⇒ payload có `jti`, `sub` đúng SA, `exp - iat` = 3600 giây; `createDirectClusterAccess`
  với `now` tiêm vào và `expiresAt` THẬT — trước mốc `expiresAt - skew` dùng lại token
  (1 lời gọi TokenRequest), qua mốc xin token mới (2 lời gọi), cả hai token API server
  đều nhận; token không có trong `JSON.stringify(access)` hay thông điệp lỗi ném ra;
  `deploy/kind/test-real.sh` grep đúng chuỗi token quản trị trong đầu ra của test và
  trong audit log của API server — không thấy (0 lần khớp).
- **Đã đo (04/12/2026, CI run `47258678396`, commit `e7bfe01`, envtest
  `kube-apiserver` 1.35.x + database scratch Supabase; `raw/I24-20261204-0447.json`):**
  bộ `test:real-db` (`tests/real-db/`, job `test`) chạy luồng PROVISION đầy đủ trên
  database scratch với cluster là API server envtest thật (adapter ghi đè hai
  phương thức trỏ cluster vào envtest; `createClusterRuntime`, worker và route
  `POST /internal/clusters/:id/token` đều là đường sản phẩm). Route trả 200 cho
  `traffic`: `expiresAt` bằng đúng `exp` của JWT (lệch 0 ms), `exp - iat` = 3600
  giây, token được API server nhận với `sub` là
  `system:serviceaccount:udp-system:udp-traffic` (SelfSubjectReview 201);
  `workload`/`tooling` bị route từ chối 403. Phép vắng mặt: 4 token đã cấp (ba
  identity + quản trị, thu ở tầng transport của mọi `TokenRequest`) × 2 kim (chuỗi
  đầy đủ + 24 ký tự đầu) quét 104 cột text/json của schema `public` — 0 khớp ở
  `audit_logs`, 0 ở `cloud_credentials`, 0 ở `provisioning_jobs`, 0 trên toàn
  schema; log Service 1 thu bằng `tapServiceLog` — 0 khớp. Ba tiền điều kiện chống
  xanh giả đều giữ: mốc settle của tap log hiện diện, `audit_logs` có 2 hàng của
  project lượt đo, canary giả trồng vào bảng tạm bị chính phép quét tìm thấy
  (1 khớp) và chuỗi không tồn tại cho 0 khớp — **ĐẠT** cả ba vế của tiêu chí dưới
  đây (hạn thật + xin lại trước hạn ở hai bullet trên; vắng mặt ở bullet này).
- **Tiền đề:** cluster (envtest hoặc kind) + database scratch.
- **Lệnh:** `bash deploy/envtest/up.sh`, nạp `real.env`, rồi `pnpm test:real-db`
  (trên CI: bước `test:real-db` của job `test`, raw lên artifact `I24-<run_id>`).
- **Đạt:** `exp - iat` = 3600 giây; token thứ hai được xin trước hạn; không có token
  nào xuất hiện trong `audit_logs`, trong log, hay trong `cloud_credentials`.
  **Không đạt:** một token nằm trong bất kỳ nơi nào ở trên ⇒ vi phạm I24 trực tiếp.
- **Tài nguyên:** cluster.
- **Ảnh hưởng tới kết luận:** **I24**.

## preflight-confidence — `preflightPermissions` đo đúng `exact` hay `heuristic`

- **Vì sao VẪN nợ:** không còn — đã đo trên AWS thật và **ĐẠT** (05/12/2026, dưới
  đây). Trước đó: hàm trả về một danh sách quyền còn thiếu kèm một mức TIN CẬY, và
  phân biệt `exact` (API cloud nói thẳng) với `heuristic` (suy từ một lời gọi thử)
  chỉ kiểm được khi có một credential **bị gỡ quyền có chủ đích**.
- **Đã đo (05/12/2026 21:07 EST, máy chủ dự án → UDP local → AWS thật us-east-1;
  `raw/preflight-confidence-20261206-0207.json`):** IAM user kiểm tra
  `udp-preflight-check` gắn đúng một policy 33 quyền — 31 quyền yêu cầu của
  `AWS_REQUIRED_PERMISSIONS` (gồm 3 quyền eks mới của I31) trừ `eks:CreateCluster`
  bị gỡ có chủ đích, cộng 3 quyền phụ của đường exact và cảnh báo quota
  (`iam:SimulatePrincipalPolicy`, `ec2:DescribeAccountAttributes`,
  `ec2:DescribeAddresses`). Kết quả: `validate` hợp lệ; preflight trả
  `confidence: "exact"`, `missingPermissions: ["eks:CreateCluster"]`,
  `unexpectedMissing: []`, `quotaWarnings: []` — đường Simulate nêu đúng quyền bị
  gỡ, không thừa không thiếu. Verdict **ĐẠT** theo tiêu chí đã đăng ký.
- **Khuyết điểm quan sát trong lúc chuẩn bị đo (đã sửa trong PR ghi sổ này):**
  `eipWarnings()` được `await` trước khối try chứa simulate trong
  `checkAwsPermissions`, nên credential thiếu một quyền Describe nhận 503
  `PROVIDER_UNAVAILABLE` thay vì báo cáo quyền thiếu; policy mẫu §4.3 khi đó tự nó
  thiếu `ec2:DescribeAccountAttributes`. Bản sửa phương án A (duyệt 02/12/2026):
  lỗi thiếu quyền Describe hạ thành cảnh báo quota nêu tên quyền thiếu, báo cáo
  vẫn được trả; policy mẫu §4.3 và policy Portal hiển thị ghi rõ ba quyền phụ.
  Verdict trên chấm theo tiêu chí đã đăng ký trên mã trước sửa, không trộn với
  khuyết điểm này.
- **Tiền đề:** tài khoản cloud thật + một IAM user thiếu đúng một quyền đã biết.
- **Lệnh:** `POST /projects/:id/cloud/preflight` với credential đó.
- **Đạt:** quyền bị gỡ nằm trong danh sách trả về, và `confidence` đúng với cách đã
  suy ra nó. **Không đạt:** danh sách rỗng ⇒ preflight cho cảm giác an toàn sai, và
  đó là kiểu sai tệ nhất cho một hàm tên là "preflight".
- **Tài nguyên:** tài khoản cloud (không tốn tiền: chỉ gọi API mô tả quyền).
- **Ảnh hưởng tới kết luận:** câu "UDP nói trước cho bạn biết thiếu quyền gì" ở §4.4
  nay đứng bằng phép đo trên AWS thật: preflight đường exact nêu đúng quyền bị gỡ
  và khai đúng mức tin cậy của nó.

## getkubeauth-that — `getKubeAuthToken` với STS/OAuth/AAD thật

- **Vì sao nợ:** ba cloud cấp token cho kubeconfig theo ba cách khác nhau
  (`aws eks get-token`, OAuth của GCP, AAD của Azure). Hiện thực giả trả token tĩnh
  nên đường ký và đường đổi token chưa chạy thật.
- **Tiền đề:** tài khoản của ít nhất một cloud.
- **Lệnh:** một script gọi `getKubeAuthToken` rồi dùng token đó `GET /version`.
- **Đạt:** API server nhận token. **Không đạt:** 401 ⇒ đường ký sai, và nó chỉ lộ ra
  ở đây.
- **Tài nguyên:** tài khoản cloud + cluster của cloud đó.
- **Ảnh hưởng tới kết luận:** tính khả thi của ADR-06 chế độ `direct` trên cả ba
  cloud, tức phần "pluggable" của trục Cloud Adapter.

## k8s-managed-discovery — hình dạng tag `kubernetes.io/cluster/*` thật

- **Vì sao nợ:** teardown có thứ tự dựa trên việc PHÁT HIỆN được ELB/ENI/EBS do
  Kubernetes sinh ra, và cách phát hiện là quét tag `kubernetes.io/cluster/<name>`.
  Cloud mô phỏng gắn đúng tag đó vì nó được viết như vậy; AWS thật gắn tag theo phiên
  bản cloud-controller-manager, và có tài nguyên chỉ mang `kubernetes.io/cluster/x =
owned` còn có tài nguyên mang `shared`.
- **Tiền đề:** AWS thật + một cluster có Service LoadBalancer và một PVC.
- **Lệnh:** `listTaggedResources` rồi so với `aws elbv2 describe-tags`.
- **Đạt:** mọi ELB/ENI/EBS thuộc cluster đều được phát hiện, kể cả `shared`.
  **Không đạt:** sót một tài nguyên ⇒ `DeleteVpc` thất bại vĩnh viễn và khách tiếp
  tục bị tính tiền — đúng kịch bản §4.5 mô tả.
- **Tài nguyên:** như `I31-aws`.
- **Ảnh hưởng tới kết luận:** ví dụ cụ thể nhất của **C3** ("state file không biết
  đủ"), và nó là ví dụ mà phản biện sẽ hỏi trước tiên.

## estimatecost-vs-bill — `estimateCost` so với hoá đơn thật

- **Vì sao nợ:** hàm bắt buộc trả ba mục và tổng theo giờ; số của nó lấy từ bảng giá
  cứng trong adapter. Chỉ một tháng chạy thật nói được sai số.
- **Tiền đề:** một project chạy liên tục ≥ 30 ngày trên tài khoản thật.
- **Lệnh:** so `estimateCost` lúc provision với Cost Explorer sau 30 ngày.
- **Đạt:** sai số ≤ 20% cho tổng. **Không đạt:** > 20% ⇒ bảng giá hoặc mô hình sử
  dụng sai, và phải nói rõ con số thật trong luận văn thay vì bỏ mục này.
- **Tài nguyên:** tài khoản cloud + 30 ngày.
- **Ảnh hưởng tới kết luận:** phần "bảo vệ chi phí" của §4.4. Cơ chế (từ chối trước
  khi gọi cloud, TTL, orphan-scan) đã có test; ĐỘ CHÍNH XÁC của con số thì chưa.

## clusteraccess-direct — chế độ `direct` chạy thật (mã nợ nhắc trong mã nguồn)

- **Vì sao VẪN nợ:** đường vào cluster đã chạy thật (`probe` ⇒ `reachable`, xem
  bullet "Đã đo" dưới đây). Phần chưa đo: một lượt deploy đầy đủ của một adapter
  thật chạy hết qua đường `direct` — đó là phần `I32-cluster` cũng chưa đo.
- **Đã đo (23/10/2026, envtest `kube-apiserver` 1.35.0; kind `kindest/node:v1.35.0`, run 46483006363):**
  `test:real` (`cluster-access.real.test.ts`, Plan #68): `probe` trả `reachable: true`
  kèm `serverVersion` của API server thật, trên cả envtest và kind.
- **Tiền đề:** như `I32-cluster` (kind/k3d một node + Docker).
- **Lệnh:** như `I32-cluster`.
- **Đạt:** `probe` trả `reachable: true`; một lượt deploy đầy đủ của một adapter thật
  chạy hết. **Không đạt:** bất kỳ lời gọi nào ném ⇒ đường vào cluster chưa chạy thật.
- **Tài nguyên:** như `I32-cluster`.
- **Ảnh hưởng tới kết luận:** như `I32-cluster`.

## quota-lb-webhook — trần load balancer cần admission webhook

- **Vì sao nợ:** `ResourceQuota` được cưỡng chế TRƯỚC mọi lời gọi cloud, nên một
  adapter không tạo được nhiều LB hơn trần. Nhưng một `Service` kiểu `LoadBalancer`
  do **workload của tenant** tạo ra làm cloud-controller-manager tạo một ELB mà không
  đi qua adapter nào — và trần của UDP không thấy nó.
- **Tiền đề:** cluster + quyền cài admission webhook.
- **Lệnh:** tạo `maxLoadBalancers + 1` Service LoadBalancer bằng `kubectl`.
- **Đạt:** webhook từ chối Service thứ `n+1` kèm thông điệp nêu trần. **Không đạt:**
  ELB thứ `n+1` được tạo ⇒ trần chi phí bị vượt qua bằng một đường mà UDP không canh,
  và đó là tiền của khách.
- **Tài nguyên:** cluster + webhook (~100 MiB).
- **Ảnh hưởng tới kết luận:** phạm vi chính xác của "bảo vệ chi phí" ở §4.4: hiện nó
  đúng cho tài nguyên **UDP tạo**, không cho tài nguyên **workload tạo**. Câu đó phải
  được nói đúng như vậy chừng nào mục này còn nợ.

## cred-federation — Federation (STS/OIDC) đã có mã, chưa chạy với cloud thật

- **Vì sao nợ:** [v4.11, Plan #26 P5–P6] Cả ba nhánh federation đã hiện thực và chạy
  qua `POST /projects/:id/cloud/validate`: `AWS_ROLE` (AssumeRole + ExternalId =
  HMAC theo project), `GCP_WIF` (token OIDC do Service 1 ký ⇒ STS ⇒
  `generateAccessToken`), `AZURE_FEDERATED` (client assertion là token OIDC của UDP).
  Service 1 phục vụ discovery + JWKS; token ký kiểm được bằng CHÍNH JWKS công bố
  (test thuần + tích hợp); resolver xoá payload giải mã ngay sau khi đổi token (AC-9).
  Thứ chưa kiểm được: một cloud THẬT tin issuer công khai của UDP — cần URL công khai
  mà máy dev không có.
- **Tiền đề:** Service 1 có URL https công khai (`UDP_OIDC_ISSUER`) + khoá ký; một
  tài khoản mỗi cloud đã cấu hình theo đúng khối lệnh mà `GET /cloud/setup` sinh ra;
  với AWS, Service 1 chạy dưới principal `UDP_AWS_PRINCIPAL_ARN`.
- **Lệnh:** `PUT /projects/:id/cloud` với `authKind` federation, rồi
  `POST /projects/:id/cloud/validate` và `/cloud/preflight`.
- **Đạt:** validate `valid: true` cho cả ba cloud, `expiresAt` của credential ≤ 1 giờ,
  và xoá federated credential / trust policy phía khách làm lần validate kế tiếp trả
  `valid: false` (thu hồi không cần xoay khoá). **Không đạt:** cloud từ chối token vì
  lệch `iss`/`aud`/`sub` ⇒ khối lệnh setup hoặc claim của token sai — sửa ở
  `cloud.setup.ts` / `oidc.issuer.ts`, không nới điều kiện phía khách.
- **Tài nguyên:** ba tài khoản cloud (không tạo tài nguyên tính tiền) + một endpoint
  công khai.
- **Ảnh hưởng tới kết luận:** mô hình đe doạ của §4.3. Chừng nào mục này còn nợ, câu
  "UDP không giữ bí mật dài hạn của khách" đúng về THIẾT KẾ và về mã đã kiểm bằng cổng
  giả, nhưng chưa có bằng chứng từ một cloud thật chấp nhận token của UDP.

> **Đã trả (25/09/2026, Plan #29):** `drift-scan-cron` — lịch `udp-drift-scan` của pg-boss
> (6 giờ) quét mọi project `ACTIVE`; ba lượt trên một domain đang trôi ghi `last_error` đúng
> MỘT lần, adapter theo namespace được hỏi ở mọi environment
> (`provision-job.integration.test.ts`, AC-7). Cùng đợt: lịch TTL (`project-ttl.integration.test.ts`)
> và orphan-scan (AC-6), job TEARDOWN + `DELETE /projects/:id` dọn hạ tầng.

> **Đã trả (26/09/2026, Plan #30):** `domain-day2-route` — `POST /projects/:id/domains/:type/drift`
> (quét ngay, đồng bộ, cùng `scanDomainDrift`) và `POST …/upgrade` (409 khi rollout đang chạy
> hay đã mới nhất, 428 khi production chưa gõ tên domain, 202 kèm job `DOMAIN_APPLY` thật),
> cùng `PUT /domains` cho project ĐANG chạy ⇒ job áp năm CASE của §8.2 (đổi tool blue/green:
> dựng mới → healthcheck → binding → `onDependencyChanged` mọi env → gỡ cũ). Bằng chứng:
> `provision-job.integration.test.ts` (DOMAIN_APPLY + HTTP Plan #30), `domain-apply-plan.test.ts`,
> `domain.test.tsx`. Hạ về bản cũ khi nâng cấp hỏng vẫn là nợ `upgrade-rollback-that`; chạy
> trên cluster thật là `I32-cluster`.

## upgrade-rollback-that — hạ về bản cũ cần instance adapter bản cũ

- **Vì sao nợ:** `upgradeDomain` gọi `rollback()` như một CỔNG, vì `target` là adapter
  bản MỚI và lớp nền Helm từ chối một `fromVersion` không phải version của chính nó —
  nó từ chối đúng. Người gọi thật phải giữ được instance adapter bản cũ, và registry
  hôm nay chỉ nạp MỘT version cho mỗi `(domainType, toolId)`.
- **Tiền đề:** registry nạp được nhiều version của cùng một adapter, hoặc image giữ
  lại bản cũ.
- **Lệnh:** một test tích hợp nâng cấp thất bại rồi khẳng định chart trên cluster giả
  trở về đúng nội dung của bản cũ.
- **Đạt:** nội dung sau rollback khớp bit-đối-bit nội dung trước nâng cấp. **Không
  đạt:** khác ⇒ trạng thái lửng lơ mà quy tắc thứ ba của §8.6 cấm, và `ROLLBACK_FAILED`
  hiện chỉ báo được rằng nó đã xảy ra, không sửa được nó.
- **Tài nguyên:** không.
- **Ảnh hưởng tới kết luận:** quy tắc thứ ba của §8.6. Hai kết cục (`ROLLED_BACK` và
  `ROLLBACK_FAILED`) đã tách bạch và có test; điều chưa có là một người gọi thật hạ
  được về bản cũ.

## helm-real — Helm thật thay cho hai đối tượng mô phỏng

- **Vì sao nợ:** lớp nền `HelmBasedAdapter` ghi hai đối tượng (`HelmRelease` và một
  ConfigMap giá trị) qua `ClusterAccess`, và trong thế giới mô phỏng đó là toàn bộ sự
  thật. Trên cluster thật, `helm upgrade --install` render chart thành hàng chục đối
  tượng, chờ CRD sẵn sàng, và có hình lỗi riêng (`another operation in progress`,
  release ở trạng thái `pending-upgrade`). Vòng đời của lớp nền chưa gặp những hình đó.
- **Tiền đề:** cluster (`I32-cluster`) + Helm, hoặc Flux với `HelmRelease` thật.
- **Lệnh:** `pnpm --filter @udp/core-backend test -- helm.real` (tệp CHƯA CÓ; nó dùng
  lại đúng 42 phép của bộ hợp đồng, chỉ đổi `ClusterAccess` sang cluster thật).
- **Đạt:** cả 42 phép xanh với chart Prometheus thật, và `detectDrift` sau `deploy`
  trả `false` (không trôi giả vì chart tự thêm nhãn). **Không đạt:** trôi giả ngay sau
  deploy ⇒ `ignoredKeyPrefixes` khai thiếu, và đó đúng là thứ chỉ cluster thật dạy được.
- **Tài nguyên:** cluster + Helm (~3 GiB).
- **Ảnh hưởng tới kết luận:** độ trung thực của "bốn adapter qua đủ 42 phép". Bộ hợp
  đồng chứng minh lớp nền đúng theo ĐẶC TẢ của `ClusterAccess`; nó không chứng minh đặc
  tả đó khớp Helm thật.

## saas-metrics-real — nguồn metrics SaaS trên tài khoản thật

- **Vì sao nợ:** ba `MetricsProvider` SaaS (Datadog Metrics Query API v1, NRQL qua
  NerdGraph của New Relic, Metrics API v2 của Dynatrace — Plan #31) được kiểm trước một
  `fetch` giả trả đúng hình API trong tài liệu của từng nhà cung cấp. Cái giả không kiểm
  được **quy ước thu thập**: tên metric và tên nhãn mà agent của từng nhà cung cấp tạo ra
  khi scrape `/metrics` của Golden Path (`udp.<metricBase>` + `kube_namespace` ở Datadog,
  `<metricBase>_count` + `namespace` ở New Relic, `k8s.namespace.name` ở Dynatrace), và
  cách mỗi bên lưu nhãn rỗng `ff=""`.
- **Tiền đề:** tài khoản dùng thử của ba nhà cung cấp; một cluster (`I32-cluster`) chạy
  sample-app với agent tương ứng (adapter Monitoring của Plan #31); khoá đặt qua Portal
  (bí mật của tool, không qua `.env`).
- **Lệnh:** `pnpm --filter @udp/metrics-provider test -- saas.real` (tệp CHƯA CÓ; nó chạy
  đúng bốn truy vấn phân tích và `probe()` của mỗi provider trên dữ liệu thật, song song
  với PromQL trên cùng lưu lượng).
- **Đạt:** với cùng cửa sổ, `requestCount`/`errorCount` của mỗi nguồn SaaS lệch PromQL
  ≤ 5%, p99 lệch ≤ 10%; series tổng không đếm lặp (`ff` rỗng loại đúng); `probe()` pha 2
  thấy nhãn `ff` của flag. **Không đạt:** truy vấn trả rỗng trên dữ liệu có thật ⇒ quy
  ước thu thập sai, sửa ngôn ngữ truy vấn của provider đó.
- **Tài nguyên:** cluster (~3 GiB) + ba tài khoản SaaS dùng thử.
- **Ảnh hưởng tới kết luận:** câu "auto-rollback không chỉ chạy với Prometheus" của §5.4
  và đóng góp **C1** ở phía nguồn metrics: cơ chế chọn nguồn theo binding đã có test tích
  hợp, còn độ đúng của từng ngôn ngữ truy vấn trên dữ liệu thật là phần chưa đo.

## saas-logs-real — đích log SaaS trên tài khoản thật

- **Vì sao nợ:** năm provider `logs.sink@1` gửi ra ngoài cluster (Splunk HEC, Datadog intake qua
  adapter Datadog Logs và adapter Datadog của Monitoring, New Relic Log API, Dynatrace log
  ingest) cùng output tương ứng của Fluent Bit và Fluentd (Plan #32) chỉ được kiểm ở dạng cấu
  hình render ra — plugin nào, khoá qua `secretKeyRef` nào. Log có thật sự tới nơi, đúng index
  và đúng nhãn hay không thì chỉ tài khoản thật trả lời được.
- **Tiền đề:** cluster (`I32-cluster`) + Helm thật (`helm-real`); tài khoản dùng thử Splunk
  Cloud, Datadog, New Relic, Dynatrace; khoá đặt qua Portal (bí mật của tool).
- **Lệnh:** `pnpm --filter @udp/core-backend test -- logs.real` (tệp CHƯA CÓ; nó bật từng cặp
  forwarder × sink trên sample-app, phát một dòng log có chuỗi canh rồi truy vấn API tìm kiếm
  của nhà cung cấp).
- **Đạt:** chuỗi canh xuất hiện ở mỗi đích trong ≤ 2 phút, mang nhãn namespace và workload;
  khoá không xuất hiện trong ConfigMap hay log của pod forwarder. **Không đạt:** thiếu ở đích
  nào ⇒ sửa output của forwarder cho giao thức đó.
- **Tài nguyên:** cluster (~3 GiB) + bốn tài khoản SaaS dùng thử.
- **Ảnh hưởng tới kết luận:** câu "forwarder gửi được tới BẤT KỲ provider `logs.sink` nào" của
  Plan #32: hợp đồng dây và việc chọn plugin đã có test, còn đường đi thật tới từng nhà cung cấp
  là phần chưa đo.

## agent-mode — chế độ `agent` của ADR-06

- **Vì sao nợ:** `ClusterAccess` có `mode: "direct" | "agent"` và mọi luồng nghiệp vụ
  đi qua interface đó, nên đổi chế độ không chạm nghiệp vụ — đúng như ADR-06 thiết kế.
  Hiện thực `agent` (một `udp-agent` giữ stream gRPC ra ngoài cho tenant không cho phép
  API server có endpoint public) thì chưa có.
- **Tiền đề:** một cluster không mở API server ra ngoài + một service gRPC của control
  plane.
- **Lệnh:** chạy đúng bộ `cluster-access` với `mode: "agent"`.
- **Đạt:** mọi phép kiểm của chế độ `direct` cho cùng kết quả ở chế độ `agent` — đó là
  điều kiện để câu "đổi chế độ không chạm luồng nghiệp vụ" có nghĩa. **Không đạt:** một
  phép nào lệch ⇒ interface đang rò chi tiết của chế độ ra ngoài.
- **Tài nguyên:** cluster + agent (~3,5 GiB).
- **Ảnh hưởng tới kết luận:** nửa còn lại của **ADR-06**. Phần đã làm chứng minh
  interface đủ cho `direct`; nó chưa chứng minh interface đủ cho cả hai.

## cicd-webhook-real — webhook từ sáu CI thật và deploy trên cluster thật

- **Vì sao nợ:** sáu adapter CI/CD (Plan #36) qua bộ hợp đồng và bộ phép CI/CD dùng chung —
  chữ ký đúng/sai/lệch độ dài, thân mẫu, template — trên thân do CHÍNH test ký; luồng webhook
  (401 đồng nhất, 413, chống trùng, chờ duyệt) chạy trên database thật; luồng deploy chạy trên
  client Kubernetes giả trả trạng thái workload theo kịch bản. Chưa đo: template sinh ra chạy
  thật ở GitHub Actions, GitLab CI, CircleCI, Jenkins, Tekton, Drone và gọi về UDP qua Internet
  (biến môi trường của từng CI, `jq`/`openssl` có sẵn trên runner); merge patch và điều kiện
  `resourceVersion` trên API server thật; `ProgressDeadlineExceeded` do controller thật ghi;
  `phase` của Argo Rollouts; target Deployment do Flagger giữ `replicas: 0` (lời phán "xong"
  của S1 khi đó chỉ nghĩa là ảnh đã được nhận).
- **Tiền đề:** cluster (`I32-cluster`) có một Deployment mẫu (và một `Rollout` khi bật Argo
  Rollouts); UDP có địa chỉ công khai (tunnel); repo thử ở sáu nhà cung cấp, secret webhook
  dán vào biến `UDP_WEBHOOK_SECRET`.
- **Lệnh:** `pnpm --filter @udp/core-backend test -- cicd.real` (tệp CHƯA CÓ; nó đẩy một
  commit vào repo thử ở từng CI rồi chờ `DEPLOY_SUCCESS` cùng `commitTimestamp`, sau đó đẩy
  một ảnh hỏng và chờ `DEPLOY_FAILURE` + `ROLLBACK`).
- **Đạt:** mỗi CI: một `DEPLOY_START` + một `DEPLOY_SUCCESS` cùng `deploymentId`, lead time
  tính được; ảnh hỏng ⇒ workload về ảnh cũ trong hạn + FAILURE + ROLLBACK; chạy lại pipeline
  cho `deploymentId` mới, gửi lại cùng thân ⇒ `duplicate`. Port, env, probe của container giữ
  nguyên sau patch. **Không đạt:** chữ ký của một CI không qua ⇒ sửa bước "báo UDP" của template
  đó; container mất trường ⇒ patch sai hình.
- **Tài nguyên:** cluster (~3 GiB) + tài khoản miễn phí ở năm CI dịch vụ, Jenkins/Tekton/Drone
  cài bằng chính adapter.
- **Ảnh hưởng tới kết luận:** AC-3 và AC-4 của Plan #36 ở hạ tầng thật, và **E10** (DORA tính từ
  dữ liệu vận hành của chính UDP): đến khi mục này đo xong, lead time và tần suất deploy chỉ được
  chứng minh trên sự kiện do test ghi.
- **[03/10/2026, Plan #61] Mở rộng — ba thứ của Plan #61 cũng chờ đúng lượt chạy này.** (a) **Bước ký thật trong
  pipeline của sáu CI**: lệnh ký qua `bash -n` và bộ hợp đồng, job `signing-e2e` ký bằng khoá tệp, nhưng chưa lượt
  nào gọi KMS của ba cloud bằng thông tin đăng nhập liên kết từ JWT của CI (nợ riêng: `signing-kms-real`). (b)
  **Trusted Deploy với token do nhà cung cấp THẬT phát** — `trusted-deploy-real` cho ba CI SaaS và
  `trusted-deploy-cluster` cho ba CI trong cụm, hai nợ riêng, nhưng cùng một lượt chạy hạ tầng với mục này. (c) Và
  một thứ **chỉ** mục này chứng minh được: `--retry` của bước báo (thêm ở 61d-2b-1) thật sự làm một **503**
  `TOKEN_KEYS_UNAVAILABLE` tự lành thay vì làm job của khách đỏ. Ba nhánh 503 retryable của §8.3 hiện chỉ được kiểm
  bằng mã trả về, không bằng hành vi của `curl` trên runner thật.

## iac-security-real — IaC và máy quét trên cloud và CI thật

- **Vì sao nợ:** mười bốn adapter của Plan #37 qua bộ hợp đồng trên cluster mô phỏng, và bước
  pipeline của sáu tool chạy trong CI được kiểm ở dạng văn bản template (đúng pha, đúng thứ tự,
  bí mật chỉ bằng TÊN, backend khoá theo environment). Chưa đo: operator thật (Crossplane với
  provider family, ACK qua IRSA trên EKS, Config Connector qua Workload Identity trên GKE — cài
  bằng bundle, ASO cùng cert-manager trên AKS) tạo được tài nguyên cloud từ CR; `terraform
plan/apply`, `pulumi preview/up`, `ansible-playbook --check` chạy trong sáu CI với backend thật
  và khoá ghi đồng thời; Trivy/Snyk/Aqua/Falco sinh báo cáo thật; Grype chặn một image có lỗ hổng;
  ZAP quét một URL thật; và tên giá trị Helm của các chart thương mại (Aqua `kube-enforcer`).
- **Tiền đề:** `I32-cluster` + `helm-real` trên đủ ba cloud; tài khoản dùng thử Snyk và Aqua; repo
  thử có mã Terraform/Pulumi/Ansible tối thiểu; bucket state ở mỗi cloud.
- **Lệnh:** `pnpm --filter @udp/core-backend test -- iac-security.real` (tệp CHƯA CÓ; nó bật từng
  tool trên cluster thật, áp một CR mẫu hay đẩy một commit, rồi đọc kết quả ở cloud/nhà cung cấp).
- **Đạt:** mỗi operator tạo và xoá được một tài nguyên mẫu; hai pipeline đồng thời trên cùng
  environment thì một bên chờ khoá state; state của `dev` và `prod` nằm ở hai khoá khác nhau; mỗi
  máy quét cho ít nhất một phát hiện trên mẫu có lỗi cài sẵn và pipeline hỏng đúng lúc. **Không
  đạt:** tên giá trị Helm sai ⇒ sửa `values` của adapter đó; bước không chạy được trên một CI ⇒ sửa
  cách CI đó dựng bước.
- **Tài nguyên:** ba cluster (~3 GiB mỗi cluster, lần lượt) + tài khoản CI và SaaS dùng thử.
- **Ảnh hưởng tới kết luận:** câu "mọi tool của §5.5 có adapter" của Plan #37 đứng ở mức hợp đồng
  và văn bản template; việc tool thật làm đúng việc của nó trên hạ tầng thật là phần chưa đo.

## db-cost-real — database theo environment và chi phí thật trên cluster

- **Vì sao nợ:** sáu adapter Database và hai adapter Cost (Plan #38) qua bộ hợp đồng với HAI
  environment trên cluster mô phỏng; CR của operator viết rõ trong mã và được kiểm ở dạng giá
  trị; route chi phí được kiểm với cổng proxy giả trả dữ liệu đúng hình `/allocation`. Chưa đo:
  operator thật dựng instance từ CR trong namespace env (tên service và Secret mà operator thật
  sinh — CloudNativePG `-rw`/`-app`, MongoDB `-svc`/`<resource>-<db>-<user>`, MySQL Router, OT
  Redis, K8ssandra `-superuser`, MinIO `config.env`), chart `raw` render `templates` với
  `secretValuesFrom`, dữ liệu `/allocation` thật của OpenCost/Kubecost khi cluster có tải và
  giá cloud công khai theo region.
- **Tiền đề:** `I32-cluster` + `helm-real`; Prometheus trong cluster (Monitoring); ba environment.
- **Lệnh:** `pnpm --filter @udp/core-backend test -- db-cost.real` (tệp CHƯA CÓ; nó bật từng
  operator, chờ instance sẵn sàng ở mỗi namespace env, kết nối bằng Secret mà binding trỏ tới, rồi
  đọc `GET /cost` sau một giờ tải mẫu).
- **Đạt:** mỗi env một instance nối được bằng thông tin của binding; production có số bản sao đã
  khai; mật khẩu `dev` khác `prod`; chi phí theo env khác 0 và tổng xấp xỉ chi phí node trong cửa
  sổ. **Không đạt:** tên service/Secret lệch ⇒ sửa `instanceBindings` của adapter đó.
- **Tài nguyên:** cluster ~6 GiB (mọi operator lần lượt) + Prometheus.
- **Ảnh hưởng tới kết luận:** câu "mọi tool của §5.5 có adapter" đứng ở mức hợp đồng; database
  thật theo environment và số chi phí thật là phần chưa đo.

> **Đã trả (26/09/2026, Plan #36):** `cicd-adapter` — sáu adapter hiện thực
> `CicdDomainAdapter`; mọi `verifySignature` đi qua `constantTimeEquals` (kiểm độ dài rồi
> `timingSafeEqual`). Bằng chứng: bộ phép CI/CD dùng chung chạy trên cả sáu (chữ ký lệch độ dài
> ⇒ `false`, không ném) và phép kiểm AST của `design-lint` — không `===`/`!==` trên chữ ký, mọi
> hiện thực gọi `timingSafeEqual` qua đúng một hàm.

---

# Plan #25 — Portal

Mười tám mục (nay còn chín) dưới đây có **một** nguyên nhân chung: §10.14 của thiết kế vẽ 21 màn hình,
còn Service 1 hôm nay chỉ có endpoint cho một phần. Làm một màn hình không có endpoint
nghĩa là viết một cái giả rồi gọi nó là xong, nên phạm vi Plan #25 chia theo endpoint đã
chạy được, và mỗi màn hình bị hoãn nằm ở đây kèm điều kiện.

> **Đã trả (25/09/2026):** `portal-cmdk` — bảng lệnh Ctrl K, nút "Tìm nhanh" và phím 1..9
> đổi environment; bằng chứng là `apps/portal/tests/palette.test.tsx` (mọi lệnh tới được
> bằng bàn phím, phím số không bị bắt khi đang gõ). Mục đã rời sổ; ghi ở đây để số mục
> giảm có lý do đọc được.
>
> **Đã trả (25/09/2026):** `portal-config-promote` — sao chép rule giữa environment, diff
> hiện trước khi áp; rule khớp (cùng loại, cùng điều kiện) mang `id` của rule ĐÍCH nên
> `bucket_salt` ở đích giữ nguyên (server giữ salt theo `id`, `rule-replace.integration`);
> `id` nguồn không bao giờ được gửi. Bằng chứng: `apps/portal/tests/promote.test.tsx`, kể
> cả ô âm "env đích đổi từ lúc đọc" ⇒ 409; đột biến "gửi id nguồn" ⇒ 3 ô đỏ. Phần chưa
> kiểm ở mức này: một lượt đầu-cuối trên database thật (máy thiếu RAM hôm đo).
>
> **Đã trả (25/09/2026):** `portal-segment-quota` — tiền đề "GET /segments trả tổng byte"
> đã có sẵn (`quota.payloadBytes`). Portal dự báo sau-khi-lưu bằng hai con số: chặn dưới
> (JSON gọn, cùng tính chất với `segmentPayloadBytesOf`: jsonb::text chỉ dài hơn) và ước
> lượng trên (cộng số `,`/`:`); trừ bản cũ khi sửa. Cảnh báo, không chặn — `quota` có thể
> đã cũ. Bằng chứng: `apps/portal/tests/segment-quota.test.tsx` (sát trần + ~1 KiB ⇒ cảnh
> báo trước khi gửi; dưới trần mà server trả 422 ⇒ UI vẫn nói lỗi).
>
> **Đã trả (25/09/2026):** `portal-refresh-lock` — trình duyệt không có Web Locks dùng
> lease trong localStorage ("ghi, chờ lắng, đọc lại"; lease chỉ gồm id ngẫu nhiên và hạn,
> tự hết hạn khi tab chết). Bằng chứng: `apps/portal/tests/http.test.ts` dựng HAI bộ
> refresh độc lập trên cùng storage ⇒ đúng một `/auth/refresh`, cả hai `true`; đối chứng
> không khoá ⇒ hai lần; đột biến bỏ lease ⇒ đỏ. Còn hở, nói rõ trong mã: storage bị chặn
> hoàn toàn thì không có kênh chung giữa tab.
>
> **Đã trả (25/09/2026):** `portal-deployments` — `GET /deployments` (gom theo
> `deploymentId`) và `GET /metrics/dora` (năm chỉ số §2.2, mỗi chỉ số kèm cỡ mẫu; median
> 0 mẫu là `null`, không phải 0). Bằng chứng: `deployment.integration.test.ts` (1 ngày và
> 7 ngày cho số khác nhau), `dora.test.ts` (định nghĩa từng chỉ số), và test Portal khẳng
> định đổi khoảng thì hỏi lại với `days` mới. Giới hạn nói thẳng: webhook CI/CD (§8.3)
> chưa có nên hôm nay chỉ `ROLLBACK` của Service 3 vào Event Store.
>
> **Đã trả (25/09/2026):** `portal-admin` — sáu route `/admin/*` và sáu màn hình.
> Bằng chứng: `admin.integration.test.ts` — USER ⇒ 403 ở MỌI route kể cả PATCH đổi vai,
> hạ quyền có hiệu lực ngay (vai đọc từ database), audit đổi vai với `projectId = null`;
> luật "không hạ admin cuối cùng" test bằng hàm thuần vì seed luôn có một admin. Orphan
> hiện USD/giờ, giá không biết là "chưa rõ giá" (không phải 0). Giới hạn: nửa quét cloud
> theo tag chưa chạy — response mang `cloudScanned: false` và màn hình nói điều đó.
>
> **Đã trả (25/09/2026):** `portal-cloud-step` — năm route `/projects/:id/cloud`
> (Plan #26 P6) và bước 2 của wizard + thẻ Cloud trong Cài đặt (P7). Bằng chứng:
> `cloud.integration.test.ts` — credential lưu mã hoá, quét sentinel DB và log sạch, đúng
> một bản active, `validate` trả `valid: false` kèm lý do khi cloud từ chối, `preflight`
> trả ĐÚNG các quyền thiếu, 409/422/503 có slug riêng, payload giải mã bị xoá sau mỗi lần
> đổi token; test Portal `cloud.test.tsx` — ba vai trò, lỗi định dạng chặn ở trang không
> gửi bí mật đi, wizard tạo xong ở lại bước cloud. Phần còn nợ là cloud THẬT, ở
> `cred-federation` và `I31-*`.
>
> **Đã trả (25/09/2026):** `domains-catalog-route` — `GET /domains/catalog` dựng TỪ
> registry (Plan #27). Bằng chứng: `domain-catalog.integration.test.ts` — đủ 16 domain
> của bảng, tool đọc từ adapter đã nạp, và phép kiểm DƯƠNG TÍNH của I28: thả MỘT thư mục
> adapter vào cây tạm ⇒ tool hiện trên catalog kèm trường cấu hình, không sửa tệp nào khác.
>
> **Đã trả (25/09/2026):** `portal-domain-screens` — trang Domain (bật/tắt, chọn tool, form
> dựng từ `configSchema` của adapter, kiểm trực tiếp có nút hành động, lưu cả tập với khoá
> `domain_set_version`), chi tiết domain (trạng thái + CHỖ trôi mà lượt quét ghi), Catalog
> quản trị, bước 3 của wizard. Bằng chứng: `project-domain.integration.test.ts` (đua hai
> PUT ⇒ đúng một thắng, 400 đúng trường, 422 mã catalog, 409 khi project đã rời nháp),
> `domain.test.tsx`. Phần còn lại có mục riêng: trạng thái theo thời gian thực sau khi áp
> (`portal-job-stream`, đã trả ở Plan #28), nâng cấp và quét ngay (`domain-day2-route`), drift trên cluster
> thật (`E16`).

> **Đã trả (25/09/2026, Plan #28):** `portal-job-stream` và `portal-preview`. Hàng đợi
> `pg-boss` (`jobs/boss.ts`) + đối soát, job PROVISION bốn pha có bù trừ xuyên pha, hủy hợp
> tác và tiếp quản khi worker chết (`provision-job.integration.test.ts`, 8 ô trên database
> thật); `GET /preview` (ba mục chi phí bắt buộc, thứ tự ResourceStep, thứ tự deploy theo
> bậc, lý do chặn), `POST /provision` (Idempotency-Key, 428 khi production chưa xác nhận
> đúng con số), danh sách/chi tiết job, SSE đọc từ database, hủy
> (`provisioning.integration.test.ts`, `job-stream.test.ts`); Portal trang Hạ tầng và bước
> 4–5 của wizard, SSE CHỈ gọi `invalidateQueries` và đóng ở trạng thái cuối
> (`provisioning.test.tsx`). Phần cần cluster thật nằm ở `I32-cluster`.

> **Đã trả (26/09/2026, Plan #40):** `portal-env-crud` — `GET/POST/PATCH/DELETE
/projects/:id/environments` (tên nhãn DNS bất biến, trần 8, bốn điều kiện xoá có slug riêng —
> ô âm "rollout `IN_PROGRESS` ⇒ 409" là `environment-rollout-active`), backfill `FlagEnvConfig` qua
> Service 2 thật (`environment.integration.test.ts`, `environment-backfill.integration.test.ts`),
> job `ENVIRONMENT_APPLY` dựng/dọn phần cluster (`provision-job.integration.test.ts`), tab
> Environment của Portal (`environments.test.tsx`; ma trận flag và danh sách làm mới theo
> `qkPrefix`, I38 xanh). Phần cần cluster thật nằm ở `I32-cluster`.

> **Đã trả (27/09/2026, Plan #42):** `portal-response-schema` — mọi route JSON của Service 1 có
> schema dây `.strict()` và một mẫu response THẬT (golden capture, 78 route); phép kiểm mới "đủ theo
> mã" của `wire-golden.test.ts` đọc route KHAI TRONG MÃ (tiền tố lấy từ các lệnh mount) và đỏ khi một
> route gửi qua `sendJson` thiếu dòng trong bảng — đã thử đột biến (bỏ dòng `GET /cost` ⇒ đỏ đúng
> route đó). Bốn route còn lại trả 204 không thân; hai luồng SSE không phải JSON.

## monitoring-real-cluster — chuỗi RED và tín hiệu nền tảng trên cụm thật

- **Vì sao VẪN nợ:** không còn — đã đo trên cụm kind thật với Prometheus của domain
  Monitoring và workload §7.4 có tải, **ĐẠT** (số dưới đây).
- **Đã đo (03/12/2026, job CI `cluster-metrics` bước cổng mảnh 1;
  `raw/cluster-m1-20261203-0625.json`):** verdict `pointMatch`, `trafficTruth`,
  `gapIsNull`, `grafanaPortForward`, `proxyServiceReal` đều true. Ba chuỗi RED
  (`requestRate`, `errorRatio`, `latencyP99Ms`) khớp PromQL tay **61/61 điểm** mỗi
  chuỗi, `maxAbsDiff` 0, 0 điểm lệch bước, 0 điểm không giải thích được; điểm không
  có dữ liệu là `null` (đường đứt), không phải 0. Lệnh port-forward mở đúng Grafana
  11.2.1 (health `database: ok`); `up` của workload bằng 1 lúc truy vấn. Cụm đo có
  metrics-server nên tín hiệu node đọc được (cổng mảnh 0, `raw/cluster-m0-20261203-0308.json`),
  không còn `unavailable` vì thiếu metrics-server như ở kind cũ.
- **Tiền đề:** cụm kind một node có Calico + metrics-server, domain Monitoring
  `prometheus-grafana` đã triển khai, một workload deploy qua UDP có middleware §7.4
  và tải thật.
- **Lệnh:** job CI `cluster-metrics`, bước cổng mảnh 1 (đọc RED qua đường sản phẩm,
  chạy PromQL §7.4 bằng tay song song và so từng điểm; mở Grafana bằng đúng lệnh
  port-forward mà thẻ "Mở Grafana" in ra).
- **Đạt:** ba biểu đồ của mỗi workload khớp PromQL tay (sai khác ≤ một bước); điểm không có dữ liệu là đường
  đứt, không phải 0; lệnh port-forward mở đúng Grafana. **Không đạt:** chuỗi rỗng khi PromQL tay có số (nhãn
  lệch §7.4), hay bước lệch làm điểm dịch.
- **Tài nguyên:** runner CI (kind một node + Prometheus + workload có tải).
- **Ảnh hưởng tới kết luận:** câu "Portal cho thấy thứ đang chạy" (Plan #53 QĐ-4) nay
  có số đo thật: chuỗi RED đọc từ Prometheus thật khớp PromQL tay từng điểm. Phần
  SaaS của cùng câu nằm ở `monitoring-saas-real`.

## monitoring-saas-real — chuỗi thời gian của Datadog, New Relic, Dynatrace thật

- **Vì sao nợ:** [Plan #53] Ba provider SaaS parse response mẫu viết theo tài liệu công khai của từng nhà
  (`/api/v1/query` của Datadog, NRQL `TIMESERIES` của New Relic, `/api/v2/metrics/query` của Dynatrace); điểm
  rỗng là `null`. Gọi thật cần khoá API của tài khoản trả phí — trái yêu cầu chi phí 0 của hạ tầng UDP. Khác
  `saas-metrics-real`: mục đó đo `snapshot` (phân tích canary), mục này đo `series` (trang Giám sát) — hai API
  chuỗi khác nhau của cùng nhà cung cấp; chạy CHUNG một lượt vì cùng tiền đề.
- **Tiền đề:** như `saas-metrics-real` — tài khoản dùng thử của ba nhà, một cluster chạy sample-app với agent
  tương ứng, khoá API đặt vào cấu hình domain Monitoring của project qua Portal.
- **Lệnh:** trang Giám sát của project đó, bốn khoảng 1h / 6h / 24h / 7d; so với biểu đồ cùng truy vấn trên
  giao diện của nhà cung cấp (nút "Mở Datadog" / "Mở New Relic" / "Mở Dynatrace").
- **Đạt:** hình và số khớp giao diện của nhà cung cấp ở cả bốn khoảng; điểm trống hiện là trống.
  **Không đạt:** 4xx do khuôn truy vấn, hay bucket lệch múi giờ.
- **Tài nguyên:** cluster (~3 GiB) + ba tài khoản SaaS dùng thử — dùng lại của lượt `saas-metrics-real`.
- **Ảnh hưởng tới kết luận:** câu "mọi tool Monitoring của §5.5 cho được chuỗi RED" — hiện đúng cho nhánh
  PromQL ở mức hợp đồng, đúng cho ba nhà SaaS ở mức response mẫu.

## vm-azure-real — UDP trên máy ảo Azure B2s_v2 thật

- **Vì sao VẪN nợ:** không còn — đã đo trên Azure thật và **ĐẠT** (07/12/2026, dưới
  đây). Trước đó: [Plan #52] Máy công khai (§15.1, D-P41) có mã và test, và job `vm`
  của CI diễn tập chính `bootstrap.sh` + build GHCR + `release.sh` trên runner rồi
  E2E qua HTTPS, nhưng runner không thay được máy thật ở sáu chỗ: NSG và IP tĩnh
  của Azure, chứng chỉ Let's Encrypt thật qua HTTP-01 (runner không có DNS công
  khai — lượt CI dùng CA tự ký), IP của khách tới được S1/S2 qua ServiceLB với
  `externalTrafficPolicy: Local` (rate limit theo IP), workflow `Deploy` qua SSH
  thật kèm kéo image GHCR theo digest trên máy thật, SAS Azure Blob thật (CI chỉ
  giả lập header `x-ms-blob-type` ở bồn nhận), và B2s_v2 burstable chạy chồng UDP
  không build tại chỗ. Nền tảng gốc Oracle Always Free đã bỏ 06/12/2026: máy A1
  canh suất nhiều tháng không lấy được và đăng ký tài khoản kẹt; Botkeep Founder
  Free (RAM 2 GB, đĩa 2 GB) dưới mức tối thiểu (PVC PostgreSQL riêng 20 GiB).
- **Đã đo (07/12/2026, máy đo ngoài → Azure Korea Central + kiểm trên máy;
  `raw/vm-azure-real-20261207-1902.json`):** máy `udp-vm`, Standard_B2s_v2
  (2 vCPU / 8 GiB), Korea Central, FQDN
  `udp-vm.koreacentral.cloudapp.azure.com`, IP tĩnh 20.194.19.178, đĩa 64 GB
  StandardSSD_LRS, tạo 2026-12-06T05:55:52Z. Lệch vùng so với mặc định:
  `provision.sh` mặc định eastasia, máy thật ở koreacentral vì southeastasia B2s
  hết suất (`NotAvailableForSubscription`) và eastasia bị chính sách vùng của
  subscription chặn (vùng được phép: japaneast, centralindia, southeastasia,
  malaysiawest, koreacentral). Workflow `Deploy` run 47894014645 (main
  `294fcb33`) success sau khi chuyển `TLS_ISSUER=letsencrypt` trong `vm.env`;
  trước đó staging xanh ở run 47690938113 và 47696007256. Chứng chỉ Let's Encrypt
  production đọc từ Secret `tls` trên máy: issuer
  `C = US, O = Let's Encrypt, CN = YR2`, subject
  `CN = udp-vm.koreacentral.cloudapp.azure.com`, hạn
  Dec 7 17:50:45 2026 GMT – Mar 7 17:50:44 2027 GMT; `GET /` → 200 (Portal) và
  `GET /healthz` → 200 cả từ ngoài lẫn local trên máy. Phương pháp HTTPS là
  curl/TLS từ máy đo ngoài cộng openssl trên Secret `tls`; trình duyệt thật của
  lượt staging trước đó đã kiểm, kiểm trình duyệt thật trên chứng chỉ production
  làm riêng. `imageID` của pod khớp digest runner build trong run 47894014645 ở
  cả 5/5 image (`udp-core-backend` `sha256:fe6d2249…`,
  `udp-flag-service` `sha256:81b59d9a…`, `udp-pd-controller`
  `sha256:791791b8…`, `udp-portal` `sha256:aaaa58be…`, `udp-migrate`
  `sha256:2df61136…`; digest đầy đủ trong tệp thô). Sao lưu/khôi phục khứ hồi:
  đăng ký user đánh dấu `vm-azure-marker-1796669835@example.com` qua
  `POST /api/v1/auth/register` → 201 (id `443871c1-6a30-46e0-8d54-91e25aefb2a3`);
  job `udp-backup-manual-1796669860` từ CronJob `udp-backup` complete; blob
  `udp-Mon.dump` 234465 byte lúc 2026-12-07T18:57:45Z trong container
  `udp-backup` (storage `udpbackup260612`, SAS user-delegation `cw` hạn
  2026-12-12); `vm-restore` khôi phục thành công (database cũ ở
  `udp_before_restore`), users 1→1, `marker_present=1`, đăng nhập lại user đánh
  dấu sau khôi phục → HTTP 200 đúng id, `/healthz` 200 sau khôi phục. Chi phí:
  Consumption API của subscription không trả `usageQuantity`/`pretaxCost` (chuỗi
  `"None"`) và CostManagement query trả 429 hai lần, nên chi phí tính bằng giá lẻ
  Azure Retail Prices API × thời gian chạy — B2s_v2 0,104 USD/giờ × ~35,8 giờ
  chạy (tạo 05:55:52Z 06/12 → 19:02Z 07/12 trừ ~80 phút tự tắt 18:00–19:20Z
  06/12) = 3,72; IP tĩnh 0,005 USD/giờ × 37,1 giờ = 0,19; đĩa E6 LRS 4,8
  USD/tháng ≈ 0,32; tổng ≈ 4,23 USD trong tín dụng 100 USD, hoá đơn thật 0. Đây
  là số ước từ giá lẻ, không phải số hoá đơn. Billing credits API trả
  `AuthorizationFailed` cho identity này nên Credits remaining không đọc trực
  tiếp được; số còn lại giữ theo cùng phương pháp ước: ≈ 95,8 USD còn
  (≈ 4,23 USD đã dùng trong 100 USD tín dụng). Budget alert `udp-vm-budget` tạo
  thành công bằng ARM REST `Microsoft.Consumption/budgets` (90 USD/tháng, filter
  `ResourceGroupName=udp-vm-rg`, cảnh báo Actual 50/80/100%). Lịch tự tắt 18:00
  UTC đang Disabled theo duyệt của chủ dự án 07/12/2026 (giữ tắt tới khi khép đo;
  xoá resource group sau verdict và duyệt gộp PR ghi sổ này). Verdict **ĐẠT**
  theo tiêu chí đã đăng ký trên các khoảng runner-không-thay-được đã có số ở
  trên. Ba quan sát của runbook đã đo bổ sung 07/12/2026 khoảng 20:29–20:40
  UTC (ghi ở `runbookObservations` của tệp thô): (1) chuyển hướng HTTP sang
  HTTPS — `GET http://udp-vm.koreacentral.cloudapp.azure.com/` → 301 →
  `https://udp-vm.koreacentral.cloudapp.azure.com/`; (2) stream SSE sống qua
  5 phút — đăng nhập user đánh dấu, tạo project `vm-azure-sse-*` (201) và khoá
  SERVER (201) qua API thật, mở `GET /sdk/stream` bằng Bearer khoá: stream còn
  sống ở mốc 300 giây trong 321 giây quan sát, 37 khối dữ liệu (snapshot đầu ở
  1,0 giây, nhịp tim khoảng 20 giây), khối cuối ở 321,0 giây, không đứt;
  (3) IP của máy gọi tới Service 1 — Traefik `externalTrafficPolicy: Local`,
  `audit_logs.ip_address` của ba hành động thật (`project.create` ×2,
  `sdkkey.create`) là 87.81.232.119 / 87.81.224.117 / 87.81.243.63, tức IP
  công khai egress của máy gọi qua proxy, không phải IP nội bộ cụm 10.43.x.
  Ghi trung thực: dòng log request của Service 1 không mang trường `ip`; IP
  được Service 1 ghi vào `audit_logs` — đó là nơi đọc bằng chứng này, lệch nhỏ
  so với chữ runbook "đọc log". CPU credits: Azure Monitor
  "CPU Credits Remaining" = 1029,87 lúc 2026-12-07T19:35Z — B2s_v2 không cạn
  credit.
- **Tiền đề:** tài khoản Azure còn tín dụng (100 USD lúc chốt); hạ tầng dựng bằng
  `deploy/azure/provision.sh` (mặc định eastasia, B2s_v2 — B2s gốc bị
  NotAvailableForSubscription trên subscription Azure for Students; lượt đo thật
  chạy ở koreacentral vì chính sách vùng, xem bullet "Đã đo"; resource group
  riêng, NSG 22/80/443, IP tĩnh có nhãn DNS, đĩa 64 GB, budget alert,
  auto-shutdown); tên miền (FQDN của IP hoặc DuckDNS) trỏ về máy; container Azure
  Blob + SAS user delegation chỉ tạo/ghi (`cw`, 6 ngày — gia hạn bằng cách chạy
  lại script); bốn secret của environment `vm`; năm package `udp-*` trên GHCR ở
  trạng thái public.
- **Runbook:** (1) `bash deploy/azure/provision.sh` trong Cloud Shell, nạp bốn secret bằng lệnh `gh` script
  in ra; (2) `bash udp/deploy/vm/bootstrap.sh` trên máy, điền `~/udp/vm.env` với
  `TLS_ISSUER=letsencrypt-staging`, `UDP_BACKUP_KIND=azure-sas`, URL SAS từ `provision-outputs.env`; (3)
  chạy tay workflow `Deploy` (runner build + đẩy GHCR; lượt đầu package còn private nên máy đi đường dự
  phòng), đổi năm package `udp-*` sang public rồi chạy `Deploy` lại — lượt này máy kéo theo digest; (4)
  đổi sang `letsencrypt`, chạy lại; (5) từ một máy khác: đăng ký, đăng nhập, tạo project + khoá SDK,
  `curl -N` vào `/sdk/stream` 5 phút; (6) đọc log của Service 1
  (`kubectl --kubeconfig ~/.kube/udp-vm.yaml --context udp-vm -n udp logs deployment/core-backend`) xem
  `ip` của request là IP thật của máy gọi, và `imageID` của pod khớp digest trong tệp phát hành; (7)
  `kubectl create job --from=cronjob/udp-backup` rồi thấy `udp-<thứ>.dump` trong container Blob; (8) tải
  bản dump về máy ảo và `pnpm --filter @udp/deploy vm-restore`; (9) đọc Credits remaining + CPU credits
  trong Azure Monitor, rồi `bash deploy/azure/teardown.sh --yes`.
- **Đạt:** trình duyệt tin chứng chỉ của host; HTTP chuyển sang HTTPS; stream SSE sống qua 5 phút; IP trong
  log là IP của máy gọi; pod chạy đúng digest GHCR của commit phát hành; bản sao lưu nằm trong Blob và
  khôi phục được; chi phí tín dụng đã dùng ≤ 100 USD và resource group đã xóa sau đo. **Không đạt:** kéo
  GHCR hỏng và đường dự phòng build tại chỗ cũng hỏng, cert-manager kẹt ở challenge (NSG), IP trong log là
  IP nội bộ của cụm (rate limit gộp mọi khách), SAS bị Azure từ chối, hay B2s_v2 hết RAM/CPU credits làm
  service chết.
- **Tài nguyên:** một máy B2s_v2 (lượt đo thật: koreacentral) + đĩa Standard SSD 64 GB + IP tĩnh; chi phí
  thật của lượt đo ≈ 4,23 USD tín dụng tặng (giá lẻ × thời gian chạy, xem bullet "Đã đo"), hoá đơn thật 0;
  runner và GHCR 0 đồng (repo public).
- **Ảnh hưởng tới kết luận:** câu "UDP có một bản chạy công khai, chi phí thực tế 0 trong tín dụng tặng,
  không trên máy người dùng" (§15.1, D-P41) nay đứng bằng phép đo trên Azure thật: chứng chỉ Let's Encrypt
  production đúng host, pod chạy đúng digest của commit phát hành, sao lưu/khôi phục khứ hồi qua SAS Blob
  thật, và chi phí tín dụng ≈ 4,23 USD với hoá đơn thật 0.

> **Đã trả (30/09/2026, Plan #53):** `portal-responsive` — job CI `portal-demo` (Playwright) mở bản xem thử
> tĩnh và đi qua 34 màn của hai khung (mọi route của Portal và Bảng điều khiển, kể cả đăng nhập, đăng ký và năm
> tab Cài đặt) ở 1440×900 VÀ 375×812, khẳng định `document.documentElement.scrollWidth - innerWidth ≤ 1` cùng
> không lỗi console, đúng một `main` và một `h1`, không 404, không "...". 0 màn tràn ngang ở 375px (máy dev,
> Edge, 30/09/2026); ảnh chụp là artifact của mỗi lượt CI. Cổng bắt ngay hai lỗi jsdom không thấy được: lớp cạnh
> của sơ đồ kiến trúc không vẽ (đo trước khi ref của khung cha được gắn) và trang đăng nhập thiếu `main`.

## portal-rollout-create — tạo rollout khi project chưa có cluster và Prometheus

- **Vì sao VẪN nợ:** không còn — đã đo trên cụm kind thật với Prometheus của domain
  Monitoring, **ĐẠT** 7/7 (số dưới đây).
- **Đã đo (03/12/2026, job CI `cluster-metrics` bước cổng mảnh 2;
  `raw/cluster-m2-20261203-0741.json`):** verdict `probePhase1`, `probeNegative`,
  `create201`, `labelGate`, `inProgress`, `weightsApplied`, `rollbackRestored` đều
  true. Probe pha 1 thấy chuỗi thật (`hasSeries: true`, scrape interval 15,8 s đo từ
  workload, cửa sổ metric tối thiểu 64 s); probe âm tính đúng khi chưa có tải
  (`hasSeries: false`). Tạo rollout trả 201; lưu lượng mang nhãn `ff` thấy sau 30,5 s;
  rollout lên `IN_PROGRESS` sau 54,5 s ở 20% với trọng số áp đúng 20 000/80 000;
  rollback trả trọng số về 0/100 000 và gỡ tracked.
- **Tiền đề:** cụm kind một node có Calico + metrics-server, domain Monitoring đã
  triển khai, một workload có tải xuất metric §7.4.
- **Lệnh:** job CI `cluster-metrics`, bước cổng mảnh 2 (probe hai pha → tạo rollout →
  chờ `IN_PROGRESS` → rollback, trên Prometheus thật).
- **Đạt:** probe hai pha qua được, rollout lên `IN_PROGRESS`. **Không đạt:** probe luôn
  rỗng ⇒ banner phải nói thật, KHÔNG link tới màn hình đã hoãn.
- **Tài nguyên:** runner CI (kind một node + Prometheus).
- **Ảnh hưởng tới kết luận:** nửa "tạo" của luồng 5 nay chứng minh trên Prometheus
  thật, không chỉ bằng `msw`; nửa "canh và can thiệp" thì không nợ.

> **Đã trả (26/09/2026, Plan #41):** `portal-sse` — `GET /projects/:id/stream` (cookie phiên,
> VIEWER) phát `flag_changed` `{ environmentId, configVersion }` khi `config_version` của một
> environment tiến; một hub mỗi tiến trình đọc MỌI project đang mở trong một câu mỗi giây
> (`config-version-hub.test.ts`, `config-stream.integration.test.ts` trên server HTTP thật). Portal:
> sự kiện ⇒ CHỈ `invalidateQueries`, `setQueryData` không được gọi lần nào; luồng đóng ⇒ mở lại sau
> backoff (`stream-paging.test.tsx`). Qua proxy/ingress thật: `portal-e2e`.

## portal-pagination — phân trang cho danh sách project và flag

- **Vì sao VẪN nợ:** không còn — đã đo ở hình học chính thức và **ĐẠT** (số dưới đây).
- **Đã đo (01/12/2026, runner CI cùng vùng với database, run 46710386629, commit
  `6f8339c`; `raw/portal-pagination-20261201-1906.json`):** trang Flag (50 + stats)
  p95 **98,9 ms**, `limit=1` (count) p95 70,9 ms, tải trọn cũ p95 204,5 ms — cả ba
  dưới ngưỡng 500 ms. Số dev-geometry cũ (839,5 ms) là hệ quả của RTT ~100 ms/lượt
  từ máy đo, không phải của mã.
- **Tiền đề:** runner CI cùng vùng với database (hình học chính thức §14).
- **Lệnh:** `pnpm --filter @udp/core-backend measure:flag-list` trên runner đó.
- **Đạt:** p95 trang Flag ≤ 500 ms. **Không đạt:** vượt cả ở hình học chính thức ⇒ tách stats
  khỏi trang (danh sách hiện trước, sparkline đọc sau).
- **Tài nguyên:** không.
- **Ảnh hưởng tới kết luận:** câu "Portal dùng được khi project lớn" đứng được ở hình
  học chính thức; không cần tách stats khỏi trang.

## portal-e2e — end-to-end trên trình duyệt thật

- **Vì sao VẪN nợ:** không còn — bộ e2e đã chạy trên runner CI và **ĐẠT** cả ba luồng
  (số dưới đây).
- **Đã đo (03/12/2026, runner CI, job `portal-e2e` của run 47183473812, PR #33;
  cụm kind dựng bằng `pnpm deploy:up`, Chromium thật qua nginx của cụm):** cả ba
  luồng xanh — đăng nhập 720 ms (kèm khẳng định focus thấy được khi Tab tới nút
  đăng nhập: viền `:focus-visible` hiện thật, thứ jsdom không đo được), bật flag
  `checkout-v2` ở dev 1,8 s, rollback rollout FLAG_LEVEL bậc 20% 1,3 phút (trọng
  số về 0/100000, phiên FAILED). Luồng rollback xanh hai lượt CI liên tiếp (run
  47180047331: 1,5 phút; run 47183473812: 1,3 phút). Toàn job 8 phút 36 giây,
  trong trần 30 phút. Mỗi luồng khẳng định hai lớp: giao diện và trạng thái máy
  chủ qua API.
- **Tiền đề:** ≥ 2 GiB RAM trống và ~500 MB đĩa, hoặc một runner CI — lượt đo dùng
  runner CI.
- **Lệnh:** `pnpm --filter @udp/portal e2e` (sau `pnpm deploy:up`); CI chạy ở job
  `portal-e2e` cùng nhịp job `kind`.
- **Đạt:** ba luồng đi được đầu-cuối trên trình duyệt thật: đăng nhập, bật flag ở dev,
  rollback một rollout. **Không đạt:** một luồng vỡ ở trình duyệt thật trong khi test
  component xanh ⇒ chỗ lệch là một bài học về giới hạn của jsdom.
- **Tài nguyên:** ~500 MB đĩa + ~1 GiB RAM.
- **Ảnh hưởng tới kết luận:** ba thứ jsdom không đo được: layout, focus **thấy được**, và
  kéo-thả bằng con trỏ. Lượt đo này phủ hai thứ đầu trên đường thật (focus thấy
  được khẳng định trực tiếp ở luồng đăng nhập); kéo-thả rule bằng con trỏ (D-P10)
  chưa nằm trong ba luồng của mục này và vẫn là phần chưa đo.

## portal-dx — đánh giá DX với người dùng thật

- **Vì sao nợ:** cần người dùng thật; §16 đã ghi giới hạn "mẫu thuận tiện n = 10–15".
- **Tiền đề:** có nhóm developer chịu thử.
- **Đo:** thời gian hoàn thành ba tác vụ (bật flag ở một env, tạo rollout, rollback), cộng
  SUS.
- **Đạt:** ba tác vụ đều dưới 2 phút cho người chưa từng dùng. **Không đạt:** một tác vụ
  quá 2 phút ⇒ chỗ chậm là chỗ phải sửa, và nó là một kết quả phải báo cáo chứ không phải
  một test đỏ.
- **Tài nguyên:** không (thời gian người).
- **Ảnh hưởng tới kết luận:** phần đánh giá định tính của luận văn; không ảnh hưởng tính
  đúng.

## legal-review — Điều khoản và Quyền riêng tư cần luật sư đọc

- **Vì sao nợ:** [Plan #60 QĐ-6] `/terms` và `/privacy` viết đúng những gì mã làm (dữ liệu nào, ở đâu, giữ bao
  lâu, cookie nào, bên thứ ba nào), và việc đăng ký đòi tích ô đồng ý. Nhưng văn bản pháp lý của một sản phẩm
  thương mại phải do người có chuyên môn đọc theo Nghị định 13/2023/NĐ-CP và luật của nơi đặt máy chủ; trang hiện
  cũng chưa ghi pháp nhân, địa chỉ và kênh liên hệ thật (chưa có).
- **Tiền đề:** pháp nhân hoặc người chịu trách nhiệm, địa chỉ liên hệ, nơi đặt máy chủ đã chốt (`vm-azure-real`).
- **Runbook:** luật sư đọc hai trang (bản tiếng Việt là bản gốc); sửa `legal.messages.ts`; đổi `LEGAL.termsVersion`
  (`@udp/config`) và `LEGAL_VERSION` của Portal CÙNG lúc — test `auth-recovery.test.tsx` bắt hai số lệch.
- **Đạt:** có ý kiến bằng văn bản rằng hai trang đủ cho việc mở công khai. **Không đạt:** thiếu điều khoản bắt buộc
  ⇒ thêm, và người đã đồng ý bản cũ thấy lại ô đồng ý khi đăng nhập (chưa dựng: hôm nay chỉ lưu bản đã đồng ý).
- **Tài nguyên:** thời gian của luật sư.
- **Ảnh hưởng tới kết luận:** không ảnh hưởng tính đúng của hệ thống; là điều kiện để mở đăng ký công khai.

## auth-external-real — gửi thư và đăng nhập GitHub thật

- **Vì sao nợ:** [Plan #60 QĐ-7, QĐ-8] Quên mật khẩu và GitHub OAuth đã test với thư giả và GitHub giả ở ranh
  giới (`AuthRuntime` trong `AppDeps`): token một lần, hết hạn, thu hồi phiên, `state` sai, email chưa xác minh,
  email đã có tài khoản mật khẩu. Chưa chạy với một máy chủ SMTP thật và một OAuth App GitHub thật vì cả hai cần
  tài khoản của người dùng.
- **Tiền đề:** dịch vụ SMTP có gói miễn phí (Brevo, Resend…) ⇒ `SMTP_URL`, `MAIL_FROM`; OAuth App trên GitHub
  với callback `<CORS_ORIGIN>/api/v1/auth/github/callback` ⇒ `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`. Thiếu
  biến nào thì tính năng đó tắt và Portal ẩn link (`GET /auth/options`).
- **Lệnh:** trên bản chạy thật: (1) Quên mật khẩu với một email có tài khoản ⇒ thư tới trong 1 phút, link mở
  `/reset-password`, đặt được mật khẩu, phiên cũ ở trình duyệt khác bị đăng xuất; với email không có tài khoản ⇒
  cùng câu trả lời, không thư; (2) "Tiếp tục với GitHub" ở trang đăng ký (đã tích ô) ⇒ tài khoản mới; đăng xuất
  rồi ở trang đăng nhập ⇒ vào lại đúng tài khoản; email trùng một tài khoản mật khẩu ⇒ thông báo dùng mật khẩu.
- **Đạt:** cả hai luồng như trên; thư không vào thư rác của Gmail. **Không đạt:** thư vào thư rác ⇒ cấu hình
  SPF/DKIM của tên miền gửi; GitHub trả lỗi `redirect_uri` ⇒ callback của OAuth App lệch `CORS_ORIGIN`.
- **Tài nguyên:** gói miễn phí của dịch vụ SMTP, OAuth App của GitHub — 0 đồng.
- **Ảnh hưởng tới kết luận:** câu "người dùng tự lấy lại được tài khoản và đăng nhập bằng GitHub" — hôm nay là bảo
  đảm của mã và test ranh giới.

## packaging-real — đóng gói, đăng nhập OIDC và vá image nền ở sáu CI và ba cloud thật

- **Vì sao nợ:** Plan #61 (61a–61c): đoạn shell build và rebase của sáu CI qua `bash -n` ở mọi ô
  (CI × kiểu đăng nhập × chiến lược), YAML của mọi template parse được, thứ tự và ghim digest được
  bộ hợp đồng kiểm; quyết định rebase của Service 1 chạy trên database thật; job `build-smoke` của CI
  UDP build sáu ứng dụng mẫu bằng ĐÚNG đoạn shell renderer sinh rồi chạy image (đẩy GHCR, chỉ trên
  GitHub Actions). Chưa đo: đăng nhập OIDC thật với ECR, Artifact Registry, ACR (script danh tính,
  trust theo repo và nhánh, `aud` của từng cloud); GitLab với dịch vụ dind, CircleCI `machine`;
  build trong cluster (pod template của Jenkins, task của Tekton, runner của Drone) với BuildKit
  không root trên node thật (seccomp/AppArmor `Unconfined`) và `creator` tự hạ quyền; `pack rebase
--publish` và `/cnb/lifecycle/rebaser` trên registry thật (gồm GHCR không có API referrers); lịch
  rebase kích đúng ở sáu CI; workflow `toolchain.yml` chạy trên GitHub.
- **Tiền đề:** tài khoản ba cloud (gói miễn phí hay tín dụng dùng thử) có registry và cụm của UDP
  (`I32-cluster`); repo thử ở sáu CI; UDP có địa chỉ công khai (tunnel); chạy script danh tính một
  lần mỗi cloud.
- **Lệnh:** `pnpm --filter @udp/core-backend test -- packaging.real` (tệp CHƯA CÓ; nó đẩy một
  commit có Dockerfile và một commit không có Dockerfile vào repo thử ở từng CI, chờ `DEPLOY_SUCCESS`
  với `imageRef` dạng `repo:commit@sha256:…`, rồi kích lượt theo lịch và chờ lần deploy `rebase`).
- **Đạt:** mỗi ô CI × cloud: đẩy được bằng mật khẩu ngắn hạn (không secret dài hạn nào trong CI của
  registry cloud), image chạy được và mang SBOM; lượt rebase đổi digest khi run image có bản mới,
  giữ digest khi không, và Service 1 trả `unchanged`/`skipped` đúng lúc. **[61d-2b-0]** Thêm vào cùng lượt
  đó, ba thứ chỉ cloud thật trả lời được về chủ thể tin cậy: (a) IAM của AWS nhận trust policy có HAI chủ
  thể `StringLike` khớp đúng cho mỗi nhánh, và một repo tạo sau 15/07/2026 (hình `sub` bất biến) đẩy được;
  (b) `az identity federated-credential update` đổi được chủ thể của một credential đã có, và lượt chạy
  lại dọn đúng credential của nhánh đã xoá; (c) IAM của GCP nhận member `principal://…/subject/…` cho CI
  trong cụm và `principalSet://…/attribute.repository_id/…` cho GitHub — hai tiền tố khác nhau, và dùng lẫn
  thì IAM từ chối. **Không đạt:** trust policy từ chối JWT ⇒ đọc `sub` thật trong log của CI rồi sửa script
  danh tính của cloud đó, **đừng** nới phép so bằng ký tự đại diện (xem T14 của §12.1); BuildKit không khởi
  động trên node ⇒ xem lại securityContext; `rebaser` không đọc được thông tin đăng nhập ⇒ xem lại thứ tự
  hạ quyền.
- **Tài nguyên:** ba cụm (~3 GiB mỗi cụm, lần lượt) + tài khoản miễn phí ở năm CI dịch vụ;
  Jenkins/Tekton/Drone cài bằng chính adapter.
- **Ảnh hưởng tới kết luận:** AC-1…AC-7 của Plan #61 đứng ở mức hợp đồng, `bash -n` và build thật
  trên GitHub Actions; câu "sáu CI × chín registry đẩy được không cần khoá dài hạn" và "image
  Buildpacks được vá theo lịch" chưa được chứng minh trên hạ tầng thật.

## signing-kms-real — ký image bằng KMS thật ở ba cloud và cổng deploy với pipeline thật

- **Vì sao nợ:** Plan #61 61d-1: lệnh ký của sáu CI qua `bash -n` ở mọi ô và thứ tự quét → ký → báo được bộ hợp đồng
  kiểm; cổng deploy kiểm bundle THẬT do cosign 3.1.3 ký (test đơn vị) và bundle cùng hình qua HTTP thật trên database
  thật (test tích hợp: ràng buộc repository, đủ bốn mã từ chối, tự bật bắt buộc); job CI `signing-e2e` ký bằng ĐÚNG đoạn
  shell renderer sinh với khoá tệp trên zot và distribution rồi kiểm bằng cosign, skopeo và cổng deploy (chỉ chạy trên
  GitHub Actions; lượt chạy đầu sau khi người dùng đẩy commit 61d-1). Chưa đo: cosign gọi KMS thật (`awskms://`,
  `gcpkms://`, `azurekms://`) bằng thông tin đăng nhập liên kết từ JWT của CI (AWS web identity, GCP `external_account`,
  Azure workload identity); script danh tính tạo khoá và cấp quyền ký ĐÚNG khoá ở ba cloud (Key Vault RBAC lan quyền có
  thử lại); bước ký trong cụm (Jenkins, Tekton, Drone) xin token ServiceAccount với `aud` của cloud; CRI-O/podman trên node
  thật đọc chữ ký tương thích; registry thật không có API referrers (GHCR).
- **Tiền đề:** như `packaging-real` (ba cloud, sáu CI, UDP có địa chỉ công khai) và quyền tạo khoá KMS ở mỗi cloud.
- **Lệnh:** `pnpm --filter @udp/core-backend test -- signing.real` (tệp CHƯA CÓ; nó chạy script danh tính, dán dòng kết
  quả, đẩy một commit, chờ lần deploy có `signature: VERIFIED`, rồi gửi lại bundle cũ để thấy `SIGNATURE_STALE` và một
  image không chữ ký để thấy `SIGNATURE_MISSING`).
- **Đạt:** mỗi ô CI × cloud: bước ký xanh không secret dài hạn, `cosign verify --key` với khoá công khai qua, Service 1 ghi
  `VERIFIED` và tự bật bắt buộc; `skopeo` với policy `sigstoreSigned` nhận chữ ký tương thích. **Không đạt:** KMS từ chối
  ⇒ sửa quyền trong script danh tính của cloud đó; cosign không đổi được JWT ⇒ xem lại biến thông tin đăng nhập; Azure
  ký hỏng ở cosign bản mới ⇒ đối chiếu sigstore#2409 (cosign 3.1.3 dùng sigstore 1.10.8, trước lỗi).
- **Tài nguyên:** như `packaging-real`; chi phí KMS ở tài khoản thử (AWS KMS 1 USD mỗi khoá mỗi tháng, tính theo giờ — xoá
  khoá sau lượt đo).
- **Ảnh hưởng tới kết luận:** AC-8 và AC-10 của Plan #61 đứng ở mức hợp đồng, bundle thật của cosign và E2E với khoá tệp;
  câu "image được ký bằng khoá KMS của chính project ở cả ba cloud" chưa được chứng minh trên hạ tầng thật.

## trusted-deploy-cluster — token ServiceAccount của ba CI trong cụm, trên một cụm Kubernetes thật

- **Vì sao nợ:** Plan #61 61d-2b-1 đo được mọi thứ đo được **không cần cụm thật**: `issuerKeys` qua một
  transport giả (đúng hai URL, đúng thứ tự, Bearer của `udp-system/udp-tooling`, và một ô khẳng định nó
  KHÔNG đi theo `jwks_uri`), lõi xác minh qua 12 ô tất định với khoá RSA và EC sinh trong tiến trình và danh
  sách thuật toán tiêm vào, và đường webhook qua 5 ô tích hợp trên database thật (chủ thể sai, không có
  đường ra cụm, HMAC sai ⇒ 0 lượt đọc cụm, dùng một lần theo `jti`). Chưa đo: một token do **API server
  thật** phát, đọc bằng khoá của **chính cụm đó**. Bốn thứ chỉ lượt đó chứng minh được: (a)
  ClusterRoleBinding mặc định `system:service-account-issuer-discovery` thật sự cho `udp-tooling` đọc hai
  đường dẫn đó trên EKS, AKS và GKE — ba nhà cung cấp đều có thể đã siết RBAC mặc định; (b)
  `id_token_signing_alg_values_supported` thật của ba nhà cung cấp (quyết định allowlist bốn giá trị có đủ
  hay không); (c) `jti` có mặt trong token của `TokenRequest` trên bản Kubernetes ba nhà cung cấp đang chạy
  (ổn định từ 1.32 theo KEP-4193, nhưng chưa thấy bằng mắt); (d) chuỗi `iss` thật của cụm bằng đúng chuỗi
  discovery document khai — ba nhà cung cấp dùng ba hình khác nhau, và UDP cố ý **không** ghim hình nào.
- **Tiền đề:** một cụm EKS/AKS/GKE do UDP provision xong (như `packaging-real`), một CI trong cụm đã cài
  (Jenkins rẻ nhất), và Service 1 có credential cloud của project đó.
- **Lệnh:** `pnpm --filter @udp/core-backend test -- trusted-deploy-cluster.real` (tệp CHƯA CÓ; nó chạy một
  lượt build Jenkins, chờ lần deploy có `trustedDeploy: VERIFIED`, rồi gửi lại đúng thân cũ để thấy
  `duplicate` và một thân đã đổi để thấy 401).
- **Đạt:** lượt báo đầu ⇒ 202 và `trustedDeploy: VERIFIED`, đúng một hàng `webhook_token_uses` với
  `token_id` là một UUID và `issuer` bằng chuỗi cụm khai; chế độ bắt buộc tự bật; gửi lại thân y nguyên ⇒
  200 `duplicate`; thân đổi ⇒ 401 `TOKEN_REPLAYED`. Ghi vào §8.3: chuỗi `iss` thật, danh sách alg, và
  `exp − iat` thật. **Không đạt:** 403 khi đọc `/openid/v1/jwks` ⇒ nhà cung cấp đã siết RBAC mặc định, phải
  quay về lối TokenReview và mở lại dòng giới hạn ở §16; thiếu `jti` ⇒ bản Kubernetes dưới 1.32, phải ghi
  trần phiên bản vào §16; `iss` không khớp ⇒ đọc hàng audit `cicd.webhook.rejected` lấy chuỗi thật rồi sửa
  **cách đọc issuer**, tuyệt đối không nới phép so.
- **Tài nguyên:** như `packaging-real`; không tốn thêm tiền (không dịch vụ mới), chỉ cần một cụm đang chạy.
- **Ảnh hưởng tới kết luận:** AC-11 với ba CI trong cụm hiện được chứng minh ở mức **cơ chế** (đường đọc
  khoá, hai nửa buộc token vào project, phép kiểm chủ thể, tính một-lần do database cưỡng chế) nhưng chưa ở
  mức **liên thông với một API server thật**. Câu "Trusted Deploy phủ cả sáu CI" phải đọc là: đã đúng với
  token đúng hình dạng và khoá đúng nguồn, chưa chạy với token do một cụm thật phát. Và bậc bảo đảm của ba
  CI đó vẫn thấp hơn ba CI SaaS một bậc — xem dòng §16 "không chứng minh nhánh", đó không phải một món nợ
  kiểm chứng mà là một giới hạn thiết kế.

## trusted-deploy-real — token OIDC thật của ba nhà cung cấp, qua UDP có địa chỉ công khai

- **Vì sao nợ:** Plan #61 61d-2a đo được mọi thứ đo được **không cần nhà cung cấp thật**: lõi xác minh qua 22
  ô tất định (khoá sinh trong tiến trình, đồng hồ tiêm vào, `fetch` tiêm vào, `fetch` toàn cục bị thay bằng
  một hàm ném), và đường webhook qua 7 ô tích hợp trên database thật (retry khác replay, token tiêu đúng một
  lần, chế độ bắt buộc tự bật, 401 đồng nhất của §8.3 khi HMAC sai). Chưa đo: một token do **GitHub,
  GitLab hay CircleCI thật** phát, đi qua Internet tới một UDP có địa chỉ công khai. Ba thứ chỉ lượt đó
  chứng minh được: (a) `aud` mà nhà cung cấp thật đặt BẰNG chuỗi mà renderer in vào template — toàn bộ
  thiết kế `aud` dựa vào điều này và một lệch dấu `/` là 401 vĩnh viễn; (b) `exp − iat` thật của mỗi nhà
  cung cấp, con số quyết định lề của `udp_prune_webhook_token_uses` và chưa tra được ở bàn giấy; (c) JWKS
  thật lấy được qua `createEgressFetch` và `kid` của nó khớp token — kể cả sau một lượt xoay khoá của nhà
  cung cấp.
- **Tiền đề:** như `packaging-real` (ba CI thật, UDP có địa chỉ công khai HTTPS mà nhà cung cấp gọi tới
  được), cộng: project GitHub có `permissions: id-token: write`; một instance GitLab (gitlab.com là đủ);
  một tổ chức CircleCI có Organization ID và Project ID điền vào cấu hình domain CI/CD.
- **Lệnh:** `pnpm --filter @udp/core-backend test -- trusted-deploy.real` (tệp CHƯA CÓ; nó đẩy một commit
  cho mỗi nhà cung cấp, chờ lần deploy có `trustedDeploy: VERIFIED`, rồi gửi lại ĐÚNG thân cũ để thấy
  `duplicate` và gửi thân đã đổi `environment` để thấy 401 `TOKEN_REPLAYED`).
- **Đạt:** mỗi nhà cung cấp: lần báo đầu ⇒ 202 và `trustedDeploy: VERIFIED`, chế độ bắt buộc tự bật, đúng
  một hàng `webhook_token_uses`; gửi lại thân y nguyên ⇒ 200 `duplicate` và vẫn đúng một sự kiện; thân đổi
  ⇒ 401 và một hàng `cicd.webhook.rejected`. Ghi lại `exp − iat` đo được vào bảng §8.3. **Không đạt:** `aud`
  lệch ⇒ đọc `detail` của hàng audit để thấy chuỗi nhà cung cấp đã gửi, rồi sửa `CORS_ORIGIN` chứ đừng nới
  phép so; JWKS không với tới ⇒ phải thấy **503** chứ không 401, và tuyệt đối không được deploy; CircleCI
  `aud` không phải `organizationId` ⇒ tính năng custom claims của họ đã đổi, xem lại bảng §8.3.
- **Tài nguyên:** như `packaging-real`; không tốn tiền (ba nhà cung cấp đều cấp token OIDC trong gói miễn
  phí), chỉ cần một địa chỉ công khai cho UDP.
- **Ảnh hưởng tới kết luận:** AC-11 hiện được chứng minh ở mức **cơ chế** (lõi xác minh, thứ tự tầng, tính
  một-lần do database cưỡng chế) nhưng chưa ở mức **liên thông với nhà cung cấp thật**. Vì vậy câu "Trusted
  Deploy thay được secret tĩnh" phải đọc là: đã đúng với token đúng hình dạng, chưa chạy với token do ba
  nhà cung cấp thật phát. Riêng `aud` của CircleCI còn một giới hạn đã công bố ở §16: nó là
  `organizationId` nên không buộc token vào đúng project, và việc buộc đó dựa hoàn toàn vào claim
  `oidc.circleci.com/project-id`.

## kyverno-admission-real — chữ ký image kiểm lúc tạo pod, trên một cụm có registry thật

- **Vì sao VẪN nợ:** không còn — hành vi lúc chạy đã đo trên cụm kind có registry
  thật và **ĐẠT** đủ sáu ô + CT-2, trên Kyverno 1.19.2 (số dưới đây). Trước đó Plan
  #61 61d-3b mới đo được hình policy theo CRD thật, chưa đo hành vi lúc chạy.
- **Đã đo (06/12/2026, job CI `cluster-kyverno`, run 47595645814;
  `raw/cluster-m5-20261206-0205.json`):** cụm kind + registry zot TLS trên mạng kind
  (cùng chuỗi `kind-registry:5000/...` cho kubelet và Kyverno), Kyverno 1.19.2
  (chart 3.9.2) cài bằng Helm thật, policy sinh từ `imageValidatingPolicy`, khoá ký
  tệp. Ô 1 (CT-1): image đã ký bằng cosign bundle (`referrers: 1`,
  `cosignVerify: true`) ⇒ `PolicyReport` có **pass thật**, 0 vi phạm — Kyverno
  1.19.2 đọc đúng annotation `dev.udp.project` trong bundle DSSE. Ô 2: image chưa ký
  ⇒ đúng 1 vi phạm `containers`. Ô 3: image chưa ký ở `initContainers` ⇒ 1 vi phạm.
  Ô 4: ephemeral container chưa ký qua `kubectl debug` ⇒ 1 vi phạm
  `ephemeralContainers`. Ô 5: image của project khác ⇒ pass, không bắt oan. Ô 6:
  `spec` của Deployment không đổi sau khi pod được nhận (`mutateDigest` giữ nguyên;
  vi phạm duy nhất là đường digest của chính sách). CT-2: bỏ Secret
  `udp-registry-pull` ở namespace của Kyverno ⇒ kết quả `error` 401 (bằng chứng chịu
  lực: không kéo được chữ ký thì không có pass giả) trong khi pod vẫn Running ở chế
  độ Audit; khôi phục Secret ⇒ sau 30,2 s số error-401 về 0 và pass thật xuất hiện —
  đánh giá lại thật, không phải 0-fail bền. Vòng 1 trên Kyverno 1.19.1 không đạt
  CT-1 vì bản đó đọc sai annotation trong bundle cosign DSSE; bản vá upstream #17794
  trong 1.19.2 sửa đúng đường này, và vòng 2 chạy lại toàn lưới trên 1.19.2.
- **Tiền đề:** cụm kind một node + registry zot TLS trên mạng docker của kind
  (`containerdConfigPatches` map `kind-registry:5000`), Kyverno 1.19.2 cài bằng Helm
  thật, một khoá ký tệp.
- **Lệnh:** `pnpm --filter @udp/deploy e2e -- kyverno-admission` (job CI
  `cluster-kyverno`: cài Kyverno + policy, đẩy image đã ký/chưa ký/project khác, đọc
  `PolicyReport`, chạy CT-2 hai pha).
- **Đạt:** pod image đã ký ⇒ không vi phạm; pod image chưa ký ⇒ đúng một vi phạm mang tên
  `udp-require-signed-images`; image chưa ký ở `initContainers` ⇒ vi phạm; `kubectl debug` thêm ephemeral
  container chưa ký ⇒ vi phạm; image của **project khác** trên cùng registry ⇒ **không** vi phạm (không bắt oan);
  `spec` của Deployment không đổi sau khi pod được nhận; CT-2 hai pha như trên. **Không đạt:** Kyverno báo không xác minh được
  chữ ký ⇒ **đọc thông báo rồi sửa policy**, tuyệt đối không nới `validationConfigurations.required`; Kyverno
  không kéo được chữ ký ⇒ kiểm bản `udp-registry-pull` ở namespace của Kyverno trước khi nghi ngờ phần còn lại;
  `spec` của Deployment đổi ⇒ `mutateDigest` chưa có hiệu lực, đó là một lỗi chặn đường, phải sửa trước mọi thứ.
- **Tài nguyên:** runner CI (kind một node + zot + Kyverno).
- **Ai đọc tín hiệu, và UDP CHƯA đọc nó:** vi phạm của chế độ `Audit` nằm trong `PolicyReport` của cụm, và UDP
  **không** đọc đối tượng đó — `udp-tooling` không có quyền nào trên `wgpolicyk8s.io`, và cấp thêm thì lại là một
  lượt bootstrap lại mọi cụm (cùng lý lẽ với nhóm `policies.kyverno.io`). Nên tín hiệu vẫn đọc bằng
  `kubectl get policyreport -A` chứ không hiện trên Portal. Nói rõ ở đây để câu "chế độ hỏng xấu nhất là báo cáo
  sai, và nó quan sát được" không bị đọc thành "Portal hiện báo cáo đó".
- **Ảnh hưởng tới kết luận:** AC-12 nay đủ cả hai nửa: policy sinh ra đúng hình theo
  CRD thật **và** hành vi lúc chạy đã đo — Kyverno xác minh được chữ ký cosign của
  UDP, bắt đúng image chưa ký ở cả `containers`, `initContainers` và ephemeral
  container, không bắt oan project khác, và không làm trôi `spec`. `Deny` không còn
  bị chặn bởi thiếu phép đo; bước còn lại là đưa `validationActions` thành cấu hình
  của project (mặc định vẫn `Audit`) — việc sản phẩm đó đi theo đề xuất riêng, và
  dòng §16 tương ứng đã cập nhật theo kết quả đo này.

## sdk-publish-real — hai gói SDK thật sự nằm trên npm và PyPI, và Golden Path cài được từ registry

- **Vì sao VẪN nợ:** không còn — lượt publish thật đã chạy xong và cả năm thứ (a)–(e) dưới đây đã được chứng
  minh trên registry thật (bullet kế tiếp). Trước đó, Plan #62 đo được mọi thứ đo được **không cần tài khoản
  registry**: artifact npm dựng bằng `scripts/pack.ts` và **khẳng định hợp đồng** (11 tệp, manifest không
  `private`, không `@udp/*`, không `scripts`, `exports` đúng `.` và `./metrics`), `npm publish --dry-run` trên
  chính tarball đó nhận (`total files: 11`), artifact PyPI qua `twine check --strict` và bốn phép kiểm giấy
  phép, `THIRD_PARTY_NOTICES` khớp `metafile` của bundle, và cấu trúc hai workflow được
  `deploy/tests/ci-workflow.test.ts` canh. Thứ còn thiếu khi ấy: **một lượt publish thật**.
  Năm thứ chỉ tài khoản chủ repo chứng minh được: (a) tên `udp-openfeature` trên npm còn trống và lấy được — **bản trước của dòng này nói "scope `@udp`", và phép đo ngày 04/10 đã **bác** nó: npm trả `The organization name 'udp' is not available` vì đã có package `udp@1.0.0`, và org với package dùng chung một không gian tên. Bài học: **cả bốn phép kiểm hôm 03/10 đều mù** đúng thứ đã chặn — chúng hỏi "scope này có gói nào chưa", không hỏi "có package KHÔNG SCOPE nào tên `udp` chưa";** (b) provenance
  của npm **được registry nhận** — phép khớp `repository.url` với repo đã build là ở registry và **case-sensitive**,
  client không kiểm được; (c) attestation PEP 740 của PyPI sinh ra thật; (d) `pip install udp-openfeature` và
  `npm install` trên cây Golden Path sinh ra **chạy được** từ registry; (e) chốt duyệt tay của hai environment hoạt
  động.
- **Đã phát hành (02/12/2026):** tag `sdk-v0.1.0` trỏ `1682a6d`; lượt `publish.yml` `46676812350` kết luận
  **success** toàn bộ (`gate` → `build-npm`/`build-pypi` → `npm` → `pypi`), npm lên registry 07:52 UTC, PyPI
  07:54 UTC — trước hạn trusted publisher 20:01 UTC cùng ngày. Đối chiếu năm thứ: (a) tên lấy được — bootstrap
  `0.0.1` giữ tên ngày 30/11/2026 rồi `npm deprecate`, `0.1.0` nay là `latest`; (b) provenance được registry
  nhận — `npm view udp-openfeature version` → `0.1.0`, `dist.attestations` mang SLSA
  `https://slsa.dev/provenance/v1`; (c) attestation PEP 740 sinh ra thật — endpoint integrity của PyPI cho
  wheel `udp_openfeature-0.1.0-py3-none-any.whl` trả 200; (d) cài đặt từ registry chạy được, kiểm lại ngày
  02/12/2026: `npm install udp-openfeature@0.1.0` trong project trắng chạy, `npm audit signatures` xác minh
  được cả chữ ký registry lẫn attestation (3 gói mỗi loại), `require('udp-openfeature')` nạp được
  `UDPFeatureFlagProvider`; `pip install udp-openfeature==0.1.0` trong venv trắng chạy và `import
udp_openfeature` được — không 404 ở cả hai phía; (e) chốt duyệt tay hoạt động — hai job phát hành đứng chờ
  Required reviewers của `release-npm`/`release-pypi` rồi mới chạy sau khi chủ repo duyệt. **ĐẠT** theo đúng
  tiêu chí ở trường Đạt dưới đây.
- **Tiền đề:** một tài khoản npm (bật 2FA) và một tài khoản PyPI của chủ repo. **Và một bất đối xứng của hai
  registry phải nhớ:** npm **không** cho đăng ký trusted publisher cho một gói **chưa tồn tại**, nên lượt đầu phải
  là một `npm publish` **bằng tay**; PyPI thì có "pending publisher" nên không cần bước tay nào — nhưng pending
  publisher **không giữ chỗ tên**, nó bị vô hiệu nếu người khác lấy tên trước, nên khai rồi phải phát hành ngay.
  Bốn phép kiểm ngày 03/10/2026 nói cả hai tên còn trống (`npm view udp-openfeature` → 404,
  `search?text=scope:udp` → `total: 0`, `pypi.org/pypi/udp-openfeature/json` → 404, và cả bốn dạng chuẩn hoá
  PEP 503 → 404), nhưng không phép nào kết luận chắc được vì endpoint tổ chức của npm đòi đăng nhập.
- **Runbook:** năm bước, mỗi bước một cách kiểm. **Không bước nào tạo tổ chức npm** — tên phát hành
  `udp-openfeature` không có scope, và scope `@udp` thì **không lấy được** (xem Tiền đề).
  1. `pnpm --filter @udp/design-lint sdk-version` → in `0.1.0`. Mọi bước sau dùng đúng số này.
  2. Lượt bootstrap bằng tay để **chiếm tên**, mang version `0.0.1`, và dựng **NGOÀI kho**:

     ```bash
     mkdir -p /tmp/udp-openfeature-bootstrap/package && cd /tmp/udp-openfeature-bootstrap
     cat > package/package.json <<'JSON'
     { "name": "udp-openfeature", "version": "0.0.1", "license": "Apache-2.0",
       "description": "Placeholder - ten danh cho SDK Node cua UDP. Ban that: 0.1.0+",
       "repository": { "type": "git", "url": "git+https://github.com/23521549-lang/udp.git",
                       "directory": "packages/openfeature-provider" } }
     JSON
     cp /d/code/udp/packages/openfeature-provider/LICENSE package/LICENSE
     printf '# udp-openfeature\n\nPlaceholder; xem 0.1.0 tro len.\n' > package/README.md
     npm publish ./package --tag bootstrap --access public --dry-run   # đọc kỹ dòng `name:` rồi mới bỏ --dry-run
     npm publish ./package --tag bootstrap --access public
     npm deprecate udp-openfeature@0.0.1 "Placeholder giu ten; dung udp-openfeature@^0.1.0"
     ```

     **Vì sao NGOÀI kho, và vì sao không `npm publish` thư mục gói:** npm **không** áp `publishConfig.name` (đo:
     `npm notice name: udp-openfeature`), nên publish từ `packages/openfeature-provider` sẽ đẩy vào một
     scope không ai sở hữu được. Và `npm version` trong kho ghi vào `package.json` thật, tạo commit + tag, rồi làm
     lệch cổng `sdk-version.ts`. Bootstrap chỉ cần **tên tồn tại** để đăng ký được trusted publisher.
     **Vì sao `0.0.1` chứ không `0.1.0`:** lượt bằng tay không chạy trong Actions nên **không có provenance**, mà
     bước chắn `npm view` của job `npm` sẽ **bỏ qua** một version đã có — ghép lại thì tag `sdk-v0.1.0` không đăng
     gì lên npm, và `0.1.0` (đúng version Golden Path phân giải tới) vĩnh viễn không có provenance.
     **`--tag bootstrap`** để `latest` **không** được đặt: `npm install udp-openfeature` sẽ ETARGET tới khi `0.1.0`
     lên — mong muốn, nhưng phải biết trước. **`--access public`** ở đây là cần cho lượt provenance **sau đó**:
     `/-/package/udp-openfeature/visibility` trả `{"public":false}` cho một tên mới, và `--provenance` khi đó ném
     EUSAGE nếu thiếu cờ.
     Kiểm: `npm view udp-openfeature versions` → `[ '0.0.1' ]`.

  3. Trên trang gói npm (`npmjs.com/package/udp-openfeature`) → Settings → Trusted publishers:
     `Organization or user` = `23521549-lang`, `Repository` = `udp`, **`Workflow filename` = `publish.yml`**,
     `Environment name` = `release-npm`, và **Allowed actions: tích thêm `npm publish`** — cấu hình tạo từ
     03/09/2026 mặc định **chỉ** cho `npm stage publish`, nên bỏ bước này thì lượt phát hành đầu đỏ ở registry sau
     khi đã qua chốt duyệt tay. Kiểm: trang gói hiện đúng bốn giá trị đó.
  4. Trên PyPI → Account → Publishing → "Add a new pending publisher": `PyPI Project Name` = `udp-openfeature`,
     owner/repo như trên, **`Workflow name` = `publish.yml`**, `Environment` = `release-pypi`. Kiểm: trang
     Publishing liệt kê một pending publisher.
  5. Settings → Environments: tạo `release-npm` và `release-pypi`, **bật "Required reviewers"** cho cả hai —
     `environment:` trong YAML **tự nó không là chốt duyệt nào**, nó chỉ chặn khi luật này được bật. Kiểm:
     `gh api repos/23521549-lang/udp/environments/release-npm --jq '.protection_rules'` phải thấy
     `required_reviewers` (và tương tự cho `release-pypi`).

  Rồi `git tag sdk-v0.1.0 && git push origin sdk-v0.1.0`. Workflow `publish.yml` chạy: `gate` → `build-npm`,
  `build-pypi` → `npm` → `pypi`, với hai lượt duyệt tay.

- **Đạt:** `npm view udp-openfeature version` → `0.1.0` và trang gói hiện nhãn provenance;
  `npm audit signatures` trong một project cài gói đó → xác minh được; `pip download udp-openfeature==0.1.0` trong
  một venv TRẮNG → tải được, và `pip install` chạy; `GET /projects/:id/golden-path` sinh cây Node rồi `npm install`
  trong cây đó → **không 404** (đây là nửa đầu của AC-6, thứ đợt này không đạt được); cây Python rồi
  `pip install -r requirements.txt` → không 404. **Không đạt:** `npm publish` bị registry từ chối ⇒ kiểm **Allowed
  actions** trước khi nghi ngờ phần còn lại (bước 4); provenance không hiện ⇒ so `repository.url` với
  `https://github.com/23521549-lang/udp` **đúng từng chữ hoa chữ thường**; `npm` xanh mà `pypi` đỏ ⇒ chạy lại cùng
  tag (hai bên đều idempotent: bước chắn `npm view` ở phía npm, `skip-existing: true` ở phía PyPI), và nếu vẫn
  không được thì **bump cả hai lên `0.1.1`** — không bao giờ dùng lại một số version đã bị đốt ở một registry.
- **Tài nguyên:** hai tài khoản miễn phí, không máy nào. Chi phí thật là **không thu hồi được**: một version đã
  đăng thì không xoá sạch được ở cả hai registry, nên bước 3 và lượt tag chỉ làm sau khi `publish-rehearsal.yml`
  (chạy tay, cùng số version) đã xanh.
- **Ảnh hưởng tới kết luận:** câu "Golden Path phủ Node.js và Python" (§6.8) nay đúng cả về **cài đặt**:
  `PROVIDER_RELEASE = "^0.1.0"` và `udp-openfeature[metrics]>=0.1,<1` phân giải tới hai gói thật trên registry,
  nên một người dùng đi hết Golden Path cài được mà không nhận 404. Đường đi của sản phẩm đã liền; mọi mệnh đề
  khác của §6.8 về đóng gói thì đã đo xong từ trước.

## ci-github-green — CI xanh thật trên runner GitHub, trên PR rồi sau merge

- **Vì sao VẪN nợ:** không còn — pha 2 đã đạt trên runner thật (02–03/12/2026, dưới đây).
- **Đã đo (pha 2, 02–03/12/2026):** sáu ô `build-smoke` xanh 6/6 ở lượt `push` của `main` run `46874140985`
  (02/12/2026, commit `095acac`); lượt chạy tay `publish-rehearsal.yml` xanh run `46915556072` (02/12/2026,
  `workflow_dispatch` trên `main` `095acac`, version 0.1.0); lượt chạy tay `toolchain.yml` xanh run `47094192425`
  (03/12/2026, trên nhánh `feat/toolchain-segment-cap` commit `909251c` — sau khi PR #24 làm mới 19 ghim toolchain
  và 20 ghim chart; lượt toolchain ngày 02/12 run `46915542051` đỏ vì ghim `mysql-operator@2.3.0` hỏng và 19 mục
  toolchain hết hạn, đúng gốc lỗi mà PR #24 sửa). Ba bằng chứng khớp tiêu chí pha 2 ở trường **Đạt** — **pha 2
  ĐẠT**, mục này đóng.
- **Tiến độ (21/10/2026, Plan #64):** pha 1 đã chạy ba lượt trên PR. Lượt `38879844829` (16/10, `46d6ed6`): 5 xanh,
  4 đỏ (`signing-e2e`, `kind`, `vm`, `test`) - bốn gốc lỗi sửa ở 64a-64d. Lượt `39024324636` (17/10, `340b316`):
  `check`, `python`, `i28`, `portal-demo`, `signing-e2e`, `kind` **xanh**; `test` đỏ vì catalog rỗng trên database
  scratch (64e), `vm` đỏ ở test sao lưu vì bồn nhận bị chặn event loop (64f). Bước `test:scratch` của lượt xanh duy
  nhất (`39019594153`) đo được 48m21s - dưới trần, xem `README.md`. Các lượt PR này chạy trên nhánh
  `p64-sua-loi-ci` (PR #2, đích `p61-dong-goi`); pha 1 của PR #1 xanh khi PR #2 xanh và được gộp vào. Phần sau bước
  sao lưu của `vm` (khôi phục, đăng nhập lại) chưa từng chạy trên runner. **Cập nhật cùng ngày:** lượt `39506463646` (`9737605`) xanh cả 8 job của PR #2, gồm `vm` chạy trọn sao lưu, khôi phục, đăng nhập lại; ba lượt xanh của `test:scratch` đo 31m50s - 48m21s (`README.md`). **Pha 1 ĐẠT:** PR #2 gộp vào `p61-dong-goi` (`a1850d5`), lượt `pull_request` của PR #1 (`39581069691`) xanh cả 8 job, gồm phép thử NetworkPolicy trên kind và k3s (Plan #65). Pha 2 đóng ở mục **Đã đo** trên đây (02–03/12/2026).
- **Tiền đề:** quyền push lên `23521549-lang/udp`; secret của project Supabase CI đã nạp (đã có — job `test` của lượt
  đầu tạo và xoá được database scratch). Không cần tài khoản nào khác.
- **Runbook:** hai pha, vì `workflow_dispatch` chỉ hiện khi tệp workflow nằm trên nhánh mặc định (`main` đang ở Plan
  #15).
  1. **Trên PR.** `git push origin p61-dong-goi`. Lượt `pull_request` của PR #1 chạy tám job: `check`, `python`,
     `test`, `i28`, `portal-demo`, `signing-e2e`, `kind`, `vm` (`build-smoke` bỏ qua PR, đúng thiết kế). Đọc bằng
     `gh run list --branch p61-dong-goi --limit 1` rồi `gh run view <id>`; job đỏ thì `gh run view <id> --job <job-id>
--log-failed`. Ghi thời lượng THẬT của bước `pnpm test:scratch` (dòng `##[group]Run pnpm test:scratch` tới dòng
     kết thúc của nó) vào `docs/measurements/README.md`, và hạ/nâng trần ở `ci.yml` nếu lệch quá ×1,4.
  2. **Sau merge** (khi pha 1 xanh): lượt `push` của `main` chạy thêm `build-smoke` (sáu app). Rồi chạy tay
     `toolchain.yml` và `publish-rehearsal.yml` (`gh workflow run <tệp>`), và xem `Deploy` có bỏ qua đúng khi thiếu
     secret của environment `vm` không.
     Lưu ý khi đọc kết quả `kind`/`vm`: kubelet chỉ tiêm biến service link của những Service nó đã thấy lúc khởi động
     container (chú thích trong `kubelet_pods.go`), nên một lượt xanh trên mã TRƯỚC Plan #63 không phải bằng chứng phủ
     định cho lỗi đó — bằng chứng là cổng `effectiveEnv` đỏ trên manifest cũ.
- **Đạt:** pha 1 — tám job của lượt PR kết thúc `success` (hoặc `skipped` đúng thiết kế), bước `test:scratch` dưới
  trần; pha 2 — sáu ô `build-smoke` xanh, hai lượt chạy tay xanh. **Không đạt:** job nào đỏ ⇒ đó là gốc lỗi kế tiếp:
  chẩn đoán từ log (job `kind`, `vm` tự in trạng thái cụm khi đỏ), sửa, thêm cổng cùng loại như Plan #63, rồi chạy
  lại — không chạy lại cùng một commit cho tới khi xanh. **Kết quả:** pha 1 ĐẠT 21/10/2026 (xem **Tiến độ**); pha 2
  ĐẠT 03/12/2026 (xem **Đã đo**).
- **Tài nguyên:** runner GitHub miễn phí (repo public); một lượt đầy đủ ~1,5 giờ (`test` là đường dài nhất).
- **Ảnh hưởng tới kết luận:** §13.5 nói "toàn bộ bộ test chạy mỗi push và mỗi PR", "build image, `kind` và E2E rút
  gọn đã dựng" và §16 nói "dựng cụm, E2E rút gọn và E9 chỉ chạy được ở CI". Cả ba nay đúng cả về **kết quả** trên
  runner: lượt `push` của `main` và các lượt PR xanh toàn bộ gồm `build-smoke`, `kind`, `vm` và `test:scratch` dưới
  trần, hai lượt chạy tay `toolchain.yml` và `publish-rehearsal.yml` xanh (run ở mục **Đã đo**). Mục
  `sdk-publish-real` từng phụ thuộc nó đã đóng riêng bằng lượt phát hành thật ngày 02/12/2026.
