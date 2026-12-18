//! 危大工程台账（基础数据 → 危大工程）
//!
//! 依据：住建部令第 37 号、建办质〔2018〕31 号 附件 1／附件 2；
//! 川建行规〔2026〕6 号 附件 1／附件 2（四川实施细则，条目带「川」标记）。
//!
//! 判定规则**只在这里写一份**：前端从 `standards()` 拿规则做即时预览，
//! 保存时后端再算一遍并存快照（两边同一份 JSON 规则，不各写一套门槛）。
//!
//! 三级结论：
//!   * `none`   —— 未落入危大范围；
//!   * `danger` —— 危大工程（需专项方案、审核、总监审查、交底、验收）；
//!   * `over`   —— 超过一定规模的危大工程（还需专家论证）。
//!
//! 内置 32 条不入库（改条文就改代码，跟着版本走）；用户自建的分部分项存 `hw_def`，
//! 自建条目没有国标门槛，由用户人工定级并在台账里注明。

use std::collections::{BTreeMap, HashMap};

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

use crate::db::{new_id, AppError, Result};

/* ============================ 规则模型 ============================ */

/// 一个参数：数值或勾选（勾选存 0/1，两边算法一致，不用再区分类型）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParamSpec {
    pub key: String,
    pub label: String,
    #[serde(default)]
    pub unit: String,
    /// num | bool
    #[serde(default = "kind_num")]
    pub kind: String,
    #[serde(default)]
    pub hint: String,
}

fn kind_num() -> String {
    "num".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Cond {
    pub key: String,
    /// >= | > | <= | <
    pub op: String,
    pub value: f64,
}

/// 判据：一律 / 无 / 任一阈值 / 任一勾选 / 全部成立 / 任一成立
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Rule {
    /// 一律：采用该工艺或涉及该对象即成立
    Always,
    /// 无对应条目（超危大里的「—」）
    Never,
    Any { cond: Vec<Cond> },
    FlagAny { keys: Vec<String> },
    AllOf { of: Vec<Rule> },
    AnyOf { of: Vec<Rule> },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StdItem {
    pub code: String,
    pub cat: String,
    pub name: String,
    /// 「川」= 仅四川省内适用
    #[serde(default)]
    pub region: String,
    pub basis: String,
    pub params: Vec<ParamSpec>,
    pub danger: Rule,
    pub over: Rule,
    #[serde(default)]
    pub note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Category {
    pub id: String,
    pub label: String,
    #[serde(default)]
    pub hint: String,
}

/* ============================ 内置判据（8 类 32 条） ============================ */

pub fn categories() -> Vec<Category> {
    [
        ("基坑", "基坑工程", "土方开挖、支护、降水"),
        ("模板", "模板工程及支撑体系", "工具式模板、混凝土模板支撑、承重支撑"),
        ("起重", "起重吊装及安装拆卸", "非常规吊装、起重机械安装拆卸"),
        ("脚手架", "脚手架工程", "落地式、附着式、悬挑式、吊篮、操作平台"),
        ("边坡", "边坡工程（川）", "岩质 / 土质挖方边坡、路堤边坡"),
        ("拆除", "拆除工程", "影响他人安全的拆除、特殊建构筑物"),
        ("暗挖", "暗挖工程", "矿山法、盾构法、顶管法隧道及洞室"),
        ("其它", "其它", "幕墙、钢结构、网架、人工挖孔桩、水下作业等"),
    ]
    .iter()
    .map(|(id, label, hint)| Category {
        id: id.to_string(),
        label: label.to_string(),
        hint: hint.to_string(),
    })
    .collect()
}

fn p(key: &str, label: &str, unit: &str, hint: &str) -> ParamSpec {
    ParamSpec {
        key: key.into(),
        label: label.into(),
        unit: unit.into(),
        kind: "num".into(),
        hint: hint.into(),
    }
}

fn flag(key: &str, label: &str) -> ParamSpec {
    ParamSpec {
        key: key.into(),
        label: label.into(),
        unit: String::new(),
        kind: "bool".into(),
        hint: String::new(),
    }
}

fn any(cond: Vec<(&str, &str, f64)>) -> Rule {
    Rule::Any {
        cond: cond
            .into_iter()
            .map(|(key, op, value)| Cond {
                key: key.into(),
                op: op.into(),
                value,
            })
            .collect(),
    }
}

fn flags(keys: &[&str]) -> Rule {
    Rule::FlagAny {
        keys: keys.iter().map(|k| k.to_string()).collect(),
    }
}

fn item(
    code: &str,
    cat: &str,
    name: &str,
    region: &str,
    basis: &str,
    params: Vec<ParamSpec>,
    danger: Rule,
    over: Rule,
    note: &str,
) -> StdItem {
    StdItem {
        code: code.into(),
        cat: cat.into(),
        name: name.into(),
        region: region.into(),
        basis: basis.into(),
        params,
        danger,
        over,
        note: note.into(),
    }
}

/// 8 类 32 条（A 基坑 / B 模板 / C 起重 / D 脚手架 / E 边坡 / F 拆除 / G 暗挖 / H 其它）
pub fn standards() -> Vec<StdItem> {
    vec![
        item(
            "A-01", "基坑", "基坑（槽）土方开挖、支护、降水", "", "附1一／附2一",
            vec![p("depth", "开挖深度", "m", "自地面算至坑底")],
            any(vec![("depth", ">=", 3.0)]),
            any(vec![("depth", ">=", 5.0)]),
            "深度含 3 m / 5 m 本身",
        ),
        item(
            "A-02", "基坑", "环境复杂型浅基坑（同上工艺）", "", "附1一",
            vec![
                p("depth", "开挖深度", "m", "小于 3 m 才走这一条"),
                flag("geo", "地质条件复杂"),
                flag("env", "周边环境复杂"),
                flag("pipe", "地下管线复杂"),
                flag("adjacent", "影响毗邻建构筑物安全"),
            ],
            Rule::AllOf {
                of: vec![any(vec![("depth", "<", 3.0)]), flags(&["geo", "env", "pipe", "adjacent"])],
            },
            Rule::Never,
            "深度不足 3 m，但环境复杂仍属危大；超危大范围无对应条目",
        ),
        item(
            "B-01", "模板", "工具式模板（滑模、爬模、飞模、隧道模，川含挂篮）", "川", "附1二／附2二；川附1二／川附2二",
            vec![],
            Rule::Always,
            Rule::Always,
            "采用即危大，且列入即须专家论证",
        ),
        item(
            "B-02", "模板", "混凝土模板支撑", "", "附1二／附2二",
            vec![
                p("height", "支撑高度", "m", "搭设高度"),
                p("span", "跨度", "m", "支撑架跨度"),
                p("totalLoad", "总荷载", "kN/m²", "施工总荷载设计值"),
                p("lineLoad", "集中线荷载", "kN/m", "梁底线荷载设计值"),
            ],
            any(vec![
                ("height", ">=", 5.0),
                ("span", ">=", 10.0),
                ("totalLoad", ">=", 10.0),
                ("lineLoad", ">=", 15.0),
            ]),
            any(vec![
                ("height", ">=", 8.0),
                ("span", ">=", 18.0),
                ("totalLoad", ">=", 15.0),
                ("lineLoad", ">=", 20.0),
            ]),
            "四项门槛任一达到即成立",
        ),
        item(
            "B-03", "模板", "高 > 水平投影宽度且独立无联系的支撑", "", "附1二",
            vec![
                p("height", "支撑高度", "m", ""),
                p("width", "水平投影宽度", "m", ""),
                flag("independent", "独立无联系且高 > 水平投影宽"),
            ],
            flags(&["independent"]),
            Rule::Never,
            "无法用单一数字判，勾选成立即危大",
        ),
        item(
            "B-04", "模板", "承重支撑体系（钢结构安装等满堂支撑）", "", "附1二／附2二",
            vec![p("pointLoad", "单点集中荷载", "kN", "")],
            Rule::Always,
            any(vec![("pointLoad", ">=", 7.0)]),
            "一律危大；单点集中荷载 ≥ 7 kN 升超危大",
        ),
        item(
            "C-01", "起重", "非常规起重设备、方法的吊装", "", "附1三／附2三",
            vec![p("weight", "单件起吊重量", "kN", "")],
            any(vec![("weight", ">=", 10.0)]),
            any(vec![("weight", ">=", 100.0)]),
            "",
        ),
        item(
            "C-02", "起重", "采用起重机械进行安装的工程", "", "附1三",
            vec![],
            Rule::Always,
            Rule::Never,
            "只到危大，不需专家论证",
        ),
        item(
            "C-03", "起重", "起重机械安装、拆卸", "", "附1三／附2三",
            vec![
                p("capacity", "额定起重量", "kN", ""),
                p("totalHeight", "起重机械总高", "m", ""),
                p("baseElev", "基础标高", "m", ""),
            ],
            Rule::Always,
            any(vec![
                ("capacity", ">=", 300.0),
                ("totalHeight", ">=", 200.0),
                ("baseElev", ">=", 200.0),
            ]),
            "",
        ),
        item(
            "D-01", "脚手架", "落地式钢管脚手架（含采光井、电梯井）", "", "附1四／附2四",
            vec![p("height", "搭设高度", "m", "")],
            any(vec![("height", ">=", 24.0)]),
            any(vec![("height", ">=", 50.0)]),
            "",
        ),
        item(
            "D-02", "脚手架", "附着式升降脚手架、升降操作平台", "", "附1四／附2四",
            vec![p("liftHeight", "提升高度", "m", "")],
            Rule::Always,
            any(vec![("liftHeight", ">=", 150.0)]),
            "",
        ),
        item(
            "D-03", "脚手架", "悬挑式脚手架", "", "附1四／附2四",
            vec![p("segment", "分段高度", "m", "")],
            Rule::Always,
            any(vec![("segment", ">=", 20.0)]),
            "",
        ),
        item("D-04", "脚手架", "高处作业吊篮", "", "附1四", vec![], Rule::Always, Rule::Never, ""),
        item("D-05", "脚手架", "卸料平台、操作平台", "", "附1四", vec![], Rule::Always, Rule::Never, ""),
        item("D-06", "脚手架", "异型脚手架", "", "附1四", vec![], Rule::Always, Rule::Never, ""),
        item(
            "E-01", "边坡", "岩质挖方边坡", "川", "川附1五／川附2五",
            vec![p("height", "边坡高度", "m", "")],
            any(vec![("height", ">", 15.0)]),
            any(vec![("height", ">", 30.0)]),
            "仅四川省内适用",
        ),
        item(
            "E-02", "边坡", "土质挖方边坡、路堤边坡", "川", "川附1五／川附2五",
            vec![
                p("height", "边坡高度", "m", ""),
                flag("geo", "不良地质地段"),
                flag("special", "特殊岩土地段"),
            ],
            Rule::AnyOf {
                of: vec![any(vec![("height", ">", 10.0)]), flags(&["geo", "special"])],
            },
            any(vec![("height", ">", 20.0)]),
            "仅四川省内适用",
        ),
        item(
            "F-01", "拆除", "影响行人、交通、电力、通讯等设施或毗邻建构筑物安全的拆除", "", "附1五",
            vec![],
            Rule::Always,
            Rule::Never,
            "",
        ),
        item(
            "F-02", "拆除", "码头、桥梁、高架、烟囱、水塔；有毒有害、易燃易爆等特殊建构筑物", "", "附1五／附2五",
            vec![],
            Rule::Always,
            Rule::Always,
            "对象触发，一律升超危大",
        ),
        item(
            "F-03", "拆除", "文保建筑、优秀历史建筑、历史文化风貌区影响范围内", "", "附1五／附2五",
            vec![],
            Rule::Always,
            Rule::Always,
            "对象触发，一律升超危大",
        ),
        item(
            "G-01", "暗挖", "矿山法、盾构法、顶管法隧道及洞室", "", "附1六／附2六",
            vec![],
            Rule::Always,
            Rule::Always,
            "列入即须专家论证",
        ),
        item(
            "H-01", "其它", "建筑幕墙安装", "", "附1七／附2七",
            vec![p("height", "施工高度", "m", "")],
            Rule::Always,
            any(vec![("height", ">=", 50.0)]),
            "",
        ),
        item(
            "H-02", "其它", "钢结构安装", "", "附1七／附2七",
            vec![p("span", "跨度", "m", "")],
            Rule::Always,
            any(vec![("span", ">=", 36.0)]),
            "",
        ),
        item(
            "H-03", "其它", "网架、索膜结构安装", "", "附1七／附2七",
            vec![p("span", "跨度", "m", "")],
            Rule::Always,
            any(vec![("span", ">=", 60.0)]),
            "",
        ),
        item(
            "H-04", "其它", "人工挖孔桩", "", "附1七／附2七",
            vec![p("depth", "桩孔深度", "m", "")],
            Rule::Always,
            any(vec![("depth", ">=", 16.0)]),
            "",
        ),
        item("H-05", "其它", "水下作业", "", "附1七／附2七", vec![], Rule::Always, Rule::Always, ""),
        item("H-06", "其它", "装配式混凝土预制构件安装", "", "附1七", vec![], Rule::Always, Rule::Never, ""),
        item(
            "H-07", "其它", "四新技术（影响安全且无国家、行业、地方标准）", "", "附1七／附2七",
            vec![],
            Rule::Always,
            Rule::Always,
            "列入即须专家论证",
        ),
        item(
            "H-08", "其它", "大体积混凝土双层或多层钢筋绑扎", "川", "川附1八",
            vec![],
            Rule::Always,
            Rule::Never,
            "仅四川省内适用",
        ),
        item(
            "H-09", "其它", "便桥、临时码头", "川", "川附1八",
            vec![],
            Rule::Always,
            Rule::Never,
            "仅四川省内适用",
        ),
        item(
            "H-10", "其它", "含有限空间作业的分部分项工程", "川", "川附1八",
            vec![],
            Rule::Always,
            Rule::Never,
            "仅四川省内适用",
        ),
        item(
            "H-11", "其它", "大型结构整体顶升、平移、转体", "", "附2七",
            vec![p("weight", "顶升 / 平移重量", "kN", "")],
            any(vec![("weight", ">=", 1000.0)]),
            any(vec![("weight", ">=", 1000.0)]),
            "国标附1未列：≥1000 kN 直接按超危大，不足则建议归口 B-04／H-02／H-07",
        ),
    ]
}

/* ============================ 判定 ============================ */

/// 判定结果：等级 + 命中说明（存快照，导出时直接写）
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Verdict {
    pub level: String,
    pub reasons: Vec<String>,
}

fn fmt_num(v: f64) -> String {
    if (v - v.round()).abs() < 1e-9 {
        format!("{}", v.round() as i64)
    } else {
        format!("{v:.2}")
    }
}

fn lookup<'a>(specs: &'a [ParamSpec], key: &str) -> Option<&'a ParamSpec> {
    specs.iter().find(|s| s.key == key)
}

fn eval(rule: &Rule, values: &BTreeMap<String, f64>, specs: &[ParamSpec]) -> (bool, Vec<String>) {
    match rule {
        Rule::Always => (true, vec!["无规模门槛，采用即成立（一律）".into()]),
        Rule::Never => (false, vec![]),
        Rule::Any { cond } => {
            let hits: Vec<String> = cond
                .iter()
                .filter(|c| cond_ok(c, values))
                .map(|c| cond_text(c, values, specs))
                .collect();
            // 一条都没命中时，把最接近的那条念出来，用户知道该往哪儿加参数
            if hits.is_empty() {
                let hint = cond
                    .iter()
                    .map(|c| cond_need(c, specs))
                    .collect::<Vec<_>>()
                    .join("；");
                (false, vec![format!("未达到门槛：{hint}")])
            } else {
                (true, hits)
            }
        }
        Rule::FlagAny { keys } => {
            let hits: Vec<String> = keys
                .iter()
                .filter(|k| values.get(*k).copied().unwrap_or(0.0) > 0.5)
                .map(|k| lookup(specs, k).map(|s| s.label.clone()).unwrap_or_else(|| k.clone()))
                .collect();
            (!hits.is_empty(), hits)
        }
        Rule::AllOf { of } => {
            let mut all = true;
            let mut why = Vec::new();
            for r in of {
                let (ok, mut w) = eval(r, values, specs);
                if !ok {
                    all = false;
                }
                why.append(&mut w);
            }
            (all, why)
        }
        Rule::AnyOf { of } => {
            for r in of {
                let (ok, w) = eval(r, values, specs);
                if ok {
                    return (true, w);
                }
            }
            (false, Vec::new())
        }
    }
}

fn cond_ok(c: &Cond, values: &BTreeMap<String, f64>) -> bool {
    let v = values.get(&c.key).copied().unwrap_or(0.0);
    match c.op.as_str() {
        ">=" => v >= c.value,
        ">" => v > c.value,
        "<=" => v <= c.value,
        "<" => v < c.value,
        _ => (v - c.value).abs() < 1e-9,
    }
}

fn cond_text(c: &Cond, values: &BTreeMap<String, f64>, specs: &[ParamSpec]) -> String {
    let v = values.get(&c.key).copied().unwrap_or(0.0);
    let spec = lookup(specs, &c.key);
    let label = spec.map(|s| s.label.clone()).unwrap_or_else(|| c.key.clone());
    let unit = spec.map(|s| s.unit.clone()).unwrap_or_default();
    format!("{label} {} {}{}", fmt_num(v), fmt_num(c.value), unit)
}

fn cond_need(c: &Cond, specs: &[ParamSpec]) -> String {
    let spec = lookup(specs, &c.key);
    let label = spec.map(|s| s.label.clone()).unwrap_or_else(|| c.key.clone());
    let unit = spec.map(|s| s.unit.clone()).unwrap_or_default();
    format!("{label} {} {}{}", c.op, fmt_num(c.value), unit)
}

/// 对一条内置判据下结论。先判危大，再判是否够超危大（超危大必然先属危大）。
pub fn judge(item: &StdItem, values: &BTreeMap<String, f64>) -> Verdict {
    let (danger, mut why) = eval(&item.danger, values, &item.params);
    if !danger {
        return Verdict {
            level: "none".into(),
            reasons: if why.is_empty() {
                vec!["未落入危大范围".into()]
            } else {
                why
            },
        };
    }
    let (over, mut over_why) = eval(&item.over, values, &item.params);
    why.append(&mut over_why);
    Verdict {
        level: if over { "over".into() } else { "danger".into() },
        reasons: why,
    }
}

/* ============================ 持久化 ============================ */

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HazardWorkDef {
    pub id: String,
    pub project_id: String,
    pub cat: String,
    pub name: String,
    #[serde(default)]
    pub params: Vec<ParamSpec>,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub created_at: String,
    /// 被台账引用的条数（读的时候算）
    #[serde(default)]
    pub used: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HazardWorkDefInput {
    pub id: Option<String>,
    pub project_id: String,
    pub cat: String,
    pub name: String,
    #[serde(default)]
    pub params: Vec<ParamSpec>,
    #[serde(default)]
    pub note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HazardWorkEntry {
    pub id: String,
    pub project_id: String,
    pub cat: String,
    #[serde(default)]
    pub code: String,
    #[serde(default)]
    pub def_id: String,
    pub name: String,
    #[serde(default)]
    pub part: String,
    #[serde(default)]
    pub params: BTreeMap<String, f64>,
    /// 自定义参数的单位（键与 params 对齐，如 `x_提升重量` → `t`）；内置参数的单位来自判据
    #[serde(default)]
    pub units: BTreeMap<String, String>,
    pub level: String,
    #[serde(default)]
    pub reasons: Vec<String>,
    #[serde(default)]
    pub basis: String,
    /// 自建分部分项：等级由人定，不走国标判据
    #[serde(default)]
    pub manual: bool,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HazardWorkInput {
    pub id: Option<String>,
    pub project_id: String,
    pub cat: String,
    #[serde(default)]
    pub code: String,
    #[serde(default)]
    pub def_id: String,
    pub name: String,
    #[serde(default)]
    pub part: String,
    #[serde(default)]
    pub params: BTreeMap<String, f64>,
    /// 自定义参数的单位，跟着 params 的键走
    #[serde(default)]
    pub units: BTreeMap<String, String>,
    /// 自建条目人工定级：none | danger | over
    #[serde(default)]
    pub manual_level: String,
    #[serde(default)]
    pub note: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HazardWorkStats {
    pub total: i64,
    pub danger: i64,
    pub over: i64,
    /// 需要专家论证（= 超危大）
    pub expert: i64,
    pub by_cat: BTreeMap<String, i64>,
    pub defs: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HazardWorkBootstrap {
    pub categories: Vec<Category>,
    pub standards: Vec<StdItem>,
    pub defs: Vec<HazardWorkDef>,
    pub entries: Vec<HazardWorkEntry>,
    pub stats: HazardWorkStats,
}

/// 本地时间 `YYYY-MM-DD HH:MM:SS`：不引第三方时间库，交给 SQLite 算
fn now_text(conn: &Connection) -> String {
    conn.query_row("SELECT datetime('now','localtime')", params![], |r| r.get(0))
        .unwrap_or_default()
}

fn row_entry(row: &rusqlite::Row<'_>) -> rusqlite::Result<HazardWorkEntry> {
    let params_text: String = row.get(7)?;
    let reasons_text: String = row.get(9)?;
    let units_text: String = row.get(15)?;
    Ok(HazardWorkEntry {
        id: row.get(0)?,
        project_id: row.get(1)?,
        cat: row.get(2)?,
        code: row.get(3)?,
        def_id: row.get(4)?,
        name: row.get(5)?,
        part: row.get(6)?,
        params: serde_json::from_str(&params_text).unwrap_or_default(),
        units: serde_json::from_str(&units_text).unwrap_or_default(),
        level: row.get(8)?,
        reasons: serde_json::from_str(&reasons_text).unwrap_or_default(),
        basis: row.get(10)?,
        manual: row.get::<_, i64>(11)? != 0,
        note: row.get(12)?,
        created_at: row.get(13)?,
        updated_at: row.get(14)?,
    })
}

pub fn list_defs(conn: &Connection, project_id: &str) -> Result<Vec<HazardWorkDef>> {
    let mut stmt = conn.prepare(
        "SELECT d.id, d.project_id, d.cat, d.name, d.params, d.note, d.created_at,
                (SELECT COUNT(*) FROM hw_entry e WHERE e.def_id = d.id) AS used
         FROM hw_def d WHERE d.project_id = ?1 ORDER BY d.cat ASC, d.name ASC",
    )?;
    let rows = stmt.query_map(params![project_id], |row| {
        let params_text: String = row.get(4)?;
        Ok(HazardWorkDef {
            id: row.get(0)?,
            project_id: row.get(1)?,
            cat: row.get(2)?,
            name: row.get(3)?,
            params: serde_json::from_str(&params_text).unwrap_or_default(),
            note: row.get(5)?,
            created_at: row.get(6)?,
            used: row.get(7)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

pub fn list_entries(conn: &Connection, project_id: &str) -> Result<Vec<HazardWorkEntry>> {
    let mut stmt = conn.prepare(
        "SELECT id, project_id, cat, code, def_id, name, part, params, level, reasons,
                basis, manual, note, created_at, updated_at, units
         FROM hw_entry WHERE project_id = ?1
         ORDER BY cat ASC, level DESC, name ASC, id ASC",
    )?;
    let rows = stmt.query_map(params![project_id], row_entry)?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

pub fn stats(conn: &Connection, project_id: &str) -> Result<HazardWorkStats> {
    let entries = list_entries(conn, project_id)?;
    let mut by_cat = BTreeMap::new();
    let (mut danger, mut over) = (0, 0);
    for e in &entries {
        *by_cat.entry(e.cat.clone()).or_insert(0) += 1;
        match e.level.as_str() {
            "over" => over += 1,
            "danger" => danger += 1,
            _ => {}
        }
    }
    let defs: i64 = conn.query_row(
        "SELECT COUNT(*) FROM hw_def WHERE project_id = ?1",
        params![project_id],
        |r| r.get(0),
    )?;
    Ok(HazardWorkStats {
        total: entries.len() as i64,
        danger,
        over,
        expert: over,
        by_cat,
        defs,
    })
}

pub fn bootstrap(conn: &Connection, project_id: &str) -> Result<HazardWorkBootstrap> {
    Ok(HazardWorkBootstrap {
        categories: categories(),
        standards: standards(),
        defs: list_defs(conn, project_id)?,
        entries: list_entries(conn, project_id)?,
        stats: stats(conn, project_id)?,
    })
}

/// 保存一条台账：内置条目由后端按判据算级并存快照，自建条目用人工定级
pub fn save(conn: &Connection, input: &HazardWorkInput) -> Result<HazardWorkEntry> {
    if input.name.trim().is_empty() {
        return Err(AppError::Invalid("分部分项工程名称不能为空".into()));
    }
    if input.cat.trim().is_empty() {
        return Err(AppError::Invalid("请先选工程类型".into()));
    }
    let now = now_text(conn);

    let (level, reasons, basis, manual) = if !input.code.trim().is_empty() {
        let std = standards()
            .into_iter()
            .find(|s| s.code == input.code)
            .ok_or_else(|| AppError::Invalid(format!("没有编号为 {} 的判定条目", input.code)))?;
        let v = judge(&std, &input.params);
        (v.level, v.reasons, std.basis.clone(), false)
    } else {
        let lvl = match input.manual_level.as_str() {
            "danger" | "over" | "none" => input.manual_level.clone(),
            _ => "danger".to_string(),
        };
        let why = if input.manual_level.is_empty() {
            vec!["自建分部分项：国标无对应门槛，按项目判定为危大".to_string()]
        } else {
            vec!["自建分部分项：等级由项目人工判定".to_string()]
        };
        (lvl, why, "项目自定（参照 37 号令）".to_string(), true)
    };

    let id = input.id.clone().unwrap_or_else(|| new_id("hw"));
    let params_text = serde_json::to_string(&input.params).unwrap_or_else(|_| "{}".into());
    let units_text = serde_json::to_string(&input.units).unwrap_or_else(|_| "{}".into());
    let reasons_text = serde_json::to_string(&reasons).unwrap_or_else(|_| "[]".into());

    let exists: i64 = conn.query_row(
        "SELECT COUNT(*) FROM hw_entry WHERE id = ?1",
        params![id],
        |r| r.get(0),
    )?;
    if exists > 0 {
        conn.execute(
            "UPDATE hw_entry SET cat=?1, code=?2, def_id=?3, name=?4, part=?5, params=?6,
                    level=?7, reasons=?8, basis=?9, manual=?10, note=?11, updated_at=?12, units=?13
             WHERE id=?14",
            params![
                input.cat, input.code, input.def_id, input.name.trim(), input.part,
                params_text, level, reasons_text, basis, manual as i64, input.note, now, units_text, id
            ],
        )?;
    } else {
        conn.execute(
            "INSERT INTO hw_entry (id, project_id, cat, code, def_id, name, part, params, level,
                    reasons, basis, manual, note, created_at, updated_at, units)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?14, ?15)",
            params![
                id, input.project_id, input.cat, input.code, input.def_id, input.name.trim(),
                input.part, params_text, level, reasons_text, basis, manual as i64, input.note, now,
                units_text
            ],
        )?;
    }
    get_entry(conn, &id)
}

pub fn get_entry(conn: &Connection, id: &str) -> Result<HazardWorkEntry> {
    let mut stmt = conn.prepare(
        "SELECT id, project_id, cat, code, def_id, name, part, params, level, reasons,
                basis, manual, note, created_at, updated_at, units
         FROM hw_entry WHERE id = ?1",
    )?;
    stmt.query_row(params![id], row_entry)
        .map_err(|_| AppError::NotFound("这条危大工程记录已经不在了".into()))
}

pub fn delete(conn: &Connection, id: &str) -> Result<()> {
    let n = conn.execute("DELETE FROM hw_entry WHERE id = ?1", params![id])?;
    if n == 0 {
        return Err(AppError::NotFound("这条危大工程记录已经不在了".into()));
    }
    Ok(())
}

pub fn save_def(conn: &Connection, input: &HazardWorkDefInput) -> Result<HazardWorkDef> {
    let name = input.name.trim();
    if name.is_empty() {
        return Err(AppError::Invalid("分部分项名称不能为空".into()));
    }
    if input.cat.trim().is_empty() {
        return Err(AppError::Invalid("请先选工程类型".into()));
    }
    // 同类型下重名不许并存，否则台账里两条一模一样的名字，统计会互相打脸
    let dup: i64 = conn.query_row(
        "SELECT COUNT(*) FROM hw_def WHERE project_id = ?1 AND cat = ?2 AND name = ?3 AND id <> ?4",
        params![input.project_id, input.cat, name, input.id.clone().unwrap_or_default()],
        |r| r.get(0),
    )?;
    if dup > 0 {
        return Err(AppError::Invalid(format!("「{name}」这个分部分项已经存在")));
    }
    let params_text = serde_json::to_string(&input.params).unwrap_or_else(|_| "[]".into());
    let id = input.id.clone().unwrap_or_else(|| new_id("hwd"));
    let now = now_text(conn);
    let exists: i64 = conn.query_row(
        "SELECT COUNT(*) FROM hw_def WHERE id = ?1",
        params![id],
        |r| r.get(0),
    )?;
    if exists > 0 {
        conn.execute(
            "UPDATE hw_def SET cat=?1, name=?2, params=?3, note=?4 WHERE id=?5",
            params![input.cat, name, params_text, input.note, id],
        )?;
    } else {
        conn.execute(
            "INSERT INTO hw_def (id, project_id, cat, name, params, note, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![id, input.project_id, input.cat, name, params_text, input.note, now],
        )?;
    }
    let defs = list_defs(conn, &input.project_id)?;
    defs.into_iter()
        .find(|d| d.id == id)
        .ok_or_else(|| AppError::NotFound("保存后没读到这个分部分项".into()))
}

pub fn delete_def(conn: &Connection, id: &str) -> Result<()> {
    let used: i64 = conn.query_row(
        "SELECT COUNT(*) FROM hw_entry WHERE def_id = ?1",
        params![id],
        |r| r.get(0),
    )?;
    if used > 0 {
        return Err(AppError::Invalid(format!(
            "这个分部分项下还有 {used} 条台账，先把台账删掉或改到别的分部分项"
        )));
    }
    let n = conn.execute("DELETE FROM hw_def WHERE id = ?1", params![id])?;
    if n == 0 {
        return Err(AppError::NotFound("这个自建分部分项已经不在了".into()));
    }
    Ok(())
}

/// 判定试算：参数改了即时出结论（不写库），保存时后端还会再算一遍
pub fn preview(code: &str, values: BTreeMap<String, f64>) -> Result<Verdict> {
    let std = standards()
        .into_iter()
        .find(|s| s.code == code)
        .ok_or_else(|| AppError::Invalid("不认识的判定条目".into()))?;
    Ok(judge(&std, &values))
}

/// 某条判据的参数字典（前端画表单用；内置条目按 key 排序固定）
pub fn params_of(code: &str) -> Vec<ParamSpec> {
    standards()
        .into_iter()
        .find(|s| s.code == code)
        .map(|s| s.params)
        .unwrap_or_default()
}

/// 参数格式化：给导出行用，`高度 6 m；跨度 9 m`
pub fn format_params(item: &StdItem, values: &BTreeMap<String, f64>) -> String {
    let mut out = Vec::new();
    for spec in &item.params {
        let v = values.get(&spec.key).copied().unwrap_or(0.0);
        if spec.kind == "bool" {
            if v > 0.5 {
                out.push(spec.label.clone());
            }
        } else if v.abs() > 1e-9 {
            out.push(format!("{} {}{}", spec.label, fmt_num(v), spec.unit));
        }
    }
    out.join("；")
}

/* ======================= Excel 批量导入 ======================= */

/// 目录里给现场看的列名（顺序即模板顺序）
pub const IMPORT_HEAD: [&str; 7] = [
    "工程类型",
    "分部分项编号",
    "分部分项名称",
    "施工部位",
    "关键参数（名称=值，多条用；分隔）",
    "判定等级（仅自建项）",
    "备注",
];

#[derive(Debug, Clone, Serialize)]
pub struct ImportIssue {
    pub row: usize,
    pub why: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ImportReport {
    pub added: usize,
    pub skipped: usize,
    pub dry_run: bool,
    pub issues: Vec<ImportIssue>,
}

/// 导入模板：32 条内置判据各一行（类型 / 编号 / 名称已填好），
/// 现场只需补「施工部位」和「关键参数」两列；自建项把编号留空、填名称与等级。
pub fn import_template() -> Vec<u8> {
    let cats = categories();
    let mut rows: Vec<Vec<String>> = Vec::new();
    for it in standards() {
        let cat = cats
            .iter()
            .find(|c| c.id == it.cat)
            .map(|c| c.label.clone())
            .unwrap_or_else(|| it.cat.clone());
        let hint: Vec<String> = it
            .params
            .iter()
            .map(|p| {
                if p.kind == "bool" {
                    p.label.clone()
                } else {
                    format!("{}=0", p.label)
                }
            })
            .collect();
        let hint = hint.join("；");
        rows.push(vec![
            cat,
            it.code.clone(),
            it.name.clone(),
            String::new(),
            hint,
            String::new(),
            String::new(),
        ]);
    }
    let notes = [
        "危大工程台账 · 批量导入填写说明",
        "1. 表名保持「危大工程台账」，改名的表会被跳过；第一行是列名，请勿改动。",
        "2. 内置判据的「工程类型 / 分部分项编号 / 分部分项名称」已经填好，只补「施工部位」和「关键参数」即可；没有这一项的整行删掉。",
        "3. 关键参数写法：名称=数值，例如「开挖深度=5.2；跨度=9」；勾选项写「名称=1」表示勾上。数值不用写单位，单位见模板里给的示例。",
        "4. 自建分部分项（国标里没有的）：「分部分项编号」留空，填名称，「判定等级」写 危大工程 / 超危大工程 / 非危大；参数照样按「名称=数值」写，会存成该项的自定义参数。",
        "5. 「工程类型」可只写简称：基坑、模板、起重、脚手架、边坡、拆除、暗挖、其它。",
        "6. 导入先「试运行」看新增与跳过多少条，确认后再正式导入；导入是追加，不会覆盖已有台账。",
    ];
    crate::xlsx::simple_template(
        "危大工程台账",
        &IMPORT_HEAD,
        &rows,
        &[24.0, 14.0, 44.0, 26.0, 46.0, 18.0, 24.0],
        &notes,
    )
}

fn cell_text(cell: &calamine::Data) -> String {
    use calamine::Data;
    match cell {
        Data::Empty => String::new(),
        Data::String(s) => s.trim().to_string(),
        Data::Float(f) => fmt_num(*f),
        Data::Int(i) => i.to_string(),
        Data::Bool(b) => {
            if *b {
                "1".into()
            } else {
                "0".into()
            }
        }
        _ => cell.to_string().trim().to_string(),
    }
}

/// 从「名称=值；…」里取数：先按参数标签对，再按 key 对；对不上的存成 `x_名称`
/// 自定义参数，这样内置条目临时多用几个指标也不会丢。
/// 值后面跟的单位（`提升重量=800t` / `800（t）`）只有自定义参数才收，
/// 内置参数的单位来自判据，不让人在表里改。
fn parse_params(
    text: &str,
    specs: &[ParamSpec],
) -> (BTreeMap<String, f64>, BTreeMap<String, String>) {
    let mut out = BTreeMap::new();
    let mut units = BTreeMap::new();
    for seg in text.split(['；', ';', '，', ',', '\n']) {
        let seg = seg.trim();
        if seg.is_empty() {
            continue;
        }
        let (raw_key, raw_val) = seg
            .split_once('=')
            .or_else(|| seg.split_once('：'))
            .or_else(|| seg.split_once(':'))
            .unwrap_or((seg, ""));
        let key = raw_key.trim();
        // 用户可能照界面的写法把自定义参数写成 x_提升重量，别叠成 x_x_
        let key = key.strip_prefix("x_").unwrap_or(key);
        let raw = raw_val.trim();
        let val: String = raw
            .chars()
            .take_while(|c| c.is_ascii_digit() || *c == '.' || *c == '-' || *c == '+')
            .collect();
        let num: f64 = val.parse().unwrap_or(0.0);
        let rest = raw[val.len()..].trim();
        if key.is_empty() {
            continue;
        }
        let hit = specs
            .iter()
            .find(|p| p.label == key || p.key.eq_ignore_ascii_case(key));
        match hit {
            Some(p) => {
                out.insert(p.key.clone(), num);
            }
            None => {
                let k = format!("x_{key}");
                out.insert(k.clone(), num);
                let u = rest
                    .trim_matches(|c| "()（）[]【】".contains(c))
                    .trim()
                    .to_string();
                if !u.is_empty() {
                    units.insert(k, u);
                }
            }
        }
    }
    (out, units)
}

fn parse_level(text: &str) -> String {
    let t = text.trim();
    if t.contains("超") {
        "over".into()
    } else if t.contains("非") || t.contains("否") {
        "none".into()
    } else {
        "danger".into()
    }
}

fn cat_of(text: &str) -> Option<String> {
    let t = text.trim();
    if t.is_empty() {
        return None;
    }
    categories().into_iter().find(|c| {
        c.label == t
            || c.id == t
            || c.label.contains(t)
            || t.contains(&c.id)
            || (t.contains("模板") && c.id == "模板")
    }).map(|c| c.id)
}

/// 表头 → 字段。注意顺序：「关键参数（名称=值…）」里带「名称」二字，
/// 必须先识别「参数」再识别「名称」，否则会把参数列当成名称列（导入后名字变成一串参数）。
fn head_key(h: &str) -> Option<&'static str> {
    let h = h.replace([' ', '\u{3000}'], "");
    let k = if h.contains("编号") || h.contains("编码") {
        "code"
    } else if h.contains("参数") {
        "params"
    } else if h.contains("部位") {
        "part"
    } else if h.contains("等级") {
        "level"
    } else if h.contains("备注") {
        "note"
    } else if h.contains("类型") {
        "cat"
    } else if h.contains("名称") {
        "name"
    } else {
        return None;
    };
    Some(k)
}

/// 读工作簿 → 逐行判定 → 落库（dry_run 只算不写）
pub fn import_xlsx(
    conn: &Connection,
    project_id: &str,
    bytes: &[u8],
    dry_run: bool,
) -> Result<ImportReport> {
    use calamine::{Reader, Xlsx};
    use std::io::Cursor;

    let mut wb = Xlsx::new(Cursor::new(bytes))
        .map_err(|e| AppError::Invalid(format!("读不了这个 Excel：{e}")))?;
    let names = wb.sheet_names().to_vec();
    let target = names
        .iter()
        .find(|n| n.contains("危大"))
        .cloned()
        .or_else(|| names.first().cloned())
        .ok_or_else(|| AppError::Invalid("工作簿里没有可读的工作表".into()))?;
    let range = wb
        .worksheet_range(&target)
        .map_err(|e| AppError::Invalid(format!("读工作表失败：{e}")))?;

    let mut rows = range.rows();
    let head = rows
        .next()
        .ok_or_else(|| AppError::Invalid("表是空的，第一行应该是列名".into()))?;
    let mut idx: HashMap<&'static str, usize> = HashMap::new();
    for (i, cell) in head.iter().enumerate() {
        if let Some(key) = head_key(&cell_text(cell)) {
            idx.insert(key, i);
        }
    }
    if !idx.contains_key("name") {
        return Err(AppError::Invalid(
            "表头里找不到「分部分项名称」，请用导入模板".into(),
        ));
    }
    let get = |row: &[calamine::Data], key: &str| -> String {
        idx.get(key)
            .and_then(|i| row.get(*i))
            .map(cell_text)
            .unwrap_or_default()
    };

    let mut report = ImportReport {
        added: 0,
        skipped: 0,
        dry_run,
        issues: Vec::new(),
    };
    let mut row_no = 1usize;
    for row in rows {
        row_no += 1;
        let name = get(row, "name");
        if name.is_empty() {
            // 整行空白不算错误；只有填了一半（有参数却没名称）才记
            if !get(row, "params").is_empty() || !get(row, "part").is_empty() {
                report.skipped += 1;
                report.issues.push(ImportIssue {
                    row: row_no,
                    why: "缺分部分项名称".into(),
                });
            }
            continue;
        }
        let code = get(row, "code").to_uppercase();
        let cat_text = get(row, "cat");
        let (cat, specs) = if code.is_empty() {
            match cat_of(&cat_text) {
                Some(c) => (c, Vec::new()),
                None => {
                    report.skipped += 1;
                    report.issues.push(ImportIssue {
                        row: row_no,
                        why: "自建项要写工程类型（基坑/模板/起重/脚手架/边坡/拆除/暗挖/其它）".into(),
                    });
                    continue;
                }
            }
        } else {
            match find_std(&code) {
                Some(std) => {
                    let cat = cat_of(&cat_text).unwrap_or_else(|| std.cat.clone());
                    (cat, std.params.clone())
                }
                None => {
                    report.skipped += 1;
                    report.issues.push(ImportIssue {
                        row: row_no,
                        why: format!("没有编号 {code} 的判定条目"),
                    });
                    continue;
                }
            }
        };
        let (params, units) = parse_params(&get(row, "params"), &specs);
        let manual = if code.is_empty() {
            parse_level(&get(row, "level"))
        } else {
            String::new()
        };
        if !dry_run {
            let input = HazardWorkInput {
                id: None,
                project_id: project_id.to_string(),
                cat,
                code: code.clone(),
                def_id: String::new(),
                name,
                part: get(row, "part"),
                params,
                units,
                manual_level: manual,
                note: get(row, "note"),
            };
            save(conn, &input)?;
        }
        report.added += 1;
    }
    Ok(report)
}

/// 自查用：同一类型下按名称找条目（CSV / 界面显示统一取这个名字）
pub fn find_std(code: &str) -> Option<StdItem> {
    standards().into_iter().find(|s| s.code == code)
}

/// 判据索引表，导出时按 code 取 params 定义
pub fn std_index() -> HashMap<String, StdItem> {
    standards().into_iter().map(|s| (s.code.clone(), s)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vals(pairs: &[(&str, f64)]) -> BTreeMap<String, f64> {
        pairs.iter().map(|(k, v)| (k.to_string(), *v)).collect()
    }

    #[test]
    fn standards_cover_8_categories_and_32_items() {
        let all = standards();
        assert_eq!(all.len(), 32, "8 类 32 条");
        let cats = categories();
        assert_eq!(cats.len(), 8);
        for c in &cats {
            assert!(all.iter().any(|s| &s.cat == &c.id), "{} 类下没有条目", c.id);
        }
        // 超危大 21 条可升格、11 条只到危大
        let never_over = all.iter().filter(|s| matches!(s.over, Rule::Never)).count();
        assert_eq!(never_over, 11, "只到危大、不需论证的应为 11 条");
    }

    #[test]
    fn pit_depth_thresholds() {
        let a = find_std("A-01").unwrap();
        assert_eq!(judge(&a, &vals(&[("depth", 2.9)])).level, "none");
        assert_eq!(judge(&a, &vals(&[("depth", 3.0)])).level, "danger");
        assert_eq!(judge(&a, &vals(&[("depth", 4.99)])).level, "danger");
        assert_eq!(judge(&a, &vals(&[("depth", 5.0)])).level, "over");
    }

    #[test]
    fn shallow_but_complex_pit_is_danger_only() {
        let a = find_std("A-02").unwrap();
        assert_eq!(judge(&a, &vals(&[("depth", 2.0)])).level, "none");
        assert_eq!(
            judge(&a, &vals(&[("depth", 2.0), ("pipe", 1.0)])).level,
            "danger"
        );
        // 深度到 3 m 应走 A-01，A-02 自己的条件（<3 m）不成立
        assert_eq!(judge(&a, &vals(&[("depth", 3.5), ("pipe", 1.0)])).level, "none");
    }

    #[test]
    fn formwork_support_four_thresholds() {
        let b = find_std("B-02").unwrap();
        assert_eq!(judge(&b, &vals(&[("height", 4.9), ("span", 9.9)])).level, "none");
        assert_eq!(judge(&b, &vals(&[("height", 5.0)])).level, "danger");
        assert_eq!(judge(&b, &vals(&[("span", 10.0)])).level, "danger");
        assert_eq!(judge(&b, &vals(&[("totalLoad", 10.0)])).level, "danger");
        assert_eq!(judge(&b, &vals(&[("lineLoad", 15.0)])).level, "danger");
        assert_eq!(judge(&b, &vals(&[("height", 8.0)])).level, "over");
        assert_eq!(judge(&b, &vals(&[("span", 18.0)])).level, "over");
    }

    #[test]
    fn always_items_and_over() {
        let g = find_std("G-01").unwrap();
        assert_eq!(judge(&g, &vals(&[])).level, "over");
        let d4 = find_std("D-04").unwrap();
        assert_eq!(judge(&d4, &vals(&[])).level, "danger");
        let c2 = find_std("C-02").unwrap();
        assert_eq!(judge(&c2, &vals(&[])).level, "danger");
    }

    #[test]
    fn lifting_weight_thresholds() {
        let c = find_std("C-01").unwrap();
        assert_eq!(judge(&c, &vals(&[("weight", 9.9)])).level, "none");
        assert_eq!(judge(&c, &vals(&[("weight", 10.0)])).level, "danger");
        assert_eq!(judge(&c, &vals(&[("weight", 100.0)])).level, "over");
    }

    #[test]
    fn slope_geo_condition_and_over() {
        let e = find_std("E-02").unwrap();
        assert_eq!(judge(&e, &vals(&[("height", 8.0)])).level, "none");
        assert_eq!(judge(&e, &vals(&[("height", 8.0), ("geo", 1.0)])).level, "danger");
        assert_eq!(judge(&e, &vals(&[("height", 20.0)])).level, "danger");
        assert_eq!(judge(&e, &vals(&[("height", 20.1)])).level, "over");
    }

    #[test]
    fn save_entry_snapshots_verdict() {
        let conn = crate::db::open_in_memory().unwrap();
        let project = crate::repo::current_project(&conn).unwrap();
        let row = save(
            &conn,
            &HazardWorkInput {
                id: None,
                project_id: project.id.clone(),
                cat: "基坑".into(),
                code: "A-01".into(),
                def_id: String::new(),
                name: "1#楼基坑".into(),
                part: "1#楼".into(),
                params: vals(&[("depth", 6.2)]),
                units: BTreeMap::new(),
                manual_level: String::new(),
                note: String::new(),
            },
        )
        .unwrap();
        assert_eq!(row.level, "over");
        assert!(row.reasons.iter().any(|r| r.contains("6.2")));

        // 改参数重存：结论跟着变，不是拿旧快照凑数
        let again = save(
            &conn,
            &HazardWorkInput {
                id: Some(row.id.clone()),
                project_id: project.id.clone(),
                cat: "基坑".into(),
                code: "A-01".into(),
                def_id: String::new(),
                name: "1#楼基坑".into(),
                part: "1#楼".into(),
                params: vals(&[("depth", 3.5)]),
                units: BTreeMap::new(),
                manual_level: String::new(),
                note: String::new(),
            },
        )
        .unwrap();
        assert_eq!(again.level, "danger");
        let st = stats(&conn, &project.id).unwrap();
        assert_eq!(st.total, 1);
        assert_eq!(st.danger, 1);
        assert_eq!(st.over, 0);

        delete(&conn, &row.id).unwrap();
        assert_eq!(stats(&conn, &project.id).unwrap().total, 0);
    }

    #[test]
    fn custom_def_cannot_be_deleted_while_used() {
        let conn = crate::db::open_in_memory().unwrap();
        let project = crate::repo::current_project(&conn).unwrap();
        let def = save_def(
            &conn,
            &HazardWorkDefInput {
                id: None,
                project_id: project.id.clone(),
                cat: "其它".into(),
                name: "塔吊基础开挖".into(),
                params: vec![p("depth", "开挖深度", "m", "")],
                note: String::new(),
            },
        )
        .unwrap();
        // 同名再建要被拦住
        assert!(save_def(
            &conn,
            &HazardWorkDefInput {
                id: None,
                project_id: project.id.clone(),
                cat: "其它".into(),
                name: "塔吊基础开挖".into(),
                params: vec![],
                note: String::new(),
            }
        )
        .is_err());

        save(
            &conn,
            &HazardWorkInput {
                id: None,
                project_id: project.id.clone(),
                cat: "其它".into(),
                code: String::new(),
                def_id: def.id.clone(),
                name: "塔吊基础开挖".into(),
                part: String::new(),
                params: vals(&[("depth", 2.0)]),
                units: BTreeMap::new(),
                manual_level: "danger".into(),
                note: String::new(),
            },
        )
        .unwrap();
        assert!(delete_def(&conn, &def.id).is_err(), "还被引用时不许删");
    }

    #[test]
    fn custom_param_units_round_trip() {
        let conn = crate::db::open_in_memory().unwrap();
        let project = crate::repo::current_project(&conn).unwrap();
        let row = save(
            &conn,
            &HazardWorkInput {
                id: None,
                project_id: project.id.clone(),
                cat: "其它".into(),
                code: String::new(),
                def_id: String::new(),
                name: "钢结构整体提升".into(),
                part: String::new(),
                params: vals(&[("x_提升重量", 800.0)]),
                units: [("x_提升重量".to_string(), "t".to_string())]
                    .into_iter()
                    .collect(),
                manual_level: "over".into(),
                note: String::new(),
            },
        )
        .unwrap();
        assert_eq!(row.units.get("x_提升重量").map(String::as_str), Some("t"));
        let back = get_entry(&conn, &row.id).unwrap();
        assert_eq!(back.units.get("x_提升重量").map(String::as_str), Some("t"));
        assert_eq!(back.params.get("x_提升重量"), Some(&800.0));
    }

    #[test]
    fn import_reads_excel_rows_and_skips_bad_ones() {
        let head = [
            "工程类型",
            "分部分项编号",
            "分部分项名称",
            "施工部位",
            "关键参数",
            "判定等级",
            "备注",
        ];
        let rows = vec![
            vec![
                "基坑".to_string(),
                "A-01".to_string(),
                "基坑（槽）土方开挖、支护、降水".to_string(),
                "3#楼西侧".to_string(),
                "开挖深度=6.2".to_string(),
                String::new(),
                String::new(),
            ],
            vec![
                "其它".to_string(),
                String::new(),
                "大型钢结构整体提升".to_string(),
                String::new(),
                "提升重量=120".to_string(),
                "超危大".to_string(),
                String::new(),
            ],
            vec![
                String::new(),
                "X-99".to_string(),
                "不存在的条目".to_string(),
                String::new(),
                String::new(),
                String::new(),
                String::new(),
            ],
        ];
        let bytes = crate::xlsx::simple_template(
            "危大工程台账",
            &head,
            &rows,
            &[12.0; 7],
            &["填写说明", "只做测试用"],
        );
        let conn = crate::db::open_in_memory().unwrap();
        let project = crate::repo::current_project(&conn).unwrap();

        // 试运行不落库
        let dry = import_xlsx(&conn, &project.id, &bytes, true).unwrap();
        assert_eq!((dry.added, dry.skipped), (2, 1));
        assert!(list_entries(&conn, &project.id).unwrap().is_empty());

        let real = import_xlsx(&conn, &project.id, &bytes, false).unwrap();
        assert_eq!((real.added, real.skipped), (2, 1));
        let entries = list_entries(&conn, &project.id).unwrap();
        assert_eq!(entries.len(), 2);
        let a = entries.iter().find(|e| e.code == "A-01").unwrap();
        assert_eq!(a.level, "over");
        assert_eq!(a.part, "3#楼西侧");
        let b = entries.iter().find(|e| e.code.is_empty()).unwrap();
        assert_eq!(b.level, "over", "自建项按人工等级走");
        assert!(b.params.contains_key("x_提升重量"), "自定义参数要留着");
    }

    #[test]
    fn import_template_covers_all_standards() {
        let bytes = import_template();
        assert!(bytes.len() > 4000, "模板不该是空壳");
        // 模板本身必须能被 calamine 读回，且第一张表就是 32 条 + 表头
        use calamine::{Reader, Xlsx};
        let mut wb = Xlsx::new(std::io::Cursor::new(&bytes)).unwrap();
        let range = wb.worksheet_range("危大工程台账").unwrap();
        assert_eq!(range.height(), 33);
        let first: String = range.get_value((1, 1)).unwrap().to_string();
        assert_eq!(first, "A-01");
    }

    /// 回归：模板表头「关键参数（名称=值，多条用；分隔）」里带「名称」二字，
    /// 早期按「名称」先判会导致整列错位（名称列读成参数串、等级变 none）。
    #[test]
    fn template_header_maps_params_not_name() {
        let head = [
            "工程类型",
            "分部分项编号",
            "分部分项名称",
            "施工部位",
            "关键参数（名称=值，多条用；分隔）",
            "判定等级（仅自建项）",
            "备注",
        ];
        assert_eq!(head_key(head[0]), Some("cat"));
        assert_eq!(head_key(head[1]), Some("code"));
        assert_eq!(head_key(head[2]), Some("name"));
        assert_eq!(head_key(head[3]), Some("part"));
        assert_eq!(head_key(head[4]), Some("params"));
        assert_eq!(head_key(head[5]), Some("level"));
        assert_eq!(head_key(head[6]), Some("note"));

        // 用真实模板改造两行，端到端再验一次
        let rows = vec![
            vec![
                "基坑工程".to_string(),
                "A-01".to_string(),
                "基坑（槽）土方开挖、支护、降水".to_string(),
                "1#楼东侧".to_string(),
                "开挖深度=6.2".to_string(),
                String::new(),
                String::new(),
            ],
            vec![
                "其它".to_string(),
                String::new(),
                "钢结构整体提升".to_string(),
                "屋面".to_string(),
                "提升重量=800；x_提升高度=12".to_string(),
                "超危大工程".to_string(),
                String::new(),
            ],
        ];
        let bytes = crate::xlsx::simple_template(
            "危大工程台账",
            &head,
            &rows,
            &[14.0, 12.0, 30.0, 14.0, 26.0, 14.0, 12.0],
            &["填写说明", "回归测试"],
        );
        let conn = crate::db::open_in_memory().unwrap();
        let project = crate::repo::current_project(&conn).unwrap();
        let r = import_xlsx(&conn, &project.id, &bytes, false).unwrap();
        assert_eq!((r.added, r.skipped), (2, 0));
        let es = list_entries(&conn, &project.id).unwrap();
        let a = es.iter().find(|e| e.code == "A-01").unwrap();
        assert_eq!(a.name, "基坑（槽）土方开挖、支护、降水");
        assert_eq!(a.part, "1#楼东侧");
        assert_eq!(a.level, "over", "6.2m 基坑应为超危大");
        assert_eq!(a.params.get("depth"), Some(&6.2));
        let b = es.iter().find(|e| e.code.is_empty()).unwrap();
        assert_eq!(b.name, "钢结构整体提升");
        assert_eq!(b.params.get("x_提升高度"), Some(&12.0), "x_ 前缀不该叠成 x_x_");
    }
}
