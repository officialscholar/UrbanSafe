# 把 DB11/T 1833 摘编 md 解析成插件数据（procedures.js）
import re, json, io, os

SRC = r"docs\references\DB11T-1833-2021_摘编.md"
OUT = r"D:\UrbanSafe\plugins\procedures\data\procedures.js"

text = open(SRC, encoding='utf-8').read().replace('\r\n', '\n')
lines = text.split('\n')

# 目录映射：第 N 章 → 原名第 M 章、条数
origin = {}
for m in re.finditer(r'- \*\*第 (\d+) 章\*\*　(.+?)（原第 (\d+) 章，(\d+) 条）', text):
    origin[int(m.group(1))] = {'origin': int(m.group(3)), 'count': int(m.group(4)), 'listed': m.group(2)}

h3 = re.compile(r'^###\s+(\d+)　(.+)$')
h4 = re.compile(r'^####\s+(\d+\.\d+)　(.+)$')
clause_re = re.compile(r'^\*\*(\d+\.\d+\.\d+)\*\*\s*(.*)$')

def split_inline_tables(s):
    """把段落里被压平的 | a | b || c | d | 表格切出来，返回 blocks"""
    blocks = []
    pos = 0
    for m in re.finditer(r'\|[^|\n]*(?:\|[^|\n]*)+\|', s):
        piece = m.group(0)
        if piece.count('|') < 4:
            continue
        before = s[pos:m.start()].strip()
        if before:
            blocks.append({'t': 'p', 'text': before})
        rows = []
        for raw in piece.split('||'):
            cells = [c.strip() for c in raw.strip().strip('|').split('|')]
            if not cells or all(re.fullmatch(r':?-{2,}:?', c) for c in cells if c):
                continue
            rows.append(cells)
        if rows:
            blocks.append({'t': 'table', 'rows': rows})
        pos = m.end()
    tail = s[pos:].strip()
    if tail:
        blocks.append({'t': 'p', 'text': tail})
    return blocks

chapters = []
cur_ch = None
cur_sec = None
cur_cl = None
kind = 'trade'
buf = []

def flush_clause():
    global cur_cl
    if cur_cl is not None and buf:
        joined = '\n'.join(x.strip() for x in buf).strip()
        if joined:
            cur_cl['extra'].append({'t': 'p', 'text': joined})
        buf.clear()

for i, raw in enumerate(lines):
    s = raw.strip()
    if s.startswith('## 第二部分'):
        kind = 'equip'
        continue
    if s.startswith('## 第一部分') or s.startswith('## 目录'):
        continue
    m3 = h3.match(s)
    if m3:
        flush_clause()
        no = int(m3.group(1))
        meta = origin.get(no, {})
        cur_ch = {
            'no': no,
            'kind': kind,
            'name': m3.group(2).strip(),
            'origin': meta.get('origin'),
            'sections': [],
        }
        chapters.append(cur_ch)
        cur_sec = None
        cur_cl = None
        continue
    m4 = h4.match(s)
    if m4 and cur_ch is not None:
        flush_clause()
        cur_sec = {'no': m4.group(1), 'name': m4.group(2).strip(), 'clauses': []}
        cur_ch['sections'].append(cur_sec)
        cur_cl = None
        continue
    mc = clause_re.match(s)
    if mc and cur_ch is not None:
        if cur_sec is None:
            # 有些章节没有「一般规定」小节，条文直接挂在章下面（5 抹灰工、6 瓦工…）
            cur_sec = {'no': '%d.0' % cur_ch['no'], 'name': '', 'clauses': []}
            cur_ch['sections'].append(cur_sec)
        flush_clause()
        body = mc.group(2).strip()
        blocks = split_inline_tables(body) if '|' in body else ([{'t': 'p', 'text': body}] if body else [])
        cur_cl = {'no': mc.group(1), 'blocks': blocks}
        cur_sec['clauses'].append(cur_cl)
        buf = []
        continue
    if not s:
        continue
    if re.fullmatch(r'(-{3,}|\*{3,}|_{3,})', s):
        # 分隔线不是正文，别粘进上一条
        continue
    if i == 0 or s.startswith('>'):
        continue
    if re.match(r'^\d+\s', s) and cur_cl is not None:
        cur_cl['blocks'].append({'t': 'num', 'text': s})
        continue
    if cur_cl is not None:
        # 条款正文的续行
        if cur_cl['blocks'] and cur_cl['blocks'][-1].get('t') == 'p':
            cur_cl['blocks'][-1]['text'] += '\n' + s
        else:
            cur_cl['blocks'].append({'t': 'p', 'text': s})
flush_clause()

# 源头摘编把两张表压成了一串带 | 的乱码（11.7.5 第 4 项），按原文数字还原成表格 + 两段文字。
# 数字全部取自摘编原文，未增删；改这里等于改条文，动手前先核对标准原文。
FIXUPS = {
    '11.7.5': [
        {'t': 'p', 'text': '4 架空线路最大弧垂点至地面的最小距离（见表 15.7.5）：'},
        {'t': 'table', 'rows': [
            ['线路负荷／地区', '1kV 以下', '1～10kV'],
            ['居民区', '6', '6.5'],
            ['交通要道（路口）', '6', '7'],
            ['建筑物顶端', '2.5', '3'],
            ['特殊管道', '1.5', '3'],
        ]},
        {'t': 'p', 'text': '5 架空线路摆动最大时与各种设施的最小距离（m）：外侧边缘与建筑物凸出部分的最小距离，1kV 以下时为 1m，1kV～10kV 时为 1.5m。'},
        {'t': 'p', 'text': '在建工程（含脚手架）的外侧边缘与外电架空线路的边线之间的最小距离：1kV 以下时为 4m；1kV～10kV 时为 6m。'},
    ]
}

for ch in chapters:
    for sec in ch['sections']:
        for cl in sec['clauses']:
            if cl['no'] in FIXUPS:
                cl['blocks'] = FIXUPS[cl['no']]

# 校验
total = sum(len(sec['clauses']) for ch in chapters for sec in ch['sections'])
print('章节', len(chapters), '节', sum(len(c['sections']) for c in chapters), '条款', total)
bad = []
for ch in chapters:
    n = sum(len(sec['clauses']) for sec in ch['sections'])
    exp = origin.get(ch['no'], {}).get('count')
    if exp is not None and exp != n:
        bad.append((ch['no'], ch['name'], exp, n))
print('条数对不上的章节：', bad)
print('表格块数', sum(1 for ch in chapters for sec in ch['sections'] for cl in sec['clauses'] for b in cl['blocks'] if b['t'] == 'table'))
print('编号子项', sum(1 for ch in chapters for sec in ch['sections'] for cl in sec['clauses'] for b in cl['blocks'] if b['t'] == 'num'))

payload = {
    'meta': {
        'standard': 'DB11/T 1833-2021',
        'filing': 'J15716-2021',
        'title': '建筑工程施工安全操作规程',
        'subtitle': '工种与设备条文摘编',
        'issued': '2021-03-29 发布',
        'effective': '2021-07-01 施行',
        'replaces': 'DBJ 01-62-2002',
        'chapters': len(chapters),
        'clauses': total,
    },
    'chapters': chapters,
}

os.makedirs(os.path.dirname(OUT), exist_ok=True)
body = json.dumps(payload, ensure_ascii=False, separators=(',', ':'))
with io.open(OUT, 'w', encoding='utf-8', newline='\n') as f:
    f.write('/* 由 DB11/T 1833-2021 摘编自动解析，改内容请改源头 md 后重跑 tools\\build-procedures.py */\n')
    f.write('(function(){window.__URB_PROCEDURES__=')
    f.write(body)
    f.write(';})();\n')
print('写出', OUT, round(os.path.getsize(OUT) / 1024, 1), 'KB')