-- UrbanSafe schema v14
-- 参建单位补两类：供应（材料/构配件/设备供应）与维保（起重设备、脚手架、消防设施维保），
-- 这两类在现场准入审查里同样要留痕，所以不再硬塞进「租赁」。
-- business_scope：这个单位在这个项目上具体干什么，如「商品混凝土、砂浆供应」，
-- 类型只能说明身份，业务范围才能说清界面。

ALTER TABLE org ADD COLUMN business_scope TEXT NOT NULL DEFAULT '';