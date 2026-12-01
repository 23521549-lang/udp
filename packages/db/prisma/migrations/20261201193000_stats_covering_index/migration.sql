-- Index phủ cho câu gộp Cleanup Center (staleAggregatesOf): năm cột câu đọc
-- cần nằm trọn trong index nên Postgres đi index-only scan. Đo CI 01/12/2026
-- (sổ nợ stale-perf): /flags/stale p95 513,8 ms ở 864 000 hàng khi chưa có.
-- CreateIndex
CREATE INDEX "flag_evaluation_stats_flag_id_environment_id_variant_key_bu_idx" ON "flag_evaluation_stats"("flag_id", "environment_id", "variant_key", "bucket_hour", "eval_count");
