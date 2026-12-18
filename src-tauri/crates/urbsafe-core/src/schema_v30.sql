-- v30：清掉两处已废弃的旁路结构
--
-- `trash`（v28 回收站）和 `event_log`（v29 修改留痕）在试用后被判定「不是要的功能」，
-- 相关命令、界面、写入口全部移除。这两张表从来没参与业务读写与导出，
-- 直接删掉即可，不影响任何台账、文书和统计。

DROP TABLE IF EXISTS trash;
DROP TABLE IF EXISTS event_log;