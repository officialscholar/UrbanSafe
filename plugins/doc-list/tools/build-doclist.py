# -*- coding: utf-8 -*-
"""把《房屋市政工程施工现场安全资料全套目录》.docx 解析成 data\\doclist.js

用法（在仓库根执行）：
    python plugins\\doc-list\\tools\\build-doclist.py "C:\\path\\to\\目录.docx"

不传参数时用仓库里 plugins\\doc-list\\source\\doclist.docx（把新版本放这儿再跑）。
解析规则：第一个两列表=编制依据；四列表=总目录；Heading2 + 五列表=17 类明细。
"""
import os
import re
import sys
import json
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
PLUGIN = os.path.dirname(HERE)
OUT = os.path.join(PLUGIN, "data", "doclist.js")
DEFAULT_SRC = os.path.join(PLUGIN, "source", "doclist.docx")

SRC = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_SRC
if not os.path.exists(SRC):
    sys.exit("找不到源文件：" + SRC)

TEXT_RE = re.compile(r"<w:t(?:\s[^>]*)?>(.*?)</w:t>", re.S)
z = zipfile.ZipFile(SRC)
xml = z.read("word/document.xml").decode("utf-8")
body = xml.split("<w:body>", 1)[1]
blocks = re.findall(r"<w:tbl>.*?</w:tbl>|<w:p\b.*?</w:p>", body, re.S)


def text_of(x):
    return "".join(TEXT_RE.findall(x))


def is_table(b):
    return b.startswith("<w:tbl>")


def table_rows(b):
    rows = []
    for tr in re.findall(r"<w:tr\b.*?</w:tr>", b, re.S):
        rows.append([text_of(tc).strip() for tc in re.findall(r"<w:tc>.*?</w:tc>", tr, re.S)])
    return rows


def style_of(b):
    m = re.search(r'<w:pStyle w:val="([^"]+)"', b)
    return m.group(1) if m else ""


tables = [table_rows(b) for b in blocks if is_table(b)]

# 编制依据
basis = [{"no": r[0].strip(), "name": r[1].strip()} for r in tables[0][1:] if len(r) >= 2 and r[0].strip()]

# 文号 / 标准号 / 官方链接：人工维护的 basis-links.json（按序号合并，不覆盖原文名称之外的东西）
LINKS = os.path.join(PLUGIN, "data", "basis-links.json")
if os.path.exists(LINKS):
    with open(LINKS, encoding="utf-8") as f:
        link_map = {str(it.get("no")): it for it in json.load(f).get("items", [])}
    for b in basis:
        it = link_map.get(b["no"])
        if not it:
            b.update(docNo="", stdNo="", note="", link="")
            continue
        b["name"] = it.get("name") or b["name"]
        b["docNo"] = it.get("docNo", "")
        b["stdNo"] = it.get("stdNo", "")
        b["note"] = it.get("note", "")
        b["link"] = it.get("link", "")
    hit = sum(1 for b in basis if b.get("link"))
    print("  编制依据官方链接：%d / %d 条有" % (hit, len(basis)))
else:
    print("  !! 没有 data/basis-links.json，编制依据将没有文号与链接")
    for b in basis:
        b.update(docNo="", stdNo="", note="", link="")
# 总目录
catalog = [
    {
        "no": r[0].strip(),
        "name": r[1].strip(),
        "clause": r[2].strip(),
        "count": int(re.sub(r"\D", "", r[3]) or 0),
    }
    for r in tables[1][1:]
    if len(r) >= 4 and r[0].strip()
]

# 17 类明细
types = []
cur = None
for b in blocks:
    if is_table(b):
        if cur is not None and cur.get("items") is None:
            items = []
            for row in table_rows(b)[1:]:
                if len(row) >= 5 and row[0].strip():
                    items.append(
                        {
                            "no": row[0].strip(),
                            "name": row[1].strip(),
                            "owner": row[2].strip(),
                            "when": row[3].strip(),
                            "basis": row[4].strip(),
                        }
                    )
            cur["items"] = items
            types.append(cur)
            cur = None
        continue
    st = style_of(b)
    txt = text_of(b).strip()
    if st == "Heading2" and txt:
        m = re.match(r"^([\d.]+)\s*(.+)$", txt)
        cur = {"sec": m.group(1) if m else "", "name": (m.group(2) if m else txt).strip(), "note": "", "items": None}
    elif cur is not None and cur.get("items") is None and txt:
        cur["note"] = txt

types = [t for t in types if t.get("items")]
total = sum(len(t["items"]) for t in types)
by_no = {c["no"]: c for c in catalog}
for i, t in enumerate(types, 1):
    c = by_no.get(str(i))
    t["catalogNo"] = c["no"] if c else str(i)
    t["clause"] = c["clause"] if c else ""
    if c and c["count"] != len(t["items"]):
        print("  !! 类 %d 项数不一致：总目录 %d vs 明细 %d" % (i, c["count"], len(t["items"])))

data = {
    "title": "房屋市政工程施工现场",
    "title2": "安全资料全套目录",
    "version": "V1.1",
    "dept": "项目安全生产管理机构",
    "summary": "%d 类 · %d 项" % (len(types), total),
    "basis": basis,
    "catalog": catalog,
    "types": types,
}

os.makedirs(os.path.dirname(OUT), exist_ok=True)
with open(OUT, "w", encoding="utf-8", newline="\n") as f:
    f.write("/* 由《房屋市政工程施工现场安全资料全套目录（V1.1）》.docx 解析生成，勿手改 */\n")
    f.write("window.__URB_DOCLIST__ = " + json.dumps(data, ensure_ascii=False, indent=1) + ";\n")

print("basis %d | catalog %d | types %d | items %d -> %s" % (len(basis), len(catalog), len(types), total, OUT))