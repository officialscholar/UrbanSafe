//! 检查记录三份文书（Word）：拿原件当模板，只回填占位符
//!
//! 三份模板在 `assets/inspect/{record,notice,reply}`，由
//! `scripts/templates/build_inspect_templates.py` 从原件改出来：
//! 版式（页面、表格网格、行高、字体字号）全是原件原样，改的只是原先空白待填的位置。
//!
//! * 记录表：`⟦TYPES⟧ ⟦ORG⟧ ⟦PROJECT⟧ ⟦CONTENTS⟧ ⟦DATE⟧ ⟦PERSONS⟧` 是文字，
//!   `⟦PHOTOS⟧ ⟦RECORD⟧ ⟦OPINION⟧ ⟦RECTIFY⟧` 在单元格层级，会被展开成若干段；
//! * 通知书：固定 8 条隐患行，超出的截断（空位留白）；
//! * 回复单：`⟦ITEM_BEGIN⟧ … ⟦ITEM_END⟧` 之间是一个条目块，按隐患条数克隆。

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use crate::inspect;
use crate::models::{Inspection, Signature};
use crate::penaltydoc::{esc, fit, image_size, sniff_ext, zip};

/* ============================ 模板 ============================ */

const RECORD_DOC: &str = include_str!("../assets/inspect/record/word/document.xml");
const RECORD_CT: &str = include_str!("../assets/inspect/record/[Content_Types].xml");
const RECORD_ROOT_RELS: &str = include_str!("../assets/inspect/record/_rels/.rels");
const RECORD_RELS: &str = include_str!("../assets/inspect/record/word/_rels/document.xml.rels");
const RECORD_STYLES: &str = include_str!("../assets/inspect/record/word/styles.xml");
const RECORD_SETTINGS: &str = include_str!("../assets/inspect/record/word/settings.xml");
const RECORD_WEB_SETTINGS: &str = include_str!("../assets/inspect/record/word/webSettings.xml");
const RECORD_FONT_TABLE: &str = include_str!("../assets/inspect/record/word/fontTable.xml");
const RECORD_THEME: &str = include_str!("../assets/inspect/record/word/theme/theme1.xml");
const RECORD_FOOTNOTES: &str = include_str!("../assets/inspect/record/word/footnotes.xml");
const RECORD_ENDNOTES: &str = include_str!("../assets/inspect/record/word/endnotes.xml");
const RECORD_FOOTER: &str = include_str!("../assets/inspect/record/word/footer1.xml");
const RECORD_APP: &str = include_str!("../assets/inspect/record/docProps/app.xml");
const RECORD_CORE: &str = include_str!("../assets/inspect/record/docProps/core.xml");
const RECORD_CUSTOM: &str = include_str!("../assets/inspect/record/docProps/custom.xml");

const NOTICE_DOC: &str = include_str!("../assets/inspect/notice/word/document.xml");
const REPLY_DOC: &str = include_str!("../assets/inspect/reply/word/document.xml");

/* ============================ 版式碎片 ============================ */

/// 记录表单元格里的正文段：仿宋、无显式字号（走 styles 默认）
const REC_PPR: &str = r#"<w:pPr><w:autoSpaceDE w:val="0"/><w:autoSpaceDN w:val="0"/><w:adjustRightInd w:val="0"/><w:rPr><w:rFonts w:ascii="仿宋" w:eastAsia="仿宋" w:hAnsi="仿宋" w:cs="仿宋" w:hint="eastAsia"/><w:szCs w:val="21"/></w:rPr></w:pPr>"#;
const REC_RPR: &str = r#"<w:rPr><w:rFonts w:ascii="仿宋" w:eastAsia="仿宋" w:hAnsi="仿宋" w:cs="仿宋" w:hint="eastAsia"/><w:szCs w:val="21"/></w:rPr>"#;
/// 记录表图片段：居中、行距压成正好一张图的高度（1,600,000 EMU ≈ 2560 twips），
/// 否则 Word 会在图下面多留一行行距，把表撑高挤到第二页
const REC_PHOTO_PPR: &str = r#"<w:pPr><w:autoSpaceDE w:val="0"/><w:autoSpaceDN w:val="0"/><w:adjustRightInd w:val="0"/><w:spacing w:line="2560" w:lineRule="exact"/><w:jc w:val="center"/><w:rPr><w:rFonts w:ascii="仿宋" w:eastAsia="仿宋" w:hAnsi="仿宋" w:cs="仿宋" w:hint="eastAsia"/><w:szCs w:val="21"/></w:rPr></w:pPr>"#;
/// 三张以上排两行时用的紧凑图段：行高 1300 twips（≈23mm），两行才塞得进 48mm 的照片区
const REC_PHOTO_PPR_SLIM: &str = r#"<w:pPr><w:autoSpaceDE w:val="0"/><w:autoSpaceDN w:val="0"/><w:adjustRightInd w:val="0"/><w:spacing w:line="1300" w:lineRule="exact"/><w:jc w:val="center"/><w:rPr><w:rFonts w:ascii="仿宋" w:eastAsia="仿宋" w:hAnsi="仿宋" w:cs="仿宋" w:hint="eastAsia"/><w:szCs w:val="21"/></w:rPr></w:pPr>"#;

/// 记录表照片框：一张放得大些，两张并排各占一半。
/// 高度留 3mm 余量（45mm < 行高 48.4mm），否则图片连同段落下沉会把文末空段挤到第二页
const REC_PHOTO_SINGLE: (u64, u64) = (4_000_000, 1_600_000);
const REC_PHOTO_PAIR: (u64, u64) = (2_520_000, 1_600_000);
/// 三张以上要排成两行，单张高度压到一半，正好塞进纸面留的 48mm
const REC_PHOTO_PAIR_SLIM: (u64, u64) = (2_520_000, 780_000);

/// 回复单照片框：原模板 48.1 × 36.1 mm
const REPLY_PHOTO_BOX: (u64, u64) = (1_733_333, 1_300_000);

/* ============================ 小工具 ============================ */

fn para(ppr: &str, rpr: &str, text: &str) -> String {
    format!(
        r#"<w:p>{ppr}<w:r>{rpr}<w:t xml:space="preserve">{}</w:t></w:r></w:p>"#,
        esc(text)
    )
}

/// 记录表的普通段
fn rec_para(text: &str) -> String {
    para(REC_PPR, REC_RPR, text)
}

/// 检查记录 / 处理意见 / 隐患整改情况：用户怎么写就怎么出，不自动加序号
fn rec_paras(text: &str) -> String {
    let mut out = String::new();
    for line in text.lines() {
        let line = line.trim_end();
        if line.trim().is_empty() {
            continue;
        }
        out.push_str(&rec_para(line));
    }
    out
}

/// 逐字替换（`⟦K⟧` 是 ASCII 包裹，替换后再统一转义不安全，所以先转义再替换）
fn put(xml: &str, key: &str, value: &str) -> String {
    xml.replace(&format!("⟦{key}⟧"), &esc(value))
}

/// 把占位符整段换成若干段（占位符位于单元格层级时用）
fn put_paras(xml: &str, key: &str, paras: &str) -> String {
    xml.replace(&format!("⟦{key}⟧"), paras)
}

/// 把「含占位符的那个 run」换成图片 run（占位符在 w:t 里时用）
fn put_run(xml: &str, key: &str, run: &str) -> String {
    let marker = format!("⟦{key}⟧");
    let mut out = xml.to_string();
    while let Some(i) = out.find(&marker) {
        let start = out[..i].rfind("<w:r>").or_else(|| out[..i].rfind("<w:r "));
        let Some(start) = start else { break };
        let Some(close) = out[i..].find("</w:r>") else { break };
        let end = i + close + "</w:r>".len();
        out.replace_range(start..end, run);
    }
    out
}

/// 记录表那个窄格专用：2026.12.04（这一格只有 26.6mm 宽，写「2026年12月4日」会折行）
fn dotted_date(date: &str) -> String {
    if crate::repo::looks_like_date(date) {
        date.replace('-', ".")
    } else {
        cn_date(date)
    }
}

/// 记录表右上的「检查时间」格只有 26.6mm 宽，日期和时间断开成两行才不折在年月日中间
fn put_date_cell(xml: &str, key: &str, date: &str, time: &str) -> String {
    let marker = format!("⟦{key}⟧");
    let mut out = xml.to_string();
    while let Some(i) = out.find(&marker) {
        let start = out[..i].rfind("<w:r>").or_else(|| out[..i].rfind("<w:r "));
        let Some(start) = start else { break };
        let Some(close) = out[i..].find("</w:r>") else { break };
        let end = i + close + "</w:r>".len();
        let run = out[start..end].to_string();
        let rpr = run
            .find("<w:rPr>")
            .and_then(|a| run[a..].find("</w:rPr>").map(|b| &run[a..a + b + 8]))
            .unwrap_or("")
            .to_string();
        let body = if time.trim().is_empty() {
            format!(r#"<w:t xml:space="preserve">{}</w:t>"#, esc(date))
        } else {
            format!(
                r#"<w:t xml:space="preserve">{}</w:t><w:br/><w:t xml:space="preserve">{}</w:t>"#,
                esc(date),
                esc(time)
            )
        };
        out.replace_range(start..end, &format!("<w:r>{rpr}{body}</w:r>"));
    }
    out
}

/// 签字位：模板里「签发人：⟦ISSUER⟧」后面是一条带下划线的空白 run，
/// 名字要落在这条下划线上，而不是挤在冒号前面
fn put_on_blank(xml: &str, key: &str, value: &str) -> String {
    let marker = format!("⟦{key}⟧");
    let mut out = xml.to_string();
    let Some(i) = out.find(&marker) else {
        return out;
    };
    // 先往下找那条空白 run 写下名字（保留它的下划线）；中间的空 run 跳过
    let empty = value.trim().is_empty();
    let mut cursor = i + marker.len();
    for _ in 0..4 {
        let Some(close) = out[cursor..].find("</w:r>") else {
            break;
        };
        let next = cursor + close + 6;
        let Some(rs) = out[next..].find("<w:r>").map(|p| next + p) else {
            break;
        };
        let Some(re) = out[rs..].find("</w:r>").map(|p| rs + p) else {
            break;
        };
        let run = out[rs..re].to_string();
        let text: String = run
            .find(r#"<w:t xml:space="preserve">"#)
            .and_then(|a| {
                let b = a + "<w:t xml:space=\"preserve\">".len();
                run[b..].find("</w:t>").map(|c| run[b..b + c].to_string())
            })
            .unwrap_or_default();
        if !text.is_empty() && text.chars().all(|c| c == '\u{3000}' || c == ' ' || c == '_') {
            // 没人签字就保留模板那条空白下划线（末尾补零宽空格，否则行尾空格不画线）
            let body = if empty {
                format!("{text}{ZWSP}")
            } else {
                esc(&value)
            };
            let filled = run.replace(
                &format!(r#"<w:t xml:space="preserve">{text}</w:t>"#),
                &format!(r#"<w:t xml:space="preserve">{body}</w:t>"#),
            );
            out.replace_range(rs..re, &filled);
            return out.replace(&marker, "");
        }
        cursor = re;
    }
    // 没有空白下划线就直接写在冒号后面
    out.replace(&marker, &esc(value))
}

/// 零宽空格：Word 不会给「行尾空格」画下划线，补一个宽度为 0 的字符，
/// 空白 run 就不再算行尾，签字线才画得出来。复制出来也看不见。
const ZWSP: char = '\u{200b}';

/// 签字位空着时给一段带下划线的全角空格，纸面上仍留一条可手签的线
fn sign_or_blank(v: &str) -> String {
    if v.trim().is_empty() {
        format!("　　　　{ZWSP}")
    } else {
        v.trim().to_string()
    }
}

/// 名字划一条下划线（回复单签字段没有现成的空白下划线）。
/// 只给名字划，前面的「督办人（签字）：」保持原样，所以要把这条 run 破成两段。
fn put_underlined(xml: &str, key: &str, value: &str) -> String {
    let marker = format!("⟦{key}⟧");
    let mut out = xml.to_string();
    let Some(i) = out.find(&marker) else {
        return out;
    };
    // 空签也不用塌掉：留一段带下划线的全角空格，纸面上仍是一条签字线
    let value = if value.trim().is_empty() {
        "　　　　\u{200b}".to_string()
    } else {
        value.trim().to_string()
    };
    let run_start = out[..i].rfind("<w:r>").unwrap_or(0);
    let Some(run_end) = out[i..].find("</w:r>").map(|p| i + p + "</w:r>".len()) else {
        return out.replace(&marker, &esc(&value));
    };
    let run = out[run_start..run_end].to_string();
    let rpr = match (run.find("<w:rPr>"), run.find("</w:rPr>")) {
        (Some(a), Some(b)) => run[a..b + "</w:rPr>".len()].to_string(),
        _ => String::new(),
    };
    let rpr_u = if rpr.is_empty() {
        r#"<w:rPr><w:u w:val="single"/></w:rPr>"#.to_string()
    } else {
        rpr.replace("</w:rPr>", r#"<w:u w:val="single"/></w:rPr>"#)
    };
    // marker 前面那段文字（例如「督办人（签字）：」）留在不带下划线的 run 里
    let label = out[run_start..i]
        .rfind("<w:t")
        .and_then(|t| out[run_start + t..i].find('>').map(|g| run_start + t + g + 1))
        .map(|s| out[s..i].to_string())
        .unwrap_or_default();
    let mut replaced = String::new();
    if !label.is_empty() {
        replaced.push_str(&format!(
            r#"<w:r>{rpr}<w:t xml:space="preserve">{}</w:t></w:r>"#,
            esc(&label)
        ));
    }
    replaced.push_str(&format!(
        r#"<w:r>{rpr_u}<w:t xml:space="preserve">{}</w:t></w:r>"#,
        esc(&value)
    ));
    out.replace_range(run_start..run_end, &replaced);
    out.replace(&marker, "")
}

/* ============================ 图片 ============================ */

#[derive(Default)]
struct Media {
    /// media/imageN.ext → 字节
    files: Vec<(String, Vec<u8>)>,
    /// rid → (target, ext)
    rels: Vec<(String, String, String)>,
}

impl Media {
    /// 收一张 data URL，返回 (rid, 文件名里的序号)；空图返回 None
    fn add(&mut self, data_url: &str) -> Result<Option<String>, String> {
        let url = data_url.trim();
        if url.is_empty() {
            return Ok(None);
        }
        let bytes = crate::media::load_bytes(url)?;
        let ext = sniff_ext(&bytes);
        let n = self.files.len() + 1;
        let target = format!("media/image{n}.{ext}");
        let rid = format!("rIdIMG{n}");
        self.files.push((format!("word/{target}"), bytes));
        self.rels.push((rid.clone(), target, ext.to_string()));
        Ok(Some(rid))
    }

    fn parts(&self) -> Vec<(String, Vec<u8>)> {
        self.files.clone()
    }

    fn rels_xml(&self) -> String {
        let mut out = String::from(
            r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">"#,
        );
        for (rid, target, _) in &self.rels {
            out.push_str(&format!(
                r#"<Relationship Id="{rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="{target}"/>"#
            ));
        }
        out.push_str("</Relationships>");
        out
    }
}

/// 图片 run：`n` 只用于给图起个名字
fn photo_run(rid: &str, id: i32, cx: u64, cy: u64, name: &str) -> String {
    format!(
        r#"<w:r><w:rPr><w:noProof/></w:rPr><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" distT="0" distB="0" distL="0" distR="0"><wp:extent cx="{cx}" cy="{cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:docPr id="{id}" name="{name}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="{id}" name="{name}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="{rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>"#
    )
}

/// 字节 → 等比缩进框尺寸
fn boxed(bytes: &[u8], bx: (u64, u64)) -> (u64, u64) {
    match image_size(bytes) {
        Some((w, h)) => fit(w, h, bx.0, bx.1),
        None => bx,
    }
}

/// [Content_Types].xml 补上图片默认类型；回复单模板里那 6 条失效的 jpg override 一并清掉
fn content_types(has_png: bool, has_jpg: bool, base: &str) -> String {
    let mut out = base.to_string();
    // 去掉指向不存在部件的图片 override
    while let Some(i) = out.find(r#"<Override PartName="/word/media/"#) {
        let Some(len) = out[i..].find("/>") else { break };
        out.replace_range(i..i + len + 2, "");
    }
    let mut add = String::new();
    if has_jpg {
        add.push_str(r#"<Default Extension="jpg" ContentType="image/jpeg"/>"#);
        add.push_str(r#"<Default Extension="jpeg" ContentType="image/jpeg"/>"#);
    }
    if has_png {
        add.push_str(r#"<Default Extension="png" ContentType="image/png"/>"#);
    }
    if add.is_empty() {
        return out;
    }
    let anchor = r#"<Default Extension="xml" ContentType="application/xml"/>"#;
    out.replace(anchor, &format!("{anchor}{add}"))
}

fn exts(media: &Media) -> (bool, bool) {
    let set: BTreeSet<&str> = media.rels.iter().map(|r| r.2.as_str()).collect();
    (set.contains("png"), set.contains("jpg"))
}

/// 单部件文档（通知书、回复单）的固定包结构
const SIMPLE_CT: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>"#;
const SIMPLE_ROOT_RELS: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>"#;

/* ============================ 电子签名 ============================ */

/// 签字位贴图的框：28 × 12 mm，签名图按比例缩进去
const SIG_BOX: (u64, u64) = (936_000, 360_000);

/// 按姓名找已存的签名图；没存就返回 None，导出仍走原来的手写下划线
fn sig_of<'a>(sigs: &'a [Signature], name: &str) -> Option<&'a str> {
    let n = name.trim();
    if n.is_empty() {
        return None;
    }
    sigs.iter()
        .find(|s| s.name.trim() == n && !s.image.trim().is_empty())
        .map(|s| s.image.as_str())
}

impl Media {
    /// 直接塞一段图片字节（签名图已经按姓名取出来了），返回 rid
    fn add_raw(&mut self, bytes: Vec<u8>) -> String {
        let ext = sniff_ext(&bytes);
        let n = self.files.len() + 1;
        let target = format!("media/image{n}.{ext}");
        let rid = format!("rIdIMG{n}");
        self.files.push((format!("word/{target}"), bytes));
        self.rels.push((rid.clone(), target, ext.to_string()));
        rid
    }
}

/// 通知书里的签字位：有签名图就把那条空白下划线换成图片，否则照旧写名字
fn put_sig_on_blank(
    xml: &str,
    key: &str,
    name: &str,
    sigs: &[Signature],
    media: &mut Media,
    id: i32,
) -> String {
    let Some(url) = sig_of(sigs, name) else {
        return put_on_blank(xml, key, name);
    };
    let Ok(bytes) = crate::media::load_bytes(url) else {
        return put_on_blank(xml, key, name);
    };
    let (cx, cy) = boxed(&bytes, SIG_BOX);
    let rid = media.add_raw(bytes);
    let marker = format!("⟦{key}⟧");
    let mut out = xml.to_string();
    let Some(i) = out.find(&marker) else {
        return out;
    };
    let mut cursor = i + marker.len();
    for _ in 0..4 {
        let Some(close) = out[cursor..].find("</w:r>") else {
            break;
        };
        let next = cursor + close + 6;
        let Some(rs) = out[next..].find("<w:r>").map(|p| next + p) else {
            break;
        };
        let Some(re) = out[rs..].find("</w:r>").map(|p| rs + p) else {
            break;
        };
        let run = out[rs..re].to_string();
        let text: String = run
            .find(r#"<w:t xml:space="preserve">"#)
            .and_then(|a| {
                let b = a + "<w:t xml:space=\"preserve\">".len();
                run[b..].find("</w:t>").map(|c| run[b..b + c].to_string())
            })
            .unwrap_or_default();
        if !text.is_empty() && text.chars().all(|c| c == '\u{3000}' || c == ' ' || c == '_') {
            /* 范围要连 `</w:r>` 一起吃掉（+6）：photo_run 自带闭合标签，
               少吞一个就变成 `</w:r></w:r>`，Word 报「文件已损坏」。 */
            out.replace_range(rs..re + "</w:r>".len(), &photo_run(&rid, id, cx, cy, "签名"));
            return out.replace(&marker, "");
        }
        cursor = re;
    }
    put_on_blank(&out, key, name)
}

/// 回复单里的签字位（名字本来靠下划线划出来）：有签名图就整段换成图片
fn put_sig_underlined(
    xml: &str,
    key: &str,
    name: &str,
    sigs: &[Signature],
    media: &mut Media,
    id: i32,
) -> String {
    let Some(url) = sig_of(sigs, name) else {
        return put_underlined(xml, key, name);
    };
    let Ok(bytes) = crate::media::load_bytes(url) else {
        return put_underlined(xml, key, name);
    };
    let (cx, cy) = boxed(&bytes, SIG_BOX);
    let rid = media.add_raw(bytes);
    let marker = format!("⟦{key}⟧");
    let mut out = xml.to_string();
    let Some(i) = out.find(&marker) else {
        return out;
    };
    let run_start = out[..i].rfind("<w:r>").unwrap_or(0);
    let Some(run_end) = out[i..].find("</w:r>").map(|p| i + p + "</w:r>".len()) else {
        return put_underlined(&out, key, name);
    };
    out.replace_range(run_start..run_end, &photo_run(&rid, id, cx, cy, "签名"));
    out.replace(&marker, "")
}

/* ============================ 记录表 ============================ */

/// 记录表「检查内容」那一格：13 项按固定顺序全列，勾上的用 ☑，其余保留 □；
/// 「其他」勾了才把手写内容接在冒号后面。Word 与 PDF 共用这一份，别各写一套。
pub(crate) fn check_contents_text(ins: &Inspection) -> String {
    let other = ins.content_other.trim();
    inspect::CHECK_CONTENTS
        .iter()
        .map(|c| {
            let on = ins.contents.iter().any(|x| x == c);
            if *c == "其他" {
                if on && !other.is_empty() {
                    format!("☑其他：{other}")
                } else if on {
                    "☑其他".to_string()
                } else {
                    "□其他".to_string()
                }
            } else if on {
                format!("☑{c}")
            } else {
                format!("□{c}")
            }
        })
        .collect::<Vec<_>>()
        .join("\u{3000}")
}

/// 记录表末尾那个空段：照片多的时候版面正好填满，它会把整页再挤出一张白纸，压到 1pt、行高 1pt
fn shrink_tail_para(xml: &str) -> String {
    let Some(tbl_end) = xml.rfind("</w:tbl>") else {
        return xml.to_string();
    };
    let tail = &xml[tbl_end..];
    let (Some(p_start), Some(p_end)) = (tail.find("<w:p "), tail.find("</w:p>")) else {
        return xml.to_string();
    };
    if p_start > p_end {
        return xml.to_string();
    }
    let mut out = String::with_capacity(xml.len());
    out.push_str(&xml[..tbl_end]);
    out.push_str(&tail[..p_start]);
    out.push_str(
        r#"<w:p><w:pPr><w:autoSpaceDE w:val="0"/><w:autoSpaceDN w:val="0"/><w:spacing w:line="20" w:lineRule="exact"/><w:rPr><w:sz w:val="2"/><w:szCs w:val="2"/></w:rPr></w:pPr></w:p>"#,
    );
    out.push_str(&tail[p_end + "</w:p>".len()..]);
    out
}

pub fn build_record(ins: &Inspection) -> Result<Vec<u8>, String> {
    let mut media = Media::default();
    let mut xml = RECORD_DOC.to_string();

    // 检查类型：勾上的用 ☑，其余保留 □
    let types = inspect::CHECK_TYPES
        .iter()
        .map(|t| {
            if ins.check_types.iter().any(|x| x == t) {
                format!("☑{t}")
            } else {
                format!("□{t}")
            }
        })
        .collect::<Vec<_>>()
        .join("");
    xml = put(&xml, "TYPES", &types);

    // 检查内容：13 项全列，勾上的用 ☑，其余保留 □；「其他」后面带手写内容
    xml = put(&xml, "CONTENTS", &check_contents_text(ins));

    xml = put(&xml, "ORG", ins.org_name.trim());
    xml = put(&xml, "PROJECT", ins.project_name.trim());
    xml = put_date_cell(&xml, "DATE", &dotted_date(&ins.check_date), ins.check_time.trim());
    let persons = ins
        .persons
        .iter()
        .map(|p| p.trim())
        .filter(|p| !p.is_empty())
        .collect::<Vec<_>>()
        .join("、");
    xml = put(&xml, "PERSONS", &persons);

    // 照片：两列多行，张数不限（单独一张时占满一行，末尾落单的也居中放半行）
    let mut shots: Vec<String> = Vec::new();
    for url in &ins.photos {
        if let Some(rid) = media.add(url)? {
            shots.push(rid);
        }
    }
    let mut photo_paras = String::new();
    if shots.is_empty() {
        photo_paras = format!("<w:p>{REC_PHOTO_PPR}</w:p>");
    } else {
        let ppr = if shots.len() <= 2 {
            REC_PHOTO_PPR
        } else {
            REC_PHOTO_PPR_SLIM
        };
        for (row, chunk) in shots.chunks(2).enumerate() {
            // 两行以内（≤4 张）压在纸面留出的 48mm 里；再多就让单元格往下长
            let bx = match (chunk.len(), shots.len()) {
                (1, 1) => REC_PHOTO_SINGLE,
                (_, 2) => REC_PHOTO_PAIR,
                _ => REC_PHOTO_PAIR_SLIM,
            };
            let mut photo_runs = String::new();
            for (k, rid) in chunk.iter().enumerate() {
                let idx = row * 2 + k;
                let bytes = &media.files[idx].1;
                let (cx, cy) = boxed(bytes, bx);
                if k > 0 {
                    photo_runs.push_str(r#"<w:r><w:t xml:space="preserve">　</w:t></w:r>"#);
                }
                photo_runs.push_str(&photo_run(rid, 700 + idx as i32, cx, cy, "检查照片"));
            }
            photo_paras.push_str(&format!("<w:p>{ppr}{photo_runs}</w:p>"));
        }
    }
    xml = put_paras(&xml, "PHOTOS", &photo_paras);

    xml = put_paras(&xml, "RECORD", &rec_paras(&ins.record_text));
    xml = put_paras(&xml, "OPINION", &rec_paras(&ins.opinion));
    xml = put_paras(&xml, "RECTIFY", &rec_paras(&ins.rectify));
    xml = shrink_tail_para(&xml);

    // 记录表本来就是完整包：图片关系追加到原有 rels 里，别覆盖掉 styles/theme
    let mut rels = RECORD_RELS.to_string();
    let extra = media.rels.iter().map(|(rid, target, _)| {
        format!(
            r#"<Relationship Id="{rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="{target}"/>"#
        )
    }).collect::<String>();
    rels = rels.replace("</Relationships>", &format!("{extra}</Relationships>"));

    let (has_png, has_jpg) = exts(&media);
    let mut files: Vec<(String, Vec<u8>)> = vec![
        ("[Content_Types].xml".into(), content_types(has_png, has_jpg, RECORD_CT).into_bytes()),
        ("_rels/.rels".into(), RECORD_ROOT_RELS.as_bytes().to_vec()),
        ("word/document.xml".into(), xml.into_bytes()),
        ("word/_rels/document.xml.rels".into(), rels.into_bytes()),
        ("word/styles.xml".into(), RECORD_STYLES.as_bytes().to_vec()),
        ("word/settings.xml".into(), RECORD_SETTINGS.as_bytes().to_vec()),
        ("word/webSettings.xml".into(), RECORD_WEB_SETTINGS.as_bytes().to_vec()),
        ("word/fontTable.xml".into(), RECORD_FONT_TABLE.as_bytes().to_vec()),
        ("word/theme/theme1.xml".into(), RECORD_THEME.as_bytes().to_vec()),
        ("word/footnotes.xml".into(), RECORD_FOOTNOTES.as_bytes().to_vec()),
        ("word/endnotes.xml".into(), RECORD_ENDNOTES.as_bytes().to_vec()),
        ("word/footer1.xml".into(), RECORD_FOOTER.as_bytes().to_vec()),
        ("docProps/app.xml".into(), RECORD_APP.as_bytes().to_vec()),
        ("docProps/core.xml".into(), RECORD_CORE.as_bytes().to_vec()),
        ("docProps/custom.xml".into(), RECORD_CUSTOM.as_bytes().to_vec()),
    ];
    files.extend(media.parts());
    Ok(zip(&files))
}

/* ============================ 通知书 ============================ */

/// 通知书隐患表：模板只有 8 行，超过 8 条时克隆第 8 行往后接，序号一并改掉
fn expand_notice_rows(xml: &str, rows: usize) -> String {
    if rows <= 8 {
        return xml.to_string();
    }
    let anchor = "⟦H8_LOC⟧";
    let Some(pos) = xml.find(anchor) else {
        return xml.to_string();
    };
    let start = xml[..pos].rfind("<w:tr").unwrap_or(0);
    let Some(close) = xml[pos..].find("</w:tr>") else {
        return xml.to_string();
    };
    let end = pos + close + "</w:tr>".len();
    let row = &xml[start..end];
    let mut extra = String::new();
    for i in 9..=rows {
        let mut one = row
            .replace("⟦H8_LOC⟧", &format!("⟦H{i}_LOC⟧"))
            .replace("⟦H8_DESC⟧", &format!("⟦H{i}_DESC⟧"));
        // 这一行里只有一个纯数字 8，就是序号单元格
        one = one.replace(">8</w:t>", &format!(">{i}</w:t>"));
        extra.push_str(&one);
    }
    let mut out = xml.to_string();
    out.insert_str(end, &extra);
    out
}

pub fn build_notice(ins: &Inspection) -> Result<Vec<u8>, String> {
    build_notice_with(ins, &[])
}

/// 带电子签名的通知书：签字人存了签名图就贴图，没存就保持原来的手写下划线
pub fn build_notice_with(ins: &Inspection, sigs: &[Signature]) -> Result<Vec<u8>, String> {
    let mut media = Media::default();
    let mut xml = NOTICE_DOC.to_string();
    xml = put(&xml, "RESP_UNIT", ins.resp_unit.trim());
    xml = put(&xml, "PROJECT", ins.project_name.trim());
    xml = put(&xml, "DATE", &crate::penaltydoc::cn_datetime(&ins.check_date, ""));
    // 模板写死 8 行；隐患超过 8 条时按最后一行克隆补足（序号随行递增）
    let rows = ins.hazards.len().max(8);
    xml = expand_notice_rows(&xml, rows);
    for i in 1..=rows {
        let h = ins.hazards.get(i - 1);
        xml = put(&xml, &format!("H{i}_LOC"), h.map(|h| h.location.as_str()).unwrap_or(""));
        xml = put(&xml, &format!("H{i}_DESC"), h.map(|h| h.detail.as_str()).unwrap_or(""));
    }
    xml = put(&xml, "DAYS", &ins.rectify_days.to_string());
    xml = put(&xml, "FINE", &ins.fine_per_item.to_string());
    xml = put(&xml, "VERIFIER", &sign_or_blank(ins.verifier.trim()));
    xml = put(&xml, "ISSUE_DEPT", ins.issue_dept.trim());
    // 签发人、整改责任人要写在原件的下划线空位上；单据上关掉了签名就照写姓名
    if crate::models::sig_on(&ins.sig_off, "issuer") {
        xml = put_sig_on_blank(&xml, "ISSUER", ins.issuer.trim(), sigs, &mut media, 900);
    } else {
        xml = put_on_blank(&xml, "ISSUER", ins.issuer.trim());
    }
    if crate::models::sig_on(&ins.sig_off, "rectifier") {
        xml = put_sig_on_blank(&xml, "RECTIFIER", ins.rectifier.trim(), sigs, &mut media, 901);
    } else {
        xml = put_on_blank(&xml, "RECTIFIER", ins.rectifier.trim());
    }

    let (has_png, has_jpg) = exts(&media);
    let files: Vec<(String, Vec<u8>)> = vec![
        (
            "[Content_Types].xml".into(),
            content_types(has_png, has_jpg, SIMPLE_CT).into_bytes(),
        ),
        ("_rels/.rels".into(), SIMPLE_ROOT_RELS.as_bytes().to_vec()),
        ("word/document.xml".into(), xml.into_bytes()),
        (
            "word/_rels/document.xml.rels".into(),
            media.rels_xml().into_bytes(),
        ),
    ];
    let mut files = files;
    files.extend(media.parts());
    Ok(zip(&files))
}

/* ============================ 回复单 ============================ */

pub fn build_reply(ins: &Inspection) -> Result<Vec<u8>, String> {
    build_reply_with(ins, &[])
}

/// 带电子签名的整改回复单：督办人 / 项目经理有签名图就贴图
pub fn build_reply_with(ins: &Inspection, sigs: &[Signature]) -> Result<Vec<u8>, String> {
    let mut media = Media::default();
    let mut xml = REPLY_DOC.to_string();

    xml = put(&xml, "PROJECT", ins.project_name.trim());
    xml = put(&xml, "DATE", &crate::penaltydoc::cn_datetime(&ins.check_date, ""));
    if crate::models::sig_on(&ins.sig_off, "supervisor") {
        xml = put_sig_underlined(&xml, "SUPERVISOR", ins.supervisor.trim(), sigs, &mut media, 910);
    } else {
        xml = put_underlined(&xml, "SUPERVISOR", ins.supervisor.trim());
    }
    if crate::models::sig_on(&ins.sig_off, "manager") {
        xml = put_sig_underlined(&xml, "MANAGER", ins.manager.trim(), sigs, &mut media, 911);
    } else {
        xml = put_underlined(&xml, "MANAGER", ins.manager.trim());
    }
    // 落款日期：整改完成那天（检查日 + 整改天数），算不出来就用检查日
    xml = xml.replace(
        "＿＿＿＿年＿＿月＿＿日",
        &cn_date(&add_days(&ins.check_date, ins.rectify_days)),
    );

    // 条目块：没有隐患就整块拿掉
    let begin = "⟦ITEM_BEGIN⟧";
    let end = "⟦ITEM_END⟧";
    let (bs, es) = match (xml.find(begin), xml.find(end)) {
        (Some(b), Some(e)) if e > b => (b, e),
        _ => return Err("回复单模板的条目块标记不见了".into()),
    };
    let block = xml[bs + begin.len()..es].to_string();
    let mut items = String::new();
    for (i, h) in ins.hazards.iter().enumerate() {
        let mut one = block.clone();
        one = one.replace("⟦NO⟧", &esc(&(i + 1).to_string()));
        let desc = if h.detail.trim().is_empty() {
            h.location.trim().to_string()
        } else {
            h.detail.trim().to_string()
        };
        one = one.replace("⟦DESC⟧", &esc(&desc));
        for (key, url, name) in [
            ("PHOTO_BEFORE", &h.before_photo, "整改前"),
            ("PHOTO_AFTER", &h.after_photo, "整改后"),
        ] {
            let run = match media.add(url)? {
                Some(rid) => {
                    let bytes = media.files.last().map(|f| f.1.clone()).unwrap_or_default();
                    let (cx, cy) = boxed(&bytes, REPLY_PHOTO_BOX);
                    photo_run(&rid, 800 + media.files.len() as i32, cx, cy, name)
                }
                // 还没拍照就留白，别在纸面上印「（整改前照片）」
                None => r#"<w:r><w:rPr><w:noProof/></w:rPr></w:r>"#.to_string(),
            };
            one = put_run(&one, key, &run);
        }
        // 照片行按模板 48.1mm 的高度留够，没图也不塌
        one = one.replacen("<w:tr>", r#"<w:tr><w:trPr><w:trHeight w:val="2046"/></w:trPr>"#, 1);
        items.push_str(&one);
    }
    // 标记位置在上面已经找过（找不到会提前返回），这里直接复用，不再 find + unwrap
    xml.replace_range(bs..es + end.len(), &items);

    let (has_png, has_jpg) = exts(&media);
    let mut files: Vec<(String, Vec<u8>)> = vec![
        ("[Content_Types].xml".into(), content_types(has_png, has_jpg, SIMPLE_CT).into_bytes()),
        ("_rels/.rels".into(), SIMPLE_ROOT_RELS.as_bytes().to_vec()),
        ("word/document.xml".into(), xml.into_bytes()),
        ("word/_rels/document.xml.rels".into(), media.rels_xml().into_bytes()),
    ];
    files.extend(media.parts());
    Ok(zip(&files))
}

/* ============================ 日期 ============================ */

fn cn_date(date: &str) -> String {
    crate::penaltydoc::cn_datetime(date, "")
}

/// 2026-12-04 + 2 → 2026-12-06（只处理 yyyy-mm-dd）
pub fn add_days(date: &str, days: i64) -> String {
    let mut it = date.split('-');
    let (Some(y), Some(m), Some(d)) = (it.next(), it.next(), it.next()) else {
        return date.to_string();
    };
    let (Ok(y), Ok(m), Ok(d)) = (
        y.trim().parse::<i32>(),
        m.trim().parse::<u32>(),
        d.trim().parse::<u32>(),
    ) else {
        return date.to_string();
    };
    // 逐月推，够用（跨年也对）
    let mut y = y;
    let mut m = m;
    let mut d = d as i64 + days.max(0);
    loop {
        let len = days_in_month(y, m) as i64;
        if d <= len {
            break;
        }
        d -= len;
        m += 1;
        if m > 12 {
            m = 1;
            y += 1;
        }
    }
    format!("{y}-{m:02}-{d:02}")
}

fn days_in_month(y: i32, m: u32) -> u32 {
    match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        _ => {
            if (y % 4 == 0 && y % 100 != 0) || y % 400 == 0 {
                29
            } else {
                28
            }
        }
    }
}

/* ============================ 落盘 ============================ */

pub const KINDS: [&str; 3] = ["record", "notice", "reply"];

pub fn kind_label(kind: &str) -> &'static str {
    match kind {
        "notice" => "隐患整改通知书",
        "reply" => "整改回复单",
        _ => "安全检查记录表",
    }
}

pub fn file_name(ins: &Inspection, kind: &str, ext: &str) -> String {
    let serial = if ins.serial.trim().is_empty() {
        ins.check_date.replace('-', "")
    } else {
        ins.serial.replace(['/', '\\', ':', '*', '?', '"', '<', '>', '|'], "_")
    };
    format!("{}_{serial}.{ext}", kind_label(kind))
}

pub fn build(ins: &Inspection, kind: &str) -> Result<Vec<u8>, String> {
    build_with(ins, kind, &[])
}

/// `sigs`：本次要贴的电子签名（姓名 → 图片），空表就等于过去的行为
pub fn build_with(ins: &Inspection, kind: &str, sigs: &[Signature]) -> Result<Vec<u8>, String> {
    match kind {
        "notice" => build_notice_with(ins, sigs),
        "reply" => build_reply_with(ins, sigs),
        "record" => build_record(ins),
        other => Err(format!("不认识的文书类型：{other}")),
    }
}

/// 导出 Word，返回生成的 .docx 路径
pub fn export(
    ins: &Inspection,
    kind: &str,
    out_dir: &Path,
    sigs: &[Signature],
) -> Result<PathBuf, String> {
    let bytes = build_with(ins, kind, sigs)?;
    std::fs::create_dir_all(out_dir).map_err(|e| format!("建导出目录失败：{e}"))?;
    let out = out_dir.join(file_name(ins, kind, "docx"));
    std::fs::write(&out, bytes).map_err(|e| format!("写 Word 失败：{e}"))?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::InspectionHazard;

    /// 签名 / 照片那段 run 必须能原样塞进 document.xml：
    /// ① 自己带 `<w:r>` 开闭标签各一个（外层再包一层就会 `</w:r></w:r>`，Word 报「文件已损坏」）；
    /// ② `wp:` 前缀在元素上内联声明（根节点只声明了 w 和 r）。
    #[test]
    fn photo_run_is_pasteable_into_document_xml() {
        let s = photo_run("rIdIMG1", 900, 679245, 360000, "签名");
        assert_eq!(s.matches("<w:r>").count(), 1, "开标签只能一个");
        assert_eq!(s.matches("</w:r>").count(), 1, "闭合标签只能一个");
        assert_eq!(s.matches("<wp:inline").count(), 1);
        assert_eq!(s.matches("</wp:inline>").count(), 1);
        assert!(s.contains("xmlns:wp="), "wp 前缀必须内联声明");
        assert!(s.contains("xmlns:a="), "a 前缀必须内联声明");
        assert!(s.contains("xmlns:pic="), "pic 前缀必须内联声明");
        assert!(s.ends_with("</w:r>"), "必须以一个 run 闭合结尾");
    }

    fn sample() -> Inspection {
        Inspection {
            id: "ins1".into(),
            project_id: "p1".into(),
            serial: "JC-AQ-20261204-01".into(),
            check_date: "2026-12-04".into(),
            check_time: "09:30".into(),
            check_types: vec!["日常".into(), "专项".into()],
            contents: vec!["安全管理".into(), "高处作业".into()],
            content_other: "临时用电".into(),
            org_name: "中国五冶集团有限公司".into(),
            project_name: "示例工程项目".into(),
            persons: vec!["王建国".into(), "李伟".into()],
            record_text: "外架立杆缺失\n2、电缆沟缺少防护".into(),
            opinion: "限期整改".into(),
            rectify: "已整改完成".into(),
            photos: vec![],
            resp_unit: "四川竖珩建中建筑工程有限公司".into(),
            issue_dept: "安全监督管理部".into(),
            issuer: "王建国".into(),
            rectify_days: 2,
            fine_per_item: 500,
            verifier: "王建国".into(),
            rectifier: "张三".into(),
            supervisor: "王建国".into(),
            manager: "李伟".into(),
            hazards: (1..=3)
                .map(|i| InspectionHazard {
                    id: format!("h{i}"),
                    inspection_id: "ins1".into(),
                    sort: i,
                    location: format!("部位{i}"),
                    detail: format!("隐患情况{i}"),
                    before_photo: String::new(),
                    after_photo: String::new(),
                })
                .collect(),
            sig_off: String::new(),
        }
    }

    #[test]
    fn record_fills_every_placeholder() {
        let bytes = build_record(&sample()).unwrap();
        assert!(bytes.starts_with(b"PK"));
        // 模板里不该留下任何 ⟦ ⟧
        let xml = String::from_utf8_lossy(&bytes).to_string();
        assert!(!xml.contains("⟦TYPES⟧"));
    }

    #[test]
    fn record_contents_lists_all_with_ticks() {
        let t = check_contents_text(&sample());
        // 勾上的打 ☑，没勾的仍然列出来打 □
        assert!(t.contains("☑安全管理"));
        assert!(t.contains("☑高处作业"));
        assert!(t.contains("□脚手架"));
        assert!(t.contains("□地下暗挖"));
        // 「其他」没勾，手写的临时用电不该出现
        assert!(t.contains("□其他"));
        assert!(!t.contains("临时用电"));

        let mut ins = sample();
        ins.contents.push("其他".into());
        let t = check_contents_text(&ins);
        assert!(t.contains("☑其他：临时用电"));
    }

    #[test]
    fn record_keeps_lines_as_written() {
        let out = rec_paras("1、外架立杆缺失\n2、电缆沟缺少防护\n\n第三行");
        // 用户写的「1、」「2、」原样保留，没写的也不补
        assert!(out.contains("1、外架立杆缺失"));
        assert!(out.contains("2、电缆沟缺少防护"));
        assert!(out.contains("第三行"));
        assert!(!out.contains("3、第三行"));
    }

    #[test]
    fn notice_keeps_rows_blank_beyond_hazards() {
        let mut ins = sample();
        ins.hazards.truncate(2);
        let xml = String::from_utf8_lossy(&build_notice(&ins).unwrap()).to_string();
        assert!(!xml.contains("⟦H3_LOC⟧"));
    }

    #[test]
    fn notice_extends_rows_beyond_eight() {
        let mut ins = sample();
        ins.hazards = (1..=11)
            .map(|i| InspectionHazard {
                id: format!("h{i}"),
                inspection_id: "ins1".into(),
                sort: i,
                location: format!("{i}#楼"),
                detail: format!("隐患情况{i}"),
                before_photo: String::new(),
                after_photo: String::new(),
            })
            .collect();
        let xml = String::from_utf8_lossy(&build_notice(&ins).unwrap()).to_string();
        // 超过 8 条要克隆行：占位符和序号都得补齐
        assert!(!xml.contains("⟦H9_LOC⟧"));
        assert!(!xml.contains("⟦H11_DESC⟧"));
        assert!(xml.contains("隐患情况11"));
        assert!(xml.contains(">10</w:t>") && xml.contains(">11</w:t>"));
    }

    #[test]
    fn reply_clones_item_block() {
        let mut ins = sample();
        ins.hazards.truncate(2);
        let xml = String::from_utf8_lossy(&build_reply(&ins).unwrap()).to_string();
        assert!(!xml.contains("⟦ITEM_BEGIN⟧"));
        assert!(xml.contains("1、隐患情况1"));
        assert!(xml.contains("2、隐患情况2"));
    }

    #[test]
    fn reply_signs_on_underscore() {
        let ins = sample();
        let xml = String::from_utf8_lossy(&build_reply(&ins).unwrap()).to_string();
        // 标题文字不该带下划线，名字那段才带
        assert!(xml.contains("督办人（签字）："));
        let idx = xml.find("督办人（签字）：").unwrap();
        let tail = &xml[idx..];
        let u_at = tail.find("<w:u w:val=\"single\"/></w:rPr>").unwrap();
        let name_at = tail.find(&ins.supervisor).unwrap();
        assert!(u_at < name_at, "下划线要落在名字那段 run 上");
    }

    #[test]
    fn signs_keep_underline_when_empty() {
        let mut ins = sample();
        ins.issuer.clear();
        ins.verifier.clear();
        ins.supervisor.clear();
        ins.manager.clear();
        ins.rectifier.clear();

        // 通知书：签发人空着，模板那条下划线空白 run 要留着
        let xml = String::from_utf8_lossy(&build_notice(&ins).unwrap()).to_string();
        assert!(!xml.contains("⟦ISSUER⟧"));
        let idx = xml.find("签发人：").unwrap();
        assert!(
            xml[idx..].contains("　　　　　"),
            "签发人空着也要留一条下划线"
        );
        assert!(!xml.contains("⟦VERIFIER⟧"), "验证人占位符要被替换掉");

        // 回复单：两个签字位都空着，也要各留一段带下划线的空白
        let xml = String::from_utf8_lossy(&build_reply(&ins).unwrap()).to_string();
        assert!(!xml.contains("⟦SUPERVISOR⟧"));
        assert!(!xml.contains("⟦MANAGER⟧"));
        assert!(xml.matches("　　　　\u{200b}</w:t></w:r>").count() >= 2);
    }

    #[test]
    fn reply_signs_left_and_right() {
        let xml = String::from_utf8_lossy(&build_reply(&sample()).unwrap()).to_string();
        // 督办人在左、项目经理靠右制表位，而不是整段右对齐
        assert!(xml.contains(r#"<w:tab w:val="right" w:pos="8732"/>"#));
        let sup = xml.find("督办人（签字）：").unwrap();
        let mgr = xml.find("项目经理（签字）：").unwrap();
        assert!(sup < mgr);
        assert!(xml[sup..mgr].contains("<w:tab/>"), "两人签字之间要有制表符");
    }

    #[test]
    fn adds_days_across_month() {
        assert_eq!(add_days("2026-12-30", 2), "2027-01-01");
        assert_eq!(add_days("2026-02-27", 2), "2026-03-01");
        assert_eq!(add_days("", 2), "");
    }

    /// 人工比对版式用：导出三份样张到 %TEMP%\inspect_dump\
    /// `pwsh -NoProfile -File scripts/rust.ps1 "test -p urbsafe-core --lib inspectdoc -- --ignored"`
    #[test]
    #[ignore]
    fn dump_sample_docs() {
        let dir = std::env::temp_dir().join("inspect_dump");
        std::fs::create_dir_all(&dir).unwrap();
        let logo = include_bytes!("../assets/penalty/word/media/image1.png");
        let url = crate::penaltydoc::png_data_url(logo);
        let mut ins = sample();
        for kind in KINDS {
            let path = dir.join(file_name(&ins, kind, "docx"));
            std::fs::write(&path, build(&ins, kind).unwrap()).unwrap();
            println!("{}", path.display());
        }
        // 带图的版本：记录表两张并排、回复单每格一张
        ins.photos = vec![url.clone(), url.clone()];
        for h in &mut ins.hazards {
            h.before_photo = url.clone();
            h.after_photo = url.clone();
        }
        for kind in KINDS {
            let path = dir.join(format!("带图_{}", file_name(&ins, kind, "docx")));
            std::fs::write(&path, build(&ins, kind).unwrap()).unwrap();
            println!("{}", path.display());
        }
    }
}