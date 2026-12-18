//! 安全违约处罚单 · PDF 导出
//!
//! 版式与 Word 版完全同源：这里的每个 mm 都是从原表 docx 的 twips 直接折算来的
//! （twips ÷ 20 × 0.3528 = mm），字体、列宽、行高、边框粗细一一对应，
//! 再用系统 Edge 无头打印成 A4 PDF，所以打印出来和 Word 里看到的是同一张表。

use std::path::{Path, PathBuf};

use crate::logpdf;
use crate::models::{Penalty, Signature};
use crate::penalty::DEFAULT_LOGO;
use crate::penaltydoc::cn_datetime;

/// 四列宽度（mm）：对应 Word 里的 c1~c4 = 84.3 / 178.9 / 77.9 / 142 pt
const COL_W: [f64; 4] = [29.74, 63.11, 27.48, 50.15];
/// 行高（mm）：以 Word 实际排版为准量出来的（trHeight 只是下限，行会被文字撑高）
const ROW_H: [f64; 15] = [
    11.65, 6.35, 6.00, 10.06, 10.23, 11.65, 6.00, 22.94, 6.00, 139.20, 6.00, 7.59, 7.94, 6.00,
    15.00,
];

/// 导出 PDF，返回路径
pub fn export_pdf(
    penalty: &Penalty,
    header: &str,
    logo_data_url: &str,
    out_dir: &Path,
) -> Result<PathBuf, String> {
    export_pdf_with(penalty, header, logo_data_url, out_dir, &[])
}

/// 带电子签名的导出：项目经理 / 检查人员有签名图就贴图
pub fn export_pdf_with(
    penalty: &Penalty,
    header: &str,
    logo_data_url: &str,
    out_dir: &Path,
    sigs: &[Signature],
) -> Result<PathBuf, String> {
    let html = build_html_with(penalty, header, logo_data_url, sigs)?;
    std::fs::create_dir_all(out_dir).map_err(|e| format!("建导出目录失败：{e}"))?;
    let pdf = out_dir.join(pdf_name(penalty));
    logpdf::print_pdf(&html, &pdf)?;
    Ok(pdf)
}

pub fn pdf_name(penalty: &Penalty) -> String {
    let day = penalty.occur_date.replace('-', "");
    let unit = penalty.unit.trim();
    let unit = if unit.is_empty() { "未填责任单位" } else { unit };
    let unit = unit.replace(['/', '\\', ':', '*', '?', '"', '<', '>', '|'], "_");
    format!("安全违约处罚单_{unit}_{day}.pdf")
}

/// 拼出与 Word 版一致的 HTML
pub fn build_html(penalty: &Penalty, header: &str, logo_data_url: &str) -> Result<String, String> {
    build_html_with(penalty, header, logo_data_url, &[])
}

/// 签字位：存了签名图就贴图（高度压在行高里），没存就印姓名；
/// `on=false` 表示单据上切成了「用输入文字」
fn sig_or_name(name: &str, sigs: &[Signature], on: bool) -> String {
    let n = name.trim();
    if n.is_empty() {
        return String::new();
    }
    if on {
        if let Some(s) = sigs
            .iter()
            .find(|s| s.name.trim() == n && !s.image.trim().is_empty())
        {
            return format!(
                r#"<img src="{}" alt="" style="height:6mm;max-width:100%;vertical-align:middle">"#,
                esc(&crate::media::to_data_url(&s.image))
            );
        }
    }
    esc(n)
}

/// 带电子签名版：项目经理 / 检查人员的单元格里贴签名图
pub fn build_html_with(
    penalty: &Penalty,
    header: &str,
    logo_data_url: &str,
    sigs: &[Signature],
) -> Result<String, String> {
    let logo = if logo_data_url.trim().is_empty() {
        format!(
            "data:image/png;base64,{}",
            crate::penaltydoc::base64_encode(DEFAULT_LOGO)
        )
    } else {
        // 自定义 Logo 可能存成 photos/ 相对路径（v12 起），统一还原成 data URL
        crate::media::to_data_url(logo_data_url)
    };

    let amount = format!("{} 元", penalty.amount);
    // 原表这个格子窄，日期和时间分两行排（Word 里也是这么折的）
    let date = cn_datetime(&penalty.occur_date, "");
    let clock = penalty.occur_time.trim();
    let time_html = if clock.is_empty() {
        esc(&date)
    } else {
        format!("{}<br>{}", esc(&date), esc(clock))
    };

    let mut reasons = String::new();
    for (i, text) in penalty.reasons.iter().enumerate() {
        if text.trim().is_empty() {
            continue;
        }
        reasons.push_str(&format!(
            r#"<p class="r"><span class="n">{}、</span>{}</p>"#,
            i + 1,
            esc(text)
        ));
    }
    if reasons.is_empty() {
        reasons.push_str(r#"<p class="r">&nbsp;</p>"#);
    }

    let mut photos = String::new();
    let urls: Vec<&String> = penalty.photos.iter().take(4).collect();
    // 排版规则与 Word 版一致：1 张居中、2 张并排、3 张一居中+两并排、4 张两行两列
    let rows: Vec<&[&String]> = match urls.len() {
        0 => vec![],
        1 => vec![&urls[0..1]],
        2 => vec![&urls[0..2]],
        3 => vec![&urls[0..1], &urls[1..3]],
        _ => vec![&urls[0..2], &urls[2..4]],
    };
    for row in rows {
        photos.push_str(r#"<div class="prow">"#);
        for (k, url) in row.iter().enumerate() {
            if k > 0 {
                photos.push_str(r#"<span class="gap"></span>"#);
            }
            let cls = if row.len() == 1 { "one" } else { "two" };
            photos.push_str(&format!(
                r#"<img class="{cls}" src="{}" alt="">"#,
                esc(&crate::media::to_data_url(url))
            ));
        }
        photos.push_str("</div>");
    }

    let html = format!(
        r#"<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>安全违约处罚单</title>
<style>
@page {{ size: A4; margin: 10mm 19mm; }}
* {{ box-sizing: border-box; }}
html, body {{ margin: 0; padding: 0; }}
body {{ font-family: "宋体", SimSun, serif; font-size: 12pt; color: #000; -webkit-print-color-adjust: exact; }}
table {{ border-collapse: collapse; table-layout: fixed; width: 170.48mm; margin: 0 auto; }}
td {{ border: 0.5pt solid #000; padding: 0 1.9mm; vertical-align: middle; font-size: 12pt; line-height: 1.15; }}
.ctr {{ text-align: center; }}
.logo {{ text-align: center; padding: 0.55mm; }}
.logo img {{ height: 14.73mm; max-width: 19.07mm; }}
.head {{ text-align: center; font-weight: bold; font-size: 14pt; }}
.title {{ text-align: center; font-weight: bold; font-size: 12pt; }}
.small {{ font-size: 9pt; }}
.reasons {{ vertical-align: top; }}
p.r {{ margin: 0; padding-left: 6.35mm; text-indent: -6.35mm; text-align: justify; font-size: 12pt; line-height: 1.4; }}
p.r .n {{ display: inline-block; width: 6.35mm; text-indent: 0; }}
.photos {{ text-align: center; vertical-align: middle; padding: 0 1mm; }}
.photos img {{ vertical-align: middle; }}
.photos img.two {{ height: 50.97mm; }}
.photos img.one {{ height: 76.2mm; }}
.photos .gap {{ display: inline-block; width: 2mm; }}
.photos .prow {{ line-height: 0; }}
.photos .prow + .prow {{ margin-top: 2mm; }}
.top {{ vertical-align: top; }}
</style></head><body>
<table><colgroup>{cols}</colgroup><tbody>
<tr style="height:{h0}mm">
  <td class="logo" rowspan="3"><img src="{logo}" alt=""></td>
  <td class="head" colspan="3">{header}</td>
</tr>
<tr style="height:{h1}mm">
  <td class="title" colspan="2" rowspan="2">安全违约处罚单</td>
  <td class="small ctr">表格编号</td>
</tr>
<tr style="height:{h2}mm">
  <td class="small ctr">{serial}</td>
</tr>
<tr style="height:{h3}mm">
  <td class="ctr">项目名称</td><td>{project}</td>
  <td class="ctr">责任单位</td><td class="ctr">{unit}</td>
</tr>
<tr style="height:{h4}mm">
  <td class="ctr">项目经理</td><td class="ctr">{manager}</td>
  <td class="ctr">检查人员</td><td class="ctr">{inspector}</td>
</tr>
<tr style="height:{h5}mm">
  <td class="ctr">罚款金额</td><td class="ctr">{amount}</td>
  <td class="ctr">时　　间</td><td class="ctr">{time}</td>
</tr>
<tr style="height:{h6}mm"><td class="ctr" colspan="4">罚款事由</td></tr>
<tr style="height:{h7}mm"><td class="reasons" colspan="4">{reasons}</td></tr>
<tr style="height:{h8}mm"><td class="ctr" colspan="4">现场照片</td></tr>
<tr style="height:{h9}mm"><td class="photos" colspan="4">{photos}</td></tr>
<tr style="height:{h10}mm"><td class="ctr" colspan="4">收款账户</td></tr>
<tr style="height:{h11}mm"><td class="top">账户名称</td><td class="top" colspan="3">{acc_name}</td></tr>
<tr style="height:{h12}mm"><td class="top">账户信息</td><td class="top" colspan="3">{acc_no}</td></tr>
<tr style="height:{h13}mm"><td class="top">开户行</td><td class="top" colspan="3">{acc_bank}</td></tr>
<tr style="height:{h14}mm"><td colspan="4">签收人员：</td></tr>
</tbody></table>
</body></html>"#,
        cols = COL_W
            .iter()
            .map(|w| format!(r#"<col style="width:{w}mm">"#))
            .collect::<String>(),
        h0 = ROW_H[0],
        h1 = ROW_H[1],
        h2 = ROW_H[2],
        h3 = ROW_H[3],
        h4 = ROW_H[4],
        h5 = ROW_H[5],
        h6 = ROW_H[6],
        h7 = ROW_H[7],
        h8 = ROW_H[8],
        h9 = ROW_H[9],
        h10 = ROW_H[10],
        h11 = ROW_H[11],
        h12 = ROW_H[12],
        h13 = ROW_H[13],
        h14 = ROW_H[14],
        logo = esc(&logo),
        header = esc(header).replace("  ", "&nbsp; "),
        serial = esc(&penalty.serial),
        project = esc(&penalty.project_name),
        unit = esc(&penalty.unit),
        manager = sig_or_name(&penalty.manager, sigs, crate::models::sig_on(&penalty.sig_off, "manager")),
        inspector = sig_or_name(&penalty.inspector, sigs, crate::models::sig_on(&penalty.sig_off, "inspector")),
        amount = esc(&amount),
        time = time_html,
        reasons = reasons,
        photos = photos,
        acc_name = esc(&penalty.account_name),
        acc_no = esc(&penalty.account_no),
        acc_bank = esc(&penalty.account_bank),
    );
    Ok(html)
}

fn esc(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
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
            reasons: vec!["高处作业人员未佩戴安全带".into(), "未系安全带".into()],
            photos: vec![],
            account_name: "中国五冶集团有限公司".into(),
            account_no: "5100 1234".into(),
            account_bank: "建行示例分行".into(),
            created_at: String::new(),
            updated_at: String::new(),
            hazard_ids: vec![],
            sig_off: String::new(),
        }
    }

    #[test]
    fn html_matches_word_layout() {
        let html = build_html(&sample(), "中国五冶  项目管理表格", "").unwrap();
        assert!(html.contains("size: A4"));
        assert!(html.contains("margin: 10mm 19mm"));
        assert!(html.contains("width: 170.48mm"));
        assert!(html.contains("<span class=\"n\">1、</span>高处作业人员未佩戴安全带"));
        assert!(html.contains("<span class=\"n\">2、</span>未系安全带"));
        assert!(html.contains("2026年12月10日<br>16:51"));
        assert!(html.contains("data:image/png;base64,iVBORw0KGgo"));
        assert_eq!(pdf_name(&sample()), "安全违约处罚单_砌筑班组_20261210.pdf");
    }

    /// 手工核对用：cargo test -p urbsafe-core dump_sample_pdf -- --ignored
    #[test]
    #[ignore]
    fn dump_sample_pdf() {
        let p = sample();
        let dir = std::env::temp_dir().join("urbsafe-penalty-sample");
        let path = export_pdf(&p, "中国五冶  项目管理表格", "", &dir).unwrap();
        println!("{}", path.display());
    }
}