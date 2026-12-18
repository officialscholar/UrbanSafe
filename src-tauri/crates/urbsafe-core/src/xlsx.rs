//! Excel（.xlsx）批量导入
//!
//! 现场习惯先在 Excel 里把人员 / 班组 / 单位排成表，再一次性录进来。
//! 这里只做一件事：把工作簿读成 `pack` 那套结构（OrgPack / PersonPack / CrewPack），
//! 然后交给 `pack::import_json` 走同一套 upsert + 试运行 + 报告，不另写一套落库逻辑。
//!
//! 约定：
//! * 工作表名认「参建单位 / 人员 / 班组」，认不出的表整张跳过；
//! * 第一行是表头，按中文别名匹配（见 `header_key`），列顺序随意，多余的列不理；
//! * 空行跳过；没有「姓名」这种必填项的行走不进（report 里会记一条）。

use std::io::Cursor;

use calamine::{Data, Reader, Xlsx};

use crate::db::{AppError, Result};
use crate::pack::{CrewPack, OrgPack, PersonPack};

/// 三张表分别对应哪个 pack 结构
#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Org,
    Person,
    Crew,
}

fn kind_of(sheet: &str) -> Option<Kind> {
    let s = sheet.trim();
    if s.contains("单位") || s.contains("参建") {
        Some(Kind::Org)
    } else if s.contains("人员") || s.contains("名册") {
        Some(Kind::Person)
    } else if s.contains("班组") || s.contains("队伍") {
        Some(Kind::Crew)
    } else {
        None
    }
}

/// 表头单元格 → 内部字段名。别名按现场的叫法给全一点，认不出就返回空。
fn header_key(kind: Kind, raw: &str) -> &'static str {
    let h = raw.trim().replace([' ', '\u{3000}'], "");
    let h = h.trim_matches(|c: char| c == '*' || c == '（' || c == '）' || c == '(' || c == ')');
    match kind {
        Kind::Org => match h {
            "名称" | "单位名称" | "单位" | "参建单位" => "name",
            "类别" | "性质" | "单位类别" | "类型" => "kind",
            "联系人" | "负责人" => "contact",
            "电话" | "联系电话" | "手机" | "手机号" | "联系方式" => "phone",
            "资质" | "资质等级" | "资质类别" => "qualification",
            "安许证号" | "安全生产许可证号" | "许可证号" => "licenseNo",
            "安许证有效期" | "有效期" | "证照有效期" => "licenseExpire",
            "业务范围" | "经营范围" | "供什么" | "施工内容" => "businessScope",
            _ => "",
        },
        Kind::Person => match h {
            "姓名" | "名字" => "name",
            "单位" | "所属单位" | "单位名称" => "orgName",
            "岗位" | "职务" | "角色" | "岗位工种" => "role",
            "电话" | "联系电话" | "手机" | "手机号" => "phone",
            "身份证号" | "身份证号码" | "身份证" => "idCardNo",
            "身份证地址" | "家庭住址" | "住址" => "idAddress",
            "年龄" => "age",
            "民族" => "ethnicity",
            "证书类型" | "证书类别" => "certType",
            "证书编号" | "证号" | "证书号" => "certNo",
            "证书有效期" | "有效期" => "certExpire",
            "工种" | "专业" | "工种专业" => "trade",
            "进场日期" | "入场日期" => "entryDate",
            "状态" | "在场状态" | "是否在场" => "status",
            _ => "",
        },
        Kind::Crew => match h {
            "班组名称" | "名称" | "班组" => "name",
            "工种" | "类别" | "班组类别" | "专业" => "trade",
            "所属单位" | "单位" | "单位名称" => "orgName",
            "负责人" | "班组长" | "组长" => "leader",
            "电话" | "联系电话" | "手机" | "手机号" => "phone",
            "人数" | "总人数" | "当前人数" => "headcount",
            "进场日期" | "入场日期" => "entryDate",
            "状态" | "在场状态" => "status",
            _ => "",
        },
    }
}

/// 单元格 → 文本。数字不带多余的 .0，日期单元格按 1900 序列号换成 yyyy-mm-dd。
fn cell_text(cell: &Data) -> String {
    match cell {
        Data::Empty => String::new(),
        Data::String(s) => s.trim().to_string(),
        Data::Int(i) => i.to_string(),
        Data::Float(f) => {
            if (f.fract()).abs() < 1e-9 {
                format!("{}", *f as i64)
            } else {
                let s = format!("{f:.4}");
                s.trim_end_matches('0').trim_end_matches('.').to_string()
            }
        }
        Data::Bool(b) => {
            if *b {
                "是".into()
            } else {
                "否".into()
            }
        }
        Data::DateTime(d) => {
            let serial = d.as_f64();
            // 0 < serial < 1 是纯时间，当日期没意义，退回原数值
            if serial >= 1.0 {
                serial_to_date(serial)
            } else {
                format!("{serial}")
            }
        }
        Data::DateTimeIso(s) | Data::DurationIso(s) => s.trim().to_string(),
        Data::Error(_) => String::new(),
    }
}

/// Excel 1900 日期系统：序列号 1 = 1900-01-01，且它认为 1900 是闰年（多出 1900-02-29），
/// 所以 1900-03-01（序列号 61）之后的日期按 1899-12-30 起算。
fn serial_to_date(serial: f64) -> String {
    let n = serial.floor() as i64;
    // 1899-12-30 是 Excel 的第 0 天，1970-01-01 是第 25569 天。
    // 但 Excel 认为 1900-02-29 存在（序列号 60），60 之前的日期要多补一天才对得上。
    let days = if n < 61 { n - 25_568 } else { n - 25_569 };
    let (y, m, d) = civil_from_days(days);
    format!("{y:04}-{m:02}-{d:02}")
}

/// 1970-01-01 起的天数 → 年月日（Howard Hinnant 的 civil_from_days）
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// 读工作簿，拆成三张台账。认不出的表直接跳过（不报错，模板里常带说明页）。
pub fn parse(bytes: &[u8]) -> Result<(Vec<OrgPack>, Vec<PersonPack>, Vec<CrewPack>)> {
    let mut wb: Xlsx<Cursor<Vec<u8>>> = calamine::open_workbook_from_rs(Cursor::new(bytes.to_vec()))
        .map_err(|e| AppError::Invalid(format!("这个文件读不开，确认是 .xlsx（不是 .xls）：{e}")))?;

    let mut orgs: Vec<OrgPack> = Vec::new();
    let mut persons: Vec<PersonPack> = Vec::new();
    let mut crews: Vec<CrewPack> = Vec::new();
    let mut hit = 0;

    for sheet in wb.sheet_names().to_vec() {
        let Some(kind) = kind_of(&sheet) else {
            continue;
        };
        let Ok(range) = wb.worksheet_range(&sheet) else {
            continue;
        };
        let mut rows = range.rows();
        let Some(head) = rows.next() else { continue };
        // 表头 → 列号
        let mut cols: Vec<(usize, &'static str)> = Vec::new();
        for (i, cell) in head.iter().enumerate() {
            let key = header_key(kind, &cell_text(cell));
            if !key.is_empty() && !cols.iter().any(|(_, k)| *k == key) {
                cols.push((i, key));
            }
        }
        if cols.is_empty() {
            continue;
        }
        hit += 1;

        for row in rows {
            let get = |key: &str| -> String {
                cols.iter()
                    .find(|(_, k)| *k == key)
                    .map(|(i, _)| row.get(*i).map(cell_text).unwrap_or_default())
                    .unwrap_or_default()
            };
            let name = get("name");
            if name.is_empty() {
                continue;
            }
            match kind {
                Kind::Org => orgs.push(OrgPack {
                    name,
                    kind: get("kind"),
                    contact: get("contact"),
                    phone: get("phone"),
                    qualification: get("qualification"),
                    license_no: get("licenseNo"),
                    license_expire: get("licenseExpire"),
                    business_scope: get("businessScope"),
                }),
                Kind::Person => persons.push(PersonPack {
                    name,
                    org_name: get("orgName"),
                    role: get("role"),
                    phone: get("phone"),
                    id_card_no: get("idCardNo"),
                    id_address: get("idAddress"),
                    age: {
                        let a = get("age");
                        let n: i64 = a.parse().unwrap_or(0);
                        if n > 0 {
                            Some(n)
                        } else {
                            None
                        }
                    },
                    ethnicity: get("ethnicity"),
                    cert_type: get("certType"),
                    dept: get("dept"),
                    dept_id: get("deptId"),
                    cert_no: get("certNo"),
                    cert_expire: get("certExpire"),
                    trade: get("trade"),
                    entry_date: get("entryDate"),
                    status: get("status"),
                }),
                Kind::Crew => crews.push(CrewPack {
                    name,
                    trade: get("trade"),
                    org_name: get("orgName"),
                    leader: get("leader"),
                    phone: get("phone"),
                    headcount: {
                        let n: i64 = get("headcount").parse().unwrap_or(0);
                        if n > 0 {
                            Some(n)
                        } else {
                            None
                        }
                    },
                    entry_date: get("entryDate"),
                    status: get("status"),
                }),
            }
        }
    }

    if hit == 0 {
        return Err(AppError::Invalid(
            "没找到能认的工作表：请把表名写成「参建单位」「人员」「班组」其中一个（表头第一行要有中文列名）"
                .into(),
        ));
    }
    if orgs.is_empty() && persons.is_empty() && crews.is_empty() {
        return Err(AppError::Invalid("表里只有表头，没有数据行".into()));
    }
    Ok((orgs, persons, crews))
}

/* ============================ 导入模板 ============================ */

const HEAD_ORG: [&str; 8] = [
    "单位名称",
    "类别",
    "业务范围",
    "联系人",
    "联系电话",
    "资质等级",
    "安全生产许可证号",
    "安许证有效期",
];
const SAMPLE_ORG: [&str; 8] = [
    "四川某某劳务有限公司",
    "分包",
    "主体结构劳务、模板脚手架搭设",
    "李建国",
    "13900000000",
    "模板脚手架专业承包",
    "（川）JZ安许证字[2026]001234",
    "2027-01-20",
];
const HEAD_PERSON: [&str; 14] = [
    "姓名", "所属单位", "岗位", "联系电话", "身份证号", "身份证地址", "年龄", "民族", "证书类型",
    "证书编号", "证书有效期", "工种", "进场日期", "状态",
];
const SAMPLE_PERSON: [&str; 14] = [
    "张三",
    "四川某某劳务有限公司",
    "木工",
    "13900000001",
    "510902199001011234",
    "四川省示例市船山区某某路 1 号",
    "36",
    "汉族",
    "特种作业操作证",
    "T510902199001011234",
    "2028-05-31",
    "木工",
    "2026-12-01",
    "在场",
];
const HEAD_CREW: [&str; 8] = [
    "班组名称",
    "工种",
    "所属单位",
    "负责人",
    "联系电话",
    "总人数",
    "进场日期",
    "状态",
];
const SAMPLE_CREW: [&str; 8] = [
    "木工一班",
    "木工",
    "四川某某劳务有限公司",
    "王强",
    "13900000002",
    "32",
    "2026-12-01",
    "在场",
];

/// 生成导入模板：三张表都带表头和一行示例，另附一张「填写说明」。
pub fn template() -> Vec<u8> {
    let sheets = [
        ("参建单位", HEAD_ORG.to_vec(), SAMPLE_ORG.to_vec()),
        ("人员", HEAD_PERSON.to_vec(), SAMPLE_PERSON.to_vec()),
        ("班组", HEAD_CREW.to_vec(), SAMPLE_CREW.to_vec()),
    ];

    let mut files: Vec<(String, Vec<u8>)> = Vec::new();
    files.push((
        "[Content_Types].xml".into(),
        content_types(sheets.len()).into_bytes(),
    ));
    files.push(("_rels/.rels".into(), root_rels().into_bytes()));
    files.push(("xl/workbook.xml".into(), workbook_xml(&sheets).into_bytes()));
    files.push(("xl/styles.xml".into(), styles_xml().as_bytes().to_vec()));
    files.push((
        "xl/_rels/workbook.xml.rels".into(),
        workbook_rels(sheets.len()).into_bytes(),
    ));
    for (i, (_, head, sample)) in sheets.iter().enumerate() {
        files.push((
            format!("xl/worksheets/sheet{}.xml", i + 1),
            sheet_xml(head, sample).into_bytes(),
        ));
    }
    files.push((
        "xl/worksheets/sheet4.xml".into(),
        note_sheet_xml().into_bytes(),
    ));
    // 复用 docx 那个「只存储不压缩」的 zip 写入器，Excel 照样认
    crate::penaltydoc::zip(&files)
}

/// 「一行一条、列固定」的通用模板：一张数据表 + 一张「填写说明」。
/// 危大工程台账这类批量录入复用它，不另外写一套 xlsx 拼装。
pub fn simple_template(
    sheet: &str,
    head: &[&str],
    rows: &[Vec<String>],
    widths: &[f64],
    notes: &[&str],
) -> Vec<u8> {
    let sheets = [(sheet, head.to_vec(), Vec::new())];
    let mut files: Vec<(String, Vec<u8>)> = Vec::new();
    files.push(("[Content_Types].xml".into(), content_types(2).into_bytes()));
    files.push(("_rels/.rels".into(), root_rels().into_bytes()));
    files.push(("xl/workbook.xml".into(), workbook_xml(&sheets).into_bytes()));
    files.push(("xl/styles.xml".into(), styles_xml().as_bytes().to_vec()));
    files.push((
        "xl/_rels/workbook.xml.rels".into(),
        workbook_rels(1).into_bytes(),
    ));
    files.push((
        "xl/worksheets/sheet1.xml".into(),
        data_sheet_xml(head, rows, widths).into_bytes(),
    ));
    let note_rows: String = notes
        .iter()
        .enumerate()
        .map(|(i, line)| row_xml(i + 1, &[line], i == 0))
        .collect();
    files.push((
        "xl/worksheets/sheet2.xml".into(),
        format!(
            r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols><col min="1" max="1" width="100" customWidth="1"/></cols><sheetData>{note_rows}</sheetData></worksheet>"#
        )
        .into_bytes(),
    ));
    crate::penaltydoc::zip(&files)
}

fn row_xml_dyn(row_no: usize, cells: &[String], bold: bool) -> String {
    let mut out = String::new();
    for (c, text) in cells.iter().enumerate() {
        let style = if bold { r#" s="1""# } else { "" };
        out.push_str(&format!(
            "<c r=\"{}{}\" t=\"inlineStr\"{style}><is><t xml:space=\"preserve\">{}</t></is></c>",
            col_name(c),
            row_no,
            esc(text)
        ));
    }
    format!("<row r=\"{row_no}\">{out}</row>")
}

fn data_sheet_xml(head: &[&str], rows: &[Vec<String>], widths: &[f64]) -> String {
    let cols: String = (0..head.len())
        .map(|i| {
            let w = widths.get(i).copied().unwrap_or(18.0);
            format!(
                "<col min=\"{}\" max=\"{}\" width=\"{w}\" customWidth=\"1\"/>",
                i + 1,
                i + 1
            )
        })
        .collect();
    let mut body = row_xml(1, head, true);
    for (i, row) in rows.iter().enumerate() {
        body.push_str(&row_xml_dyn(i + 2, row, false));
    }
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols>{cols}</cols><sheetData>{body}</sheetData></worksheet>"#
    )
}

fn esc(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn styles_xml() -> &'static str {
    // 两个 cellXfs：0 常规、1 加粗表头。缺了 styles.xml，openpyxl / 部分 Excel 会报
    // 「style_id 越界」或干脆打不开（s="1" 指向不存在的样式表）。
    r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="宋体"/></font><font><b/><sz val="11"/><name val="宋体"/></font></fonts><fills count="1"><fill><patternFill patternType="none"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="常规" xfId="0" builtinId="0"/></cellStyles></styleSheet>"#
}

fn content_types(sheet_count: usize) -> String {
    let sheets: String = (1..=sheet_count)
        .map(|i| {
            format!(
                "<Override PartName=\"/xl/worksheets/sheet{i}.xml\" \
                 ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml\"/>"
            )
        })
        .collect();
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>{sheets}</Types>"#
    )
}

fn root_rels() -> String {
    r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>"#
        .to_string()
}

fn workbook_xml(sheets: &[(&str, Vec<&str>, Vec<&str>)]) -> String {
    let mut body = String::new();
    for (i, (name, _, _)) in sheets.iter().enumerate() {
        body.push_str(&format!(
            "<sheet name=\"{}\" sheetId=\"{}\" r:id=\"rId{}\"/>",
            esc(name),
            i + 1,
            i + 1
        ));
    }
    // 说明页排在最后
    body.push_str(&format!(
        "<sheet name=\"填写说明\" sheetId=\"{}\" r:id=\"rId{}\"/>",
        sheets.len() + 1,
        sheets.len() + 1
    ));
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>{body}</sheets></workbook>"#
    )
}

fn workbook_rels(sheet_count: usize) -> String {
    let mut body = String::new();
    for i in 1..=sheet_count + 1 {
        body.push_str(&format!(
            "<Relationship Id=\"rId{i}\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet\" Target=\"worksheets/sheet{i}.xml\"/>"
        ));
    }
    body.push_str(&format!(
        "<Relationship Id=\"rId{}\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles\" Target=\"styles.xml\"/>",
        sheet_count + 2
    ));
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">{body}</Relationships>"#
    )
}

fn col_name(mut i: usize) -> String {
    let mut s = String::new();
    loop {
        s.insert(0, (b'A' + (i % 26) as u8) as char);
        if i < 26 {
            break;
        }
        i = i / 26 - 1;
    }
    s
}

fn row_xml(row_no: usize, cells: &[&str], bold: bool) -> String {
    let mut out = String::new();
    for (c, text) in cells.iter().enumerate() {
        let style = if bold { r#" s="1""# } else { "" };
        out.push_str(&format!(
            "<c r=\"{}{}\" t=\"inlineStr\"{style}><is><t xml:space=\"preserve\">{}</t></is></c>",
            col_name(c),
            row_no,
            esc(text)
        ));
    }
    format!("<row r=\"{row_no}\">{out}</row>")
}

fn sheet_xml(head: &[&str], sample: &[&str]) -> String {
    let cols: String = (0..head.len())
        .map(|i| format!("<col min=\"{}\" max=\"{}\" width=\"18\" customWidth=\"1\"/>", i + 1, i + 1))
        .collect();
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols>{cols}</cols><sheetData>{}{}</sheetData></worksheet>"#,
        row_xml(1, head, true),
        row_xml(2, sample, false)
    )
}

fn note_sheet_xml() -> String {
    let lines = [
        "填写说明",
        "1. 表名保留「参建单位」「人员」「班组」，认不出的表会被跳过。",
        "2. 第一行是列名，列顺序随意、多余的列不理；示例那一行请删掉再填。",
        "3. 姓名 / 单位名称 / 班组名称 是必填项，空的行走不进。",
        "4. 日期统一写 2026-12-01 这种格式；身份证号请把单元格设成「文本」，避免变成科学计数。",
        "5. 导入时先试运行，看一眼新增 / 更新多少条，再执行导入。",
    ];
    let rows: String = lines
        .iter()
        .enumerate()
        .map(|(i, line)| row_xml(i + 1, &[line], i == 0))
        .collect();
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols><col min="1" max="1" width="90" customWidth="1"/></cols><sheetData>{rows}</sheetData></worksheet>"#
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn template_parses_back_into_three_sheets() {
        let bytes = template();
        // 自己产出的模板必须能被自己读回来（三张表各 1 行示例）
        let (orgs, persons, crews) = parse(&bytes).expect("模板应能解析");
        assert_eq!(orgs.len(), 1);
        assert_eq!(persons.len(), 1);
        assert_eq!(crews.len(), 1);
        assert_eq!(orgs[0].name, "四川某某劳务有限公司");
        assert_eq!(persons[0].age, Some(36));
        assert_eq!(crews[0].headcount, Some(32));
    }

    #[test]
    fn serial_date_matches_excel() {
        assert_eq!(serial_to_date(46023.0), "2026-01-01");
        assert_eq!(serial_to_date(1.0), "1900-01-01");
    }
}