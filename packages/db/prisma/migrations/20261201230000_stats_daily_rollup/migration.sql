-- Bảng gộp theo ngày UTC cho câu đọc stale của Cleanup Center
-- (sổ nợ stale-perf, leo thang phương án C — xem
-- docs/ban-giao/de-xuat-stale-daily-rollup-2026-12-01.md).
--
-- Index phủ 5 cột của migration 20261201193000 bị BỎ: đo CI 01/12/2026 cho
-- thấy nó làm `/flags/stale` chậm hơn (p95 513,8 ms không index ở vòng đi-về
-- 13,9 ms; 659,4 ms có index ở vòng đi-về 2,6 ms) vì planner chọn
-- index-only scan một luồng thay vì quét song song — đúng cảnh báo đã ghi
-- tại `staleAggregatesOf` trước khi index được thêm.

-- DropIndex
DROP INDEX "flag_evaluation_stats_flag_id_environment_id_variant_key_bu_idx";

-- CreateTable
CREATE TABLE "flag_evaluation_stats_daily" (
    "id" UUID NOT NULL,
    "flag_id" UUID NOT NULL,
    "environment_id" UUID NOT NULL,
    "variant_key" VARCHAR(100) NOT NULL,
    "eval_count" BIGINT NOT NULL DEFAULT 0,
    "bucket_day" TIMESTAMPTZ(3) NOT NULL,
    "last_bucket_hour" TIMESTAMPTZ(3),

    CONSTRAINT "flag_evaluation_stats_daily_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "flag_evaluation_stats_daily_flag_id_environment_id_variant__idx" ON "flag_evaluation_stats_daily"("flag_id", "environment_id", "variant_key", "bucket_day", "eval_count", "last_bucket_hour");

-- CreateIndex
CREATE UNIQUE INDEX "flag_evaluation_stats_daily_flag_id_environment_id_variant__key" ON "flag_evaluation_stats_daily"("flag_id", "environment_id", "variant_key", "bucket_day");

-- AddForeignKey
ALTER TABLE "flag_evaluation_stats_daily" ADD CONSTRAINT "flag_evaluation_stats_daily_flag_id_fkey" FOREIGN KEY ("flag_id") REFERENCES "feature_flags"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "flag_evaluation_stats_daily" ADD CONSTRAINT "flag_evaluation_stats_daily_environment_id_fkey" FOREIGN KEY ("environment_id") REFERENCES "environments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Quyền vai khớp bảng giờ (migration 20260908083000): S1 đọc để hiển thị,
-- S2 ghi telemetry và chạy job rollup retention.
GRANT SELECT ON flag_evaluation_stats_daily TO udp_s1;
GRANT SELECT, INSERT, UPDATE, DELETE ON flag_evaluation_stats_daily TO udp_s2;

-- Backfill từ bảng giờ: gộp mọi hàng giờ hiện có theo ngày UTC.
-- `last_bucket_hour` chỉ tính hàng đếm dương, khớp ngữ nghĩa
-- `max(bucket_hour)` trên các hàng `eval_count > 0` của câu đọc stale.
-- Hàng 00:00 UTC do job rollup retention gộp sẵn nằm trong tổng ngày của
-- nó như mọi hàng giờ khác, nên không có đếm đôi.
INSERT INTO flag_evaluation_stats_daily
            (id, flag_id, environment_id, variant_key, eval_count, bucket_day, last_bucket_hour)
SELECT gen_random_uuid(), flag_id, environment_id, variant_key,
       sum(eval_count)::bigint,
       date_trunc('day', bucket_hour, 'UTC'),
       max(bucket_hour) FILTER (WHERE eval_count > 0)
  FROM flag_evaluation_stats
 GROUP BY flag_id, environment_id, variant_key, date_trunc('day', bucket_hour, 'UTC');
