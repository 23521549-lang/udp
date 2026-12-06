# E6 — Đăng ký giả thuyết trước (pre-registration)

**Trạng thái:** đóng băng từ commit đầu tiên chứa file này. Harness
`pnpm --filter @udp/experiments e6` TỪ CHỐI chạy nếu file chưa từng được commit
hoặc có sửa đổi chưa commit, và ghi hash commit của file vào mỗi kết quả. Sửa đổi
sau đó chỉ qua mục **Sửa đổi (amendment)** ở cuối — mỗi sửa đổi một commit riêng,
có ngày và lý do, KHÔNG đổi tham số hay luật verdict của những lần đã chạy.

Thiết kế: `docs/UDP_design.md` §14 E6 (gai lỗi thoáng qua 20 lần với
`maxConsecutiveBreaches` = 1 và = 2), §13.4 ("Spike thoáng qua 10 giây — KHÔNG
rollback"), §7.5 vấn đề 2 (chỉ rollback sau `maxConsecutiveBreaches` lần đo liên
tiếp trên các cửa sổ không chồng lấn). Phép đo này là đối chứng ÂM của đóng góp
**C1**: E5 chứng minh hệ thống biết rollback; E6 chứng minh nó biết KHÔNG rollback
trước một gai lỗi tự tắt sau 10 giây. File này riêng khỏi file đăng ký E5 (đã đóng
băng) — sổ nợ mục E6 cho phép file đăng ký riêng; tham số sao y bảng §2 của E5,
chỉ `maxConsecutiveBreaches` đổi theo tay đo.

## 1. Câu hỏi và giả thuyết

**Câu hỏi.** Một gai lỗi toàn phần (`p = 1`, chỉ nhánh `on`) kéo dài 10 giây rồi tự
tắt có làm auto-rollback mức FLAG rollback nhầm hay không, ở
`maxConsecutiveBreaches` = 2 — và tay đối chứng = 1 có rollback như kỳ vọng không?

**H1 (đối chứng).** Ở `maxConsecutiveBreaches` = 1, gai 10 giây gây rollback do
phân tích (quyết định ROLLBACK với `detail.code = BREACH`) ở ≥ 19/20 lần hợp lệ.
Đối chứng không đạt nghĩa là gai hoặc harness hỏng — phép đo không hợp lệ, không
kết luận gì về sản phẩm.

**H2 (câu hỏi chính).** Ở `maxConsecutiveBreaches` = 2, gai 10 giây KHÔNG gây
rollback do phân tích ở cả 20/20 lần hợp lệ.

**Mô hình đuôi cửa sổ (giả thuyết phụ, đăng ký để kiểm chứng bằng pha).** Cửa sổ
metric là `rate(...[60s])` trượt nhìn lùi. Ngưỡng tương đối (z-test,
`zCritical = 1,645`) không có sàn `minErrors`, nên chỉ 1–2 lỗi canary trong cửa sổ
đã là breach khi baseline sạch. Lần breach được đếm thứ hai cần một tick breach ở
≥ T_breach1 + 60 s mà cửa sổ của nó còn chứa lỗi của gai — tức T_breach1 rơi vào
lúc gai chưa tắt. Dự đoán của mô hình: các lần rollback ở tay = 2 (nếu có) đều có
pha T_breach1 − T0 nhỏ hơn độ dài gai; xác suất T_breach1 rơi trong gai ước
10–15% mỗi lần chạy theo nhịp đo 30 s và độ trễ scrape ≤ 15 s. Mô hình này KHÔNG
đổi luật verdict: nó chỉ được báo cáo kèm phân tích pha để kết luận không bị đọc
quá tay.

**Bác bỏ khi nào.**

- H2 bị bác bỏ khi có ≥ 1 lần rollback do phân tích ở tay = 2 trong 20 lần hợp lệ
  — verdict KHÔNG ĐẠT, báo tỉ lệ k/20 kèm khoảng tin cậy Wilson 95% và phân tích
  pha từng lần. Không đổi ngưỡng, không chạy thêm để làm loãng tỉ lệ.
- H1 không đạt ⇒ toàn bộ phép đo không hợp lệ: chẩn đoán gai/harness, sửa qua
  amendment rồi đo lại; không trình bày như kết quả về sản phẩm.

## 2. Tham số cố định (mọi lần chạy, cả hai tay)

Bảng này là nguồn máy đọc được: test của harness đối chiếu từng giá trị với hằng
số trong mã — đổi một bên mà không đổi bên kia là đỏ.

| Tham số                         | Giá trị |
| ------------------------------- | ------- |
| `scrape_interval_seconds`       | 15      |
| `metric_window_seconds`         | 60      |
| `analysis_interval_seconds`     | 30      |
| `error_rate`                    | 0,05    |
| `relative_error_rate`           | 1,5     |
| `latency_p99_ms`                | 500     |
| `min_errors`                    | 5       |
| `warm_up_requests`              | 100     |
| `step_percent`                  | 20      |
| `step_interval_seconds`         | 3600    |
| `spike_seconds`                 | 10      |
| `spike_tolerance_seconds`       | 2       |
| `observe_seconds`               | 300     |
| `breach_observe_window_seconds` | 180     |
| `max_clock_drift_ms`            | 250     |
| `valid_runs_per_arm`            | 20      |
| `max_attempts_per_arm`          | 30      |
| `control_min_rollbacks`         | 19      |
| `load_rps`                      | 50      |

Tham số rollout còn lại sao y E5 §2: rule được ramp là `SEED_IDS.ruleCheckoutV2`
(baseline on 0% / off 100%), bậc đầu 20%, tải 50 rps vòng mở chia đều hai
instance 3010/3011, tỉ trọng checkout 70% (mẫu canary/cửa sổ ≈ 420 request >
`warm_up_requests`). `maxConsecutiveBreaches` là tham số của TAY ĐO: tay 1 đặt 1,
tay 2 đặt 2 — mọi thứ khác giống hệt nhau.

Dựng rollout: `pnpm --filter @udp/experiments e6-setup --arm <1|2>` — tạo session
qua API thật của Service 1 với đúng các tham số trên.

## 3. Kịch bản gai và vòng đời một lần chạy

1. Tạo session mới bằng `e6-setup` cho tay đang đo.
2. Chờ session `IN_PROGRESS` qua settle gate (`lastStepAt + metricWindowSeconds +
scrapeLag + 30 s`), rồi xác nhận một tick nền không breach với
   `metricSnapshot.canary.requestCount` ≥ `warm_up_requests`.
3. Bơm gai: cả hai instance nhận `POST /chaos/error-rate?p=1&scope=flag-on` (sau
   `POST /chaos/session` để mở phiên đo của sample-app). T0 là `fault-on` sớm nhất
   trong hai timeline.
4. Tắt gai ở T0 + `spike_seconds` bằng `POST /chaos/reset` ở cả hai instance;
   `fault-off` của từng instance phải nằm trong `spike_seconds ±
spike_tolerance_seconds`.
5. Poll session mỗi 1 s trong `observe_seconds` kể từ T0 (hoặc tới rollback do
   phân tích), ghi mọi tick quyết định phân biệt theo `at`.
6. Dọn dẹp sau cửa sổ quan sát: nếu session còn sống, gửi intent ROLLBACK thủ công
   qua API (`POST /rollouts/:id/actions`) — intent này ghi `fail_reason = MANUAL`,
   phân biệt được với rollback do phân tích; xác nhận session đã đóng và trọng số
   rule về baseline trước lần chạy sau.

## 4. Lần chạy hợp lệ và luật verdict

Một lần chạy HỢP LỆ khi đồng thời:

- session `IN_PROGRESS` và qua settle gate trước gai, tick nền không breach với
  request canary trong cửa sổ ≥ `warm_up_requests` lúc bơm;
- có ≥ 1 tick `breach = true` trong [T0, T0 + `breach_observe_window_seconds`] —
  gai thật sự chạm ngưỡng; thiếu thì lần chạy rỗng, không tính;
- `fault-off` của cả hai instance nằm trong `spike_seconds ±
spike_tolerance_seconds`;
- độ lệch đồng hồ Prometheus trôi ≤ `max_clock_drift_ms` giữa đầu và cuối lần chạy
  (đo như E5: median 5 lần hỏi `time()` ở đầu và cuối);
- tải sống suốt lần chạy;
- quan sát đủ `observe_seconds` sau gai, hoặc tới rollback do phân tích.

Lần không hợp lệ giữ nguyên trong raw kèm lý do và được thay thế; trần
`max_attempts_per_arm` lần thử mỗi tay — vượt trần thì dừng, verdict BLOCKED kèm
chẩn đoán.

**Rollback do phân tích** là tick có `decision = ROLLBACK` và
`detail.code = BREACH` với `at` trong [T0, T0 + `observe_seconds`]. Intent dọn dẹp
thủ công không bao giờ tính là rollback do phân tích.

**Verdict:**

- Tay 1 (đối chứng): ĐẠT khi rollback do phân tích ở ≥ `control_min_rollbacks` /
  `valid_runs_per_arm` lần hợp lệ. Không đạt ⇒ phép đo không hợp lệ.
- Tay 2: ĐẠT khi 0 lần rollback do phân tích trong `valid_runs_per_arm` lần hợp lệ
  (đúng tiêu chí sổ nợ E6). ≥ 1 lần ⇒ KHÔNG ĐẠT; báo cáo kèm tỉ lệ k/20, khoảng
  tin cậy Wilson 95% và pha T_breach1 − T0 từng lần.
- Chưa đủ `valid_runs_per_arm` lần hợp lệ khi chạm trần thử ⇒ BLOCKED.

Luật verdict đóng băng theo file này: không nới ngưỡng vì bất kỳ kết cục nào,
không chạy thêm lần để đổi tỉ lệ. Verdict KHÔNG ĐẠT mở một đề xuất sửa riêng,
ngoài phạm vi phép đo này.

## 5. Hình học và hồ sơ

Hình học verdict: runner CI `ubuntu-24.04`, database scratch `udp-ci` cùng vùng
(us-east-1), Prometheus bằng compose của repo, Service 1/2/3 và hai sample-app
chạy tiến trình trên runner, tải 50 rps trên runner. Raw ghi: round-trip database
đo thật, commit, hash commit của file đăng ký này, và cho từng lần thử — T0,
`fault-off` từng instance, toàn bộ tick quyết định, pha, kết luận hợp lệ/không
hợp lệ kèm lý do. Raw ghi từng lần thử (tệp `complete: false` cho tới lần ghi
cuối) để timeout giữa tay không mất dữ liệu đã chạy. Lượt smoke một lần chạy
(`--smoke`) không tính vào verdict và ghi rõ `smoke: true` trong raw.

## Sửa đổi (amendment)

Khuôn cho mỗi sửa đổi (một commit riêng, thêm vào cuối, không sửa mục cũ):

> **A<n> — <ngày>.** Lý do: … · Thay đổi: … · Commit: … · Những lần chạy bị ảnh hưởng:
> (các file `raw/E6-*.json` đã chạy trước sửa đổi giữ nguyên, báo cáo tách riêng).

_(chưa có)_
