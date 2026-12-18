//! 安全违约处罚单 · Word(.docx) 导出
//!
//! 做法：把公司标准表原件拆成模板部件（`assets/penalty/`），
//! 文档正文只把「该变的地方」换成占位符，导出时按数据回填：
//!
//!   * 版式（列宽、行高、合并、边框、字体字号、编号列表）全部沿用原件，一个字都不重画；
//!   * 企业 Logo 直接替换 `word/media/image1.png`，图片框等比缩放；
//!   * 现场照片按 JPEG 写进 `word/media/image2/3.jpg`，两张并排、单张居中；
//!   * docx 就是一个 zip，这里用「不压缩」的方式自己写，不引入新依赖。
//!
//! 所以导出的 Word 与用户手上的那张表在版式上是同一张表。

use std::path::{Path, PathBuf};

use crate::models::{Penalty, Signature};
use crate::penalty::DEFAULT_LOGO;

/// 正文模板（占位符版，由标准表原件生成）
const DOC_XML: &str = include_str!("../assets/penalty/word/document.xml");
const CONTENT_TYPES: &str = include_str!("../assets/penalty/[Content_Types].xml");
const RELS: &str = include_str!("../assets/penalty/_rels/.rels");
const DOC_RELS: &str = include_str!("../assets/penalty/word/_rels/document.xml.rels");
const STYLES: &str = include_str!("../assets/penalty/word/styles.xml");
const NUMBERING: &str = include_str!("../assets/penalty/word/numbering.xml");
const SETTINGS: &str = include_str!("../assets/penalty/word/settings.xml");
const WEB_SETTINGS: &str = include_str!("../assets/penalty/word/webSettings.xml");
const FONT_TABLE: &str = include_str!("../assets/penalty/word/fontTable.xml");
const THEME: &str = include_str!("../assets/penalty/word/theme/theme1.xml");
const FOOTNOTES: &str = include_str!("../assets/penalty/word/footnotes.xml");
const ENDNOTES: &str = include_str!("../assets/penalty/word/endnotes.xml");
const APP_XML: &str = include_str!("../assets/penalty/docProps/app.xml");
const CORE_XML: &str = include_str!("../assets/penalty/docProps/core.xml");
const CUSTOM_ITEM: &str = include_str!("../assets/penalty/customXml/item1.xml");
const CUSTOM_PROPS: &str = include_str!("../assets/penalty/customXml/itemProps1.xml");
const CUSTOM_RELS: &str = include_str!("../assets/penalty/customXml/_rels/item1.xml.rels");

/// 事由段落的段落属性（编号 a8 + numId 4，与原件一致）
const REASON_PPR: &str = r#"<w:pPr><w:pStyle w:val="a8"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="4"/></w:numPr><w:ind w:firstLineChars="0"/><w:jc w:val="both"/><w:rPr><w:rFonts w:ascii="宋体" w:eastAsia="宋体" w:hAnsi="宋体" w:hint="eastAsia"/><w:szCs w:val="24"/></w:rPr></w:pPr>"#;
/// 照片段落居中
const PHOTO_PPR: &str = r#"<w:pPr><w:jc w:val="center"/><w:rPr><w:rFonts w:ascii="宋体" w:eastAsia="宋体" w:hAnsi="宋体" w:hint="eastAsia"/><w:szCs w:val="24"/></w:rPr></w:pPr>"#;
const RUN_RPR: &str = r#"<w:rPr><w:rFonts w:ascii="宋体" w:eastAsia="宋体" w:hAnsi="宋体" w:hint="eastAsia"/><w:szCs w:val="24"/></w:rPr>"#;

/// Logo 图片框上限（EMU，取自原件 686573×530257）
const LOGO_BOX: (u64, u64) = (686_573, 530_257);
/// 两张照片时每张的上限（EMU，取自原件）
const PHOTO_BOX: (u64, u64) = (2_448_000, 1_835_641);
/// 单张照片时可以铺得更大一些
const PHOTO_BOX_SINGLE: (u64, u64) = (3_660_000, 2_745_000);
/// 签字位的图框：20 × 8.3 mm，行高只有 10mm，再大就把表格撑开
const SIG_BOX: (u64, u64) = (720_000, 300_000);

/* ============================ 对外入口 ============================ */

/// 导出 Word，返回生成的 .docx 路径
pub fn export_word(
    penalty: &Penalty,
    header: &str,
    logo_data_url: &str,
    out_dir: &Path,
) -> Result<PathBuf, String> {
    export_word_with(penalty, header, logo_data_url, out_dir, &[])
}

/// 带电子签名的导出：项目经理 / 检查人员存了签名图就贴在单元格里
pub fn export_word_with(
    penalty: &Penalty,
    header: &str,
    logo_data_url: &str,
    out_dir: &Path,
    sigs: &[Signature],
) -> Result<PathBuf, String> {
    let logo = if logo_data_url.trim().is_empty() {
        DEFAULT_LOGO.to_vec()
    } else {
        // 自定义 Logo 可能存成 photos/ 相对路径（v12 起），也可能是老的 data URL
        crate::media::load_bytes(logo_data_url)?
    };

    let mut photos: Vec<Vec<u8>> = Vec::new();
    for url in penalty.photos.iter().take(4) {
        photos.push(crate::media::load_bytes(url)?);
    }

    let bytes = build_docx_with(penalty, header, &logo, &photos, sigs)?;

    std::fs::create_dir_all(out_dir).map_err(|e| format!("建导出目录失败：{e}"))?;
    let name = file_name(penalty);
    let out = out_dir.join(name);
    std::fs::write(&out, bytes).map_err(|e| format!("写 Word 失败：{e}"))?;
    Ok(out)
}

/// 文件名：安全违约处罚单_砌筑班组_20261210.docx
pub fn file_name(penalty: &Penalty) -> String {
    let day = penalty.occur_date.replace('-', "");
    let unit = penalty.unit.trim();
    let unit = if unit.is_empty() { "未填责任单位" } else { unit };
    let unit = unit.replace(['/', '\\', ':', '*', '?', '"', '<', '>', '|'], "_");
    format!("安全违约处罚单_{unit}_{day}.docx")
}

/// 生成 docx 字节（测试直接调它，不必落盘）
pub fn build_docx(
    penalty: &Penalty,
    header: &str,
    logo: &[u8],
    photos: &[Vec<u8>],
) -> Result<Vec<u8>, String> {
    build_docx_with(penalty, header, logo, photos, &[])
}

/// 生成 docx 字节（带电子签名版）：项目经理 / 检查人员有签名图就贴图，没存仍是文字
pub fn build_docx_with(
    penalty: &Penalty,
    header: &str,
    logo: &[u8],
    photos: &[Vec<u8>],
    sigs: &[Signature],
) -> Result<Vec<u8>, String> {
    let (logo_w, logo_h) = image_size(logo).unwrap_or((LOGO_BOX.0 as u32, LOGO_BOX.1 as u32));
    let (lcx, lcy) = fit(logo_w, logo_h, LOGO_BOX.0, LOGO_BOX.1);

    // 签名先占位成图片 run，再统一回填文字；没签名的那几个还是纯文字
    let mut sig_files: Vec<(String, String, Vec<u8>)> = Vec::new();
    let mut xml = DOC_XML.to_string();
    if crate::models::sig_on(&penalty.sig_off, "manager") {
        xml = put_sig(&xml, "MANAGER", &penalty.manager, sigs, 920, "项目经理签名", &mut sig_files);
    }
    if crate::models::sig_on(&penalty.sig_off, "inspector") {
        xml = put_sig(&xml, "INSPECTOR", &penalty.inspector, sigs, 921, "检查人员签名", &mut sig_files);
    }

    xml = fill_text(&xml, penalty, header);
    xml = xml.replace("⟦REASONS⟧", &reasons_xml(&penalty.reasons));
    xml = xml.replace("⟦PHOTOS⟧", &photos_xml(photos, &mut xml_photo_ids()));
    // Logo 的显示尺寸：两处（wp:extent 与 a:ext）一起改
    xml = xml.replace(
        r#"cx="686573" cy="530257""#,
        &format!(r#"cx="{lcx}" cy="{lcy}""#),
    );
    if xml.contains('⟦') {
        return Err(format!(
            "模板里还有没替换的占位符：{}",
            xml.split('⟦').nth(1).unwrap_or("?")
        ));
    }

    // 部件清单：图片按实际用到的写，没用到的照片不进包
    let mut files: Vec<(String, Vec<u8>)> = vec![
        ("[Content_Types].xml".into(), CONTENT_TYPES.as_bytes().to_vec()),
        ("_rels/.rels".into(), RELS.as_bytes().to_vec()),
        ("docProps/app.xml".into(), APP_XML.as_bytes().to_vec()),
        ("docProps/core.xml".into(), CORE_XML.as_bytes().to_vec()),
        ("customXml/item1.xml".into(), CUSTOM_ITEM.as_bytes().to_vec()),
        ("customXml/itemProps1.xml".into(), CUSTOM_PROPS.as_bytes().to_vec()),
        ("customXml/_rels/item1.xml.rels".into(), CUSTOM_RELS.as_bytes().to_vec()),
        ("word/_rels/document.xml.rels".into(), doc_rels(photos, &sig_files).into_bytes()),
        ("word/document.xml".into(), xml.into_bytes()),
        ("word/styles.xml".into(), STYLES.as_bytes().to_vec()),
        ("word/numbering.xml".into(), NUMBERING.as_bytes().to_vec()),
        ("word/settings.xml".into(), SETTINGS.as_bytes().to_vec()),
        ("word/webSettings.xml".into(), WEB_SETTINGS.as_bytes().to_vec()),
        ("word/fontTable.xml".into(), FONT_TABLE.as_bytes().to_vec()),
        ("word/theme/theme1.xml".into(), THEME.as_bytes().to_vec()),
        ("word/footnotes.xml".into(), FOOTNOTES.as_bytes().to_vec()),
        ("word/endnotes.xml".into(), ENDNOTES.as_bytes().to_vec()),
        ("word/media/image1.png".into(), logo_or_default(logo)),
    ];
    for (i, photo) in photos.iter().take(4).enumerate() {
        let ext = sniff_ext(photo);
        files.push((format!("word/media/image{}.{ext}", i + 2), photo.clone()));
    }
    for (_, target, bytes) in sig_files.iter() {
        files.push((format!("word/{target}"), bytes.clone()));
    }

    Ok(zip(&files))
}

/* ============================ 正文回填 ============================ */

fn fill_text(xml: &str, penalty: &Penalty, header: &str) -> String {
    let amount = format!("{} 元", penalty.amount);
    let time = cn_datetime(&penalty.occur_date, &penalty.occur_time);
    let pairs: [(&str, &str); 10] = [
        ("⟦HEADER⟧", header),
        ("⟦SERIAL⟧", &penalty.serial),
        ("⟦PROJECT⟧", &penalty.project_name),
        ("⟦UNIT⟧", &penalty.unit),
        ("⟦MANAGER⟧", &penalty.manager),
        ("⟦INSPECTOR⟧", &penalty.inspector),
        ("⟦AMOUNT⟧", &amount),
        ("⟦TIME⟧", &time),
        ("⟦ACC_NAME⟧", &penalty.account_name),
        ("⟦ACC_NO⟧", &penalty.account_no),
    ];
    let mut out = xml.to_string();
    for (k, v) in pairs {
        out = out.replace(k, &esc(v));
    }
    out.replace("⟦ACC_BANK⟧", &esc(&penalty.account_bank))
}

fn reasons_xml(reasons: &[String]) -> String {
    let mut out = String::new();
    for reason in reasons {
        out.push_str("<w:p>");
        out.push_str(REASON_PPR);
        out.push_str("<w:r>");
        out.push_str(RUN_RPR);
        out.push_str(&format!(
            r#"<w:t xml:space="preserve">{}</w:t>"#,
            esc(reason)
        ));
        out.push_str("</w:r></w:p>");
    }
    if out.is_empty() {
        out.push_str("<w:p>");
        out.push_str(REASON_PPR);
        out.push_str("</w:p>");
    }
    out
}

fn photos_xml(photos: &[Vec<u8>], ids: &mut Vec<i32>) -> String {
    if photos.is_empty() {
        return format!("<w:p>{PHOTO_PPR}</w:p>");
    }
    // 排版规则：1 张居中放大；2 张并排；3 张第一张居中、另两张换行并排；4 张两行两列
    let rows: Vec<&[Vec<u8>]> = match photos.len() {
        1 => vec![&photos[0..1]],
        2 => vec![&photos[0..2]],
        3 => vec![&photos[0..1], &photos[1..3]],
        _ => vec![&photos[0..2], &photos[2..4]],
    };

    let mut out = String::new();
    let mut n = 0usize; // 照片序号，跨行累计；关系 id 与图片名都按它算
    for row in rows {
        out.push_str("<w:p>");
        out.push_str(PHOTO_PPR);
        let single = row.len() == 1;
        let (max_w, max_h) = if single { PHOTO_BOX_SINGLE } else { PHOTO_BOX };
        for (k, photo) in row.iter().enumerate() {
            if k > 0 {
                // 同一行两张之间留一个空格，与原件一致
                out.push_str(r#"<w:r><w:t xml:space="preserve"> </w:t></w:r>"#);
            }
            let (w, h) = image_size(photo).unwrap_or((max_w as u32, max_h as u32));
            let (cx, cy) = fit(w, h, max_w, max_h);
            let id = ids.pop().unwrap_or(901 + n as i32);
            out.push_str(&photo_run(photo_rid(n), id, cx, cy, n + 1));
            n += 1;
        }
        out.push_str("</w:p>");
    }
    out
}

/// 照片用的关系 id：rId11 / rId12 被 fontTable、theme 占着，所以第 3、4 张跳到 rId13 / rId14
fn photo_rid(i: usize) -> &'static str {
    match i {
        0 => "rId9",
        1 => "rId10",
        2 => "rId13",
        _ => "rId14",
    }
}

/// 照片文件名：第 i 张 → media/image{i+2}（image1 是 Logo）
fn photo_media(i: usize) -> String {
    format!("media/image{}.jpg", i + 2)
}

/// docPr 的 id 必须唯一（原表用过 901/902），这里给四个备用号
fn xml_photo_ids() -> Vec<i32> {
    vec![904, 903, 902, 901]
}

fn photo_run(rid: &str, id: i32, cx: u64, cy: u64, n: usize) -> String {
    format!(
        r#"<w:r><w:rPr><w:noProof/></w:rPr>{}</w:r>"#,
        drawing(rid, id, cx, cy, &format!("处罚照片{n}"))
    )
}

/// 只有一个 <w:drawing>，好塞进模板里原有的那个 run
fn drawing(rid: &str, id: i32, cx: u64, cy: u64, name: &str) -> String {
    format!(
        r#"<w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" distT="0" distB="0" distL="0" distR="0"><wp:extent cx="{cx}" cy="{cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:docPr id="{id}" name="{name}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="{id}" name="{name}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="{rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>"#
    )
}

/// 在模板里把 `⟦KEY⟧` 这个文字占位换成本人的签名图；这个人没存签名就原样留着，后面回填姓名
fn put_sig(
    xml: &str,
    key: &str,
    name: &str,
    sigs: &[Signature],
    id: i32,
    label: &str,
    out: &mut Vec<(String, String, Vec<u8>)>,
) -> String {
    let n = name.trim();
    if n.is_empty() {
        return xml.to_string();
    }
    let Some(sig) = sigs
        .iter()
        .find(|s| s.name.trim() == n && !s.image.trim().is_empty())
    else {
        return xml.to_string();
    };
    let Ok(bytes) = crate::media::load_bytes(&sig.image) else {
        return xml.to_string();
    };
    let ext = sniff_ext(&bytes);
    let (iw, ih) = image_size(&bytes).unwrap_or((SIG_BOX.0 as u32, SIG_BOX.1 as u32));
    let (cx, cy) = fit(iw, ih, SIG_BOX.0, SIG_BOX.1);
    let seq = out.len();
    let rid = format!("rId{}", 20 + seq);
    let target = format!("media/image{}.{ext}", 10 + seq);
    let draw = drawing(&rid, id, cx, cy, label);
    out.push((rid, target, bytes));

    let marker = format!("<w:t>⟦{key}⟧</w:t>");
    if !xml.contains(&marker) {
        // 占位符可能带 xml:space，退一步只找文字本身
        return xml.replacen(&format!("⟦{key}⟧"), &draw, 1);
    }
    xml.replacen(&marker, &draw, 1)
}

/// 关系文件：照片几张就保留几条，没用到的不留悬空引用；签名图再往后追加
fn doc_rels(photos: &[Vec<u8>], sigs: &[(String, String, Vec<u8>)]) -> String {
    let mut out = DOC_RELS.to_string();
    for (i, photo) in photos.iter().take(4).enumerate() {
        let ext = sniff_ext(photo);
        if ext != "jpg" {
            out = out.replace(
                &format!("Target=\"{}\"", photo_media(i)),
                &format!("Target=\"media/image{}.{ext}\"", i + 2),
            );
        }
    }
    for i in photos.len()..4 {
        let rid = photo_rid(i);
        if let Some(start) = out.find(&format!("<Relationship Id=\"{rid}\"")) {
            if let Some(len) = out[start..].find("/>") {
                out.replace_range(start..start + len + 2, "");
            }
        }
    }
    if !sigs.is_empty() {
        let mut add = String::new();
        for (rid, target, _) in sigs {
            add.push_str(&format!(
                r#"<Relationship Id="{rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="{target}"/>"#
            ));
        }
        out = out.replace("</Relationships>", &format!("{add}</Relationships>"));
    }
    out
}

fn logo_or_default(logo: &[u8]) -> Vec<u8> {
    if logo.is_empty() {
        DEFAULT_LOGO.to_vec()
    } else {
        logo.to_vec()
    }
}

/* ============================ 小工具 ============================ */

/// 中文日期时间：2026年12月10日 16:51
pub fn cn_datetime(date: &str, time: &str) -> String {
    let mut it = date.split('-');
    let y = it.next().unwrap_or("").trim_start_matches('0');
    let m = it.next().unwrap_or("").trim_start_matches('0');
    let d = it.next().unwrap_or("").trim_start_matches('0');
    let base = if y.is_empty() {
        date.to_string()
    } else {
        format!("{y}年{m}月{d}日")
    };
    let t = time.trim();
    if t.is_empty() {
        base
    } else {
        format!("{base} {t}")
    }
}

pub(crate) fn esc(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// 等比缩放到框内（EMU）
pub(crate) fn fit(w: u32, h: u32, max_w: u64, max_h: u64) -> (u64, u64) {
    if w == 0 || h == 0 {
        return (max_w, max_h);
    }
    let (w, h) = (w as u64, h as u64);
    let sx = max_w as f64 / w as f64;
    let sy = max_h as f64 / h as f64;
    let s = sx.min(sy);
    (((w as f64 * s).round()) as u64, ((h as f64 * s).round()) as u64)
}

/// 认图片格式与尺寸（只用得上 PNG / JPEG）
pub fn image_size(data: &[u8]) -> Option<(u32, u32)> {
    if data.len() > 24 && data.starts_with(&[0x89, b'P', b'N', b'G']) {
        let w = u32::from_be_bytes([data[16], data[17], data[18], data[19]]);
        let h = u32::from_be_bytes([data[20], data[21], data[22], data[23]]);
        return Some((w, h));
    }
    if data.starts_with(&[0xFF, 0xD8]) {
        let mut i = 2;
        while i + 9 < data.len() {
            if data[i] != 0xFF {
                i += 1;
                continue;
            }
            let marker = data[i + 1];
            let len = u16::from_be_bytes([data[i + 2], data[i + 3]]) as usize;
            // SOF0..SOF3 / SOF5..SOF7 / SOF9..SOF11 —— 都带尺寸
            if matches!(marker, 0xC0..=0xC3 | 0xC5..=0xC7 | 0xC9..=0xCB) {
                let h = u16::from_be_bytes([data[i + 5], data[i + 6]]) as u32;
                let w = u16::from_be_bytes([data[i + 7], data[i + 8]]) as u32;
                return Some((w, h));
            }
            i += 2 + len;
        }
    }
    None
}

pub(crate) fn sniff_ext(data: &[u8]) -> &'static str {
    if data.starts_with(&[0x89, b'P', b'N', b'G']) {
        "png"
    } else {
        "jpg"
    }
}

/// data:image/png;base64,.... → 字节
pub fn decode_data_url(url: &str) -> Result<Vec<u8>, String> {
    let idx = url
        .find(";base64,")
        .ok_or_else(|| "图片不是 base64 data URL".to_string())?;
    if !url[..idx].starts_with("data:image/") {
        return Err("图片类型不对，只支持 PNG / JPG".into());
    }
    base64_decode(&url[idx + 8..])
}

/// 字节 → PNG 的 data URL（内置 Logo 给界面预览用）
pub fn png_data_url(data: &[u8]) -> String {
    format!("data:image/png;base64,{}", base64_encode(data))
}

pub fn base64_encode(data: &[u8]) -> String {
    const T: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
        let n = ((b[0] as u32) << 16) | ((b[1] as u32) << 8) | b[2] as u32;
        out.push(T[(n >> 18) as usize & 63] as char);
        out.push(T[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 {
            T[(n >> 6) as usize & 63] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            T[n as usize & 63] as char
        } else {
            '='
        });
    }
    out
}

fn base64_decode(s: &str) -> Result<Vec<u8>, String> {
    fn val(c: u8) -> Option<u8> {
        match c {
            b'A'..=b'Z' => Some(c - b'A'),
            b'a'..=b'z' => Some(c - b'a' + 26),
            b'0'..=b'9' => Some(c - b'0' + 52),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    }
    let mut out = Vec::with_capacity(s.len() / 4 * 3);
    let mut buf = 0u32;
    let mut bits = 0u32;
    for &c in s.as_bytes() {
        if c == b'=' || c.is_ascii_whitespace() {
            continue;
        }
        let v = val(c).ok_or_else(|| "base64 内容有非法字符".to_string())? as u32;
        buf = (buf << 6) | v;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buf >> bits) as u8);
        }
    }
    Ok(out)
}

/* ============================ 极简 ZIP（不压缩） ============================ */

pub(crate) fn crc32(data: &[u8]) -> u32 {
    let mut table = [0u32; 256];
    for (i, slot) in table.iter_mut().enumerate() {
        let mut c = i as u32;
        for _ in 0..8 {
            c = if c & 1 != 0 { 0xEDB8_8320 ^ (c >> 1) } else { c >> 1 };
        }
        *slot = c;
    }
    let mut crc = 0xFFFF_FFFFu32;
    for &b in data {
        crc = table[((crc ^ b as u32) & 0xFF) as usize] ^ (crc >> 8);
    }
    crc ^ 0xFFFF_FFFF
}

/// 只写「存储」方式（method 0）的 zip：Word 照样认，省一个压缩库
pub(crate) fn zip(files: &[(String, Vec<u8>)]) -> Vec<u8> {
    let mut out: Vec<u8> = Vec::new();
    let mut central: Vec<u8> = Vec::new();
    const DOS_TIME: u16 = 0;
    const DOS_DATE: u16 = 0x5A21; // 2026-01-01

    for (name, data) in files {
        let offset = out.len() as u32;
        let crc = crc32(data);
        let size = data.len() as u32;
        let name_bytes = name.as_bytes();

        out.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes()); // version needed
        out.extend_from_slice(&0u16.to_le_bytes()); // flags
        out.extend_from_slice(&0u16.to_le_bytes()); // method: stored
        out.extend_from_slice(&DOS_TIME.to_le_bytes());
        out.extend_from_slice(&DOS_DATE.to_le_bytes());
        out.extend_from_slice(&crc.to_le_bytes());
        out.extend_from_slice(&size.to_le_bytes());
        out.extend_from_slice(&size.to_le_bytes());
        out.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes()); // extra len
        out.extend_from_slice(name_bytes);
        out.extend_from_slice(data);

        central.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes()); // version made by
        central.extend_from_slice(&20u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&DOS_TIME.to_le_bytes());
        central.extend_from_slice(&DOS_DATE.to_le_bytes());
        central.extend_from_slice(&crc.to_le_bytes());
        central.extend_from_slice(&size.to_le_bytes());
        central.extend_from_slice(&size.to_le_bytes());
        central.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes()); // extra
        central.extend_from_slice(&0u16.to_le_bytes()); // comment
        central.extend_from_slice(&0u16.to_le_bytes()); // disk
        central.extend_from_slice(&0u16.to_le_bytes()); // internal attrs
        central.extend_from_slice(&0u32.to_le_bytes()); // external attrs
        central.extend_from_slice(&offset.to_le_bytes());
        central.extend_from_slice(name_bytes);
    }

    let central_offset = out.len() as u32;
    let central_size = central.len() as u32;
    out.extend_from_slice(&central);
    out.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&(files.len() as u16).to_le_bytes());
    out.extend_from_slice(&(files.len() as u16).to_le_bytes());
    out.extend_from_slice(&central_size.to_le_bytes());
    out.extend_from_slice(&central_offset.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> Penalty {
        Penalty {
            id: "pen-1".into(),
            project_id: "prj-001".into(),
            serial: "WY-AQ-20261210-01".into(),
            occur_date: "2026-12-10".into(),
            occur_time: "16:51".into(),
            project_name: "示例工程项目".into(),
            unit: "砌筑班组".into(),
            manager: "李伟".into(),
            inspector: "王建国".into(),
            amount: 2000,
            reasons: vec![
                "高处作业人员未佩戴安全带，不带安全帽帽带，经提醒无效，".into(),
                "二次结构砌筑工人未系安全带。".into(),
            ],
            photos: vec![],
            account_name: "中国五冶集团有限公司".into(),
            account_no: "5100 1234 5678 9012".into(),
            account_bank: "中国建设银行示例分行".into(),
            created_at: "2026-12-10 16:51:00".into(),
            updated_at: "2026-12-10 16:51:00".into(),
            hazard_ids: vec![],
            sig_off: String::new(),
        }
    }

    #[test]
    fn signature_replaces_manager_name_but_keeps_the_other() {
        let p = sample();
        // 只有项目经理存了签名：他那格贴图，检查人员仍是文字
        let sigs = vec![Signature {
            id: "sig-1".into(),
            project_id: p.project_id.clone(),
            name: "李伟".into(),
            image: format!("data:image/png;base64,{}", base64_encode(DEFAULT_LOGO)),
            updated_at: "2026-12-10 16:51:00".into(),
        }];
        let bytes = build_docx_with(&p, "抬头", DEFAULT_LOGO, &[], &sigs).unwrap();
        let text = String::from_utf8_lossy(&bytes);
        assert!(text.contains("media/image10.png"), "签名图要进包");
        assert!(text.contains(r#"Id="rId20""#), "签名关系要挂进 rels");
        assert!(text.contains("项目经理签名"));
        assert!(text.contains("王建国"), "没签名的那位仍打印姓名");
        assert!(!text.contains('⟦'), "占位符必须全部替换掉");
    }

    #[test]
    fn switch_off_prints_names_and_keeps_no_signature_image() {
        let mut p = sample();
        // 两个签字位都关掉：导出只打名字，包里不许残留签名图
        p.sig_off = "manager,inspector".into();
        let sigs = vec![Signature {
            id: "sig-1".into(),
            project_id: p.project_id.clone(),
            name: "李伟".into(),
            image: format!("data:image/png;base64,{}", base64_encode(DEFAULT_LOGO)),
            updated_at: "2026-12-10 16:51:00".into(),
        }];
        let bytes = build_docx_with(&p, "抬头", DEFAULT_LOGO, &[], &sigs).unwrap();
        let text = String::from_utf8_lossy(&bytes);
        assert!(!text.contains("media/image10.png"), "关掉签字位就不该带签名图");
        assert!(!text.contains(r#"Id="rId20""#), "关掉签字位就不该挂签名关系");
        assert!(text.contains("李伟"), "关掉后打印项目经理姓名");
        assert!(text.contains("王建国"));
        assert!(!text.contains('⟦'));
    }

    #[test]
    fn builds_docx_with_every_field_filled() {
        let p = sample();
        let bytes = build_docx(&p, "中国五冶  项目管理表格", DEFAULT_LOGO, &[]).unwrap();
        assert_eq!(&bytes[..2], b"PK", "必须是 zip 包");
        // 正文在包内未压缩，可以直接搜到文本
        let text = String::from_utf8_lossy(&bytes);
        assert!(text.contains("WY-AQ-20261210-01"));
        assert!(text.contains("砌筑班组"));
        assert!(text.contains("2000 元"));
        assert!(text.contains("2026年12月10日 16:51"));
        assert!(text.contains("中国建设银行示例分行"));
        assert!(text.contains("二次结构砌筑工人未系安全带。"));
        assert!(!text.contains('⟦'), "占位符必须全部替换掉");
    }

    #[test]
    fn drops_unused_photo_relationships_and_images() {
        let p = sample();
        let bytes = build_docx(&p, "抬头", DEFAULT_LOGO, &[]).unwrap();
        let text = String::from_utf8_lossy(&bytes);
        assert!(!text.contains("media/image2.jpg"), "没照片就不该留 image2 关系");
        assert!(!text.contains("media/image3.jpg"));

        // 一张照片：只多一个 image2
        let jpeg = fake_jpeg(800, 600);
        let bytes = build_docx(&p, "抬头", DEFAULT_LOGO, &[jpeg]).unwrap();
        let text = String::from_utf8_lossy(&bytes);
        assert!(text.contains("media/image2.jpg"));
        assert!(!text.contains("media/image3.jpg"));
        assert!(!text.contains("media/image5.jpg"));
    }

    #[test]
    fn lays_out_photos_by_count() {
        let p = sample();
        let jpeg = fake_jpeg(800, 600);
        let runs = |n: usize| -> String {
            let bytes = build_docx(&p, "抬头", DEFAULT_LOGO, &vec![jpeg.clone(); n]).unwrap();
            String::from_utf8_lossy(&bytes).to_string()
        };

        // 4 张：两行两列，4 张图都在包里，关系 rId13 / rId14 也要有
        let four = runs(4);
        assert!(four.contains("media/image5.jpg"));
        assert!(four.contains("rId13") && four.contains("rId14"));
        assert_eq!(four.matches(r#"<wp:docPr id="90"#).count(), 4);

        // 3 张：第一张单独一段居中，后两张一段并排
        let three = runs(3);
        assert_eq!(three.matches(r#"<wp:docPr id="90"#).count(), 3);
        assert!(three.contains("media/image4.jpg"));
        assert!(!three.contains("media/image5.jpg"));

        // 2 张：一段里并排（两张之间一个空格）
        let two = runs(2);
        assert_eq!(two.matches(r#"<wp:docPr id="90"#).count(), 2);
    }

    #[test]
    fn base64_roundtrip() {
        assert_eq!(base64_encode(b"a"), "YQ==");
        assert_eq!(base64_encode(b"ab"), "YWI=");
        assert_eq!(base64_encode(b"abc"), "YWJj");
        assert!(png_data_url(b"abc").starts_with("data:image/png;base64,"));
        let back = decode_data_url(&png_data_url(DEFAULT_LOGO)).unwrap();
        assert_eq!(back, DEFAULT_LOGO.to_vec());
    }

    #[test]
    fn cn_datetime_and_fit() {
        assert_eq!(cn_datetime("2026-12-10", "16:51"), "2026年12月10日 16:51");
        assert_eq!(cn_datetime("2026-01-05", ""), "2026年1月5日");
        assert_eq!(fit(400, 300, 800, 800), (800, 600));
        assert_eq!(fit(300, 400, 800, 800), (600, 800));
    }

    #[test]
    fn decodes_data_url() {
        let bytes = decode_data_url("data:image/png;base64,iVBORw0KGgo=").unwrap();
        assert_eq!(&bytes[..4], &[0x89, b'P', b'N', b'G']);
        assert!(decode_data_url("http://x/y.png").is_err());
    }

    fn fake_jpeg(w: u16, h: u16) -> Vec<u8> {
        let mut v = vec![0xFF, 0xD8, 0xFF, 0xC0, 0x00, 0x11, 0x08];
        v.extend_from_slice(&h.to_be_bytes());
        v.extend_from_slice(&w.to_be_bytes());
        v.extend_from_slice(&[0x03, 0x01, 0x11, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01]);
        v.extend_from_slice(&[0xFF, 0xD9]);
        v
    }

    /// 手工核对用：cargo test -p urbsafe-core dump_sample_docx -- --ignored
    #[test]
    #[ignore]
    fn dump_sample_docx() {
        let p = sample();
        let dir = std::env::temp_dir().join("urbsafe-penalty-sample");
        let path = export_word(&p, "中国五冶  项目管理表格", "", &dir).unwrap();
        println!("{}", path.display());
    }
}
