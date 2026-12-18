# -*- coding: utf-8 -*-
"""把用户给的三份原件 docx 变成「占位符模板」，输出到 core 的 assets/inspect/。

用法：python scripts/templates/build_inspect_templates.py <原件目录>
原件目录里放：
    安全检查记录表_2026-12-04.docx
    整改通知书_2026-12-04.docx
    整改回复单_2026-12-04.docx

说明：只在字符串层面改 document.xml，不动命名空间前缀，保证 Word 还能正常打开。
"""
import os
import re
import shutil
import sys
import zipfile

CORE = os.path.join('src-tauri', 'crates', 'urbsafe-core', 'assets', 'inspect')


def para_bounds(xml, needle, start_at=0):
    i = xml.find(needle, start_at)
    if i < 0:
        raise SystemExit(f'找不到片段：{needle}')
    starts = [p for p in (xml.rfind('<w:p>', 0, i), xml.rfind('<w:p ', 0, i)) if p >= 0]
    start = max(starts)
    end = xml.find('</w:p>', i) + len('</w:p>')
    return start, end


def first_run_rpr(para):
    run = re.search(r'<w:r(?:\s[^>]*)?>.*?</w:r>', para, re.S)
    if not run:
        return ''
    m = re.search(r'<w:rPr>.*?</w:rPr>', run.group(0), re.S)
    return m.group(0) if m else ''


def replace_para_text(xml, needle, new_text):
    """把包含 needle 的整段换成一段纯文本，保留 pPr 与首个 run 的 rPr"""
    start, end = para_bounds(xml, needle)
    para = xml[start:end]
    ppr = re.search(r'<w:pPr>.*?</w:pPr>', para, re.S)
    rpr = first_run_rpr(para)
    new = '<w:p>' + (ppr.group(0) if ppr else '') + '<w:r>' + rpr + \
        f'<w:t xml:space="preserve">{new_text}</w:t></w:r></w:p>'
    return xml[:start] + new + xml[end:]


def replace_para_marker(xml, needle, marker):
    """把包含 needle 的整段替换成裸标记（标记由 Rust 展开成若干段）"""
    start, end = para_bounds(xml, needle)
    return xml[:start] + marker + xml[end:]


def cell_with_marker(cell, marker):
    tcpr = re.search(r'<w:tcPr>.*?</w:tcPr>', cell, re.S)
    p = re.search(r'<w:p>.*?</w:p>', cell, re.S)
    ppr = re.search(r'<w:pPr>.*?</w:pPr>', p.group(0), re.S) if p else None
    rpr = first_run_rpr(p.group(0)) if p else ''
    return ('<w:tc>' + (tcpr.group(0) if tcpr else '') + '<w:p>' +
            (ppr.group(0) if ppr else '') + '<w:r>' + rpr +
            f'<w:t xml:space="preserve">{marker}</w:t></w:r></w:p></w:tc>')


def replace_cell_at(xml, table_needle_row_index, cell_index, marker):
    """在某个表的第 N 行里，把第 M 个单元格换成标记（行号从 0 开始，含表头）"""
    tstart = xml.find('<w:tbl>')
    tend = xml.find('</w:tbl>', tstart) + len('</w:tbl>')
    tbl = xml[tstart:tend]
    rows = list(re.finditer(r'<w:tr\b.*?</w:tr>', tbl, re.S))
    ri = table_needle_row_index
    row = rows[ri].group(0)
    cells = list(re.finditer(r'<w:tc>.*?</w:tc>', row, re.S))
    cell = cells[cell_index].group(0)
    new_cell = cell_with_marker(cell, marker)
    new_row = row[:cells[cell_index].start()] + new_cell + row[cells[cell_index].end():]
    new_tbl = tbl[:rows[ri].start()] + new_row + tbl[rows[ri].end():]
    return xml[:tstart] + new_tbl + xml[tend:]


def read_docx(path, part='word/document.xml'):
    with zipfile.ZipFile(path) as z:
        return z.read(part).decode('utf-8')


def write_tree(path, out_dir, skip=(), rename=None):
    """把 docx 解包写到 out_dir"""
    if os.path.isdir(out_dir):
        shutil.rmtree(out_dir)
    os.makedirs(out_dir)
    with zipfile.ZipFile(path) as z:
        for name in z.namelist():
            if name in skip:
                continue
            target = name
            if rename and name in rename:
                target = rename[name]
            if name == 'word/document.xml':
                continue
            full = os.path.join(out_dir, target.replace('/', os.sep))
            os.makedirs(os.path.dirname(full), exist_ok=True)
            with open(full, 'wb') as f:
                f.write(z.read(name))


def save_doc(out_dir, xml):
    full = os.path.join(out_dir, 'word', 'document.xml')
    os.makedirs(os.path.dirname(full), exist_ok=True)
    with open(full, 'w', encoding='utf-8', newline='') as f:
        f.write(xml)


# ---------------------------------------------------------------- 记录表
def build_record(src):
    xml = read_docx(src)
    xml = replace_para_text(xml, '检查类型：□', '检查类型：⟦TYPES⟧')
    xml = xml.replace('中国五冶集团有限公司', '⟦ORG⟧')
    xml = xml.replace('示例工程项目', '⟦PROJECT⟧')
    xml = xml.replace(
        '□安全管理□文明施工□脚手架□基坑、基础工程□模板支架□高处作业□施工用电□起重机械'
        '□施工机具□起重吊装□道桥施工□地下暗挖□其他____________', '⟦CONTENTS⟧')
    xml = replace_para_text(xml, '年 月', '⟦DATE⟧')
    xml = xml.replace('（录入检查人员名单）', '⟦PERSONS⟧')
    xml = replace_para_marker(xml, '（最多支持两张照片并排）', '⟦PHOTOS⟧')
    xml = replace_para_marker(xml, '<w:t>1、</w:t>', '⟦RECORD⟧')
    # 处理意见 / 隐患整改情况：标签留下，内容接在标签后面
    for label, marker in (('处理意见：', '⟦OPINION⟧'), ('隐患整改情况', '⟦RECTIFY⟧')):
        start, end = para_bounds(xml, label)
        xml = xml[:end] + marker + xml[end:]
    # 原件表格比版面窄一圈，导出要求「表格与文字版面等宽」：页边距收到 1587，
    # 表宽放到 8732，六列按比例重排（与 inspectdoc.rs / inspectpdf.rs 保持一致）。
    xml = xml.replace('w:left="1800"', 'w:left="1587"').replace('w:right="1800"', 'w:right="1587"')
    xml = xml.replace('<w:tblW w:w="8312" w:type="dxa"/>', '<w:tblW w:w="8732" w:type="dxa"/>')
    for old, new in (('712', '748'), ('3119', '3277'), ('1417', '1489'),
                     ('837', '879'), ('722', '759'), ('1505', '1580')):
        xml = xml.replace(f'<w:gridCol w:w="{old}"/>', f'<w:gridCol w:w="{new}"/>')
    for old, new in (('712', '748'), ('3119', '3277'), ('1417', '1489'), ('3064', '3127'),
                     ('5373', '5645'), ('722', '759'), ('1505', '1580'),
                     ('7600', '7984'), ('8312', '8732')):
        xml = xml.replace(f'<w:tcW w:w="{old}"', f'<w:tcW w:w="{new}"')
    out = os.path.join(CORE, 'record')
    write_tree(src, out, skip=())
    save_doc(out, xml)


# ---------------------------------------------------------------- 通知书
def build_notice(src):
    xml = read_docx(src)
    xml = xml.replace('四川竖珩建中建筑工程有限公司', '⟦RESP_UNIT⟧')
    xml = xml.replace('示例工程项目', '⟦PROJECT⟧')
    xml = xml.replace('检查日期：2026年12月4日', '检查日期：⟦DATE⟧')
    for i in range(1, 9):
        xml = replace_cell_at(xml, i, 2, f'⟦H{i}_LOC⟧')
        xml = replace_cell_at(xml, i, 3, f'⟦H{i}_DESC⟧')
    xml = xml.replace('最迟2天之内', '最迟⟦DAYS⟧天之内')
    xml = xml.replace('按500元/条罚款', '按⟦FINE⟧元/条罚款')
    xml = xml.replace('<w:t>验证人：</w:t>', '<w:t>验证人：</w:t>')
    xml = xml.replace('>_________</w:t>', '>⟦VERIFIER⟧</w:t>')
    xml = xml.replace('>安全监督管理部</w:t>', '>⟦ISSUE_DEPT⟧</w:t>')
    xml = xml.replace('>签发人：</w:t>', '>签发人：⟦ISSUER⟧</w:t>')
    xml = xml.replace('>整改责任人：</w:t>', '>整改责任人：⟦RECTIFIER⟧</w:t>')
    xml = xml.replace('>__________</w:t>', '></w:t>')
    # 表格与文字版面等宽（与 record 同一套数字，导出模块里也按这套写）
    xml = xml.replace('w:left="1800"', 'w:left="1587"').replace('w:right="1800"', 'w:right="1587"')
    xml = xml.replace('<w:tblW w:w="8312" w:type="dxa"/>', '<w:tblW w:w="8732" w:type="dxa"/>')
    out = os.path.join(CORE, 'notice')
    write_tree(src, out)
    save_doc(out, xml)


# ---------------------------------------------------------------- 回复单
def build_reply(src):
    xml = read_docx(src)
    xml = xml.replace('示例工程项目项目部：', '⟦PROJECT⟧项目部：')
    # 「根据」和日期分在两个 run 里（日期带下划线），只替换日期那段
    xml = xml.replace('2026年12月4日施工（生产）现场隐患整改通知书',
                      '⟦DATE⟧施工（生产）现场隐患整改通知书')
    start, end = para_bounds(xml, '1、外架立杆缺失')
    t_end = xml.find('</w:tbl>', end) + len('</w:tbl>')
    block = xml[start:t_end]
    block = replace_para_text(block, '1、外架立杆缺失', '⟦NO⟧、⟦DESC⟧')
    # 照片行两个单元格换成标记
    rows = list(re.finditer(r'<w:tr\b.*?</w:tr>', block, re.S))
    photo_row = rows[0].group(0)
    cells = list(re.finditer(r'<w:tc>.*?</w:tc>', photo_row, re.S))
    new_row = photo_row
    for idx, marker in ((1, '⟦PHOTO_AFTER⟧'), (0, '⟦PHOTO_BEFORE⟧')):
        c = cells[idx]
        new_row = new_row[:c.start()] + cell_with_marker(c.group(0), marker) + new_row[c.end():]
    block = block[:rows[0].start()] + new_row + block[rows[0].end():]

    tail_start = xml.rfind('<w:p>', 0, xml.find('督办人（签字）'))
    xml = xml[:start] + '⟦ITEM_BEGIN⟧' + block + '⟦ITEM_END⟧' + xml[tail_start:]
    xml = xml.replace('督办人（签字）：＿＿＿＿＿', '督办人（签字）：⟦SUPERVISOR⟧')
    xml = xml.replace('项目经理（签字）：＿＿＿＿＿＿', '项目经理（签字）：⟦MANAGER⟧')
    xml = xml.replace('示例工程项目（盖章）', '⟦PROJECT⟧（盖章）')
    # 签字段与上面照片表之间留一行空档（原件的空段在裁剪时被去掉了）
    xml = re.sub(
        r'(<w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/><w:jc w:val="right"/></w:pPr>'
        r'<w:r>(?:(?!</w:p>).)*?督办人（签字）：)',
        lambda m: m.group(1).replace('w:spacing w:line', 'w:spacing w:before="360" w:line', 1),
        xml, count=1, flags=re.S,
    )
    out = os.path.join(CORE, 'reply')
    # 照片表同样放到 8732（两列各 4366），跟正文等宽
    xml = xml.replace('w:left="1800"', 'w:left="1587"').replace('w:right="1800"', 'w:right="1587"')
    xml = xml.replace('<w:tblW w:w="8600" w:type="dxa"/>', '<w:tblW w:w="8732" w:type="dxa"/>')
    xml = xml.replace('<w:gridCol w:w="4300"/>', '<w:gridCol w:w="4366"/>')
    xml = xml.replace('<w:tcW w:w="4300"', '<w:tcW w:w="4366"')
    write_tree(src, out, skip=('word/media/image1.jpg', 'word/media/image2.jpg',
                               'word/media/image3.jpg', 'word/media/image4.jpg',
                               'word/media/image5.jpg', 'word/media/image6.jpg'))
    save_doc(out, xml)


def main():
    src_dir = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.expanduser('~'), 'Desktop')
    build_record(os.path.join(src_dir, '安全检查记录表_2026-12-04.docx'))
    build_notice(os.path.join(src_dir, '整改通知书_2026-12-04.docx'))
    build_reply(os.path.join(src_dir, '整改回复单_2026-12-04.docx'))
    print('模板已生成到', CORE)


if __name__ == '__main__':
    main()