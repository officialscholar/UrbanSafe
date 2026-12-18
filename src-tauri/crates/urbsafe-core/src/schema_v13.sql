-- UrbanSafe schema v13
-- 隐患闭环台账：隐患明细自己带整改状态，不再只能从「有没有整改后照片」反推。
--   status      '' 视同「未整改」；已整改 / 已复核 由台账页点出来
--   review_date 复核日期（YYYY-MM-DD），空表示还没复核
--   review_note 复核说明（"现场复查通过" 之类）
-- 状态挂在 inspection_hazard 行上，是因为检查记录与台账看的是同一条隐患，
-- 两边分表存会出现两份对不上的状态。为此 save_inspection 改成按 id 原地更新
-- （不再整表删了重建），行的 id 跨保存保持不变，状态才不会被冲掉。

ALTER TABLE inspection_hazard ADD COLUMN status TEXT NOT NULL DEFAULT '';
ALTER TABLE inspection_hazard ADD COLUMN review_date TEXT NOT NULL DEFAULT '';
ALTER TABLE inspection_hazard ADD COLUMN review_note TEXT NOT NULL DEFAULT '';