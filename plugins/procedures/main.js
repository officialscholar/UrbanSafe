/* 操作规程 —— UrbanSafe 插件
 *
 * 功能：
 *   1. 按工种 / 设备查阅 DB11/T 1833-2021 摘编（29 篇 1064 条），支持关键词检索；
 *   2. 导出整本（封面 + 目录 + 正文）与单篇《安全操作规程交底表》，Word / PDF 都有；
 *   3. 参考库里没有的工种或设备，自己新增一篇（存在 plugin_kv，不碰业务表）。
 *
 * 导出通道（插件写不了二进制，全靠宿主这两条命令）：
 *   · Word  → api.saveBinaryExport()：本文件里用纯 JS 拼 OOXML + 自写 zip（store），出真 .docx；
 *   · PDF   → api.savePdfExport()：把打印用 HTML 交给宿主，Edge 无头打印，不弹打印窗口。
 * 两条都落到 data\exports\操作规程\，不在插件目录、不碰业务表。
 */
(function () {
  'use strict';

  var PLUGIN_ID = 'procedures';
  var KEY_COVER = 'cover';
  var KEY_CUSTOM = 'custom';
  /* 选中项存在 sessionStorage：ctx.data.set 之后宿主会重挂插件，闭包变量会丢，
     不记这一笔的话保存自建条目后会自动跳回第 1 篇。 */
  var KEY_SEL = 'urbsafe.proc.sel';
  /* 交底表流水号计数器（前缀 + 序号），同样只存插件自己的键值 */
  var KEY_SERIAL = 'serial';
  var OUT_CATEGORY = '操作规程';
  var DATA = null;

  /* 线描图标（跟着文字色走，深浅色都不糊；emoji 会被系统染成彩色） */
  var SVG = function (d) {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + d + '</svg>';
  };
  var ICON_CHEV = SVG('<path d="M6 9.5l6 6 6-6"/>');
  var ICON_REDO = SVG('<path d="M20 11a8 8 0 1 0-2.3 6.3"/><path d="M20 4.5V11h-6.5"/>');
  var ICON_PEN = SVG('<path d="M15.5 4.5a2.2 2.2 0 0 1 3.1 3.1L7.6 18.6l-4 1 1-4z"/><path d="M14 6l4 4"/>');
  /* 「导出文件夹」用它，与宿主 .chip-btn 的文件夹图标同形 */
  var ICON_FOLDER = SVG(
    '<path d="M3.2 7.1c0-1 .8-1.8 1.8-1.8h4.1c.55 0 1.07.25 1.4.7l1 1.3c.34.44.86.7 1.4.7h6.9c1 0 1.8.8 1.8 1.8v7.6c0 1-.8 1.8-1.8 1.8H5c-1 0-1.8-.8-1.8-1.8V7.1Z"/>'
  );

  /* ---------------- 小工具 ---------------- */

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /** XML 转义：再去掉 XML 1.0 不许出现的控制字符 */
  function xesc(s) {
    return String(s == null ? '' : s)
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function pad(n) {
    return String(n).padStart(2, '0');
  }

  function todayStr() {
    var d = new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  function stamp() {
    var d = new Date();
    return (
      '' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes())
    );
  }

  /** 关键词高亮：先转义再包 <mark>，避免把用户输入当 HTML */
  function mark(text, kw) {
    var safe = esc(text);
    if (!kw) return safe;
    var needle = esc(kw);
    if (!needle) return safe;
    try {
      return safe.replace(new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), function (m) {
        return '<mark>' + m + '</mark>';
      });
    } catch (e) {
      return safe;
    }
  }

  function chapterCount(ch) {
    return ch.sections.reduce(function (n, s) {
      return n + s.clauses.length;
    }, 0);
  }

  function kindName(kind) {
    return kind === 'equip' ? '设备' : '工种';
  }

  var CN_DIGIT = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];

  /** 1 → 一、12 → 十二、105 → 一百零五（章节序号用） */
  function cnNum(n) {
    if (n <= 10) return n === 10 ? '十' : CN_DIGIT[n];
    if (n < 20) return '十' + CN_DIGIT[n - 10];
    if (n < 100) {
      var t = Math.floor(n / 10);
      var r = n % 10;
      return CN_DIGIT[t] + '十' + (r ? CN_DIGIT[r] : '');
    }
    var h = Math.floor(n / 100);
    var rest = n % 100;
    if (!rest) return CN_DIGIT[h] + '百';
    if (rest < 10) return CN_DIGIT[h] + '百零' + CN_DIGIT[rest];
    if (rest < 20) return CN_DIGIT[h] + '百一十' + (rest % 10 ? CN_DIGIT[rest % 10] : '');
    return CN_DIGIT[h] + '百' + cnNum(rest);
  }

  function deepLabel(i) {
    return String.fromCharCode(97 + i) + ')';
  }

  /** 原文里「1 砌块…」这种自带序号的，去掉序号后由我们自己排（一、1、（1）、a)） */
  function stripNum(text) {
    return String(text || '').replace(/^\s*\d+\s*[、.．)）]?\s*/, '').trim();
  }

  /* ---------------- 正文骨架：把章节拍平成可渲染的行 ---------------- */

  /**
   * 编号层级固定为 一、→ 1、→（1）→ a)：
   *   · 节（有名字的）→ 一、
   *   · 条 → 1、（每节重新起号）
   *   · 条里的 num 块 →（1）
   *   · num 块里换行出来的补充句 → a)
   */
  function flow(ch) {
    var out = [];
    var secNo = 0;
    (ch.sections || []).forEach(function (sec) {
      var named = !!(sec.name && sec.name.trim());
      if (named) {
        secNo += 1;
        out.push({ t: 'sec', label: cnNum(secNo) + '、', name: sec.name });
      }
      (sec.clauses || []).forEach(function (cl, ci) {
        var blocks = [];
        var numNo = 0;
        var deepNo = 0;
        (cl.blocks || []).forEach(function (b) {
          if (b.t === 'table') {
            blocks.push({ t: 'table', rows: b.rows || [] });
            return;
          }
          if (b.t === 'num') {
            numNo += 1;
            var lines = String(b.text || '').split('\n');
            blocks.push({ t: 'num', label: '（' + numNo + '）', text: stripNum(lines[0]) });
            lines.slice(1).forEach(function (line) {
              var s = line.trim();
              if (!s) return;
              deepNo += 1;
              blocks.push({ t: 'deep', label: deepLabel(deepNo - 1), text: s });
            });
            return;
          }
          String(b.text || '')
            .split('\n')
            .forEach(function (line) {
              if (!line.trim()) return;
              blocks.push({ t: 'p', text: line.trim() });
            });
        });
        out.push({ t: 'cl', label: ci + 1 + '、', blocks: blocks });
      });
    });
    return out;
  }

  /* ---------------- 网页里渲染 ---------------- */

  function tableHtml(b, kw, cls) {
    return (
      '<table class="' +
      (cls || '') +
      '">' +
      (b.rows || [])
        .map(function (r) {
          return '<tr>' + r.map(function (c) { return '<td>' + mark(c, kw) + '</td>'; }).join('') + '</tr>';
        })
        .join('') +
      '</table>'
    );
  }

  function cardHtml(ch, kw) {
    return flow(ch)
      .map(function (n) {
        if (n.t === 'sec') {
          return (
            '<div class="proc-sec"><div class="proc-sec-title"><span class="proc-sec-no">' +
            esc(n.label) +
            '</span>' +
            mark(n.name, kw) +
            '</div></div>'
          );
        }
        if (n.t === 'cl') {
          return (
            '<div class="proc-clause"><div class="proc-clause-no">' +
            esc(n.label) +
            '</div><div class="proc-clause-body">' +
            n.blocks
              .map(function (b) {
                if (b.t === 'table') return tableHtml(b, kw, 'proc-tb');
                var cls = b.t === 'num' ? 'proc-num' : b.t === 'deep' ? 'proc-deep' : 'proc-p';
                var lb = b.label ? '<span class="proc-sub-no">' + esc(b.label) + '</span>' : '';
                return '<p class="' + cls + '">' + lb + mark(b.text, kw) + '</p>';
              })
              .join('') +
            '</div></div>'
          );
        }
        return '';
      })
      .join('');
  }

  /* ---------------- 打印 / PDF 用 HTML ---------------- */

  var PRINT_CSS = [
    '*{box-sizing:border-box}',
    'html,body{margin:0;padding:0}',
    '@page{size:A4;margin:18mm 16mm}',
    'body{font-family:"宋体",SimSun,serif;font-size:10.5pt;line-height:1.7;color:#000}',
    '.pg{page-break-after:always}',
    '.pg:last-child{page-break-after:auto}',
    '.cover{padding-top:40mm;page-break-after:always}',
    '.cov-kicker{font-size:12pt;letter-spacing:.6em;text-align:center;color:#333}',
    '.cov-title{font-family:"黑体",SimHei,sans-serif;font-size:30pt;font-weight:700;text-align:center;margin:14mm 0 6mm;letter-spacing:.06em}',
    '.cov-sub{font-size:12pt;text-align:center;color:#333;margin-bottom:24mm}',
    '.cov-meta{width:132mm;margin:0 auto;border-collapse:collapse}',
    '.cov-meta td{border:1px solid #000;padding:3mm 4mm;font-size:11pt}',
    '.cov-meta td.k{width:34mm;background:#f6f6f6;text-align:center;letter-spacing:.1em}',
    '.cov-foot{text-align:center;margin-top:28mm;font-size:11pt;color:#333}',
    'h1.toc-h{font-family:"黑体",SimHei,sans-serif;font-size:17pt;text-align:center;margin:0 0 8mm;letter-spacing:.4em}',
    '.toc-grp{font-family:"黑体",SimHei,sans-serif;font-size:10.5pt;margin:5mm 0 1.5mm}',
    '.toc-grp.first{margin-top:0}',
    '.toc-row{display:flex;align-items:baseline;font-size:10pt;line-height:1.35;padding:.4mm 0}',
    '.toc-row .t{white-space:nowrap}',
    '.toc-row .d{flex:1;border-bottom:1px dotted #9a9a9a;margin:0 3mm;transform:translateY(-0.8mm)}',
    '.toc-row .n{white-space:nowrap;color:#333}',
    'h2.ch{font-family:"黑体",SimHei,sans-serif;font-size:16pt;margin:0 0 6mm;page-break-before:always}',
    'h2.ch.first{page-break-before:auto}',
    '.sec{font-family:"黑体",SimHei,sans-serif;font-size:11.5pt;margin:5mm 0 2mm}',
    '.sec .no{margin-right:2mm}',
    '.cl{margin:0 0 1mm;text-indent:0}',
    '.cl .no{font-weight:700;margin-right:1.2mm}',
    '.num{margin:0 0 1mm 7mm}',
    '.num .no{margin-right:1.2mm}',
    '.deep{margin:0 0 1mm 14mm}',
    '.deep .no{margin-right:1.2mm}',
    'table.tb{width:100%;border-collapse:collapse;margin:2mm 0 3mm;font-size:9pt}',
    'table.tb td{border:1px solid #000;padding:1.4mm 2mm;text-align:center}',
    'table.tb tr:first-child td{font-weight:700}',
    'table.jd{width:100%;border-collapse:collapse;table-layout:fixed}',
    'table.jd td{border:1px solid #000;font-size:10.5pt;padding:1.5mm 2mm;vertical-align:middle;word-break:break-word}',
    'table.jd td.c{text-align:center}',
    'table.jd td.title{text-align:center;font-family:"黑体",SimHei,sans-serif;font-size:16pt;font-weight:700;padding:2.2mm}',
    'table.jd td.body{vertical-align:top;padding:2.2mm 3mm}',
    'table.jd td.body p{margin:0 0 1.4mm}',
    'table.jd td.body .cap{font-weight:700}',
    'table.jd td.sign{height:15mm;font-size:10pt}',
    'table.jd td.sign img.sg{height:11mm;max-width:34mm;object-fit:contain}',
    'table.jd td.note{font-size:8.5pt;line-height:1.5;padding:1.8mm}',
    'table.jd .sec{font-size:10.5pt;margin:3mm 0 1.5mm}'
  ].join('\n');

  function secLabel(ch) {
    return ch.custom ? '自建' : '第 ' + ch.no + ' 篇';
  }

  function flowHtml(nodes, kw) {
    return nodes
      .map(function (n) {
        if (n.t === 'sec') {
          return (
            '<div class="sec"><span class="no">' + esc(n.label) + '</span>' + mark(n.name, kw) + '</div>'
          );
        }
        if (n.t === 'cl') {
          return n.blocks
            .map(function (b, i) {
              if (b.t === 'table') return tableHtml(b, kw, 'tb');
              var cls = b.t === 'num' ? 'num' : b.t === 'deep' ? 'deep' : 'cl';
              var no = i === 0 && b.t === 'p' ? '<span class="no">' + esc(n.label) + '</span>' : '';
              var lb = b.label ? '<span class="no">' + esc(b.label) + '</span>' : '';
              return '<p class="' + cls + '">' + (no || lb) + mark(b.text, kw) + '</p>';
            })
            .join('');
        }
        return '';
      })
      .join('');
  }

  function coverHtml(cover) {
    return (
      '<div class="cover"><div class="cov-kicker">安全操作规程</div>' +
      '<div class="cov-title">建筑工程施工安全操作规程</div>' +
      '<div class="cov-sub">DB11/T 1833-2021　工种与设备条文摘编</div>' +
      '<table class="cov-meta">' +
      '<tr><td class="k">编　号</td><td>' + esc(cover.serial || '　') + '</td></tr>' +
      '<tr><td class="k">公司名称</td><td>' + esc(cover.company || '　') + '</td></tr>' +
      '<tr><td class="k">项目名称</td><td>' + esc(cover.project || '　') + '</td></tr>' +
      '<tr><td class="k">作业单位</td><td>' + esc(cover.unit || '　') + '</td></tr>' +
      '<tr><td class="k">时　　间</td><td>' + esc(cover.date || '　') + '</td></tr>' +
      '</table>' +
      '<div class="cov-foot">' +
      esc(cover.company || '') +
      (cover.company && cover.project ? '　' : '') +
      esc(cover.project || '') +
      '</div></div>'
    );
  }

  function bookPdfHtml(chapters, cover) {
    var trades = chapters.filter(function (c) { return c.kind !== 'equip' && !c.custom; });
    var equips = chapters.filter(function (c) { return c.kind === 'equip' && !c.custom; });
    var owns = chapters.filter(function (c) { return c.custom; });

    function tocGroup(title, list, first) {
      if (!list.length) return '';
      return (
        '<div class="toc-grp' + (first ? ' first' : '') + '">' + title + '</div>' +
        list
          .map(function (c) {
            return (
              '<div class="toc-row"><span class="t">' +
              esc(c.name) +
              '</span><span class="d"></span><span class="n">' +
              chapterCount(c) +
              ' 条</span></div>'
            );
          })
          .join('')
      );
    }

    var toc =
      '<div class="pg"><h1 class="toc-h">目　　录</h1>' +
      tocGroup('第一部分　工种安全操作规程', trades, true) +
      tocGroup('第二部分　设备安全操作规程', equips, false) +
      tocGroup('第三部分　自建规程', owns, false) +
      '</div>';

    var body = chapters
      .map(function (c, i) {
        return (
          '<h2 class="ch' + (i === 0 ? ' first' : '') + '">' +
          (c.custom ? '' : secLabel(c) + '　') +
          esc(c.name) +
          '</h2>' +
          flowHtml(flow(c), '')
        );
      })
      .join('');

    return (
      '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">' +
      '<title>安全操作规程</title><style>' + PRINT_CSS + '</style></head><body>' +
      coverHtml(cover) + toc + body +
      '</body></html>'
    );
  }

  /** 单篇：照《安全操作规程交底表》9 列模板 */
  var JD_COLS = [974, 310, 2186, 1541, 716, 1147, 717, 418, 1732];

  function jdWidths() {
    var total = JD_COLS.reduce(function (a, b) { return a + b; }, 0);
    return function (from, to) {
      var sum = 0;
      for (var i = from - 1; i < to; i += 1) sum += JD_COLS[i];
      return ((sum / total) * 100).toFixed(3) + '%';
    };
  }

  function sheetPdfHtml(ch, cover, sigUrl) {
    var w = jdWidths();
    var sigCell = sigUrl
      ? '<img class="sg" src="' + sigUrl + '" alt="安全总监签名">'
      : esc(cover.director || '');
    /* 9 列宽度交给 colgroup：浏览器 table-layout:fixed 只认第一行的格子，
       而第一行是 6/1/2 的合并格，不写 colgroup 列宽会走样（Word 版是自己算 width） */
    var colTotal = JD_COLS.reduce(function (a, b) { return a + b; }, 0);
    var colgroup =
      '<colgroup>' +
      JD_COLS.map(function (c) {
        return '<col style="width:' + ((c / colTotal) * 100).toFixed(3) + '%">';
      }).join('') +
      '</colgroup>';
    var rows =
      '<tr><td class="title" colspan="6" style="width:' + w(1, 6) + '">安全操作规程交底表</td>' +
      '<td class="c" colspan="1" style="width:' + w(7, 7) + '">编号</td>' +
      '<td class="c" colspan="2" style="width:' + w(8, 9) + '">' + esc(cover.serial || '') + '</td></tr>' +
      '<tr><td class="c" colspan="2" style="width:' + w(1, 2) + '">工程名称</td>' +
      '<td class="c" colspan="2" style="width:' + w(3, 4) + '">' + esc(cover.project || '') + '</td>' +
      '<td class="c" colspan="2" style="width:' + w(5, 6) + '">施工单位</td>' +
      '<td class="c" colspan="3" style="width:' + w(7, 9) + '">' + esc(cover.company || '') + '</td></tr>' +
      '<tr><td class="c" colspan="2" style="width:' + w(1, 2) + '">作业单位</td>' +
      '<td class="c" colspan="2" style="width:' + w(3, 4) + '">' + esc(cover.unit || '') + '</td>' +
      '<td class="c" colspan="2" style="width:' + w(5, 6) + '">工种/作业/设备</td>' +
      '<td class="c" colspan="3" style="width:' + w(7, 9) + '">' + esc(ch.name) + '</td></tr>' +
      '<tr><td class="body" colspan="9"><p class="cap">交底内容：</p><p class="cap">【' + esc(ch.name) +
      '】安全操作规程</p>' + flowHtml(flow(ch), '') + '</td></tr>' +
      '<tr><td colspan="9" style="height:10mm">针对性交底：</td></tr>' +
      '<tr><td class="c" rowspan="2" style="width:' + w(1, 1) + '">交底人</td>' +
      '<td class="c" colspan="2" style="width:' + w(2, 3) + '">项目安全总监签名</td>' +
      '<td class="sign" colspan="2" style="width:' + w(4, 5) + '">' + sigCell + '</td>' +
      '<td class="c" colspan="3" style="width:' + w(6, 8) + '">接受交底负责人签名</td>' +
      '<td class="sign" style="width:' + w(9, 9) + '"></td></tr>' +
      '<tr><td class="c" colspan="2" style="width:' + w(2, 3) + '">项目安全员签名</td>' +
      '<td class="sign" colspan="2" style="width:' + w(4, 5) + '"></td>' +
      '<td class="c" colspan="3" style="width:' + w(6, 8) + '">交底时间</td>' +
      '<td class="sign" style="width:' + w(9, 9) + '">' + esc(cover.sheetDate || '') + '</td></tr>' +
      '<tr><td class="c" style="width:' + w(1, 1) + '">接受交底人签名</td>' +
      '<td class="sign" colspan="8" style="width:' + w(2, 9) + '"></td></tr>' +
      '<tr><td class="note" colspan="9" style="width:' + w(1, 9) + '">注：1、交底类别指总分包安全技术交底、专项施工方案安全技术交底、工人岗前安全技术交底、季节性交底等；2、专项施工方案交底内容较多时可附有关交底资料；3、本表一式二份，交底人、接受交底人各一份，交底人一份存档。</td></tr>';

    return (
      '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">' +
      '<title>安全操作规程交底表</title>' +
      '<style>' + PRINT_CSS + '@page{size:A4;margin:15mm 14mm}</style></head><body>' +
      '<table class="jd">' + colgroup + rows + '</table></body></html>'
    );
  }

  /* ---------------- 极简 ZIP（store，不压缩）：.docx 就是个 zip ---------------- */

  var CRC_TABLE = (function () {
    var t = new Int32Array(256);
    for (var n = 0; n < 256; n += 1) {
      var c = n;
      for (var k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c;
    }
    return t;
  })();

  function crc32(bytes) {
    var c = -1;
    for (var i = 0; i < bytes.length; i += 1) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ -1) >>> 0;
  }

  function utf8(s) {
    return new TextEncoder().encode(s);
  }

  function zipStore(files) {
    var parts = [];
    var central = [];
    var offset = 0;
    files.forEach(function (f) {
      var name = utf8(f.name);
      var data = typeof f.data === 'string' ? utf8(f.data) : f.data;
      var crc = crc32(data);
      var lh = new Uint8Array(30 + name.length);
      var lv = new DataView(lh.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0x0800, true); // UTF-8 文件名
      lv.setUint16(8, 0, true); // store
      lv.setUint16(10, 0, true);
      lv.setUint16(12, 0x21, true); // 固定日期，便于比对
      lv.setUint32(14, crc, true);
      lv.setUint32(18, data.length, true);
      lv.setUint32(22, data.length, true);
      lv.setUint16(26, name.length, true);
      lh.set(name, 30);
      parts.push(lh, data);

      var ch = new Uint8Array(46 + name.length);
      var cv = new DataView(ch.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, 0, true);
      cv.setUint16(14, 0x21, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, data.length, true);
      cv.setUint32(24, data.length, true);
      cv.setUint16(28, name.length, true);
      cv.setUint32(42, offset, true);
      ch.set(name, 46);
      central.push(ch);
      offset += lh.length + data.length;
    });

    var cdSize = central.reduce(function (n, c) { return n + c.length; }, 0);
    var end = new Uint8Array(22);
    var ev = new DataView(end.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, files.length, true);
    ev.setUint16(10, files.length, true);
    ev.setUint32(12, cdSize, true);
    ev.setUint32(16, offset, true);

    var total = offset + cdSize + 22;
    var out = new Uint8Array(total);
    var pos = 0;
    parts.concat(central, [end]).forEach(function (p) {
      out.set(p, pos);
      pos += p.length;
    });
    return out;
  }

  function b64(bytes) {
    var CHUNK = 0x8000;
    var s = '';
    for (var i = 0; i < bytes.length; i += CHUNK) {
      s += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
    }
    return btoa(s);
  }

  /* ---------------- OOXML 拼装 ---------------- */

  var PG_W = 11906;
  var PG_H = 16838;
  var MAR = { t: 1021, b: 1021, l: 907, r: 907 };
  var CONTENT_W = PG_W - MAR.l - MAR.r; // 10092

  var NAV = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

  function runPr(o) {
    o = o || {};
    var s = '<w:rPr>';
    s += '<w:rFonts w:ascii="' + (o.font || 'Times New Roman') + '" w:hAnsi="' + (o.font || 'Times New Roman') +
      '" w:eastAsia="' + (o.cn || '宋体') + '" w:cs="Times New Roman"/>';
    if (o.b) s += '<w:b/><w:bCs/>';
    if (o.i) s += '<w:i/>';
    if (o.color) s += '<w:color w:val="' + o.color + '"/>';
    var sz = o.sz || 21;
    s += '<w:sz w:val="' + sz + '"/><w:szCs w:val="' + sz + '"/>';
    s += '</w:rPr>';
    return s;
  }

  function run(text, o) {
    o = o || {};
    if (o.tab) return '<w:r>' + runPr(o) + '<w:tab/></w:r>';
    return '<w:r>' + runPr(o) + '<w:t xml:space="preserve">' + xesc(text) + '</w:t></w:r>';
  }

  /**
   * 段落。o: {text | runs:[{text,tab,b}], align, sz, b, cn, font, line, before, after,
   *          indent, pageBreak, tabs:[{pos,leader}], keepNext, sectPr}
   */
  function para(o) {
    o = o || {};
    var s = '<w:p><w:pPr>';
    /* 子元素顺序按 OOXML 架构走：keepNext → pageBreakBefore → tabs → spacing → ind → jc → rPr → sectPr */
    if (o.keepNext) s += '<w:keepNext/>';
    if (o.pageBreak) s += '<w:pageBreakBefore/>';
    if (o.tabs && o.tabs.length) {
      s += '<w:tabs>' +
        o.tabs.map(function (t) {
          return '<w:tab w:val="' + (t.val || 'right') + '"' + (t.leader ? ' w:leader="' + t.leader + '"' : '') +
            ' w:pos="' + t.pos + '"/>';
        }).join('') + '</w:tabs>';
    }
    s += '<w:spacing w:before="' + (o.before || 0) + '" w:after="' + (o.after || 0) + '" w:line="' +
      (o.line || 320) + '" w:lineRule="auto"/>';
    if (o.indent) s += '<w:ind w:left="' + o.indent + '"/>';
    if (o.align) s += '<w:jc w:val="' + o.align + '"/>';
    s += runPr({ sz: o.sz, b: o.b, font: o.font, cn: o.cn });
    if (o.sectPr) s += o.sectPr;
    s += '</w:pPr>';
    if (o.runs) {
      o.runs.forEach(function (r) {
        s += run(r.text || '', { tab: r.tab, b: r.b === undefined ? o.b : r.b, sz: o.sz, cn: o.cn, font: o.font });
      });
    } else if (o.text !== undefined) {
      s += run(o.text, { b: o.b, sz: o.sz, cn: o.cn, font: o.font });
    }
    s += '</w:p>';
    return s;
  }

  /* 边框：除了表级 tblBorders，每个单元格也写一份 tcBorders——
   Word 对「跨页拆开的长表格」只画表级外框的第一页，续页会丢左右框线，逐格写才不断线 */
  function edgeXml(tag, on) {
    return ['top', 'left', 'bottom', 'right']
      .map(function (k) {
        return '<w:' + tag + ' w:val="' + (on ? 'single' : 'none') + '" w:sz="' + (on ? 4 : 0) +
          '" w:space="0" w:color="000000"/>';
      })
      .join('');
  }

  function borders(kind) {
    if (!kind) {
      return '<w:tblBorders>' + ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
        .map(function (k) { return '<w:' + k + ' w:val="none" w:sz="0" w:space="0" w:color="auto"/>'; })
        .join('') + '</w:tblBorders>';
    }
    return '<w:tblBorders>' + ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
      .map(function (k) { return '<w:' + k + ' w:val="single" w:sz="4" w:space="0" w:color="000000"/>'; })
      .join('') + '</w:tblBorders>';
  }

  /**
   * 表格。rows: [{height, cells:[{w, span, vmerge, align, valign, text|paras, b, sz, cn}]}]
   * widths: gridCol 的 twips 数组
   */
  function table(rows, widths, opt) {
    opt = opt || {};
    var grid = widths.reduce(function (n, w) { return n + w; }, 0);
    var s = '<w:tbl><w:tblPr><w:tblW w:w="' + grid + '" w:type="dxa"/>' +
      '<w:jc w:val="' + (opt.align || 'left') + '"/>' +
      borders(opt.border === false ? '' : 'all') +
      '<w:tblLayout w:type="fixed"/>' +
      '<w:tblCellMar><w:top w:w="28" w:type="dxa"/><w:left w:w="85" w:type="dxa"/>' +
      '<w:bottom w:w="28" w:type="dxa"/><w:right w:w="85" w:type="dxa"/></w:tblCellMar>' +
      '</w:tblPr><w:tblGrid>' +
      widths.map(function (w) { return '<w:gridCol w:w="' + w + '"/>'; }).join('') +
      '</w:tblGrid>';
    rows.forEach(function (r) {
      s += '<w:tr>';
      if (r.height) {
        s += '<w:trPr><w:trHeight w:val="' + r.height + '" w:hRule="atLeast"/>' +
          (r.header ? '<w:tblHeader/>' : '') + '</w:trPr>';
      }
      r.cells.forEach(function (c) {
        s += '<w:tc><w:tcPr><w:tcW w:w="' + (c.w || 1000) + '" w:type="dxa"/>';
        if (c.span && c.span > 1) s += '<w:gridSpan w:val="' + c.span + '"/>';
        if (c.vmerge === 'restart') s += '<w:vMerge w:val="restart"/>';
        else if (c.vmerge === 'continue') s += '<w:vMerge/>';
        if (opt.border !== false) {
          /* c.borders 逐边开关：交底内容拆成多行时，行间不画横线、左右框线照画 */
          var bd = c.borders || {};
          s += '<w:tcBorders>' +
            edgeXml('top', bd.t !== false) +
            edgeXml('left', bd.l !== false) +
            edgeXml('bottom', bd.b !== false) +
            edgeXml('right', bd.r !== false) +
            '</w:tcBorders>';
        }
        s += '<w:vAlign w:val="' + (c.valign || 'center') + '"/></w:tcPr>';
        if (c.paras) s += c.paras;
        else if (c.text !== undefined) {
          s += para({
            text: c.text,
            align: c.align || 'center',
            b: c.b,
            sz: c.sz,
            cn: c.cn,
            line: 260,
          });
        } else {
          s += '<w:p/>';
        }
        s += '</w:tc>';
      });
      s += '</w:tr>';
    });
    s += '</w:tbl>';
    return s;
  }

  var FOOTER_XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:ftr ' + NAV + '><w:p><w:pPr><w:jc w:val="center"/>' +
    '<w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="宋体"/>' +
    '<w:sz w:val="18"/></w:rPr></w:pPr>' +
    '<w:r><w:rPr><w:sz w:val="18"/></w:rPr><w:fldChar w:fldCharType="begin"/></w:r>' +
    '<w:r><w:rPr><w:sz w:val="18"/></w:rPr><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>' +
    '<w:r><w:rPr><w:sz w:val="18"/></w:rPr><w:fldChar w:fldCharType="separate"/></w:r>' +
    '<w:r><w:rPr><w:sz w:val="18"/></w:rPr><w:t>1</w:t></w:r>' +
    '<w:r><w:rPr><w:sz w:val="18"/></w:rPr><w:fldChar w:fldCharType="end"/></w:r>' +
    '</w:p></w:ftr>';

  var STYLES_XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:styles ' + NAV + '><w:docDefaults><w:rPrDefault><w:rPr>' +
    '<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="宋体" w:cs="Times New Roman"/>' +
    '<w:sz w:val="21"/><w:szCs w:val="21"/><w:lang w:val="en-US" w:eastAsia="zh-CN"/>' +
    '</w:rPr></w:rPrDefault><w:pPrDefault><w:pPr>' +
    '<w:spacing w:line="320" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>' +
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/>' +
    '<w:qFormat/></w:style></w:styles>';

  var SETTINGS_XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:settings ' + NAV + '><w:defaultTabStop w:val="420"/>' +
    '<w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat>' +
    '</w:settings>';

  var CONTENT_TYPES = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
    '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
    '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>' +
    '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>' +
    '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
    '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>' +
    '</Types>';

  var ROOT_RELS = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' +
    '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>' +
    '</Relationships>';

  var DOC_RELS = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
    '<Relationship Id="rIdSettings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>' +
    '<Relationship Id="rIdFtr" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>' +
    '</Relationships>';

  function coreXml(title) {
    var now = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" ' +
      'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" ' +
      'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
      '<dc:title>' + xesc(title) + '</dc:title><dc:creator>UrbanSafe</dc:creator>' +
      '<cp:lastModifiedBy>UrbanSafe</cp:lastModifiedBy>' +
      '<dcterms:created xsi:type="dcterms:W3CDTF">' + now + '</dcterms:created>' +
      '<dcterms:modified xsi:type="dcterms:W3CDTF">' + now + '</dcterms:modified>' +
      '</cp:coreProperties>';
  }

  var APP_XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" ' +
    'xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">' +
    '<Application>UrbanSafe</Application><Company>中国五冶集团有限公司</Company></Properties>';

  function buildDocx(title, bodyXml, opts) {
    opts = opts || {};
    var images = opts.images || [];
    var sect = '<w:sectPr>' +
      (opts.footer ? '<w:footerReference w:type="default" r:id="rIdFtr"/>' : '') +
      '<w:pgSz w:w="' + PG_W + '" w:h="' + PG_H + '"/>' +
      '<w:pgMar w:top="' + (opts.marT || MAR.t) + '" w:right="' + (opts.marR || MAR.r) +
      '" w:bottom="' + (opts.marB || MAR.b) + '" w:left="' + (opts.marL || MAR.l) +
      '" w:header="567" w:footer="567" w:gutter="0"/>' +
      (opts.cols ? '<w:cols w:num="1" w:space="425"/>' : '') +
      '<w:docGrid w:linePitch="312"/></w:sectPr>';
    var docXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:document ' + NAV + '><w:body>' + bodyXml + sect + '</w:body></w:document>';
    /* 有图才多这几个 part，没图时产物与旧版逐字节一致 */
    var types = images.length
      ? CONTENT_TYPES.replace(
          '</Types>',
          images
            .map(function (im) {
              return '<Default Extension="' + im.ext + '" ContentType="' + im.mime + '"/>';
            })
            .join('') + '</Types>'
        )
      : CONTENT_TYPES;
    var rels = images.length
      ? DOC_RELS.replace(
          '</Relationships>',
          images
            .map(function (im) {
              return '<Relationship Id="' + im.relId + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/' + im.file + '"/>';
            })
            .join('') + '</Relationships>'
        )
      : DOC_RELS;
    var files = [
      { name: '[Content_Types].xml', data: types },
      { name: '_rels/.rels', data: ROOT_RELS },
      { name: 'docProps/core.xml', data: coreXml(title) },
      { name: 'docProps/app.xml', data: APP_XML },
      { name: 'word/document.xml', data: docXml },
      { name: 'word/styles.xml', data: STYLES_XML },
      { name: 'word/settings.xml', data: SETTINGS_XML },
      { name: 'word/_rels/document.xml.rels', data: rels },
      { name: 'word/footer1.xml', data: FOOTER_XML },
    ];
    images.forEach(function (im) {
      files.push({ name: 'word/media/' + im.file, data: im.bytes });
    });
    return zipStore(files);
  }

  /** 单元格里放一张图（签名）：EMU 尺寸 20×8.3mm，与处罚单一致的观感 */
  function imgPara(relId, wEmu, hEmu) {
    var ns = ' xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"' +
      ' xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"' +
      ' xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';
    return '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/>' +
      '<w:jc w:val="center"/></w:pPr><w:r><w:drawing' + ns + '>' +
      '<wp:inline distT="0" distB="0" distL="0" distR="0">' +
      '<wp:extent cx="' + wEmu + '" cy="' + hEmu + '"/>' +
      '<wp:effectExtent l="0" t="0" r="0" b="0"/>' +
      '<wp:docPr id="1" name="签名" descr="签名"/>' +
      '<wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>' +
      '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
      '<pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="签名"/><pic:cNvPicPr/></pic:nvPicPr>' +
      '<pic:blipFill><a:blip r:embed="' + relId + '"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
      '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="' + wEmu + '" cy="' + hEmu + '"/></a:xfrm>' +
      '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>' +
      '</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>';
  }

  /** 正文块 → Word 段落（与网页、PDF 同一套编号） */
  function flowWord(nodes) {
    var s = '';
    nodes.forEach(function (n) {
      if (n.t === 'sec') {
        s += para({
          runs: [{ text: n.label + '　' + n.name, b: true }],
          sz: 24,
          cn: '黑体',
          font: 'Times New Roman',
          before: 200,
          after: 80,
          keepNext: true,
        });
        return;
      }
      n.blocks.forEach(function (b, i) {
        if (b.t === 'table') {
          var row0 = (b.rows && b.rows[0]) || [];
          var cols = row0.length || 1;
          var each = Math.floor(CONTENT_W / cols);
          s += table(
            (b.rows || []).map(function (r, ri) {
              return {
                cells: r.map(function (cell) {
                  return { text: cell, w: each, b: ri === 0, sz: 18 };
                }),
              };
            }),
            row0.map(function () { return each; }),
            { align: 'center' }
          );
          s += para({ text: '', line: 120 });
          return;
        }
        var text = (i === 0 && b.t === 'p' ? n.label : '') + (b.label || '') + b.text;
        var indent = b.t === 'num' ? 420 : b.t === 'deep' ? 840 : 0;
        s += para({ text: text, indent: indent, after: 40, line: 320 });
      });
    });
    return s;
  }

  function docxBook(chapters, cover) {
    var trades = chapters.filter(function (c) { return c.kind !== 'equip' && !c.custom; });
    var equips = chapters.filter(function (c) { return c.kind === 'equip' && !c.custom; });
    var owns = chapters.filter(function (c) { return c.custom; });

    var coverSect = '<w:sectPr><w:pgSz w:w="' + PG_W + '" w:h="' + PG_H + '"/>' +
      '<w:pgMar w:top="' + MAR.t + '" w:right="' + MAR.r + '" w:bottom="' + MAR.b +
      '" w:left="' + MAR.l + '" w:header="567" w:footer="567" w:gutter="0"/>' +
      '<w:docGrid w:linePitch="312"/></w:sectPr>';

    var body = '';
    body += para({ text: '', line: 800 });
    body += para({ runs: [{ text: '安全操作规程' }], align: 'center', sz: 24, cn: '宋体', after: 200, line: 300 });
    body += para({ runs: [{ text: '建筑工程施工安全操作规程', b: true }], align: 'center', sz: 60, cn: '黑体', after: 200, line: 300 });
    body += para({ runs: [{ text: 'DB11/T 1833-2021　工种与设备条文摘编' }], align: 'center', sz: 24, after: 400, line: 300 });
    body += para({ text: '', line: 400 });

    var metaW = [1700, 4600];
    var coverRows = [
      ['编　号', cover.serial || ''],
      ['公司名称', cover.company || ''],
      ['项目名称', cover.project || ''],
      ['作业单位', cover.unit || ''],
      ['时　　间', cover.date || ''],
    ].map(function (r) {
      return {
        cells: [
          { text: r[0], w: metaW[0], align: 'center', b: true },
          { text: r[1], w: metaW[1], align: 'left', cn: '宋体' },
        ],
        height: 567,
      };
    });
    body += table(coverRows, metaW, { align: 'center' });
    body += para({ text: '', line: 500 });
    body += para({
      runs: [{ text: [cover.company, cover.project].filter(Boolean).join('　') }],
      align: 'center',
      sz: 24,
      line: 300,
      sectPr: coverSect,
    });

    /* 封面最后一段带 sectPr（分节符已经换页），目录标题不再加 pageBreak，否则多一页空白 */
    body += para({ runs: [{ text: '目　　录', b: true }], align: 'center', sz: 36, cn: '黑体', after: 300 });

    function tocGroup(title, list, first) {
      if (!list.length) return;
      body += para({ runs: [{ text: title, b: true }], sz: 22, cn: '黑体', before: first ? 0 : 200, after: 100 });
      list.forEach(function (c) {
        body += para({
          runs: [{ text: c.name }, { tab: true }, { text: chapterCount(c) + ' 条' }],
          tabs: [{ pos: CONTENT_W, leader: 'dot' }],
          after: 40,
          line: 280,
        });
      });
    }
    tocGroup('第一部分　工种安全操作规程', trades, true);
    tocGroup('第二部分　设备安全操作规程', equips, false);
    tocGroup('第三部分　自建规程', owns, false);

    chapters.forEach(function (c) {
      body += para({
        runs: [{ text: (c.custom ? '' : secLabel(c) + '　') + c.name, b: true }],
        sz: 32,
        cn: '黑体',
        pageBreak: true,
        after: 200,
        keepNext: true,
      });
      body += flowWord(flow(c));
    });

    return buildDocx('安全操作规程', body, { footer: true });
  }

  function docxSheet(ch, cover, img) {
    var total = JD_COLS.reduce(function (a, b) { return a + b; }, 0);
    var scale = CONTENT_W / total;
    var widths = JD_COLS.map(function (c) { return Math.round(c * scale); });
    function w(from, to) {
      var sum = 0;
      for (var i = from - 1; i < to; i += 1) sum += widths[i];
      return sum;
    }

    /* 交底内容拆成「一段一行」放进表格：
       Word 的长行跨页时会丢掉左右框线（行被劈开的那半页不画竖线），
       拆成一堆矮行、只给左右框线不画横线，翻页就断在行与行之间，框线一直在。 */
    var chunks = [
      para({ runs: [{ text: '交底内容：', b: true }], after: 60 }),
      para({ runs: [{ text: '【' + ch.name + '】安全操作规程', b: true }], after: 100 }),
    ];

    flow(ch).forEach(function (n) {
      if (n.t === 'sec') {
        chunks.push(
          para({ runs: [{ text: n.label + '　' + n.name, b: true }], sz: 22, cn: '黑体', before: 120, after: 60, keepNext: true })
        );
        return;
      }
      n.blocks.forEach(function (b, i) {
        if (b.t === 'table') {
          var row0 = (b.rows && b.rows[0]) || [];
          var cols = row0.length || 1;
          var each = Math.floor(CONTENT_W / cols);
          chunks.push(
            table(
              (b.rows || []).map(function (r, ri) {
                return { cells: r.map(function (cell) { return { text: cell, w: each, b: ri === 0, sz: 18 }; }) };
              }),
              row0.map(function () { return each; }),
              { align: 'center' }
            ) + para({ text: '', line: 120 })
          );
          return;
        }
        var text = (i === 0 && b.t === 'p' ? n.label : '') + (b.label || '') + b.text;
        chunks.push(
          para({
            text: text,
            indent: b.t === 'num' ? 420 : b.t === 'deep' ? 840 : 0,
            after: 40,
            line: 300,
          })
        );
      });
    });

    var sigImg = img
      ? { relId: 'rIdImg1', file: 'sig1.' + img.ext, ext: img.ext, mime: img.mime, bytes: img.bytes }
      : null;
    var directorCell = sigImg
      ? { span: 2, w: w(4, 5), align: 'center', paras: imgPara('rIdImg1', 720000, 300000) }
      : { text: cover.director || '', span: 2, w: w(4, 5), align: 'center' };

    var rows = [
      {
        cells: [
          { text: '安全操作规程交底表', span: 6, w: w(1, 6), b: true, sz: 32, cn: '黑体', align: 'center' },
          { text: '编号', span: 1, w: w(7, 7), align: 'center' },
          { text: cover.serial || '', span: 2, w: w(8, 9), align: 'center' },
        ],
        height: 680,
      },
      {
        cells: [
          { text: '工程名称', span: 2, w: w(1, 2), align: 'center' },
          { text: cover.project || '', span: 2, w: w(3, 4), align: 'center' },
          { text: '施工单位', span: 2, w: w(5, 6), align: 'center' },
          { text: cover.company || '', span: 3, w: w(7, 9), align: 'center' },
        ],
        height: 567,
      },
      {
        cells: [
          { text: '作业单位', span: 2, w: w(1, 2), align: 'center' },
          { text: cover.unit || '', span: 2, w: w(3, 4), align: 'center' },
          { text: '工种/作业/设备', span: 2, w: w(5, 6), align: 'center' },
          { text: ch.name, span: 3, w: w(7, 9), align: 'center' },
        ],
        height: 567,
      },
      { cells: [{ span: 9, w: CONTENT_W, valign: 'top', paras: chunks[0], borders: { t: true, b: false, l: true, r: true } }] },
    ].concat(
      chunks.slice(1).map(function (p) {
        return {
          cells: [
            { span: 9, w: CONTENT_W, valign: 'top', paras: p, borders: { t: false, b: false, l: true, r: true } },
          ],
        };
      })
    ).concat([
      {
        cells: [{ text: '针对性交底：', span: 9, w: CONTENT_W, align: 'left', valign: 'top' }],
        height: 567,
      },
      {
        cells: [
          { text: '交底人', w: w(1, 1), span: 1, align: 'center', vmerge: 'restart' },
          { text: '项目安全总监签名', span: 2, w: w(2, 3), align: 'center' },
          directorCell,
          { text: '接受交底负责人签名', span: 3, w: w(6, 8), align: 'center' },
          { text: '', w: w(9, 9), span: 1, align: 'center' },
        ],
        height: 850,
      },
      {
        cells: [
          { vmerge: 'continue', w: w(1, 1), span: 1 },
          { text: '项目安全员签名', span: 2, w: w(2, 3), align: 'center' },
          { text: '', span: 2, w: w(4, 5), align: 'center' },
          { text: '交底时间', span: 3, w: w(6, 8), align: 'center' },
          { text: cover.sheetDate || '', w: w(9, 9), span: 1, align: 'center' },
        ],
        height: 850,
      },
      {
        cells: [
          { text: '接受交底人签名', w: w(1, 1), span: 1, align: 'center' },
          { text: '', span: 8, w: w(2, 9), align: 'center' },
        ],
        height: 850,
      },
      {
        cells: [
          {
            span: 9,
            w: CONTENT_W,
            align: 'left',
            valign: 'center',
            sz: 17,
            paras: para({
              text: '注：1、交底类别指总分包安全技术交底、专项施工方案安全技术交底、工人岗前安全技术交底、季节性交底等；2、专项施工方案交底内容较多时可附有关交底资料；3、本表一式二份，交底人、接受交底人各一份，交底人一份存档。',
              sz: 17,
              align: 'left',
              line: 260,
            }),
          },
        ],
      },
    ]);

    var tbl = table(rows, widths, { align: 'center' });
    return buildDocx('安全操作规程交底表', tbl, {
      footer: false,
      marT: 850,
      marB: 850,
      marL: 794,
      marR: 794,
      images: sigImg ? [sigImg] : [],
    });
  }

  /* ---------------- 插件 ---------------- */

  /* 自检钩子：不接界面也能把生成器单独跑一遍（Node / 控制台），验证 .docx 与打印 HTML */
  try {
    window.__URB_PROC_DEBUG__ = { docxBook: docxBook, docxSheet: docxSheet, bookPdfHtml: bookPdfHtml, sheetPdfHtml: sheetPdfHtml, b64: b64, flow: flow };
  } catch (e) {
    /* 没有 window 就算了 */
  }

  UrbanSafePlugins.register({
    id: PLUGIN_ID,

    render: function (el, ctx) {
      var chapters = [];
      var custom = [];
      /* 封面要素与交底表流水号按工程分开存：cover/<工程id>、serial/<工程id>。
         封面上的工程名、单位、签发人、序号都是逐项目的事，以前全工程共用一份，
         切工程还印着上一个项目的封面。自定义规程（custom）是企业级知识，仍全局共用。 */
      var pid = (ctx.project && ctx.project.id) || 'default';
      function kCover() {
        return KEY_COVER + '/' + pid;
      }
      function kSerial() {
        return KEY_SERIAL + '/' + pid;
      }
      var cover = {
        serial: '',
        company: '中国五冶集团有限公司',
        project: (ctx.project && ctx.project.name) || '',
        unit: '',
        date: todayStr(),
        sheetDate: todayStr(),
        director: '',
        directorSign: '',
      };
      /* 交底表流水号：前缀 + 三位序号，存插件自己的键值（不动业务表） */
      var serial = { prefix: 'JD' + new Date().getFullYear() + '-', seq: 0 };
      /* 电子签名（基础数据 · 人员台账里传的图），只读 */
      var sigs = [];
      var sigUrls = {};
      var orgList = [];
      var lastOpenDir = 0;
      var sayTimer = 0;
      var keyword = '';
      var selectedId = null;
      var editor = null;
      var confirmDel = null;
      var msg = { text: '', error: false };
      var saveTimer = null;
      var busy = false;
      var destroyed = false;

      el.innerHTML =
        '<div class="proc">' +
        '  <div class="proc-bar">' +
        '    <div class="proc-select">' +
        '      <button type="button" class="input proc-dir" data-act="pick-dir" aria-haspopup="listbox" aria-expanded="false" aria-label="选择规程">' +
        '        <span class="proc-dir-text" data-dir-text>选择规程</span>' +
        '        <span class="proc-dir-chev">' + ICON_CHEV + '</span>' +
        '      </button>' +
        '    </div>' +
        '    <input class="input proc-search" data-search placeholder="搜索工种 / 设备 / 条文" aria-label="搜索规程">' +
        '    <span class="proc-count" data-count></span>' +
        '    <button type="button" class="btn btn-quiet btn-sm" data-act="new">+ 新增规程</button>' +
        '    <button type="button" class="proc-chip" data-act="open-dir" title="打开导出文件夹" aria-label="打开导出文件夹">' +
        ICON_FOLDER +
        '<span>导出文件夹</span></button>' +
        '    <div class="proc-menu-wrap">' +
        '      <button type="button" class="btn btn-primary btn-sm" data-act="menu" aria-haspopup="menu" aria-expanded="false">导出 <span class="proc-caret">▾</span></button>' +
        '      <div class="proc-menu" data-menu role="menu" hidden>' +
        '        <button type="button" role="menuitem" data-act="book-docx"><span>整本 · Word</span><em>.docx</em></button>' +
        '        <button type="button" role="menuitem" data-act="book-pdf"><span>整本 · PDF</span><em>.pdf</em></button>' +
        '        <div class="proc-menu-sep"></div>' +
        '        <button type="button" role="menuitem" data-act="one-docx"><span>本篇交底表 · Word</span><em>.docx</em></button>' +
        '        <button type="button" role="menuitem" data-act="one-pdf"><span>本篇交底表 · PDF</span><em>.pdf</em></button>' +
        '      </div>' +
        '    </div>' +
        '  </div>' +
        '  <div class="proc-msg" data-msg hidden></div>' +
        '  <div class="proc-main">' +
        '    <div class="card proc-content">' +
        '      <div class="card-head"><span class="card-title" data-title>操作规程</span>' +
        '        <span class="card-hint" data-meta></span>' +
        '        <span class="proc-head-acts" data-head-acts></span></div>' +
        '      <div class="proc-body" data-body><div class="proc-loading">正在读取规程库…</div></div>' +
        '    </div>' +
        '    <div class="card proc-meta">' +
        '      <div class="card-head"><span class="card-title">文书要素</span><span class="card-hint">整本 / 单篇共用</span></div>' +
        '      <div class="proc-fields">' +
        '        <div class="proc-field"><span>交底表编号</span>' +
        '          <div class="proc-inline">' +
        '            <input class="input" data-cover="serial" placeholder="留空＝导出时自动取号">' +
        '            <button type="button" class="proc-mini" data-act="next-serial" title="取下一个流水号" aria-label="取下一个流水号">' + ICON_REDO + '</button>' +
        '          </div>' +
        '          <p class="proc-tip">下一个 <b data-next-serial>—</b> · <button type="button" class="proc-link" data-act="reset-serial">从头编</button></p>' +
        '        </div>' +
        '        <label class="proc-field"><span>封面日期</span><input class="input" type="date" data-cover="date"></label>' +
        '        <label class="proc-field"><span>交底时间</span><input class="input" type="date" data-cover="sheetDate"></label>' +
        '        <div class="proc-field"><span>安全总监</span>' +
        '          <div class="proc-inline">' +
        '            <input class="input" data-cover="director" placeholder="姓名，手输或下拉选">' +
        '            <button type="button" class="proc-mini" data-act="pick-director" title="从签名库里选" aria-label="从签名库里选">' + ICON_CHEV + '</button>' +
        '            <button type="button" class="proc-flag" data-act="toggle-sign" aria-pressed="false" title="导出时贴签名图">' + ICON_PEN + '</button>' +
        '          </div>' +
        '          <p class="proc-tip" data-sig-tip></p>' +
        '        </div>' +
        '        <label class="proc-field"><span>公司名称</span><input class="input" data-cover="company" placeholder="施工单位全称"></label>' +
        '        <label class="proc-field"><span>项目名称</span><input class="input" data-cover="project" placeholder="工程名称"></label>' +
        '        <div class="proc-field"><span>作业单位</span>' +
        '          <div class="proc-inline">' +
        '            <input class="input" data-cover="unit" placeholder="从参建单位选，或手输">' +
        '            <button type="button" class="proc-mini" data-act="pick-unit" title="从参建单位里选（只列施工类）" aria-label="从参建单位里选">' + ICON_CHEV + '</button>' +
        '          </div>' +
        '          <p class="proc-tip" data-unit-tip></p>' +
        '        </div>' +
        '      </div>' +
        '      <p class="proc-hint-line">编号留空＝导出时自动取号；再导沿用本号，要新号点 ⟳。快捷键 Ctrl+F 搜条文、← → 换一篇。</p>' +
        '    </div>' +
        '  </div>' +
        '  <div class="proc-pick" data-pick hidden></div>' +
        '</div>';

      var $ = function (sel) {
        return el.querySelector(sel);
      };
      var dirTextEl = $('[data-dir-text]');
      var dirBtn = $('[data-act="pick-dir"]');
      var dirRows = [];
      var bodyEl = $('[data-body]');
      var titleEl = $('[data-title]');
      var metaEl = $('[data-meta]');
      var headActsEl = $('[data-head-acts]');
      var countEl = $('[data-count]');
      var msgEl = $('[data-msg]');
      var menuEl = $('[data-menu]');
      var menuBtn = $('[data-act="menu"]');
      var pickEl = $('[data-pick]');
      var nextSerialEl = $('[data-next-serial]');
      var sigTipEl = $('[data-sig-tip]');
      var unitTipEl = $('[data-unit-tip]');
      var signBtn = $('[data-act="toggle-sign"]');
      var searchEl = $('[data-search]');
      var fieldsEl = el.querySelector('.proc-fields');

      /* 挂载时预量浮层尺寸（有说明行 / 无说明行两种），第一次点开就不用再整页重排 */
      try {
        ensurePickMetrics('');
        ensurePickMetrics('预量');
      } catch (e) {
        /* 量不到就等第一次打开时再量 */
      }

      /* 先读本工程的键；没有就把老键（全工程共用）那份搬过来，并落回本工程的键。
         老键从此不再读。cover 搬过来时把工程名改成本工程名，免得印上一个项目的名字。 */
      function readScoped(nk, ok, fix) {
        return ctx.data
          .get(nk)
          .catch(function () {
            return null;
          })
          .then(function (v) {
            if (v) return v;
            return ctx.data
              .get(ok)
              .catch(function () {
                return null;
              })
              .then(function (old) {
                if (!old) return null;
                var out = fix ? fix(old) : old;
                ctx.data.set(nk, out).catch(function () {});
                /* 老键搬完就删掉：留着的话，换到另一个工程又会把同一份封面搬过去 */
                ctx.data.delete(ok).catch(function () {});
                return out;
              });
          });
      }

      function fixCoverProject(raw) {
        try {
          var c = JSON.parse(raw);
          if (c && typeof c === 'object') {
            var name = (ctx.project && ctx.project.name) || '';
            if (name) c.project = name;
            return JSON.stringify(c);
          }
        } catch (e) {
          /* 存档坏了就原样搬，后面 hydrate 自己会兜 */
        }
        return raw;
      }

      function persistCover() {
        if (saveTimer) window.clearTimeout(saveTimer);
        saveTimer = window.setTimeout(function () {
          ctx.data.set(kCover(), JSON.stringify(cover)).catch(function () {});
        }, 500);
      }

      /* --- 封面字段：边填边存（停手 500ms） --- */
      el.querySelectorAll('[data-cover]').forEach(function (input) {
        var key = input.getAttribute('data-cover');
        input.value = cover[key] || '';
        input.addEventListener('input', function () {
          cover[key] = input.value;
          if (key === 'director') paintSig();
          if (key === 'unit') paintUnitTip();
          persistCover();
        });
      });

      function say(text, error) {
        msg.text = text;
        msg.error = !!error;
        if (sayTimer) {
          window.clearTimeout(sayTimer);
          sayTimer = 0;
        }
        msgEl.hidden = !text;
        msgEl.textContent = text || '';
        msgEl.className = 'proc-msg' + (error ? ' is-error' : '');
        /* 导出回执 3 秒后自己消失，别一直压在卡片下方 */
        if (text) {
          sayTimer = window.setTimeout(function () {
            msgEl.hidden = true;
            sayTimer = 0;
          }, 3000);
        }
      }

      /* --- 交底表流水号：JD2026-001 → 002，可手填覆盖 --- */

      function serialLabel(n) {
        return serial.prefix + String(n).padStart(3, '0');
      }

      function paintSerial() {
        if (nextSerialEl) nextSerialEl.textContent = serialLabel(serial.seq + 1);
      }

      function saveSerial() {
        ctx.data.set(kSerial(), JSON.stringify(serial)).catch(function () {});
      }

      function takeSerial() {
        var no = serialLabel(serial.seq + 1);
        serial.seq += 1;
        saveSerial();
        paintSerial();
        return no;
      }

      /** 手填的编号若形如「前缀+数字」，把计数器顶到它后面，避免下次撞号 */
      function bumpFromManual(no) {
        var m = /^(.*?)(\d+)$/.exec(String(no || '').trim());
        if (!m) return;
        var n = parseInt(m[2], 10);
        if (!n) return;
        if (m[1] && m[1] !== serial.prefix) serial.prefix = m[1];
        if (n > serial.seq) {
          serial.seq = n;
          saveSerial();
          paintSerial();
        }
      }

      /* --- 电子签名（基础数据 · 人员台账上传的图），只读 --- */

      function sigFor(name) {
        var n = String(name || '').trim();
        if (!n) return null;
        for (var i = 0; i < sigs.length; i += 1) {
          if (String(sigs[i].name || '').trim() === n) return sigs[i];
        }
        return null;
      }

      function paintSig() {
        var s = sigFor(cover.director);
        var on = cover.directorSign === '1';
        if (signBtn) {
          signBtn.classList.toggle('is-on', !!(on && s));
          signBtn.setAttribute('aria-pressed', on && s ? 'true' : 'false');
          signBtn.disabled = !s;
          signBtn.title = s ? '导出时贴签名图' : '这个姓名还没有签名图（去「基础数据 · 人员台账」上传）';
        }
        if (!sigTipEl) return;
        if (!String(cover.director || '').trim()) sigTipEl.textContent = '签名库里有 ' + sigs.length + ' 个人，可点 ▾ 选';
        else if (!s) sigTipEl.textContent = '「' + cover.director + '」没有签名图，只能打印姓名';
        else sigTipEl.textContent = on ? '导出时贴签名图，不打印姓名' : '有签名图，点 ✍ 可改成贴签名';
      }

      /* --- 下拉选择面板（自绘，和导出菜单同一套样式；不用原生 datalist / select） --- */
      /* 自带筛选框 + ↑↓ Enter + 分组标题：参建单位、规程目录都能这么选 */

      var pickOff = null;
      var pickDocHandler = null;
      var pickState = null;

      function closePick() {
        if (!pickEl) return;
        pickEl.hidden = true;
        pickEl.innerHTML = '';
        pickOff = null;
        pickState = null;
        if (pickDocHandler) {
          document.removeEventListener('mousedown', pickDocHandler, true);
          pickDocHandler = null;
        }
      }

      /* 键盘只挂一次：以前每次打开都 addEventListener，开十次就叠十个处理器，越用越卡 */
      pickEl.addEventListener('keydown', function (ev) {
        var st = pickState;
        if (!st) return;
        if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
          ev.preventDefault();
          ev.stopPropagation();
          if (!st.shown.length) return;
          st.cur = (st.cur + (ev.key === 'ArrowDown' ? 1 : st.shown.length - 1)) % st.shown.length;
          st.markCur();
        } else if (ev.key === 'Enter') {
          ev.preventDefault();
          ev.stopPropagation();
          var it = st.shown[st.cur];
          var fn = st.onPick;
          closePick();
          if (it) fn(it, st.cur);
        } else if (ev.key === 'Escape') {
          ev.stopPropagation();
          closePick();
        }
      });

      /* 浮层尺寸只在首次用到时量一次并缓存：每次打开都读 offsetHeight 会强制整页重排（正文上千条），
         一次点击就卡 60ms 左右。量完就只用算的，打开时不再触发重排。
         量尺寸必须用一个临时探针节点——早先直接拿 pickEl 换 innerHTML 去量，会把刚画好的列表清空，
         现象就是"第一次点目录弹出个空框，关掉再点才正常" */
      var pickMetrics = {};
      /* 探针量不到时按 36 行高 / 48 表头兜底，别让调用方除零 */
      var PICK_FALLBACK = { rowH: 36, headH: 48 };
      function ensurePickMetrics(noteText) {
        var key = noteText ? 'note' : 'plain';
        if (pickMetrics[key]) return pickMetrics[key];
        var probe = document.createElement('div');
        probe.className = 'proc-pick';
        probe.setAttribute('aria-hidden', 'true');
        probe.style.cssText = 'position:absolute;left:-9999px;top:0;width:320px;visibility:hidden;max-width:none';
        probe.innerHTML =
          '<div class="proc-pick-q-wrap"><input class="proc-pick-q" type="text" tabindex="-1"></div>' +
          (noteText ? '<div class="proc-pick-note">' + esc(noteText) + '</div>' : '') +
          '<div class="proc-pick-in"><button type="button">样</button><button type="button">样</button></div>';
        el.appendChild(probe);
        var list = probe.querySelector('.proc-pick-in');
        var rowH = (list.firstElementChild && list.firstElementChild.offsetHeight) || 0;
        if (rowH) pickMetrics[key] = { rowH: rowH, headH: probe.offsetHeight - list.offsetHeight };
        if (probe.parentNode) probe.parentNode.removeChild(probe);
        return pickMetrics[key] || PICK_FALLBACK;
      }

      function openPick(btn, items, onPick, opts) {
        if (!pickEl) return;
        opts = opts || {};
        if (!pickEl.hidden && pickOff === btn) {
          closePick();
          return;
        }
        closePick();
        var q = '';
        var st = { items: items, shown: items.slice(), cur: 0, onPick: onPick, listEl: null, markCur: null };
        pickState = st;

        pickEl.innerHTML =
          '<div class="proc-pick-q-wrap">' +
          '<input class="proc-pick-q" type="text" autocomplete="off" placeholder="' +
          esc(opts.placeholder || '输入名称筛选') + '" aria-label="筛选">' +
          '</div>' +
          (opts.note ? '<div class="proc-pick-note">' + esc(opts.note) + '</div>' : '') +
          '<div class="proc-pick-in" role="listbox"></div>';
        var listEl = pickEl.querySelector('.proc-pick-in');
        var qEl = pickEl.querySelector('.proc-pick-q');
        st.listEl = listEl;

        st.markCur = function () {
          listEl.querySelectorAll('[data-pick-i]').forEach(function (b) {
            b.classList.toggle('is-cur', parseInt(b.getAttribute('data-pick-i'), 10) === st.cur);
          });
          var hit = listEl.querySelector('.is-cur');
          if (hit && hit.scrollIntoView) hit.scrollIntoView({ block: 'nearest' });
        };

        function place() {
          var host = el.querySelector('.proc').getBoundingClientRect();
          var r = btn.getBoundingClientRect();
          var field = btn.closest('.proc-field') || btn;
          var fr = field.getBoundingClientRect();
          /* 按视口算可用空间（.proc 比窗口还高，用它的 height 会误判）；上下都放不下就让列表内部滚 */
          var availBelow = window.innerHeight - 16 - (r.bottom + 6);
          var availAbove = r.top - 22;
          /* 默认向下展开（和普通下拉一致），下方实在挤不下才上弹 */
          var below = availBelow >= 220 || availBelow >= availAbove;
          var avail = below ? availBelow : availAbove;
          var m = ensurePickMetrics(opts.note || '');
          /* headH 已含浮层内边距与 1px 边框，行数按可用高度取整，列表底部就不会露半个名字 */
          var rows = Math.max(2, Math.floor((Math.min(avail, 360) - m.headH) / m.rowH));
          var hFinal = m.headH + rows * m.rowH;
          pickEl.style.left = Math.max(8, fr.left - host.left) + 'px';
          /* 字段只有 260 宽，单位名 / 规程名会被折行：放宽到 320，仍不超出插件区 */
          pickEl.style.width = Math.min(Math.max(fr.width, 320), host.width - 16) + 'px';
          /* 高度对齐整行：列表底部不出现"半个名字" */
          pickEl.style.maxHeight = hFinal + 'px';
          pickEl.style.top = (below ? r.bottom - host.top + 6 : Math.max(8, r.top - host.top - hFinal - 6)) + 'px';
        }

        function paint() {
          var kw = q.trim().toLowerCase();
          st.shown = items.filter(function (it) {
            return (
              !kw ||
              (it.label + ' ' + (it.hint || '') + ' ' + (it.group || '')).toLowerCase().indexOf(kw) >= 0
            );
          });
          if (st.cur >= st.shown.length) st.cur = Math.max(0, st.shown.length - 1);
          var html = '';
          var lastGroup = null;
          st.shown.forEach(function (it, i) {
            if (it.group && it.group !== lastGroup) {
              html += '<p class="proc-pick-group">' + esc(it.group) + '</p>';
              lastGroup = it.group;
            }
            html +=
              '<button type="button" role="option" data-pick-i="' + i + '"' +
              (i === st.cur ? ' class="is-cur" aria-selected="true"' : '') + '>' +
              '<span>' + esc(it.label) + '</span>' +
              (it.hint ? '<em>' + esc(it.hint) + '</em>' : '') +
              '</button>';
          });
          listEl.innerHTML = html || '<p class="proc-pick-empty">没有匹配的项</p>';
          listEl.querySelectorAll('[data-pick-i]').forEach(function (b) {
            b.addEventListener('click', function () {
              var idx = parseInt(b.getAttribute('data-pick-i'), 10);
              var it = st.shown[idx];
              closePick();
              if (it) onPick(it, idx);
            });
            b.addEventListener('mousemove', function () {
              var idx = parseInt(b.getAttribute('data-pick-i'), 10);
              if (idx === st.cur) return;
              st.cur = idx;
              st.markCur();
            });
          });
          place();
        }

        pickEl.hidden = false;
        pickOff = btn;
        paint();
        if (btn.setAttribute) btn.setAttribute('aria-expanded', 'true');
        if (qEl) {
          qEl.value = '';
          /* preventScroll：别让聚焦把字段区 / 页面顺手滚一下，看着就是"卡顿" */
          try {
            qEl.focus({ preventScroll: true });
          } catch (e) {
            qEl.focus();
          }
          qEl.addEventListener('input', function () {
            q = qEl.value;
            st.cur = 0;
            paint();
          });
        }
        pickDocHandler = function (ev) {
          if (pickEl.contains(ev.target)) return;
          closePick();
        };
        document.addEventListener('mousedown', pickDocHandler, true);
      }

      /** 作业单位只列真正干活的：分包 / 租赁 / 维保；建设、勘察、设计、监理、检测、供应 都不做作业交底 */
      var UNIT_KINDS = ['分包', '租赁', '维保'];
      function unitPool() {
        return orgList.filter(function (o) {
          var k = String(o.kind || '').trim();
          return !k || UNIT_KINDS.indexOf(k) >= 0;
        });
      }
      function paintUnitTip() {
        if (!unitTipEl) return;
        var name = String(cover.unit || '').trim();
        if (!name) {
          unitTipEl.textContent = '只列分包 / 租赁 / 维保（' + unitPool().length + ' 家），也可直接手输';
          return;
        }
        var hit = null;
        for (var i = 0; i < orgList.length; i += 1) {
          if (String(orgList[i].name || '').trim() === name) {
            hit = orgList[i];
            break;
          }
        }
        if (!hit) {
          unitTipEl.textContent = '手输单位，不在参建单位台账里';
          return;
        }
        var k = String(hit.kind || '').trim();
        unitTipEl.textContent =
          (k || '未分类') + (UNIT_KINDS.indexOf(k) >= 0 ? '' : ' · 不是施工作业单位，导出的交底表请核对');
      }

      /* --- 入口：加载数据（参考库脚本 + 自建 + 封面） --- */
      function loadLibrary() {
        return new Promise(function (resolve, reject) {
          if (window.__URB_PROCEDURES__) {
            resolve(window.__URB_PROCEDURES__);
            return;
          }
          var s = document.createElement('script');
          var done = false;
          s.src = ctx.asset('data/procedures.js');
          s.async = true;
          s.onload = function () {
            done = true;
            if (window.__URB_PROCEDURES__) resolve(window.__URB_PROCEDURES__);
            else reject(new Error('规程数据脚本已加载，但没有读到内容'));
          };
          s.onerror = function () {
            done = true;
            reject(new Error('读不到规程数据：' + s.src));
          };
          document.head.appendChild(s);
          window.setTimeout(function () {
            if (!done) reject(new Error('读取规程数据超时'));
          }, 8000);
        });
      }

      function hydrate(stored) {
        try {
          if (stored && stored.custom) {
            var arr = JSON.parse(stored.custom);
            if (Array.isArray(arr)) custom = arr;
          }
        } catch (e) {
          custom = [];
        }
        try {
          if (stored && stored.cover) {
            var c = JSON.parse(stored.cover);
            Object.keys(cover).forEach(function (k) {
              if (typeof c[k] === 'string' && c[k]) cover[k] = c[k];
            });
            el.querySelectorAll('[data-cover]').forEach(function (input) {
              input.value = cover[input.getAttribute('data-cover')] || '';
            });
          }
        } catch (e) {
          /* 封面存坏了就用默认值 */
        }
        rebuild();
        var keep = recallSel();
        if (keep && chapters.some(function (c) { return c.id === keep; })) selectedId = keep;
        paintDir();
        paintDetail();
        paintSerial();
        paintSig();
        paintUnitTip();
      }

      function rememberSel(id) {
        try {
          window.sessionStorage.setItem(KEY_SEL, id || '');
        } catch (e) {
          /* 隐私模式写不进去就算了 */
        }
      }

      function recallSel() {
        try {
          return window.sessionStorage.getItem(KEY_SEL) || '';
        } catch (e) {
          return '';
        }
      }

      function rebuild() {
        chapters = (DATA.chapters || []).map(function (c) {
          return {
            id: 'c' + c.no,
            no: c.no,
            kind: c.kind,
            name: c.name,
            origin: c.origin,
            sections: c.sections,
            custom: false,
          };
        });
        custom.forEach(function (item) {
          chapters.push({
            id: item.id,
            no: '',
            kind: item.kind,
            name: item.name,
            sections: [
              {
                no: '',
                name: '',
                clauses: (item.clauses || []).map(function (t, i) {
                  return { no: String(i + 1), blocks: [{ t: 'p', text: t }] };
                }),
              },
            ],
            custom: true,
          });
        });
        if (selectedId && !chapters.some(function (c) { return c.id === selectedId; })) selectedId = null;
        if (!selectedId && chapters.length) selectedId = chapters[0].id;
      }

      function current() {
        return chapters.filter(function (c) { return c.id === selectedId; })[0] || null;
      }

      function hits(c, kw) {
        if (!kw) return 0;
        var n = 0;
        c.sections.forEach(function (sec) {
          sec.clauses.forEach(function (cl) {
            var text = cl.blocks
              .map(function (b) {
                return b.t === 'table'
                  ? (b.rows || []).map(function (r) { return r.join(' '); }).join(' ')
                  : b.text || '';
              })
              .join(' ');
            if (text.toLowerCase().indexOf(kw.toLowerCase()) >= 0) n += 1;
          });
        });
        return n;
      }

      /** 目录（自绘下拉，替掉原生 select：WebView2 里 appearance:none 的 select 顶边会画出一条灰杠） */
      function paintDir() {
        var kw = keyword.trim().toLowerCase();
        var rows = chapters.filter(function (c) {
          if (!kw) return true;
          return c.name.toLowerCase().indexOf(kw) >= 0 || hits(c, kw) > 0;
        });
        if (rows.length && !rows.some(function (c) { return c.id === selectedId; })) {
          selectedId = rows[0].id;
        }
        dirRows = rows;
        var cur = rows.filter(function (c) { return c.id === selectedId; })[0];
        dirTextEl.textContent = cur
          ? cur.name + ' · ' + chapterCount(cur) + ' 条'
          : rows.length ? '选一篇规程' : '没有匹配的规程';
        dirTextEl.classList.toggle('is-empty', !cur);
        dirBtn.setAttribute('aria-label', '选择规程：' + (cur ? cur.name : '未选'));
        countEl.textContent = rows.length + ' / ' + chapters.length + ' 篇';
      }

      function paintDetail() {
        if (editor) return paintEditor();
        var c = current();
        headActsEl.innerHTML = '';
        if (!c) {
          titleEl.textContent = '操作规程';
          metaEl.textContent = '';
          bodyEl.innerHTML =
            '<div class="empty"><div class="empty-icon">❑</div><div class="empty-title">选一篇规程</div>' +
            '<div class="empty-hint">上面下拉里按工种或设备挑，右边填好文书要素就能导出。</div></div>';
          return;
        }
        var kw = keyword.trim();
        titleEl.textContent = c.name;
        metaEl.textContent =
          (c.custom ? '自建规程' : kindName(c.kind) + '安全操作规程') + ' · ' + chapterCount(c) + ' 条' +
          (!c.custom && c.origin ? ' · 原文第 ' + c.origin + ' 章' : '');
        if (c.custom) {
          headActsEl.innerHTML =
            '<button type="button" class="btn btn-quiet btn-sm" data-act="edit">编辑</button>' +
            '<button type="button" class="btn btn-quiet btn-sm" data-act="del">删除</button>';
        }
        bodyEl.classList.remove('is-editor');
        bodyEl.innerHTML = cardHtml(c, kw);
        bodyEl.scrollTop = 0;
      }

      /* --- 自建条目编辑 --- */

      function paintEditor() {
        var e = editor;
        bodyEl.classList.add('is-editor');
        titleEl.textContent = e.id ? '编辑规程' : '新增规程';
        metaEl.textContent = '存在插件自己的键值里，不动底座数据';
        headActsEl.innerHTML = '';
        bodyEl.innerHTML =
          '<div class="proc-editor">' +
          '<div class="proc-editor-row">' +
          '<label class="proc-field"><span>名称</span><input class="input" data-e="name" placeholder="如：装配式构件安装工"></label>' +
          '<div class="proc-field"><span>类别</span>' +
          '<div class="proc-seg" data-e="kind" role="group" aria-label="类别">' +
          '<button type="button" data-kind="trade">工种</button>' +
          '<button type="button" data-kind="equip">设备</button>' +
          '</div></div>' +
          '</div>' +
          '<label class="proc-field"><span>条文</span><textarea class="textarea" data-e="text" placeholder="一行一条，自动编号 1、2、3…&#10;作业前应检查吊具、索具，确认完好。&#10;高处作业应系挂安全带。"></textarea></label>' +
          '<p class="proc-hint-line">按行拆条，空行忽略。导出单篇时套《安全操作规程交底表》，整本导出排在目录第三部分。</p>' +
          '<div class="proc-editor-acts">' +
          '<button type="button" class="btn btn-primary" data-act="save-custom">保存</button>' +
          '<button type="button" class="btn btn-quiet" data-act="cancel-custom">取消</button>' +
          '</div></div>';

        var nameEl = bodyEl.querySelector('[data-e="name"]');
        var textEl = bodyEl.querySelector('[data-e="text"]');
        nameEl.value = e.name || '';
        textEl.value = (e.clauses || []).join('\n');
        var segEl = bodyEl.querySelector('.proc-seg');
        var paintSeg = function (k) {
          segEl.setAttribute('data-value', k);
          segEl.querySelectorAll('[data-kind]').forEach(function (b) {
            var on = b.getAttribute('data-kind') === k;
            b.classList.toggle('is-on', on);
            b.setAttribute('aria-pressed', on ? 'true' : 'false');
          });
        };
        paintSeg(e.kind || 'trade');
        segEl.addEventListener('click', function (ev) {
          var b = ev.target.closest('[data-kind]');
          if (b) paintSeg(b.getAttribute('data-kind'));
        });
        window.setTimeout(function () {
          nameEl.focus();
        }, 30);
      }

      function saveCustom() {
        var name = bodyEl.querySelector('[data-e="name"]').value.trim();
        var seg = bodyEl.querySelector('.proc-seg');
        var kind = (seg && seg.getAttribute('data-value')) || 'trade';
        var lines = bodyEl
          .querySelector('[data-e="text"]')
          .value.split('\n')
          .map(function (s) { return s.trim(); })
          .filter(Boolean);
        if (!name) {
          say('先写规程名称', true);
          return;
        }
        if (!lines.length) {
          say('至少写一条条文，一行一条', true);
          return;
        }
        var item = { id: editor.id || 'x' + Date.now().toString(36), name: name, kind: kind, clauses: lines };
        if (editor.id) {
          custom = custom.map(function (x) { return x.id === item.id ? item : x; });
        } else {
          custom.push(item);
        }
        selectedId = item.id;
        rememberSel(item.id);
        editor = null;
        rebuild();
        paintDir();
        paintDetail();
        ctx.data
          .set(KEY_CUSTOM, JSON.stringify(custom))
          .then(function () {
            say('已保存「' + name + '」');
          })
          .catch(function (e) {
            say('保存失败：' + e, true);
          });
      }

      /* --- 导出 --- */

      function currentCover() {
        return {
          serial: cover.serial,
          company: cover.company,
          project: cover.project,
          unit: cover.unit,
          date: cover.date,
          sheetDate: cover.sheetDate,
          director: cover.director,
          directorSign: cover.directorSign,
        };
      }

      /** 图片 URL → { bytes, mime, ext }：签名图要嵌进 .docx 的 word/media */
      function decodeDataUrl(url) {
        var m = /^data:([^;]+);base64,(.*)$/.exec(String(url || ''));
        if (!m) return null;
        var bin = window.atob(m[2]);
        var bytes = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
        var mime = m[1];
        return { bytes: bytes, mime: mime, ext: mime.indexOf('png') >= 0 ? 'png' : 'jpeg' };
      }

      /** 取签名图：只认「勾了贴签名 + 这个姓名在签名库里有图」 */
      function sheetSign() {
        var s = sigFor(cover.director);
        if (cover.directorSign !== '1' || !s || !s.image) return Promise.resolve(null);
        if (sigUrls[s.image]) return Promise.resolve(sigUrls[s.image]);
        return ctx.api
          .mediaDataUrl(s.image)
          .then(function (url) {
            sigUrls[s.image] = url;
            return url;
          })
          .catch(function () {
            return null;
          });
      }

      /** 交底表取号：手填优先；留空就取下一个流水号并回填输入框（同一份再导 PDF 用同一个号） */
      function sheetNo() {
        var no = String(cover.serial || '').trim();
        if (no) {
          bumpFromManual(no);
          return no;
        }
        no = takeSerial();
        cover.serial = no;
        var input = el.querySelector('[data-cover="serial"]');
        if (input) input.value = no;
        persistCover();
        return no;
      }

      function safeName(t) {
        return String(t).replace(/[\\/:*?"<>|]/g, '-');
      }

      function fileStamp(prefix) {
        return safeName(prefix + '_' + stamp());
      }

      function closeMenu() {
        menuEl.hidden = true;
        menuBtn.setAttribute('aria-expanded', 'false');
      }

      function runExport(label, work) {
        if (busy) return;
        busy = true;
        menuBtn.classList.add('is-busy');
        say('正在生成' + label + '…');
        Promise.resolve()
          .then(work)
          .then(function (path) {
            say('已导出' + label + '：' + path);
          })
          .catch(function (e) {
            say('导出失败：' + (e && e.message ? e.message : e), true);
          })
          .then(function () {
            busy = false;
            menuBtn.classList.remove('is-busy');
          });
      }

      function exportBook(fmt) {
        var pack = chapters.slice();
        runExport('整本 ' + (fmt === 'docx' ? 'Word' : 'PDF'), function () {
          if (fmt === 'docx') {
            return ctx.api.saveBinaryExport(OUT_CATEGORY, fileStamp('安全操作规程') + '.docx', b64(docxBook(pack, currentCover())));
          }
          return ctx.api.savePdfExport(OUT_CATEGORY, fileStamp('安全操作规程') + '.pdf', bookPdfHtml(pack, currentCover()));
        });
      }

      function exportOne(fmt) {
        var c = current();
        if (!c) {
          say('先选一篇规程', true);
          return;
        }
        if (busy) return;
        /* 交底表上「作业单位」是必填栏，空着导出来就是废单 */
        if (!String(cover.unit || '').trim()) {
          say('作业单位还空着，先在右栏选一家（或手输）再导出', true);
          return;
        }
        if (!String(cover.director || '').trim()) {
          say('安全总监还空着，签字栏没法打名字（或贴签名）', true);
          return;
        }
        var cv = currentCover();
        cv.serial = sheetNo();
        runExport('交底表 ' + (fmt === 'docx' ? 'Word' : 'PDF'), function () {
          return sheetSign().then(function (url) {
            var img = url ? decodeDataUrl(url) : null;
            var base = fileStamp('交底表_' + c.name + '_' + cv.serial);
            if (fmt === 'docx') {
              return ctx.api.saveBinaryExport(OUT_CATEGORY, base + '.docx', b64(docxSheet(c, cv, img)));
            }
            return ctx.api.savePdfExport(OUT_CATEGORY, base + '.pdf', sheetPdfHtml(c, cv, url));
          });
        });
      }

      /* --- 事件 --- */

      el.addEventListener('click', function (ev) {
        var t = ev.target;
        var act = t.closest && t.closest('[data-act]');
        if (!act) {
          if (!t.closest || !t.closest('.proc-menu-wrap')) closeMenu();
          return;
        }
        var name = act.getAttribute('data-act');
        if (name !== 'menu') closeMenu();
        if (name === 'menu') {
          var open = menuEl.hidden;
          menuEl.hidden = !open;
          menuBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
        } else if (name === 'book-docx') exportBook('docx');
        else if (name === 'book-pdf') exportBook('pdf');
        else if (name === 'one-docx') exportOne('docx');
        else if (name === 'one-pdf') exportOne('pdf');
        else if (name === 'open-dir') {
          /* 连点会把资源管理器弹成一堆重复窗口：这里 1.5 秒去抖，宿主侧也有同样的一道闸 */
          var now = Date.now();
          if (now - lastOpenDir < 1500) return;
          lastOpenDir = now;
          ctx.api
            .openExportsDir()
            .then(function () {
              say('已打开导出文件夹');
            })
            .catch(function (e) {
              say(String(e), true);
            });
        } else if (name === 'next-serial') {
          cover.serial = takeSerial();
          var serialInput = el.querySelector('[data-cover="serial"]');
          if (serialInput) serialInput.value = cover.serial;
          persistCover();
        } else if (name === 'reset-serial') {
          if (!window.confirm('流水号回到 001 重新编？已导出的单据号不受影响。')) return;
          serial.seq = 0;
          saveSerial();
          /* 手填的编号一并清掉，否则输入框还压着旧号，重置看起来没生效 */
          cover.serial = '';
          var resetInput = el.querySelector('[data-cover="serial"]');
          if (resetInput) resetInput.value = '';
          persistCover();
          paintSerial();
        } else if (name === 'pick-dir') {
          if (!dirRows.length) {
            say('没有匹配的规程，先把搜索词清掉', true);
            return;
          }
          var dirItems = dirRows.map(function (c) {
            return {
              id: c.id,
              label: c.name,
              hint: chapterCount(c) + ' 条',
              group: c.custom ? '自建规程' : c.kind === 'equip' ? '设备' : '工种',
            };
          });
          var nTrade = dirRows.filter(function (c) { return !c.custom && c.kind !== 'equip'; }).length;
          var nEquip = dirRows.filter(function (c) { return !c.custom && c.kind === 'equip'; }).length;
          var nCustom = dirRows.filter(function (c) { return c.custom; }).length;
          openPick(
            act,
            dirItems,
            function (it) {
              selectChapter(it.id);
            },
            {
              placeholder: '输入工种 / 设备名筛选',
              note:
                '共 ' + dirRows.length + ' 篇 · 工种 ' + nTrade + ' / 设备 ' + nEquip +
                (nCustom ? ' / 自建 ' + nCustom : ''),
            }
          );
        } else if (name === 'pick-unit') {
          /* 只列会进场的施工类单位：供应 / 设计 / 勘察 / 建设 / 监理 / 检测 都不做作业交底 */
          var pool = unitPool();
          var orgs = pool.map(function (o) {
            return { label: o.name, hint: o.kind || '未分类' };
          });
          if (!orgs.length) {
            say('基础数据里没有分包 / 租赁 / 维保单位，直接在输入框手输即可', true);
            return;
          }
          openPick(
            act,
            orgs,
            function (it) {
              cover.unit = it.label;
              var unitInput = el.querySelector('[data-cover="unit"]');
              if (unitInput) unitInput.value = it.label;
              persistCover();
              paintUnitTip();
            },
            { note: '只列分包 / 租赁 / 维保，共 ' + orgs.length + ' 家', placeholder: '输入单位名筛选' }
          );
        } else if (name === 'pick-director') {
          var names = sigs.map(function (s) {
            return { label: s.name, hint: '有签名图' };
          });
          if (!names.length) {
            say('签名库里还没有人，去「基础数据 · 人员台账」上传签名', true);
            return;
          }
          openPick(
            act,
            names,
            function (it) {
              cover.director = it.label;
              cover.directorSign = '1';
              var dirInput = el.querySelector('[data-cover="director"]');
              if (dirInput) dirInput.value = it.label;
              persistCover();
              paintSig();
            },
            { note: '签名来自「基础数据 · 人员台账」', placeholder: '输入姓名筛选' }
          );
        } else if (name === 'toggle-sign') {
          if (!sigFor(cover.director)) {
            say('「' + (cover.director || '空') + '」没有签名图，先在「基础数据 · 人员台账」上传', true);
            return;
          }
          cover.directorSign = cover.directorSign === '1' ? '' : '1';
          persistCover();
          paintSig();
        } else if (name === 'new') {
          editor = { id: '', name: '', kind: 'trade', clauses: [] };
          paintEditor();
        } else if (name === 'edit') {
          var c = current();
          if (c && c.custom) {
            var src = custom.filter(function (x) { return x.id === c.id; })[0];
            editor = { id: src.id, name: src.name, kind: src.kind, clauses: src.clauses.slice() };
            paintEditor();
          }
        } else if (name === 'del') {
          var d = current();
          if (!d || !d.custom) return;
          if (confirmDel !== d.id) {
            confirmDel = d.id;
            act.textContent = '再点一次删除';
            window.setTimeout(function () {
              confirmDel = null;
              if (act.isConnected) act.textContent = '删除';
            }, 3000);
            return;
          }
          confirmDel = null;
          custom = custom.filter(function (x) { return x.id !== d.id; });
          selectedId = null;
          editor = null;
          rebuild();
          paintDir();
          paintDetail();
          ctx.data.set(KEY_CUSTOM, JSON.stringify(custom)).catch(function () {});
          say('已删除「' + d.name + '」');
        } else if (name === 'save-custom') {
          saveCustom();
        } else if (name === 'cancel-custom') {
          editor = null;
          paintDetail();
        }
      });

      /* 目录换了以后记住选择，重开插件还停在上一篇 */
      function selectChapter(id) {
        selectedId = id;
        rememberSel(selectedId);
        editor = null;
        closeMenu();
        paintDir();
        paintDetail();
      }

      /* 不用回头上翻下拉：←/→ 直接换上一篇 / 下一篇 */
      function step(delta) {
        var kw = keyword.trim().toLowerCase();
        var rows = chapters.filter(function (c) {
          if (!kw) return true;
          return c.name.toLowerCase().indexOf(kw) >= 0 || hits(c, kw) > 0;
        });
        if (rows.length < 2) return;
        var i = 0;
        rows.forEach(function (c, idx) { if (c.id === selectedId) i = idx; });
        var next = rows[(i + delta + rows.length) % rows.length];
        selectedId = next.id;
        rememberSel(selectedId);
        editor = null;
        paintDir();
        paintDetail();
      }

      $('[data-search]').addEventListener('input', function (ev) {
        keyword = ev.target.value;
        paintDir();
        if (!editor) paintDetail();
      });
      /* 搜索框里按 Esc：先清空再失焦，不用手点 × */
      searchEl.addEventListener('keydown', function (ev) {
        if (ev.key !== 'Escape') return;
        ev.stopPropagation();
        if (keyword) {
          keyword = '';
          searchEl.value = '';
          paintDir();
          if (!editor) paintDetail();
        } else {
          searchEl.blur();
        }
      });

      /* 翻字段区时下拉浮层会错位，直接收起 */
      if (fieldsEl) fieldsEl.addEventListener('scroll', function () { closePick(); }, { passive: true });

      function onKey(ev) {
        if (ev.key === 'Escape') {
          closeMenu();
          closePick();
          return;
        }
        /* Ctrl/⌘ + F：焦点跳到搜索框（插件页里浏览器默认查找没意义） */
        if ((ev.ctrlKey || ev.metaKey) && (ev.key === 'f' || ev.key === 'F')) {
          ev.preventDefault();
          searchEl.focus();
          searchEl.select();
          return;
        }
        /* 光标在输入框 / 浮层里时，方向键留给它们 */
        var tag = (ev.target && ev.target.tagName) || '';
        if (/INPUT|TEXTAREA|SELECT/.test(tag)) return;
        if (!pickEl.hidden || !menuEl.hidden) return;
        if (editor) return;
        if (ev.key === 'ArrowLeft') step(-1);
        else if (ev.key === 'ArrowRight') step(1);
      }
      document.addEventListener('keydown', onKey);

      /* --- 启动 --- */
      var pending = Promise.all([
        loadLibrary(),
        ctx.data.get(KEY_CUSTOM).catch(function () { return null; }),
        readScoped(kCover(), KEY_COVER, fixCoverProject),
        readScoped(kSerial(), KEY_SERIAL),
        ctx.api.signatureList().catch(function () { return []; }),
        ctx.api.basicData().catch(function () { return null; }),
      ])
        .then(function (out) {
          if (destroyed) return;
          DATA = out[0];
          try {
            if (out[3]) {
              var s = JSON.parse(out[3]);
              if (s && typeof s.prefix === 'string' && s.prefix) serial.prefix = s.prefix;
              if (s && Number(s.seq) > 0) serial.seq = Math.floor(Number(s.seq));
            }
          } catch (e) {
            /* 存档坏了就从 001 起编 */
          }
          sigs = Array.isArray(out[4]) ? out[4] : [];
          orgList = out[5] && Array.isArray(out[5].orgs) ? out[5].orgs : [];
          hydrate({ custom: out[1], cover: out[2] });
          say('');
        })
        .catch(function (e) {
          bodyEl.innerHTML =
            '<div class="empty"><div class="empty-icon">⚠</div><div class="empty-title">规程库没读出来</div>' +
            '<div class="empty-hint">' + esc(e && e.message ? e.message : e) + '</div></div>';
        });

      return function () {
        destroyed = true;
        if (saveTimer) window.clearTimeout(saveTimer);
        if (sayTimer) window.clearTimeout(sayTimer);
        document.removeEventListener('keydown', onKey);
        void pending;
      };
    },
  });
})();