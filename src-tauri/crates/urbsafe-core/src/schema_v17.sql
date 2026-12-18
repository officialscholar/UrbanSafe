-- v17：签字位「调用电子签名 / 用输入文字」的显式开关
--
-- 存法：逗号分隔的字段 key（不贴签名的那几栏）。空串 = 全都贴签名（沿用旧数据的行为），
-- 新单据由界面默认把所有签字位都写进来，也就是默认不贴、要贴得点一下 ✍。
-- 放在三张单据表上，而不是另建一张开关表：导出时单据本身就带着状态，不用再去 JOIN。
ALTER TABLE safety_log ADD COLUMN sig_off TEXT NOT NULL DEFAULT '';
ALTER TABLE inspection ADD COLUMN sig_off TEXT NOT NULL DEFAULT '';
ALTER TABLE penalty ADD COLUMN sig_off TEXT NOT NULL DEFAULT '';