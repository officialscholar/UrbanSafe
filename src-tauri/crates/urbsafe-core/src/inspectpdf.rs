//! 检查记录三份文书 · PDF 导出
//!
//! 版式和 Word 版同源：这里每个 mm 都是从原件 docx 的 twips 折出来的
//! （twips ÷ 20 × 0.3528 = mm），再用系统 Edge 无头打印成 A4。
//! Word 是「照模板回填」的原件，PDF 是同一张表的电子副本，两者列宽、行高、字体一一对应。

use std::path::{Path, PathBuf};

use crate::inspect;
use crate::inspectdoc;
use crate::logpdf;
use crate::models::{Inspection, Signature};
use crate::penaltydoc::cn_datetime;

fn esc(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn mm(twips: f64) -> f64 {
    twips / 20.0 * 25.4 / 72.0
}

/// 一段多行文本 → 若干 <p>
fn lines(text: &str, cls: &str) -> String {
    let mut out = String::new();
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        out.push_str(&format!(r#"<p class="{cls}">{}</p>"#, esc(line)));
    }
    out
}

fn rec_lines(text: &str) -> String {
    let mut out = String::new();
    for line in text.lines() {
        let line = line.trim_end();
        if line.trim().is_empty() {
            continue;
        }
        out.push_str(&format!(r#"<p class="rec">{}</p>"#, esc(line)));
    }
    out
}

/* ============================ 记录表 ============================ */

pub fn build_record_html(ins: &Inspection) -> String {
    let types = inspect::CHECK_TYPES
        .iter()
        .map(|t| {
            if ins.check_types.iter().any(|x| x == t) {
                format!("☑{t}")
            } else {
                format!("□{t}")
            }
        })
        .collect::<String>();

    let contents = crate::inspectdoc::check_contents_text(ins);

    let persons = ins
        .persons
        .iter()
        .map(|p| p.trim())
        .filter(|p| !p.is_empty())
        .collect::<Vec<_>>()
        .join("、");

    // 这一格只有 26.6mm 宽，点分日期才放得下一行
    let date = if crate::repo::looks_like_date(&ins.check_date) {
        ins.check_date.replace('-', ".")
    } else {
        cn_datetime(&ins.check_date, "")
    };
    let time = ins.check_time.trim();
    // 这一格只写日期；没有时间就不留空行（现在界面已经不录时间了）
    let date_time = if time.is_empty() {
        date.clone()
    } else {
        format!("{date}<br>{}", esc(time))
    };

    // 过程照片张数不限：两列排布（单张独占一行）
    // 纸面给照片区留的是 48mm，所以 2 张以内放大、3~4 张压到两行刚好塞进这一格，再多才让表格往下长
    let n = ins.photos.len();
    let max_h = match n {
        0 | 1 => 42.0,
        2 => 42.0,
        3 | 4 => 22.0,
        _ => 21.0,
    };
    let mut shots = String::new();
    if n == 1 {
        shots.push_str(&format!(
            r#"<span class="pc one"><img src="{}" alt="" style="max-height:{max_h:.1}mm"></span>"#,
            esc(&crate::media::to_data_url(&ins.photos[0]))
        ));
    } else {
        for url in &ins.photos {
            shots.push_str(&format!(
                r#"<span class="pc"><img src="{}" alt="" style="max-height:{max_h:.1}mm"></span>"#,
                esc(&crate::media::to_data_url(url))
            ));
        }
    }

    let cw = |t: f64| format!("{:.2}", mm(t));
    format!(
        r#"<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>安全检查记录表</title>
<style>
@page {{ size: A4; margin: 25.4mm 28mm; }}
* {{ box-sizing: border-box; }}
html, body {{ margin: 0; padding: 0; }}
body {{ font-family: "仿宋", FangSong, serif; font-size: 10.5pt; color: #000; -webkit-print-color-adjust: exact; }}
h1 {{ font-size: 20pt; font-weight: bold; text-align: center; margin: 0; line-height: 9.88mm; }}
.kind {{ margin: 0; line-height: 9.88mm; }}
table {{ border-collapse: collapse; table-layout: fixed; width: {tw}mm; margin: 0 auto; }}
td {{ border: 0.5pt solid #000; padding: 0 1.9mm; vertical-align: middle; line-height: 1.25; word-break: break-all; }}
.c {{ text-align: center; }}
.ph {{ text-align: center; padding: 0.6mm 0; }}
.ph .pc {{ display: inline-block; width: 49%; padding: 0.8mm 0; vertical-align: top; text-align: center; }}
.ph .pc.one {{ width: 100%; }}
.ph .pc img {{ max-width: 100%; }}
.rec {{ margin: 0; line-height: 1.25; }}
</style></head><body>
<h1>安全检查记录表</h1>
<p class="kind">检查类型：{types}</p>
<table>
<colgroup><col style="width:{c1}mm"><col style="width:{c2}mm"><col style="width:{c3}mm"><col style="width:{c4}mm"><col style="width:{c5}mm"><col style="width:{c6}mm"></colgroup>
<tr style="height:{r0}mm"><td class="c">单位<br>名称</td><td class="c">{org}</td><td class="c">工程名称</td><td colspan="3">{project}</td></tr>
<tr style="height:{r1}mm"><td class="c">检查<br>内容</td><td colspan="3">{contents}</td><td class="c">检查<br>时间</td><td>{date_time}</td></tr>
<tr style="height:{r2}mm"><td class="c">参加<br>检查<br>人员</td><td colspan="5">{persons}</td></tr>
<tr style="height:{r3}mm"><td colspan="6" class="c">检查过程照片</td></tr>
<tr style="height:{r4}mm"><td colspan="6" class="ph">{shots}</td></tr>
<tr style="height:{r5}mm"><td colspan="6" style="vertical-align:top;padding-top:1mm">
<p class="rec">检查记录：</p>{record}</td></tr>
<tr style="height:{r6}mm"><td colspan="6" style="vertical-align:top;padding-top:1mm">
<p class="rec">处理意见：</p>{opinion}</td></tr>
<tr style="height:{r7}mm"><td colspan="6" style="vertical-align:top;padding-top:1mm">
<p class="rec">隐患整改情况：</p>{rectify}</td></tr>
</table>
</body></html>"#,
        tw = format!("{:.2}", mm(8732.0)),
        c1 = cw(748.0),
        c2 = cw(3277.0),
        c3 = cw(1489.0),
        c4 = cw(879.0),
        c5 = cw(759.0),
        c6 = cw(1580.0),
        r0 = mm(895.0),
        r1 = mm(960.0),
        r2 = mm(1195.0),
        r3 = mm(50.0),
        r4 = mm(2742.0),
        r5 = mm(4082.0),
        r6 = mm(1126.0),
        r7 = mm(1113.0),
        types = esc(&types),
        org = esc(ins.org_name.trim()),
        project = esc(ins.project_name.trim()),
        contents = esc(&contents),
        date_time = esc(&date_time),
        persons = esc(&persons),
        shots = shots,
        record = rec_lines(&ins.record_text),
        opinion = lines(&ins.opinion, "rec"),
        rectify = lines(&ins.rectify, "rec"),
    )
}

/* ============================ 通知书 ============================ */

pub fn build_notice_html(ins: &Inspection) -> String {
    build_notice_html_with(ins, &[])
}

/// 签字位：存了签名图就贴图（高度比着原来的下划线），没存就还是印名字；
/// `on=false` 表示单据上把这个签字位切成了「用输入文字」，一律印名字
fn sign_slot(name: &str, sigs: &[Signature], on: bool) -> String {
    let n = name.trim();
    if on && !n.is_empty() {
        if let Some(s) = sigs
            .iter()
            .find(|s| s.name.trim() == n && !s.image.trim().is_empty())
        {
            return format!(
                r#"<img src="{}" alt="" style="height:6.5mm;vertical-align:middle">"#,
                esc(&crate::media::to_data_url(&s.image))
            );
        }
    }
    ink(n)
}

pub fn build_notice_html_with(ins: &Inspection, sigs: &[Signature]) -> String {
    let mut rows = String::new();
    // 模板是 8 行，隐患更多就往下接行（序号跟着排）
    let total = ins.hazards.len().max(8);
    for i in 1..=total {
        let h = ins.hazards.get(i - 1);
        rows.push_str(&format!(
            r#"<tr style="height:7.62mm"><td class="c">{i}</td><td>{}</td><td>{}</td></tr>"#,
            esc(h.map(|h| h.location.trim()).unwrap_or("")),
            esc(h.map(|h| h.detail.trim()).unwrap_or(""))
        ));
    }
    format!(
        r#"<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>施工（生产）现场隐患整改通知书</title>
<style>
@page {{ size: A4; margin: 19mm 28mm; }}
* {{ box-sizing: border-box; }}
html, body {{ margin: 0; padding: 0; }}
body {{ font-family: "宋体", SimSun, serif; font-size: 12pt; color: #000; -webkit-print-color-adjust: exact; }}
h1 {{ font-size: 20pt; font-weight: bold; text-align: center; margin: 0; line-height: 1.5; }}
p {{ margin: 0; line-height: 1.5; }}
.line {{ display: flex; justify-content: space-between; margin-top: 3mm; }}
table {{ border-collapse: collapse; table-layout: fixed; width:{tw}mm; margin: 4mm auto 0; }}
td {{ border: 0.5pt solid #000; padding: 0 1.9mm; vertical-align: middle; line-height: 1.2; }}
.c {{ text-align: center; }}
th {{ border: 0.5pt solid #000; font-weight: bold; text-align: center; vertical-align: middle; height: 7.62mm; }}
.vm {{ width:{c1}mm; text-align: center; padding: 0; font-size: 11pt; }}
.rq {{ vertical-align: top; padding-top: 1mm; }}
</style></head><body>
<h1>施工（生产）现场隐患整改通知书</h1>
<p style="margin-top:6mm">受检单位：{org}</p>
<p class="line"><span>工程名称：{project}</span><span>检查日期：{date}</span></p>
<table>
<colgroup><col style="width:{c1}mm"><col style="width:{c2}mm"><col style="width:{c3}mm"><col style="width:{c4}mm"></colgroup>
<tr><td class="vm" rowspan="9">隐患<br>项目</td><th>序号</th><th>部位</th><th>隐患情况</th></tr>
{rows}
<tr style="height:9.5mm"><td class="vm">整改<br>要求</td><td colspan="3">以上问题，最迟{days}天之内整改完成，未按要求完成整改，按{fine}元/条罚款</td></tr>
<tr style="height:9.5mm"><td class="vm">整改<br>情况</td><td colspan="3" class="rq" style="text-align:right">验证人：<u>{verifier}</u>&nbsp;</td></tr>
</table>
<p style="margin-top:5mm">签发部门：{dept}</p>
<p class="line"><span>签发人：<u>{issuer}</u></span><span>整改责任人：<u>{rectifier}</u></span></p>
</body></html>"#,
        tw = format!("{:.2}", mm(8732.0)),
        c1 = mm(564.0),
        c2 = mm(707.0),
        c3 = mm(2410.0),
        c4 = mm(5051.0),
        org = esc(ins.resp_unit.trim()),
        project = esc(ins.project_name.trim()),
        date = esc(&cn_datetime(&ins.check_date, "")),
        rows = rows,
        days = ins.rectify_days,
        fine = ins.fine_per_item,
        verifier = ink(&ins.verifier),
        dept = esc(ins.issue_dept.trim()),
        issuer = sign_slot(&ins.issuer, sigs, crate::models::sig_on(&ins.sig_off, "issuer")),
        rectifier = sign_slot(&ins.rectifier, sigs, crate::models::sig_on(&ins.sig_off, "rectifier")),
    )
}

/* ============================ 回复单 ============================ */

pub fn build_reply_html(ins: &Inspection) -> String {
    build_reply_html_with(ins, &[])
}

pub fn build_reply_html_with(ins: &Inspection, sigs: &[Signature]) -> String {
    let mut items = String::new();
    for (i, h) in ins.hazards.iter().enumerate() {
        let desc = if h.detail.trim().is_empty() {
            h.location.trim()
        } else {
            h.detail.trim()
        };
        let mut cells = String::new();
        for url in [&h.before_photo, &h.after_photo] {
            let img = if url.trim().is_empty() {
                String::new()
            } else {
                format!(r#"<img src="{}" alt="">"#, esc(&crate::media::to_data_url(url)))
            };
            cells.push_str(&format!(r#"<td class="ph">{img}</td>"#));
        }
        items.push_str(&format!(
            r#"<p class="it">{no}、{desc}</p>
<table class="pic">
<tr style="height:36.1mm">{cells}</tr>
<tr style="height:6.4mm"><td class="cap">整改前照片</td><td class="cap">整改后照片</td></tr>
</table>"#,
            no = i + 1,
            desc = esc(desc),
            cells = cells
        ));
    }
    format!(
        r#"<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>整改回复</title>
<style>
@page {{ size: A4; margin: 19mm 28mm; }}
* {{ box-sizing: border-box; }}
html, body {{ margin: 0; padding: 0; }}
body {{ font-family: "宋体", SimSun, serif; font-size: 12pt; color: #000; -webkit-print-color-adjust: exact; }}
h1 {{ font-size: 20pt; font-weight: bold; text-align: center; margin: 0; line-height: 1.5; }}
p {{ margin: 0; line-height: 1.5; }}
.to {{ margin-top: 6mm; }}
.body {{ text-indent: 2em; margin-top: 4mm; }}
.it {{ margin-top: 2mm; }}
table.pic {{ border-collapse: collapse; table-layout: fixed; width:{tw}mm; margin: 1.5mm auto 0; }}
table.pic td {{ border: 0.5pt solid #000; text-align: center; vertical-align: middle; padding: 0.5mm; }}
table.pic td.cap {{ height: 6.4mm; border-top: 0.5pt solid #000; }}
table.pic img {{ max-width: 48.1mm; max-height: 35mm; }}
.sign {{ display: flex; justify-content: space-between; margin-top: 9mm; }}
.right {{ text-align: right; margin-top: 2mm; }}
</style></head><body>
<h1>整 改 回 复</h1>
<p class="to">{project}项目部：</p>
<p class="body">根据<u>{date}施工（生产）现场隐患整改通知书</u>要求，我项目部按照整改要求，对隐患问题进行了逐一整改，具体整改情况如下。</p>
{items}
<p class="sign"><span>督办人（签字）：<u>{sup}</u></span><span>项目经理（签字）：<u>{mgr}</u></span></p>
<p class="right">{project}（盖章）</p>
<p class="right">日期：{sign_date}</p>
</body></html>"#,
        tw = format!("{:.2}", mm(8732.0)),
        project = esc(ins.project_name.trim()),
        date = esc(&cn_datetime(&ins.check_date, "")),
        items = items,
        sup = sign_slot(&ins.supervisor, sigs, crate::models::sig_on(&ins.sig_off, "supervisor")),
        mgr = sign_slot(&ins.manager, sigs, crate::models::sig_on(&ins.sig_off, "manager")),
        sign_date = esc(&cn_datetime(
            &inspectdoc::add_days(&ins.check_date, ins.rectify_days),
            ""
        )),
    )
}

/* ============================ 对外 ============================ */

/// 签字位空着时撑出下划线长度，别让「签发人：」后面剩一片空白
fn ink(v: &str) -> String {
    let t = v.trim();
    if t.is_empty() {
        "&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;".to_string()
    } else {
        esc(t)
    }
}

pub fn build_html(ins: &Inspection, kind: &str) -> String {
    build_html_with(ins, kind, &[])
}

pub fn build_html_with(ins: &Inspection, kind: &str, sigs: &[Signature]) -> String {
    match kind {
        "notice" => build_notice_html_with(ins, sigs),
        "reply" => build_reply_html_with(ins, sigs),
        _ => build_record_html(ins),
    }
}

/// 导出一份 PDF，返回路径
pub fn export(
    ins: &Inspection,
    kind: &str,
    out_dir: &Path,
    sigs: &[Signature],
) -> Result<PathBuf, String> {
    let html = build_html_with(ins, kind, sigs);
    std::fs::create_dir_all(out_dir).map_err(|e| format!("建导出目录失败：{e}"))?;
    let out = out_dir.join(inspectdoc::file_name(ins, kind, "pdf"));
    logpdf::print_pdf(&html, &out)?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::InspectionHazard;

    fn sample() -> Inspection {
        Inspection {
            id: "ins1".into(),
            project_id: "p1".into(),
            serial: "JC-AQ-20261204-01".into(),
            check_date: "2026-12-04".into(),
            check_time: "09:30".into(),
            check_types: vec!["日常".into()],
            contents: vec!["安全管理".into()],
            content_other: String::new(),
            org_name: "中国五冶集团有限公司".into(),
            project_name: "示例工程项目".into(),
            persons: vec!["王建国".into()],
            record_text: "外架立杆缺失".into(),
            opinion: "限期整改".into(),
            rectify: "已整改".into(),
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
            hazards: vec![InspectionHazard {
                id: "h1".into(),
                inspection_id: "ins1".into(),
                sort: 0,
                location: "沸腾炉".into(),
                detail: "外架立杆缺失".into(),
                before_photo: String::new(),
                after_photo: String::new(),
            }],
            sig_off: String::new(),
        }
    }

    #[test]
    fn record_html_keeps_template_grid() {
        let html = build_record_html(&sample());
        // 表宽与左右页边距对齐通知书：8732 twips = 154.02mm，六列宽度按原比例放大
        assert!(html.contains("width:13.19mm"));
        assert!(html.contains("154.02mm"));
        assert!(html.contains("☑日常"));
        assert!(html.contains("外架立杆缺失"));
    }

    #[test]
    fn notice_html_lists_eight_rows() {
        let html = build_notice_html(&sample());
        assert_eq!(html.matches("height:7.62mm").count(), 8);
        assert!(html.contains("最迟2天之内整改完成"));
        // 表宽 = 版心宽（A4 210mm − 左右各 28mm），不再居中缩一圈
        assert!(html.contains("margin: 19mm 28mm"));
        assert!(html.contains("154.02mm"));
    }

    #[test]
    fn reply_html_clones_items() {
        let mut ins = sample();
        ins.hazards.push(InspectionHazard {
            id: "h2".into(),
            inspection_id: "ins1".into(),
            sort: 1,
            location: "水泵房".into(),
            detail: "电缆沟缺少防护".into(),
            before_photo: String::new(),
            after_photo: String::new(),
        });
        let html = build_reply_html(&ins);
        assert!(html.contains("1、外架立杆缺失"));
        assert!(html.contains("2、电缆沟缺少防护"));
        assert!(html.contains("整改前照片"));
        assert!(html.contains("margin: 19mm 28mm"));
        assert!(html.contains("154.02mm"));
    }

    /// 人工比对版式用：把三份样张的 HTML 与 PDF 落到 %TEMP%\inspect_dump\
    #[test]
    #[ignore]
    fn dump_sample_pdfs() {
        let dir = std::env::temp_dir().join("inspect_dump");
        std::fs::create_dir_all(&dir).unwrap();
        let logo = include_bytes!("../assets/penalty/word/media/image1.png");
        let url = crate::penaltydoc::png_data_url(logo);
        let mut ins = sample();
        ins.photos = vec![url.clone(), url.clone()];
        for h in &mut ins.hazards {
            h.before_photo = url.clone();
            h.after_photo = url.clone();
        }
        for kind in crate::inspectdoc::KINDS {
            std::fs::write(
                dir.join(format!("pdf_{kind}.html")),
                build_html(&ins, kind),
            )
            .unwrap();
            let path = export(&ins, kind, &dir, &[]).unwrap();
            println!("{}", path.display());
        }
    }
}