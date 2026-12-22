/* 有限空间 —— UrbanSafe 插件：识别台账 + 应急物资台账
 *
 * 两张台账共用一个壳：顶部标题工具条切换，表头与列都可自定义（显隐 / 改名 / 加自定义列），
 * 单元格是多行文本框（自动折行，回车强制换行），导出 Word（真 .docx，本文件手拼 OOXML + store-only zip）
 * 与 PDF（宿主 Edge 无头打印）都按当前可见列出表。
 *
 * 识别台账类型清单的依据（**不要随手加**，加之前先找到出处）：
 *   1. 住房城乡建设部办公厅《房屋市政工程有限空间识别及施工安全作业指南（试行）》
 *      建办质〔2025〕45号，2025-06-23，附录 1「房屋市政工程可能存在的有限空间作业场景示例」
 *      → 房屋市政工地的具体场景：桩孔、肥槽、消防水池、人防、电缆夹层、电梯井、
 *        管沟、箱涵、污水池、暗挖竖井、箱梁箱室、封闭式垃圾站、密闭设备等。
 *   2. 应急管理部《有限空间作业安全指导手册》（2020）1.1.2「有限空间的分类」
 *      → 三大类：地下有限空间 / 地上有限空间 / 密闭设备；地上类的酒糟池、发酵池、
 *        腌渍池、纸浆池、粮仓、料仓即出自此。
 *   3. 《四川省有限空间作业安全管理规定》（四川省人民政府令第366号，2025-03-01 施行）第三条
 *      → 同样三分法，四川境内本项目直接适用。
 *
 * 插件不建表、不碰业务表，数据只存 plugin_kv 两个键：
 *   items  —— 两张台账的行（可能很大）
 *   config —— 表格设置（列显隐/列名/列宽/列序/排序/筛选，只有几 KB）
 * 拆开的原因：plugin_kv 单值上限 256 KB。设置跟着行走，一旦行多了，
 * 连"隐藏一列"这种小事都会触发超限保存失败；分开后设置永远写得进去。
 */
(function () {
  'use strict';

  var PLUGIN_ID = 'limited-space';
  /* 存储分三类键：
   *   ident/<工程id> —— 识别台账，每个工程一套（换工程不该看到别人的有限空间）
   *   supply         —— 应急物资台账，全工程共用一套（物资配置是同一套标准）
   *   config         —— 表格设置，全工程共用一套（列宽/显隐调一次就够）
   * 老版本把三样都塞在 items 一个键里，首次启动自动搬出来。 */
  var LEGACY = 'items';
  var CFG = 'config';
  var SUPPLY = 'supply';
  var IDENT_PREFIX = 'ident/';
  var OUT_CATEGORY = '有限空间';

  /* ---------------- 类型清单 ---------------- */

  var TYPE_GROUPS = [
    {
      group: '地下有限空间',
      items: [
        { label: '桩孔（人工挖孔桩）' },
        { label: '肥槽（外墙与基坑边坡间）' },
        { label: '深基坑' },
        { label: '地下室 / 地下工程' },
        { label: '人防工程' },
        { label: '消防水池 / 汽车坡道下部三角区' },
        { label: '地下管沟 / 综合管廊' },
        { label: '电缆沟槽 / 电缆隧道' },
        { label: '电缆夹层 / 吊顶夹层' },
        { label: '检查井室 / 污水井 / 雨水井' },
        { label: '污水处理池 / 化粪池 / 沼气池' },
        { label: '暗沟 / 暗涵 / 箱涵' },
        { label: '隧道 / 竖井 / 洞室' },
        { label: '顶管工作井 / 可进人管道' },
        { label: '电梯井 / 管井 / 廊道' },
        { label: '地坑 / 地窖 / 废井' },
      ],
    },
    {
      group: '地上有限空间',
      items: [
        { label: '封闭半封闭作业房间（涂装、防腐）' },
        { label: '粮仓 / 料仓 / 筒仓' },
        { label: '发酵池 / 酒糟池 / 腌渍池 / 纸浆池' },
        { label: '冷库 / 制冰室 / 泵房' },
        { label: '场内封闭式垃圾站' },
      ],
    },
    {
      group: '密闭设备',
      items: [
        { label: '储罐 / 槽罐（含车载槽罐）' },
        { label: '反应塔（釜）' },
        { label: '锅炉 / 炉膛 / 窑炉' },
        { label: '压力容器 / 水箱 / 冷藏箱' },
        { label: '烟道 / 风管 / 可进人管道' },
        { label: '封闭型钢结构内（含箱梁箱室）' },
      ],
    },
  ];

  var PICK_ITEMS = [];
  TYPE_GROUPS.forEach(function (g) {
    g.items.forEach(function (it) {
      PICK_ITEMS.push({ label: it.label, group: g.group });
    });
  });

  var NOTE_BASIS =
    '注：本台账依据《房屋市政工程有限空间识别及施工安全作业指南（试行）》' +
    '（建办质〔2025〕45号）附录1、《四川省有限空间作业安全管理规定》' +
    '（四川省人民政府令第366号）第三条分类编制；未列入的场所按指南 2.1.1 条' +
    '「三个物理条件 + 至少一个危险特征」判定后据实填写。';

  var NOTE_SUPPLY =
    '注：本台账按有限空间作业应急预案与现场实际配置的应急物资逐项登记；' +
    '名称、规格、数量、存放位置与检查日期发生变化时及时更新，' +
    '气体检测仪、通风设备、呼吸防护用品、安全绳（带）、三脚架等应保持完好可用。';

  /* ---------------- 两张台账的定义 ---------------- */

  /** kind：no 序号 / text 多行文本 / num 数字 / type 类型（识别台账专用浮层） */
  var LEDGERS = [
    {
      key: 'ident',
      name: '识别台账',
      docTitle: '有限空间识别台账',
      unit: '处',
      note: NOTE_BASIS,
      cols: [
        { k: 'name', label: '有限空间名称', w: 2100, ph: '如：1#楼东侧污水检查井' },
        { k: 'type', label: '类型', w: 2050, kind: 'type' },
        { k: 'qty', label: '数量', w: 700, kind: 'num', align: 'center', ph: '1' },
        { k: 'place', label: '位置', w: 1600, ph: '如：地下室负二层' },
        { k: 'owner', label: '责任人', w: 1250, align: 'center', ph: '姓名' },
        { k: 'note', label: '备注', w: 1800, ph: '选填' },
      ],
    },
    {
      key: 'supply',
      name: '应急物资台账',
      docTitle: '有限空间应急物资台账',
      unit: '项',
      note: NOTE_SUPPLY,
      cols: [
        { k: 'name', label: '物资名称', w: 1800, ph: '如：便携式气体检测仪' },
        { k: 'spec', label: '规格型号', w: 1500, ph: '选填' },
        { k: 'unit', label: '单位', w: 700, align: 'center', ph: '台/套' },
        { k: 'qty', label: '数量', w: 700, kind: 'num', align: 'center', ph: '1' },
        { k: 'place', label: '存放位置', w: 1550, ph: '如：安全部库房' },
        { k: 'owner', label: '责任人', w: 1100, align: 'center', ph: '姓名' },
        /* kind:date —— 与隐患台账的「复核日期」同一套：可敲可点日历、右键向下批量填充 */
        { k: 'date', label: '检查日期', w: 1300, kind: 'date', align: 'center', ph: '2026-12-18' },
        { k: 'note', label: '备注', w: 1800, ph: '选填' },
      ],
    },
  ];

  /* ---------------- 小工具 ---------------- */

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function xesc(s) {
    return esc(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
  }

  function pad(n) {
    return String(n).padStart(2, '0');
  }

  /** 文件名与文内日期都用本地时间 */
  function stamp() {
    var d = new Date();
    return (
      d.getFullYear() +
      pad(d.getMonth() + 1) +
      pad(d.getDate()) +
      '-' +
      pad(d.getHours()) +
      pad(d.getMinutes())
    );
  }

  function todayCn() {
    var d = new Date();
    return d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日';
  }

  function safeName(t) {
    return String(t).replace(/[\\/:*?"<>|]/g, '-');
  }

  function uid() {
    return 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  }

  /* ---------------- OOXML 拼装（与「操作规程」插件同一套） ---------------- */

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
      lv.setUint16(6, 0x0800, true);
      lv.setUint16(8, 0, true);
      lv.setUint16(10, 0, true);
      lv.setUint16(12, 0x21, true);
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

    var cdSize = central.reduce(function (n, c) {
      return n + c.length;
    }, 0);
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

  var PG_W = 11906;
  var PG_H = 16838;
  var MAR = { t: 1021, b: 1021, l: 907, r: 907 };
  var CONTENT_W = PG_W - MAR.l - MAR.r;

  var NAV =
    'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

  function runPr(o) {
    o = o || {};
    var s = '<w:rPr>';
    s +=
      '<w:rFonts w:ascii="' +
      (o.font || 'Times New Roman') +
      '" w:hAnsi="' +
      (o.font || 'Times New Roman') +
      '" w:eastAsia="' +
      (o.cn || '宋体') +
      '" w:cs="Times New Roman"/>';
    if (o.b) s += '<w:b/><w:bCs/>';
    if (o.i) s += '<w:i/>';
    var sz = o.sz || 21;
    s += '<w:sz w:val="' + sz + '"/><w:szCs w:val="' + sz + '"/></w:rPr>';
    return s;
  }

  function run(text, o) {
    o = o || {};
    if (o.tab) return '<w:r>' + runPr(o) + '<w:tab/></w:r>';
    var s = String(text == null ? '' : text);
    /* 单元格里的换行（用户按回车敲的）在 Word 里要落成 <w:br/>，直接塞 \n 会被吞掉 */
    var lines = s.split(/\r\n|\r|\n/);
    var xml = '';
    lines.forEach(function (ln, i) {
      if (i) xml += '<w:br/>';
      if (ln) xml += '<w:t xml:space="preserve">' + xesc(ln) + '</w:t>';
    });
    if (!xml) xml = '<w:t xml:space="preserve"></w:t>';
    return '<w:r>' + runPr(o) + xml + '</w:r>';
  }

  function para(o) {
    o = o || {};
    var s = '<w:p><w:pPr>';
    if (o.keepNext) s += '<w:keepNext/>';
    if (o.pageBreak) s += '<w:pageBreakBefore/>';
    if (o.tabs && o.tabs.length) {
      s +=
        '<w:tabs>' +
        o.tabs
          .map(function (t) {
            return (
              '<w:tab w:val="' +
              (t.val || 'right') +
              '"' +
              (t.leader ? ' w:leader="' + t.leader + '"' : '') +
              ' w:pos="' +
              t.pos +
              '"/>'
            );
          })
          .join('') +
        '</w:tabs>';
    }
    s +=
      '<w:spacing w:before="' +
      (o.before || 0) +
      '" w:after="' +
      (o.after || 0) +
      '" w:line="' +
      (o.line || 320) +
      '" w:lineRule="auto"/>';
    if (o.indent) s += '<w:ind w:left="' + o.indent + '"/>';
    if (o.align) s += '<w:jc w:val="' + o.align + '"/>';
    s += runPr({ sz: o.sz, b: o.b, font: o.font, cn: o.cn });
    s += '</w:pPr>';
    if (o.runs) {
      o.runs.forEach(function (r) {
        s += run(r.text || '', {
          tab: r.tab,
          b: r.b === undefined ? o.b : r.b,
          sz: o.sz,
          cn: o.cn,
          font: o.font,
        });
      });
    } else if (o.text !== undefined) {
      s += run(o.text, { b: o.b, sz: o.sz, cn: o.cn, font: o.font });
    }
    s += '</w:p>';
    return s;
  }

  /* 单边边框元素：只写一个 <w:top|left|bottom|right>，重复写同名元素 Word 会判为损坏包 */
  function edgeXml(tag, on) {
    return (
      '<w:' +
      tag +
      ' w:val="' +
      (on ? 'single' : 'none') +
      '" w:sz="' +
      (on ? 4 : 0) +
      '" w:space="0" w:color="000000"/>'
    );
  }

  function borders(kind) {
    if (!kind) {
      return (
        '<w:tblBorders>' +
        ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
          .map(function (k) {
            return '<w:' + k + ' w:val="none" w:sz="0" w:space="0" w:color="auto"/>';
          })
          .join('') +
        '</w:tblBorders>'
      );
    }
    return (
      '<w:tblBorders>' +
      ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
        .map(function (k) {
          return '<w:' + k + ' w:val="single" w:sz="4" w:space="0" w:color="000000"/>';
        })
        .join('') +
      '</w:tblBorders>'
    );
  }

  function table(rows, widths, opt) {
    opt = opt || {};
    var grid = widths.reduce(function (n, w) {
      return n + w;
    }, 0);
    var s =
      '<w:tbl><w:tblPr><w:tblW w:w="' +
      grid +
      '" w:type="dxa"/><w:jc w:val="' +
      (opt.align || 'left') +
      '"/>' +
      borders(opt.border === false ? '' : 'all') +
      '<w:tblLayout w:type="fixed"/>' +
      '<w:tblCellMar><w:top w:w="28" w:type="dxa"/><w:left w:w="85" w:type="dxa"/>' +
      '<w:bottom w:w="28" w:type="dxa"/><w:right w:w="85" w:type="dxa"/></w:tblCellMar>' +
      '</w:tblPr><w:tblGrid>' +
      widths
        .map(function (w) {
          return '<w:gridCol w:w="' + w + '"/>';
        })
        .join('') +
      '</w:tblGrid>';
    rows.forEach(function (r) {
      s += '<w:tr>';
      if (r.height || r.header) {
        s +=
          '<w:trPr>' +
          (r.height ? '<w:trHeight w:val="' + r.height + '" w:hRule="atLeast"/>' : '') +
          (r.header ? '<w:tblHeader/>' : '') +
          '</w:trPr>';
      }
      r.cells.forEach(function (c) {
        s += '<w:tc><w:tcPr><w:tcW w:w="' + (c.w || 1000) + '" w:type="dxa"/>';
        if (c.span && c.span > 1) s += '<w:gridSpan w:val="' + c.span + '"/>';
        if (opt.border !== false) {
          var bd = c.borders || {};
          s +=
            '<w:tcBorders>' +
            edgeXml('top', bd.t !== false) +
            edgeXml('left', bd.l !== false) +
            edgeXml('bottom', bd.b !== false) +
            edgeXml('right', bd.r !== false) +
            '</w:tcBorders>';
        }
        s += '<w:vAlign w:val="' + (c.valign || 'center') + '"/></w:tcPr>';
        if (c.paras) s += c.paras;
        else if (c.text !== undefined) {
          s += para({ text: c.text, align: c.align || 'center', b: c.b, sz: c.sz, cn: c.cn, line: 260 });
        } else s += '<w:p/>';
        s += '</w:tc>';
      });
      s += '</w:tr>';
    });
    s += '</w:tbl>';
    return s;
  }

  var FOOTER_XML =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:ftr ' +
    NAV +
    '><w:p><w:pPr><w:jc w:val="center"/>' +
    '<w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="宋体"/>' +
    '<w:sz w:val="18"/></w:rPr></w:pPr>' +
    '<w:r><w:rPr><w:sz w:val="18"/></w:rPr><w:fldChar w:fldCharType="begin"/></w:r>' +
    '<w:r><w:rPr><w:sz w:val="18"/></w:rPr><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>' +
    '<w:r><w:rPr><w:sz w:val="18"/></w:rPr><w:fldChar w:fldCharType="separate"/></w:r>' +
    '<w:r><w:rPr><w:sz w:val="18"/></w:rPr><w:t>1</w:t></w:r>' +
    '<w:r><w:rPr><w:sz w:val="18"/></w:rPr><w:fldChar w:fldCharType="end"/></w:r>' +
    '</w:p></w:ftr>';

  var STYLES_XML =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:styles ' +
    NAV +
    '><w:docDefaults><w:rPrDefault><w:rPr>' +
    '<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="宋体" w:cs="Times New Roman"/>' +
    '<w:sz w:val="21"/><w:szCs w:val="21"/><w:lang w:val="en-US" w:eastAsia="zh-CN"/>' +
    '</w:rPr></w:rPrDefault><w:pPrDefault><w:pPr>' +
    '<w:spacing w:line="320" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>' +
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/>' +
    '<w:qFormat/></w:style></w:styles>';

  var SETTINGS_XML =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:settings ' +
    NAV +
    '><w:defaultTabStop w:val="420"/>' +
    '<w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat>' +
    '</w:settings>';

  var CONTENT_TYPES =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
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

  var ROOT_RELS =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' +
    '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>' +
    '</Relationships>';

  var DOC_RELS =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
    '<Relationship Id="rIdSettings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>' +
    '<Relationship Id="rIdFtr" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>' +
    '</Relationships>';

  function coreXml(title) {
    var now = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
    return (
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" ' +
      'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" ' +
      'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
      '<dc:title>' +
      xesc(title) +
      '</dc:title><dc:creator>UrbanSafe</dc:creator>' +
      '<cp:lastModifiedBy>UrbanSafe</cp:lastModifiedBy>' +
      '<dcterms:created xsi:type="dcterms:W3CDTF">' +
      now +
      '</dcterms:created>' +
      '<dcterms:modified xsi:type="dcterms:W3CDTF">' +
      now +
      '</dcterms:modified>' +
      '</cp:coreProperties>'
    );
  }

  var APP_XML =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" ' +
    'xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">' +
    '<Application>UrbanSafe</Application></Properties>';

  function buildDocx(title, bodyXml) {
    var sect =
      '<w:sectPr><w:footerReference w:type="default" r:id="rIdFtr"/>' +
      '<w:pgSz w:w="' +
      PG_W +
      '" w:h="' +
      PG_H +
      '"/>' +
      '<w:pgMar w:top="' +
      MAR.t +
      '" w:right="' +
      MAR.r +
      '" w:bottom="' +
      MAR.b +
      '" w:left="' +
      MAR.l +
      '" w:header="567" w:footer="567" w:gutter="0"/>' +
      '<w:docGrid w:linePitch="312"/></w:sectPr>';
    var docXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:document ' +
      NAV +
      '><w:body>' +
      bodyXml +
      sect +
      '</w:body></w:document>';
    return zipStore([
      { name: '[Content_Types].xml', data: CONTENT_TYPES },
      { name: '_rels/.rels', data: ROOT_RELS },
      { name: 'docProps/core.xml', data: coreXml(title) },
      { name: 'docProps/app.xml', data: APP_XML },
      { name: 'word/document.xml', data: docXml },
      { name: 'word/styles.xml', data: STYLES_XML },
      { name: 'word/settings.xml', data: SETTINGS_XML },
      { name: 'word/_rels/document.xml.rels', data: DOC_RELS },
      { name: 'word/footer1.xml', data: FOOTER_XML },
    ]);
  }

  /* 导出列：序号列恒在（700 twips），其余按可见列的权重把 10092 剩余宽度分掉 */
  var SEQ_W = 700;

  function exportCols(cols) {
    var vis = cols.filter(function (c) {
      return c.vis !== false;
    });
    var rest = CONTENT_W - SEQ_W;
    var sum = vis.reduce(function (n, c) {
      return n + (c.w || 1200);
    }, 0) || 1;
    var out = [{ k: '__no', label: '序号', w: SEQ_W, kind: 'no', align: 'center' }];
    var used = 0;
    vis.forEach(function (c, i) {
      var w = i === vis.length - 1 ? rest - used : Math.round((rest * (c.w || 1200)) / sum);
      if (w < 320) w = 320;
      used += w;
      out.push({ k: c.k, label: c.label || c.k, w: w, kind: c.kind || 'text', align: c.align || 'left' });
    });
    return out;
  }

  /** 导出用的行：任一可见列填了东西就留下，序号重排 */
  function rowsForExport(items, cols) {
    var keys = cols
      .filter(function (c) {
        return c.vis !== false;
      })
      .map(function (c) {
        return c.k;
      });
    var out = [];
    items.forEach(function (r) {
      var any = keys.some(function (k) {
        return String(r[k] == null ? '' : r[k]).trim();
      });
      if (any) out.push(r);
    });
    return out;
  }

  /* 抬头用无框线两列表格排版：Word 对自定义制表位偶有忽略，表格最稳 */
  function docxHtmlHead(ledger, meta, unit) {
    var s = '';
    s += para({ text: ledger.docTitle, align: 'center', b: true, cn: '黑体', sz: 32, line: 340, after: 60 });
    s += table(
      [
        {
          cells: [
            { w: 6400, text: '工程名称：' + (meta.project || ''), align: 'left', sz: 20 },
            { w: 3692, text: '施工单位：' + (meta.company || ''), align: 'right', sz: 20 },
          ],
        },
        {
          cells: [
            {
              w: 10092,
              span: 2,
              text: '登记日期：' + meta.date + '　　　共 ' + meta.count + ' ' + unit,
              align: 'left',
              sz: 20,
            },
          ],
        },
      ],
      [6400, 3692],
      { border: false }
    );
    s += para({ text: '', sz: 18, line: 200, after: 40 });
    return s;
  }

  function docxLedger(ledger, items, meta, cols) {
    var ec = exportCols(cols);
    var body = docxHtmlHead(ledger, meta, ledger.unit);
    var rows = [
      {
        header: true,
        height: 454,
        cells: ec.map(function (c) {
          return { w: c.w, text: c.label, b: true, sz: 20 };
        }),
      },
    ];
    items.forEach(function (r, i) {
      rows.push({
        height: 420,
        cells: ec.map(function (c) {
          if (c.kind === 'no') return { w: c.w, text: String(i + 1), sz: 20 };
          return { w: c.w, text: String(r[c.k] == null ? '' : r[c.k]), align: c.align, sz: 20 };
        }),
      });
    });
    body += table(
      rows,
      ec.map(function (c) {
        return c.w;
      }),
      { align: 'center' }
    );
    body += para({ text: ledger.note, sz: 17, line: 260, before: 120, cn: '仿宋' });
    body += para({
      text: '编制：　　　　　　　　审核：　　　　　　　　日期：　　　年　　月　　日',
      sz: 20,
      line: 320,
      align: 'right',
      before: 260,
    });
    return buildDocx(ledger.docTitle, body);
  }

  /* ---------------- 打印 HTML（PDF） ---------------- */

  var PRINT_CSS = [
    '*{box-sizing:border-box}',
    'body{margin:0;font-family:"SimSun","Songti SC",serif;font-size:10.5pt;color:#000;background:#fff}',
    'h1{font-family:"SimHei","Heiti SC",sans-serif;font-size:18pt;text-align:center;margin:0 0 6pt;letter-spacing:1pt}',
    '.meta{display:flex;justify-content:space-between;font-size:10pt;margin:0 0 2pt}',
    '.hdr{width:100%;border-collapse:collapse;table-layout:fixed;margin:0 0 3pt}',
    '.hdr td{border:0;padding:0;font-size:10pt;line-height:1.5}',
    '.hdr td.r{text-align:right}',
    'table{width:100%;border-collapse:collapse;table-layout:fixed;margin-top:6pt}',
    'thead{display:table-header-group}',
    'th,td{border:1px solid #000;padding:4pt 3pt;font-size:9.5pt;line-height:1.35;vertical-align:middle}',
    'th{font-family:"SimHei","Heiti SC",sans-serif;font-weight:700;text-align:center}',
    'td.c{text-align:center}',
    'td.l{text-align:left;word-break:break-all;white-space:pre-wrap}',
    '.note{font-family:"FangSong","STFangsong",serif;font-size:8.5pt;line-height:1.5;margin:6pt 0 0;text-align:justify}',
    '.sign{font-size:10pt;text-align:right;margin-top:14pt}',
  ].join('');

  function pdfLedger(ledger, items, meta, cols) {
    var ec = exportCols(cols);
    var pct = ec.map(function (c) {
      return ((c.w / CONTENT_W) * 100).toFixed(2) + '%';
    });
    var head =
      '<tr>' +
      ec
        .map(function (c) {
          return '<th>' + esc(c.label) + '</th>';
        })
        .join('') +
      '</tr>';
    var body = items
      .map(function (r, i) {
        return (
          '<tr>' +
          ec
            .map(function (c) {
              if (c.kind === 'no') return '<td class="c">' + (i + 1) + '</td>';
              var v = String(r[c.k] == null ? '' : r[c.k]);
              return '<td class="' + (c.align === 'center' ? 'c' : 'l') + '">' + esc(v) + '</td>';
            })
            .join('') +
          '</tr>'
        );
      })
      .join('');
    return (
      '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">' +
      '<title>' + esc(ledger.docTitle) + '</title>' +
      '<style>' +
      PRINT_CSS +
      '@page{size:A4;margin:16mm 14mm}</style></head><body>' +
      '<h1>' + esc(ledger.docTitle) + '</h1>' +
      '<table class="hdr"><colgroup><col style="width:63%"><col style="width:37%"></colgroup>' +
      '<tr><td>工程名称：' + esc(meta.project || '') + '</td>' +
      '<td class="r">施工单位：' + esc(meta.company || '') + '</td></tr>' +
      '<tr><td colspan="2">登记日期：' + esc(meta.date) + '　　　共 ' + esc(String(meta.count)) + ' ' + esc(ledger.unit) + '</td></tr></table>' +
      '<table><colgroup>' +
      pct
        .map(function (p) {
          return '<col style="width:' + p + '">';
        })
        .join('') +
      '</colgroup><thead>' +
      head +
      '</thead><tbody>' +
      body +
      '</tbody></table>' +
      '<p class="note">' + esc(ledger.note) + '</p>' +
      '<p class="sign">编制：　　　　　　审核：　　　　　　日期：　　　年　　月　　日</p>' +
      '</body></html>'
    );
  }

  /* ---------------- 日期格：与隐患台账的复核日期同一口径 ---------------- */

/** 今天（本地时区）的 YYYY-MM-DD */
function todayIso() {
  var d = new Date();
  var p = function (v) {
    return String(v).padStart(2, '0');
  };
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

/** YYYY-MM-DD 往后 n 天；一律用 UTC 构造，免得本地时区把 12-31 加一天算成 12-31 */
function addDays(iso, n) {
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return iso;
  var dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  dt.setUTCDate(dt.getUTCDate() + n);
  return dt.toISOString().slice(0, 10);
}

/** 把手敲的日期收成 YYYY-MM-DD：认 20261221 / 2026-12-21 / 2026/12/21 / 2026.12.21 / 2026年12月21日。
 *  返回 null = 看不懂或这天不存在；空串返回 ''（表示清空）。 */
function normalizeDate(raw) {
  var s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  var digits = s.replace(/\D/g, '');
  var y = 0;
  var mo = 0;
  var d = 0;
  var parts = /^(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})/.exec(s);
  if (parts) {
    y = Number(parts[1]);
    mo = Number(parts[2]);
    d = Number(parts[3]);
  } else if (digits.length === 8) {
    y = Number(digits.slice(0, 4));
    mo = Number(digits.slice(4, 6));
    d = Number(digits.slice(6, 8));
  } else {
    return null;
  }
  if (y < 2000 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  var dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  var p = function (v) {
    return String(v).padStart(2, '0');
  };
  return y + '-' + p(mo) + '-' + p(d);
}

/* ---------------- 界面 ---------------- */

var SVG = function (d) {
    return (
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + d + '</svg>'
    );
  };
  var ICON_CHEV = SVG('<path d="M6 9.5l6 6 6-6"/>');
  /* 「检查日期」格右侧的日历按钮，与宿主隐患台账的复核日期同形 */
  var ICON_CAL = SVG(
    '<rect x="3.3" y="5" width="17.4" height="15.6" rx="3"/>' +
      '<path d="M3.3 9.6h17.4M8.2 3.4v3.2M15.8 3.4v3.2"/>'
  );
  /* 「导出文件夹」用它，与宿主 .chip-btn 的文件夹图标同形 */
  var ICON_FOLDER = SVG(
    '<path d="M3.2 7.1c0-1 .8-1.8 1.8-1.8h4.1c.55 0 1.07.25 1.4.7l1 1.3c.34.44.86.7 1.4.7h6.9c1 0 1.8.8 1.8 1.8v7.6c0 1-.8 1.8-1.8 1.8H5c-1 0-1.8-.8-1.8-1.8V7.1Z"/>'
  );

  UrbanSafePlugins.register({
    id: PLUGIN_ID,

    render: function (el, ctx) {
      var state = {};
      var cur = LEDGERS[0].key;
      var saveTimer = 0;
      var busy = false;
      var msgTimer = 0;
      var meta = { project: ctx.project.name || '', company: '' };

      /* 识别台账按工程分开存；应急物资与表格设置全工程共用 */
      var pid = (ctx.project && ctx.project.id) || 'default';
      function identKey() {
        return IDENT_PREFIX + pid;
      }

      function curLedger() {
        return LEDGERS.filter(function (l) {
          return l.key === cur;
        })[0];
      }
      function curItems() {
        return state[cur].items;
      }
      function curCols() {
        return state[cur].cols;
      }

      /** 当前台账要显示的行：先按筛选条件过滤，再按排序规则排；表格与导出共用这一份 */
      function viewRows() {
        var items = curItems().slice();
        var f = state[cur].filter || {};
        if (f.k && String(f.kw || '').trim()) {
          var kw = String(f.kw).trim().toLowerCase();
          items = items.filter(function (r) {
            return String(r[f.k] == null ? '' : r[f.k]).toLowerCase().indexOf(kw) >= 0;
          });
        }
        var s = state[cur].sort || {};
        if (s.k) {
          var col = curCols().filter(function (c) {
            return c.k === s.k;
          })[0];
          var num = !!(col && col.kind === 'num');
          var dir = s.dir === 'desc' ? -1 : 1;
          items.sort(function (a, b) {
            var x = a[s.k] == null ? '' : String(a[s.k]).trim();
            var y = b[s.k] == null ? '' : String(b[s.k]).trim();
            if (!x && !y) return 0;
            if (!x) return 1; /* 空值不管升降序都排最后 */
            if (!y) return -1;
            var r = num
              ? (parseFloat(x) || 0) - (parseFloat(y) || 0)
              : x.localeCompare(y, 'zh-Hans-CN', { numeric: true });
            return r * dir;
          });
        }
        return items;
      }

      /** 可见列的实际百分比：序号列 seqW% + 删除列 5%，其余按各列 pw 相对值分配 */
      function colPcts(vis, seqW) {
        var rest = 100 - normSeqW(seqW) - 5;
        var total =
          vis.reduce(function (n, c) {
            return n + (Number(c.pw) || 12);
          }, 0) || 1;
        var used = 0;
        return vis.map(function (c, i) {
          if (i === vis.length - 1) return Math.max(6, rest - used);
          var p = Math.max(6, Math.round(((Number(c.pw) || 12) / total) * rest));
          used += p;
          return p;
        });
      }
      function defaultCols(l) {
        return l.cols.map(function (c) {
          return {
            k: c.k,
            label: c.label,
            w: c.w,
            /* pw = 列宽相对值，用户在「表格设置」里按百分比调的就是它 */
            pw: Math.max(5, Math.round((c.w || 1200) / 100)),
            kind: c.kind || 'text',
            align: c.align || 'left',
            ph: c.ph || '',
            vis: true,
          };
        });
      }

      /* 旧默认列宽（v2 及更早）：只在迁移时用来判断「用户没动过这一列」，别改 */
      var OLD_PW = {
        ident: { name: 21, type: 21, qty: 7, place: 20, owner: 13, note: 13 },
        supply: { name: 18, spec: 15, unit: 7, qty: 7, place: 18, owner: 11, date: 12, note: 14 },
      };
      /* 序号列宽度（百分比，5–14）：跟各列宽度一起存在表格设置里，两套台账各存一套 */
      var SEQ_DEF = 6;
      var SEQ_MIN = 5;
      var SEQ_MAX = 14;
      function normSeqW(v) {
        var n = Math.round(Number(v));
        if (!isFinite(n) || n <= 0) return SEQ_DEF;
        return Math.min(SEQ_MAX, Math.max(SEQ_MIN, n));
      }

      LEDGERS.forEach(function (l) {
        state[l.key] = {
          items: [],
          cols: defaultCols(l),
          seqW: SEQ_DEF,
          sort: { k: '', dir: 'asc' },
          filter: { k: '', kw: '' },
        };
      });

      el.innerHTML =
        '<div class="ls">' +
        '  <div class="ls-bar">' +
        '    <span class="ls-tabs" data-tabs></span>' +
        '    <span class="ls-proj" data-proj></span>' +
        '    <span class="ls-count" data-count></span>' +
        '    <span class="ls-saved" data-saved aria-live="polite"></span>' +
        '    <span class="ls-acts">' +
        '      <button type="button" class="ls-btn" data-act="add">＋ 新增</button>' +
        '      <button type="button" class="ls-btn" data-act="cols" aria-expanded="false">表格设置</button>' +
        '      <button type="button" class="ls-chip" data-act="open-dir" title="打开导出文件夹" aria-label="打开导出文件夹">' +
        ICON_FOLDER +
        '<span>导出文件夹</span></button>' +
        '      <span class="ls-menu-wrap">' +
        '        <button type="button" class="ls-btn is-primary" data-act="menu" aria-expanded="false">导出' +
        ICON_CHEV +
        '</button>' +
        '        <span class="ls-menu" data-menu hidden>' +
        '          <button type="button" data-act="docx">Word（.docx）</button>' +
        '          <button type="button" data-act="pdf">PDF</button>' +
        '        </span>' +
        '      </span>' +
        '    </span>' +
        '  </div>' +
        '  <div class="ls-msg" data-msg hidden></div>' +
        '  <div class="ls-card">' +
        '    <table class="ls-table">' +
        '      <colgroup data-colgroup></colgroup>' +
        '      <thead><tr data-head></tr></thead>' +
        '      <tbody data-body></tbody>' +
        '    </table>' +
        '    <div class="ls-empty" data-empty hidden>' +
        '      <p class="ls-empty-t" data-empty-t></p>' +
        '    </div>' +
        '  </div>' +
        '  <div class="ls-pick" data-pick hidden></div>' +
        '  <div class="ls-modal" data-dlg hidden>' +
        '    <div class="ls-dlg" role="dialog" aria-modal="true" aria-labelledby="ls-dlg-t">' +
        '      <div class="ls-dlg-hd">' +
        '        <h2 id="ls-dlg-t">表格设置</h2>' +
        '        <span data-dlg-tab></span>' +
        '        <button type="button" class="ls-dlg-x" data-dlg-act="close" aria-label="关闭">×</button>' +
        '      </div>' +
        '      <div class="ls-dlg-bd" data-dlg-bd></div>' +
        '      <div class="ls-dlg-ft">' +
        '        <span class="ls-dlg-hint">表格设置会自动保存，下次打开保持不变</span>' +
        '        <button type="button" class="ls-dlg-btn" data-dlg-act="cancel">取消</button>' +
        '        <button type="button" class="ls-dlg-btn is-primary" data-dlg-act="ok">应用</button>' +
        '      </div>' +
        '    </div>' +
        '  </div>' +
        '</div>';

      var $ = function (s) {
        return el.querySelector(s);
      };
      var tabsEl = $('[data-tabs]');
      var colgroupEl = $('[data-colgroup]');
      var headEl = $('[data-head]');
      var bodyEl = $('[data-body]');
      var emptyEl = $('[data-empty]');
      var emptyT = $('[data-empty-t]');
      var countEl = $('[data-count]');
      var projEl = $('[data-proj]');
      var msgEl = $('[data-msg]');
      var menuEl = $('[data-menu]');
      var menuBtn = $('[data-act="menu"]');
      var pickEl = $('[data-pick]');
      var dlgEl = $('[data-dlg]');
      var dlgBd = $('[data-dlg-bd]');
      var dlgTab = $('[data-dlg-tab]');
      var cfgBtn = $('[data-act="cols"]');

      /* --- 工程信息：施工单位从工程档案取，取不到就留空 --- */
      function loadMeta() {
        return ctx.api
          .projectList()
          .then(function (list) {
            var hit = null;
            (list || []).forEach(function (p) {
              if (p.id === ctx.project.id) hit = p;
            });
            if (hit) {
              meta.project = hit.name || meta.project;
              meta.company = hit.contractorOrg || '';
            }
          })
          .catch(function () {
            /* 浏览器预览 / 接口不可用时就用 ctx.project */
          });
      }

      function say(text, error) {
        if (msgTimer) window.clearTimeout(msgTimer);
        msgEl.hidden = !text;
        msgEl.textContent = text || '';
        msgEl.className = 'ls-msg' + (error ? ' is-error' : '');
        if (text) {
          msgTimer = window.setTimeout(function () {
            msgEl.hidden = true;
            msgTimer = 0;
          }, 3600);
        }
      }

      /* 保存状态：写库成功后给个确凿的「已自动保存 时:分:秒」，别让人猜有没有存上。
         写库失败继续走 say() 弹错误条，两种状态不会同时出现。 */
      var savedEl = $('[data-saved]');
      function clock() {
        var d = new Date();
        var p = function (n) {
          return (n < 10 ? '0' : '') + n;
        };
        return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
      }
      function markSaved() {
        if (!savedEl) return;
        savedEl.textContent = '已自动保存 ' + clock();
        savedEl.className = 'ls-saved';
      }
      function markDirty() {
        if (!savedEl) return;
        savedEl.textContent = '保存中…';
        savedEl.className = 'ls-saved is-dirty';
      }

      /* 表格设置改过就置 true，下次落盘顺带把 config 写一次；
         纯编辑行不重复写设置（设置和行分三个键，理由见文件头） */
      var dirtyCfg = false;

      function writeNow() {
        saveTimer = 0;
        markDirty();
        /* 两张台账各写各的键：识别台账挂当前工程，应急物资全工程共用。
           都写一遍而不是只写当前页——切页后 250ms 内改的另一张表不能漏。 */
        var jobs = [
          ctx.data.set(identKey(), dumpRows('ident')),
          ctx.data.set(SUPPLY, dumpRows('supply')),
        ];
        if (dirtyCfg) jobs.push(ctx.data.set(CFG, dumpCfg()));
        Promise.all(jobs)
          .then(function () {
            dirtyCfg = false;
            markSaved();
          })
          .catch(function (e) {
            if (savedEl) {
              savedEl.textContent = '未保存';
              savedEl.className = 'ls-saved is-bad';
            }
            say('保存失败：' + e, true);
          });
      }

      /* 250ms 合并连续输入；再快也没意义，反倒把库写得太频繁 */
      function save() {
        if (saveTimer) window.clearTimeout(saveTimer);
        saveTimer = window.setTimeout(writeNow, 250);
      }

      /* 还没落盘就切走 / 最小化 / 关窗口：立刻写一次，别把最后几秒的字留在内存里 */
      function flush() {
        if (!saveTimer) return;
        window.clearTimeout(saveTimer);
        writeNow();
      }
      window.addEventListener('beforeunload', flush);
      document.addEventListener('visibilitychange', function () {
        if (document.hidden) flush();
      });

      /** 一张台账的行：{ v:1, rows:[…] } */
      function dumpRows(lkey) {
        return JSON.stringify({ v: 1, rows: state[lkey].items });
      }

      /** 读一张台账的行。也认最早的裸数组（v1） */
      function applyRows(lkey, raw) {
        if (!raw) return false;
        var o = null;
        try {
          o = JSON.parse(raw);
        } catch (e) {
          console.warn('有限空间：' + lkey + ' 台账数据解析失败，按空台账处理', e);
          return false;
        }
        var arr = Array.isArray(o) ? o : o && Array.isArray(o.rows) ? o.rows : null;
        if (!arr) return false;
        state[lkey].items = arr.filter(function (x) {
          return x && typeof x === 'object';
        });
        return true;
      }

      /** 老版本的单键 items：把两张表的数据和设置一起挑出来，交给迁移 */
      function readLegacy(raw) {
        if (!raw) return null;
        var o = null;
        try {
          o = JSON.parse(raw);
        } catch (e) {
          return null;
        }
        if (!o) return null;
        /* v1：只有一个裸数组（识别台账） */
        if (Array.isArray(o)) {
          return { ident: o, supply: null, L: null, v: 1 };
        }
        /* v3 及更早：{ v:3, L:{ident:{items,cols,…}} } */
        if (o.L && !o.I) {
          var out = { ident: null, supply: null, L: o.L, v: Number(o.v || 2) };
          ['ident', 'supply'].forEach(function (k) {
            var s = o.L[k];
            if (s && Array.isArray(s.items)) out[k] = s.items;
          });
          return out;
        }
        /* v4：{ v:4, I:{ident:[…], supply:[…]} } */
        if (o.I) {
          return {
            ident: Array.isArray(o.I.ident) ? o.I.ident : null,
            supply: Array.isArray(o.I.supply) ? o.I.supply : null,
            L: null,
            v: 4,
          };
        }
        return null;
      }

      /** 表格设置：{ v:1, L:{ident:{cols,sort,filter}, supply:{…}} } —— 列序、列宽、显隐都在这 */
      function dumpCfg() {
        var o = { v: 1, L: {} };
        LEDGERS.forEach(function (l) {
          o.L[l.key] = {
            cols: state[l.key].cols.map(function (c) {
              return { k: c.k, label: c.label, w: c.w, pw: c.pw, vis: c.vis };
            }),
            seqW: normSeqW(state[l.key].seqW),
            sort: state[l.key].sort,
            filter: state[l.key].filter,
          };
        });
        return JSON.stringify(o);
      }

      function mergeCols(def, saved) {
        var out = [];
        saved.forEach(function (s) {
          if (!s || !s.k) return;
          var d = def.filter(function (x) {
            return x.k === s.k;
          })[0];
          out.push({
            k: s.k,
            label: String(s.label || (d ? d.label : s.k)).slice(0, 16),
            w: s.w || (d ? d.w : 1200),
            pw: Math.max(5, Math.round(Number(s.pw) || (d ? d.pw : 12))),
            kind: d ? d.kind : 'text',
            align: d ? d.align : 'left',
            ph: d ? d.ph : '',
            vis: s.vis !== false,
          });
        });
        def.forEach(function (d) {
          if (
            !out.some(function (x) {
              return x.k === d.k;
            })
          ) {
            out.push(d);
          }
        });
        return out;
      }

      /** 读表格设置。返回 false 表示这个键还不存在（需要从老数据迁移） */
      function applySavedCfg(raw) {
        if (!raw) return false;
        var o = null;
        try {
          o = JSON.parse(raw);
        } catch (e) {
          console.warn('有限空间：表格设置解析失败，先按默认设置显示', e);
          return false;
        }
        return applyCfgObject(o && o.L, 3);
      }

      /** L:{ident:{cols,sort,filter}}；v<3 是老的列宽默认值，顺手换成新的 */
      function applyCfgObject(L, v) {
        if (!L) return false;
        LEDGERS.forEach(function (l) {
          var s = L[l.key];
          if (!s) return;
          if (Array.isArray(s.cols) && s.cols.length) {
            state[l.key].cols = mergeCols(defaultCols(l), s.cols);
            /* v2 → v3：备注列加宽、位置列收窄。只替换「还停在旧默认值」的列，用户手调过的不动 */
            if (v < 3) {
              var oldPw = OLD_PW[l.key] || {};
              var def = defaultCols(l);
              state[l.key].cols.forEach(function (c) {
                if (oldPw[c.k] != null && c.pw === oldPw[c.k]) {
                  var d = def.filter(function (x) {
                    return x.k === c.k;
                  })[0];
                  if (d) {
                    c.pw = d.pw;
                    state.__migratedPw = true;
                  }
                }
              });
            }
          }
          state[l.key].seqW = normSeqW(s.seqW);
          state[l.key].sort = normSort(s.sort);
          state[l.key].filter = normFilter(s.filter);
        });
        return true;
      }

      function normSort(v) {
        var o = v && typeof v === 'object' ? v : {};
        return { k: String(o.k || ''), dir: o.dir === 'desc' ? 'desc' : 'asc' };
      }

      function normFilter(v) {
        var o = v && typeof v === 'object' ? v : {};
        return { k: String(o.k || ''), kw: String(o.kw == null ? '' : o.kw) };
      }

      /* --- 类型浮层 --- */

      var pickOff = null;
      var pickDoc = null;
      var pickState = null;

      function closePick() {
        if (!pickEl) return;
        pickEl.hidden = true;
        pickEl.innerHTML = '';
        if (pickOff && pickOff.setAttribute) pickOff.setAttribute('aria-expanded', 'false');
        pickOff = null;
        pickState = null;
        if (pickDoc) {
          document.removeEventListener('mousedown', pickDoc, true);
          pickDoc = null;
        }
      }

      function openPick(btn, row) {
        if (!pickEl) return;
        if (!pickEl.hidden && pickOff === btn) {
          closePick();
          return;
        }
        closePick();
        var st = { cur: 0, shown: PICK_ITEMS.slice(), onPick: null };
        pickState = st;
        pickEl.innerHTML =
          '<div class="ls-pick-q-wrap"><input class="ls-pick-q" type="text" autocomplete="off" ' +
          'placeholder="输入类型筛选，如 井 / 罐 / 管" aria-label="筛选类型"></div>' +
          '<div class="ls-pick-in" role="listbox"></div>';
        var qEl = pickEl.querySelector('.ls-pick-q');
        var listEl = pickEl.querySelector('.ls-pick-in');

        function place() {
          var host = el.querySelector('.ls').getBoundingClientRect();
          var r = btn.getBoundingClientRect();
          var below = window.innerHeight - 16 - (r.bottom + 6) >= 240;
          var w = Math.min(Math.max(r.width, 260), host.width - 16);
          pickEl.style.width = w + 'px';
          pickEl.style.left = Math.max(8, r.left - host.left) + 'px';
          pickEl.style.top = (below ? r.bottom - host.top + 6 : Math.max(8, r.top - host.top - 300)) + 'px';
          pickEl.style.maxHeight = Math.min(below ? window.innerHeight - 16 - (r.bottom + 6) : r.top - 22, 340) + 'px';
        }

        function paint() {
          var kw = (qEl.value || '').trim().toLowerCase();
          st.shown = PICK_ITEMS.filter(function (it) {
            return !kw || (it.label + ' ' + it.group).toLowerCase().indexOf(kw) >= 0;
          });
          if (st.cur >= st.shown.length) st.cur = Math.max(0, st.shown.length - 1);
          var html = '';
          var last = null;
          st.shown.forEach(function (it, i) {
            if (it.group !== last) {
              html += '<p class="ls-pick-group">' + esc(it.group) + '</p>';
              last = it.group;
            }
            /* 选项值直接落在 data-v 上，不靠下标回查数组——列表重绘过之后下标会错位 */
            html +=
              '<button type="button" role="option" data-v="' + esc(it.label) + '" data-i="' + i + '"' +
              (i === st.cur ? ' class="is-cur" aria-selected="true"' : '') +
              '>' + esc(it.label) + '</button>';
          });
          listEl.innerHTML =
            html +
            '<p class="ls-pick-group">其他</p>' +
            '<button type="button" role="option" data-v="" data-i="' + st.shown.length + '">其他（手动填写）</button>';
          listEl.querySelectorAll('button').forEach(function (b) {
            b.addEventListener('click', function () {
              var v = b.getAttribute('data-v');
              if (v === null) return;
              if (!v) {
                /* 其他：把这一格换成可直接输入的文本框，不弹系统 prompt */
                closePick();
                inlineType(row, btn);
                return;
              }
              row.type = v;
              closePick();
              paintRowType(btn, row.type);
              save();
            });
            b.addEventListener('mousemove', function () {
              var i = parseInt(b.getAttribute('data-i'), 10);
              if (i === st.cur) return;
              st.cur = i;
              listEl.querySelectorAll('button').forEach(function (x) {
                x.classList.toggle('is-cur', parseInt(x.getAttribute('data-i'), 10) === i);
              });
            });
          });
          place();
        }

        pickEl.hidden = false;
        pickOff = btn;
        btn.setAttribute('aria-expanded', 'true');
        paint();
        if (qEl) {
          try {
            qEl.focus({ preventScroll: true });
          } catch (e) {
            qEl.focus();
          }
          qEl.addEventListener('input', function () {
            st.cur = 0;
            paint();
          });
        }
        pickDoc = function (ev) {
          if (pickEl.contains(ev.target)) return;
          closePick();
        };
        document.addEventListener('mousedown', pickDoc, true);
      }

      /** 「其他」：把这一格换成输入框，回车或点别处提交，Esc 放弃 */
      function inlineType(row, btn) {
        var td = btn.parentNode;
        if (!td) return;
        var old = btn.outerHTML;
        var input = document.createElement('input');
        input.type = 'text';
        input.className = 'ls-type-in';
        input.value = row.type || '';
        input.placeholder = '填写类型';
        td.innerHTML = '';
        td.appendChild(input);
        try {
          input.focus({ preventScroll: true });
          input.select();
        } catch (e) {
          input.focus();
        }
        var done = false;
        function commit(keep) {
          if (done) return;
          done = true;
          if (keep) row.type = input.value.trim();
          td.innerHTML = old;
          paintRowType(td.querySelector('[data-type]'), row.type);
          if (keep) save();
        }
        input.addEventListener('keydown', function (ev) {
          if (ev.key === 'Enter') {
            ev.preventDefault();
            commit(true);
          } else if (ev.key === 'Escape') {
            ev.preventDefault();
            commit(false);
          }
        });
        input.addEventListener('blur', function () {
          commit(true);
        });
      }

      function paintRowType(btn, type) {
        if (!btn) return;
        btn.textContent = '';
        btn.className = 'ls-type' + (type ? '' : ' is-empty');
        btn.appendChild(document.createTextNode(type || '选择类型'));
        btn.insertAdjacentHTML('beforeend', ICON_CHEV);
      }

      /* --- 表格重绘 --- */

      function paint() {
        var all = curItems();
        var shown = viewRows();
        var cs = curCols();
        var vis = cs.filter(function (c) {
          return c.vis !== false;
        });
        var nReal = rowsForExport(shown, cs).length;
        var lg = curLedger();
        countEl.textContent = nReal ? '共 ' + nReal + ' ' + lg.unit : '';
        /* 两套台账口径不同，写在工具条上，换工程时一眼看得出当前这套属于谁 */
        if (projEl) {
          projEl.textContent =
            cur === 'ident'
              ? (ctx.project.name || '当前工程') + ' ·'
              : '全工程共用 ·';
          projEl.title =
            cur === 'ident'
              ? '识别台账按工程分开记录：' + (ctx.project.name || '')
              : '应急物资台账所有工程共用同一套';
        }
        var flt = state[cur].filter || {};
        var filtering = !!(flt.k && String(flt.kw || '').trim());
        emptyT.textContent = filtering
          ? '没有符合筛选的行'
          : '还没有登记' + (cur === 'ident' ? '有限空间' : '应急物资');
        emptyEl.hidden = shown.length > 0;

        /* 标题工具条 */
        tabsEl.innerHTML = LEDGERS.map(function (l) {
          return (
            '<button type="button" class="ls-tab' + (l.key === cur ? ' is-on' : '') + '" data-tab="' + l.key + '">' +
            esc(l.name) +
            '</button>'
          );
        }).join('');

        /* 列宽：序号列 seqW%（默认 6%）+ 删除 5%，剩下按每列 pw 相对值分配 */
        var pcts = colPcts(vis, state[cur].seqW);
        colgroupEl.innerHTML =
          '<col style="width:' + normSeqW(state[cur].seqW) + '%">' +
          vis
            .map(function (c, i) {
              return '<col style="width:' + pcts[i] + '%">';
            })
            .join('') +
          '<col style="width:5%">';
        headEl.innerHTML =
          '<th class="c-no">序号</th>' +
          vis
            .map(function (c) {
              return '<th>' + esc(c.label) + '</th>';
            })
            .join('') +
          '<th class="c-del"></th>';

        bodyEl.innerHTML = shown
          .map(function (r, i) {
            return (
              '<tr data-id="' + esc(r.id) + '">' +
              '<td class="ls-no">' + (i + 1) + '</td>' +
              vis
                .map(function (c) {
                  var v = r[c.k] == null ? '' : String(r[c.k]);
                  if (c.kind === 'type') {
                    return (
                      '<td><button type="button" class="ls-type' + (v ? '' : ' is-empty') + '" data-type>' +
                      esc(v || '选择类型') + ICON_CHEV +
                      '</button></td>'
                    );
                  }
                  if (c.kind === 'num') {
                    return (
                      '<td><input class="ls-num" data-f="' + esc(c.k) + '" inputmode="decimal" value="' +
                      esc(v) + '" placeholder="' + esc(c.ph) + '"></td>'
                    );
                  }
                  if (c.kind === 'date') {
                    /* 日期格不走「边打边存」：敲到一半（"2026-1"）不能落库，
                       只在失焦 / 回车 / 选日历时收成 YYYY-MM-DD 再存。 */
                    return (
                      '<td><div class="ls-date">' +
                      '<input class="ls-date-in" data-fdate="' + esc(c.k) + '" inputmode="numeric" value="' +
                      esc(v) + '" placeholder="' + esc(c.ph) + '" aria-label="' + esc(c.label) +
                      '" title="可以直接敲 20261221，也可以点右边的日历选；右键可向下批量填充">' +
                      '<button type="button" class="ls-date-pick" data-date-pick aria-label="打开日历选日期" title="打开日历">' +
                      ICON_CAL +
                      '</button>' +
                      '<input class="ls-date-native" data-date-native="' + esc(c.k) + '" type="date" tabindex="-1" aria-hidden="true" value="' +
                      (/^\d{4}-\d{2}-\d{2}$/.test(v) ? esc(v) : '') +
                      '">' +
                      '</div></td>'
                    );
                  }
                  return (
                    '<td><textarea rows="1" data-f="' + esc(c.k) + '" placeholder="' + esc(c.ph) + '">' +
                    esc(v) +
                    '</textarea></td>'
                  );
                })
                .join('') +
              '<td class="ls-del-cell"><button type="button" class="ls-del" data-del aria-label="删除这一行">×</button></td>' +
              '</tr>'
            );
          })
          .join('');
        fitAll();
      }

      /** 多行输入框跟着内容长高：进页面、打字、切换台账都要重新量 */
      function fitTa(ta) {
        ta.style.height = 'auto';
        ta.style.height = Math.max(32, ta.scrollHeight + 2) + 'px';
      }

      function fitAll() {
        bodyEl.querySelectorAll('textarea').forEach(fitTa);
      }

      function rowById(id) {
        var list = curItems();
        for (var i = 0; i < list.length; i += 1) if (list[i].id === id) return list[i];
        return null;
      }

      /* --- 输入：边打边存（多行框回车即换行，高度跟着内容长） --- */
      bodyEl.addEventListener('input', function (ev) {
        var input = ev.target;
        if (!input || !input.getAttribute) return;
        var f = input.getAttribute('data-f');
        if (!f) return;
        var tr = input.closest('tr');
        var row = tr && rowById(tr.getAttribute('data-id'));
        if (!row) return;
        row[f] = input.value;
        if (input.tagName === 'TEXTAREA') fitTa(input);
        save();
      });

      bodyEl.addEventListener('click', function (ev) {
        var t = ev.target;
        var typeBtn = t.closest && t.closest('[data-type]');
        if (typeBtn) {
          var tr = typeBtn.closest('tr');
          var row = rowById(tr.getAttribute('data-id'));
          if (row) openPick(typeBtn, row);
          return;
        }
        var del = t.closest && t.closest('[data-del]');
        if (del) {
          var trd = del.closest('tr');
          var id = trd.getAttribute('data-id');
          var keep = curItems().filter(function (r) {
            return r.id !== id;
          });
          state[cur].items = keep;
          paint();
          save();
        }
      });

      /* --- 日期格：失焦 / 回车才收成 YYYY-MM-DD 落库，点日历弹原生选择器，右键向下填充 --- */

      /** 把一个日期框的值规范化后写回行，返回是否写了库 */
      function commitDate(input) {
        var f = input.getAttribute('data-fdate');
        if (!f) return false;
        var tr = input.closest('tr');
        var id = tr && tr.getAttribute('data-id');
        var row = id && rowById(id);
        if (!row) return false;
        var n = normalizeDate(input.value);
        if (n === null) {
          // 看不懂就别写脏库：退回上一次的值，并告诉用户该怎么写
          input.value = row[f] == null ? '' : String(row[f]);
          say('日期没看懂，写成 2026-12-21 或 20261221 都行', true);
          return false;
        }
        input.value = n;
        if (String(row[f] == null ? '' : row[f]) === n) return false;
        row[f] = n;
        save();
        return true;
      }

      bodyEl.addEventListener('focusout', function (ev) {
        var t = ev.target;
        if (t && t.getAttribute && t.hasAttribute('data-fdate')) commitDate(t);
      });

      bodyEl.addEventListener('keydown', function (ev) {
        var t = ev.target;
        if (!t || !t.getAttribute || !t.hasAttribute('data-fdate')) return;
        if (ev.key === 'Enter') {
          ev.preventDefault();
          commitDate(t);
          t.blur();
        } else if (ev.key === 'Escape') {
          var tr = t.closest('tr');
          var row0 = tr && rowById(tr.getAttribute('data-id'));
          if (row0) t.value = row0[t.getAttribute('data-fdate')] == null ? '' : String(row0[t.getAttribute('data-fdate')]);
          t.blur();
        }
      });

      bodyEl.addEventListener('click', function (ev) {
        var t = ev.target;
        var pick = t.closest && t.closest('[data-date-pick]');
        if (!pick) return;
        var box = pick.closest('.ls-date');
        var native = box && box.querySelector('[data-date-native]');
        if (!native) return;
        // Chromium 支持 showPicker()，直接弹原生日历；不支持就退回 click()
        try {
          if (typeof native.showPicker === 'function') native.showPicker();
          else native.click();
        } catch (e) {
          native.click();
        }
      });

      bodyEl.addEventListener('change', function (ev) {
        var t = ev.target;
        if (!t || !t.getAttribute || !t.hasAttribute('data-date-native')) return;
        var v = t.value;
        if (!v) return;
        var box = t.closest('.ls-date');
        var input = box && box.querySelector('[data-fdate]');
        if (!input) return;
        input.value = v;
        commitDate(input);
      });

      /* --- 右键向下填充：日期每天 +1 / 都用这一天 --- */

      var fillEl = null;
      var fillKey = '';
      var fillRowId = '';

      function closeFill() {
        if (!fillEl) return;
        fillEl.remove();
        fillEl = null;
        document.removeEventListener('mousedown', onFillAway, true);
        document.removeEventListener('keydown', onFillKey, true);
      }

      function onFillAway(ev) {
        if (fillEl && !fillEl.contains(ev.target)) closeFill();
      }

      function onFillKey(ev) {
        if (ev.key === 'Escape') closeFill();
      }

      function openFill(ev, key, rowId) {
        closeFill();
        fillKey = key;
        fillRowId = rowId;
        fillEl = document.createElement('div');
        fillEl.className = 'ls-fill';
        fillEl.setAttribute('role', 'menu');
        fillEl.setAttribute('aria-label', '向下填充');
        fillEl.style.left = Math.max(8, Math.min(ev.clientX, window.innerWidth - 236)) + 'px';
        fillEl.style.top = Math.max(8, Math.min(ev.clientY, window.innerHeight - 96)) + 'px';
        fillEl.innerHTML =
          '<button type="button" role="menuitem" data-mode="seq">向下填充 · 日期每天 +1</button>' +
          '<button type="button" role="menuitem" data-mode="same">向下填充 · 都用这一天</button>';
        document.body.appendChild(fillEl);
        fillEl.addEventListener('mousedown', function (e) {
          e.stopPropagation();
        });
        fillEl.addEventListener('click', function (e) {
          var b = e.target.closest && e.target.closest('[data-mode]');
          if (!b) return;
          doFill(b.getAttribute('data-mode'));
        });
        // 下一拍再挂「点外面关闭」，否则这次 contextmenu 之后紧跟的 mousedown 会立刻关掉它
        window.setTimeout(function () {
          document.addEventListener('mousedown', onFillAway, true);
          document.addEventListener('keydown', onFillKey, true);
        }, 0);
      }

      /** 从这一行往下填：seq = 每天 +1，same = 都用本行这一天。
       *  走一遍 viewRows，所以「按当前排序、当前筛选」逐行填，与看到的一致。 */
      function doFill(mode) {
        var key = fillKey;
        var startId = fillRowId;
        closeFill();
        var rows = viewRows();
        var at = -1;
        for (var i = 0; i < rows.length; i += 1) {
          if (rows[i].id === startId) {
            at = i;
            break;
          }
        }
        if (at < 0) return;
        if (at === rows.length - 1) {
          say('本行已在最后一条，下面没有可填充的行', true);
          return;
        }
        var base = rows[at];
        var start = normalizeDate(base[key]) || todayIso();
        var n = 0;
        var filled = 0;
        for (var j = at + 1; j < rows.length; j += 1) {
          n += 1;
          var next = mode === 'seq' ? addDays(start, n) : start;
          var target = rowById(rows[j].id);
          if (!target) continue;
          if (String(target[key] == null ? '' : target[key]) === next) continue;
          target[key] = next;
          filled += 1;
        }
        paint();
        if (filled) save();
        say(filled ? '已向下填充检查日期 ' + filled + ' 条' : '下面的检查日期已经是这个值');
      }

      bodyEl.addEventListener('contextmenu', function (ev) {
        var t = ev.target;
        if (!t || !t.getAttribute || !t.hasAttribute('data-fdate')) return;
        ev.preventDefault();
        var tr = t.closest('tr');
        if (!tr) return;
        openFill(ev, t.getAttribute('data-fdate'), tr.getAttribute('data-id'));
      });

      /* --- 工具栏 --- */

      function closeMenu() {
        menuEl.hidden = true;
        menuBtn.setAttribute('aria-expanded', 'false');
      }

      function blankRow() {
        var r = { id: uid() };
        curCols().forEach(function (c) {
          r[c.k] = '';
        });
        return r;
      }

      function switchLedger(key) {
        if (key === cur) return;
        cur = key;
        closePick();
        closeCfg();
        closeMenu();
        closeFill(); // 填充菜单记的是上一张台账的行，切表先收掉
        paint();
      }

      el.addEventListener('click', function (ev) {
        var t = ev.target;
        var tab = t.closest && t.closest('[data-tab]');
        if (tab) {
          switchLedger(tab.getAttribute('data-tab'));
          return;
        }
        var act = t.closest && t.closest('[data-act]');
        if (!act) {
          if (!t.closest || !t.closest('.ls-menu-wrap')) closeMenu();
          return;
        }
        var name = act.getAttribute('data-act');
        if (name !== 'menu') closeMenu();
        if (name === 'menu') {
          var open = menuEl.hidden;
          menuEl.hidden = !open;
          menuBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
        } else if (name === 'cols') {
          openCfg();
        } else if (name === 'add') {
          state[cur].items.push(blankRow());
          paint();
          save();
          var rows = bodyEl.querySelectorAll('tr');
          var lastInput = rows.length ? rows[rows.length - 1].querySelector('[data-f]') : null;
          if (lastInput) lastInput.focus();
        } else if (name === 'docx') doExport('docx');
        else if (name === 'pdf') doExport('pdf');
        else if (name === 'open-dir') {
          ctx.api
            .openExportsDir()
            .then(function () {
              say('已打开导出文件夹');
            })
            .catch(function (e) {
              say(String(e), true);
            });
        }
      });

      el.addEventListener('keydown', function (ev) {
        var t = ev.target;
        if (!t || !t.closest) return;
        if (ev.key === 'Escape') {
          if (pickState) {
            closePick();
            ev.stopPropagation();
          } else if (!dlgEl.hidden) {
            closeCfg();
            ev.stopPropagation();
          }
          return;
        }
        if (pickState && pickEl && !pickEl.hidden) {
          var n = pickState.shown.length;
          if (ev.key === 'ArrowDown') {
            pickState.cur = Math.min(n, pickState.cur + 1);
            var list = pickEl.querySelector('.ls-pick-in');
            list.querySelectorAll('[data-i]').forEach(function (x) {
              x.classList.toggle('is-cur', parseInt(x.getAttribute('data-i'), 10) === pickState.cur);
            });
            ev.preventDefault();
          } else if (ev.key === 'ArrowUp') {
            pickState.cur = Math.max(0, pickState.cur - 1);
            var list2 = pickEl.querySelector('.ls-pick-in');
            list2.querySelectorAll('[data-i]').forEach(function (x) {
              x.classList.toggle('is-cur', parseInt(x.getAttribute('data-i'), 10) === pickState.cur);
            });
            ev.preventDefault();
          } else if (ev.key === 'Enter') {
            var curBtn = pickEl.querySelector('.ls-pick-in .is-cur');
            if (curBtn) {
              curBtn.click();
              ev.preventDefault();
            }
          }
        }
      });

      /* --- 导出 --- */

      function doExport(fmt) {
        if (busy) return;
        var lg = curLedger();
        var cs = curCols();
        var rows = rowsForExport(viewRows(), cs);
        if (!rows.length) {
          say('台账还是空的，先登记一条再导出', true);
          return;
        }
        if (!String(meta.company || '').trim()) {
          say('工程档案里没有施工单位，导出的台账抬头会缺一项（可先在「基础数据 · 工程档案」补上）', true);
        }
        var info = {
          project: meta.project,
          company: meta.company,
          date: todayCn(),
          count: rows.length,
        };
        var base = safeName(lg.docTitle + '_' + stamp());
        busy = true;
        say('正在生成' + (fmt === 'docx' ? 'Word' : 'PDF') + '…');
        Promise.resolve()
          .then(function () {
            if (fmt === 'docx') {
              return ctx.api.saveBinaryExport(OUT_CATEGORY, base + '.docx', b64(docxLedger(lg, rows, info, cs)));
            }
            return ctx.api.savePdfExport(OUT_CATEGORY, base + '.pdf', pdfLedger(lg, rows, info, cs));
          })
          .then(function (path) {
            say('已导出：' + path);
          })
          .catch(function (e) {
            say('导出失败：' + (e && e.message ? e.message : e), true);
          })
          .then(function () {
            busy = false;
          });
      }

      /* --- 表格设置弹窗：列显隐、列名、列宽、列顺序、排序、筛选 --- */

      var dlgDraft = null;

      function copyCols(cs) {
        return cs.map(function (c) {
          return {
            k: c.k,
            label: c.label,
            w: c.w,
            pw: c.pw,
            kind: c.kind,
            align: c.align,
            ph: c.ph,
            vis: c.vis !== false,
          };
        });
      }

      function closeCfg() {
        if (!dlgEl || dlgEl.hidden) return;
        dlgEl.hidden = true;
        dlgBd.innerHTML = '';
        dlgDraft = null;
        cfgBtn.setAttribute('aria-expanded', 'false');
      }

      function openCfg() {
        dlgDraft = {
          cols: copyCols(curCols()),
          seqW: normSeqW(state[cur].seqW),
          sort: normSort(state[cur].sort),
          filter: normFilter(state[cur].filter),
          msg: '',
        };
        dlgTab.textContent = curLedger().name;
        renderDlg();
        dlgEl.hidden = false;
        cfgBtn.setAttribute('aria-expanded', 'true');
      }

      function dlgPctOf(k) {
        var vis = dlgDraft.cols.filter(function (c) {
          return c.vis !== false;
        });
        var rest = 100 - normSeqW(dlgDraft.seqW) - 5;
        var total =
          vis.reduce(function (n, c) {
            return n + (Number(c.pw) || 12);
          }, 0) || 1;
        var hit = null;
        vis.forEach(function (c) {
          if (c.k === k) hit = c;
        });
        if (!hit) return '—';
        return Math.round(((Number(hit.pw) || 12) / total) * rest) + '%';
      }

      function refreshPct() {
        dlgBd.querySelectorAll('[data-pct]').forEach(function (el) {
          el.textContent = dlgPctOf(el.getAttribute('data-pct'));
        });
      }

      function renderDlg() {
        var cs = dlgDraft.cols;
        var rows = cs
          .map(function (c, i) {
            return (
              '<div class="ls-dlg-col" data-k="' + esc(c.k) + '">' +
              '<label class="ls-chk"><input type="checkbox" data-vis="' + esc(c.k) + '"' +
              (c.vis !== false ? ' checked' : '') +
              ' aria-label="显示这一列"></label>' +
              '<input class="ls-inp ls-inp-name" data-name="' + esc(c.k) + '" value="' + esc(c.label) +
              '" maxlength="16" aria-label="表头名称">' +
              '<input class="ls-inp ls-inp-w" data-w="' + esc(c.k) + '" type="number" min="5" max="60" step="1" value="' +
              esc(Number(c.pw) || 12) + '" aria-label="列宽相对值">' +
              '<span class="ls-pct" data-pct="' + esc(c.k) + '">' + dlgPctOf(c.k) + '</span>' +
              (c.kind === 'num' ? '<span class="ls-tag">数字</span>' : '') +
              (c.kind === 'type' ? '<span class="ls-tag">类型</span>' : '') +
              '<button type="button" class="ls-ico" data-move="up" data-k="' + esc(c.k) + '" aria-label="上移"' +
              (i === 0 ? ' disabled' : '') +
              '>↑</button>' +
              '<button type="button" class="ls-ico" data-move="down" data-k="' + esc(c.k) + '" aria-label="下移"' +
              (i === cs.length - 1 ? ' disabled' : '') +
              '>↓</button>' +
              (/^x\d+$/.test(c.k)
                ? '<button type="button" class="ls-ico" data-delcol="' + esc(c.k) + '" aria-label="删除这一列">×</button>'
                : '<span class="ls-ico"></span>') +
              '</div>'
            );
          })
          .join('');

        var colOpts = function (cur) {
          return (
            '<option value="">不指定</option>' +
            cs
              .map(function (c) {
                return (
                  '<option value="' + esc(c.k) + '"' + (c.k === cur ? ' selected' : '') + '>' + esc(c.label) + '</option>'
                );
              })
              .join('')
          );
        };

        dlgBd.innerHTML =
          '<p class="ls-sec">列与宽度<em>宽度是相对值，按比例铺满表格</em></p>' +
          '<div data-dlg-cols>' +
          '<div class="ls-dlg-col is-seq">' +
          '<span class="ls-seq-lb">序号列</span>' +
          '<input class="ls-inp ls-inp-w" data-seqw type="number" min="' + SEQ_MIN + '" max="' + SEQ_MAX +
          '" step="1" value="' + normSeqW(dlgDraft.seqW) + '" aria-label="序号列宽度百分比">' +
          '<span class="ls-pct" data-seqw-pct>' + normSeqW(dlgDraft.seqW) + '%</span>' +
          '<span class="ls-ico"></span><span class="ls-ico"></span><span class="ls-ico"></span>' +
          '</div>' +
          rows +
          '</div>' +
          '<div class="ls-row2" style="margin-top:8px">' +
          '<button type="button" class="ls-dlg-btn is-small" data-dlg-act="add">＋ 添加列</button>' +
          '<button type="button" class="ls-dlg-btn is-small" data-dlg-act="resetw">恢复默认列宽</button>' +
          '<button type="button" class="ls-dlg-btn is-small" data-dlg-act="reset">恢复默认列</button>' +
          '</div>' +
          '<p class="ls-sec">排序<em>空值始终排在最后</em></p>' +
          '<div class="ls-row2">' +
          '<select class="ls-sel" data-sort-k aria-label="排序列">' + colOpts(dlgDraft.sort.k) + '</select>' +
          '<select class="ls-sel" data-sort-dir aria-label="排序方向">' +
          '<option value="asc"' + (dlgDraft.sort.dir === 'asc' ? ' selected' : '') + '>升序</option>' +
          '<option value="desc"' + (dlgDraft.sort.dir === 'desc' ? ' selected' : '') + '>降序</option>' +
          '</select>' +
          '</div>' +
          '<p class="ls-sec">筛选<em>只显示所选列包含这段文字的行</em></p>' +
          '<div class="ls-row2">' +
          '<select class="ls-sel" data-fk aria-label="筛选列">' + colOpts(dlgDraft.filter.k) + '</select>' +
          '<input class="ls-inp" data-fkw type="text" value="' + esc(dlgDraft.filter.kw) + '" placeholder="例：肥槽" aria-label="筛选关键词">' +
          '</div>' +
          '<p class="ls-dlg-tip">排序与筛选同时作用于表格和导出的 Word / PDF。</p>' +
          (dlgDraft.msg ? '<p class="ls-dlg-warn">' + esc(dlgDraft.msg) + '</p>' : '');
      }

      function dlgFindCol(k) {
        return dlgDraft.cols.filter(function (c) {
          return c.k === k;
        })[0];
      }

      function dlgAction(name) {
        var cs = dlgDraft.cols;
        if (name === 'add') {
          var n = 1;
          while (
            cs.some(function (c) {
              return c.k === 'x' + n;
            })
          ) {
            n += 1;
          }
          cs.push({
            k: 'x' + n,
            label: '自定义列' + n,
            w: 1200,
            pw: 12,
            kind: 'text',
            align: 'left',
            ph: '',
            vis: true,
          });
          dlgDraft.msg = '';
          renderDlg();
        } else if (name === 'reset') {
          dlgDraft.cols = copyCols(defaultCols(curLedger()));
          dlgDraft.seqW = SEQ_DEF;
          dlgDraft.msg = '';
          renderDlg();
        } else if (name === 'resetw') {
          /* 只把宽度拉回出厂值：列名、显隐、列序、自定义列一律不动。
             自定义列（x1…）没有出厂宽度，保留用户自己的值。 */
          var defs = defaultCols(curLedger());
          dlgDraft.cols.forEach(function (c) {
            var d = defs.filter(function (x) {
              return x.k === c.k;
            })[0];
            if (d) {
              c.pw = d.pw;
              c.w = d.w;
            }
          });
          dlgDraft.seqW = SEQ_DEF;
          dlgDraft.msg = '';
          renderDlg();
        } else if (name === 'ok') {
          applyDlg();
        } else {
          closeCfg();
        }
      }

      function applyDlg() {
        var cs = dlgDraft.cols;
        var visCount = cs.filter(function (c) {
          return c.vis !== false;
        }).length;
        if (!visCount) {
          dlgDraft.msg = '至少要留一列';
          renderDlg();
          return;
        }
        state[cur].cols = cs;
        state[cur].seqW = normSeqW(dlgDraft.seqW);
        state[cur].sort = dlgDraft.sort;
        state[cur].filter = dlgDraft.filter;
        state[cur].items.forEach(function (r) {
          cs.forEach(function (c) {
            if (r[c.k] == null) r[c.k] = '';
          });
        });
        closeCfg();
        paint();
        dirtyCfg = true;
        save();
      }

      dlgEl.addEventListener('click', function (ev) {
        var t = ev.target;
        var dact = t.closest && t.closest('[data-dlg-act]');
        if (dact) {
          dlgAction(dact.getAttribute('data-dlg-act'));
          return;
        }
        var mv = t.closest && t.closest('[data-move]');
        if (mv) {
          var k = mv.getAttribute('data-k');
          var dir = mv.getAttribute('data-move');
          var cs = dlgDraft.cols;
          var i = -1;
          cs.forEach(function (c, idx) {
            if (c.k === k) i = idx;
          });
          var j = dir === 'up' ? i - 1 : i + 1;
          if (i < 0 || j < 0 || j >= cs.length) return;
          var tmp = cs[i];
          cs[i] = cs[j];
          cs[j] = tmp;
          renderDlg();
          return;
        }
        var dc = t.closest && t.closest('[data-delcol]');
        if (dc) {
          var dk = dc.getAttribute('data-delcol');
          dlgDraft.cols = dlgDraft.cols.filter(function (c) {
            return c.k !== dk;
          });
          dlgDraft.msg = '';
          renderDlg();
        }
      });

      dlgEl.addEventListener('change', function (ev) {
        var t = ev.target;
        if (!t || !t.getAttribute) return;
        var vk = t.getAttribute('data-vis');
        if (vk) {
          var hit = dlgFindCol(vk);
          if (!hit) return;
          var visCount = dlgDraft.cols.filter(function (c) {
            return c.vis !== false;
          }).length;
          if (!t.checked && visCount <= 1) {
            t.checked = true;
            dlgDraft.msg = '至少要留一列';
          } else {
            hit.vis = !!t.checked;
            dlgDraft.msg = '';
          }
          var warn = dlgBd.querySelector('.ls-dlg-warn');
          if (!warn) {
            dlgBd.insertAdjacentHTML('beforeend', '<p class="ls-dlg-warn"></p>');
            warn = dlgBd.querySelector('.ls-dlg-warn');
          }
          warn.textContent = dlgDraft.msg;
          refreshPct();
          return;
        }
        if (t.hasAttribute('data-sort-k')) {
          dlgDraft.sort.k = t.value;
          return;
        }
        if (t.hasAttribute('data-sort-dir')) {
          dlgDraft.sort.dir = t.value === 'desc' ? 'desc' : 'asc';
          return;
        }
        if (t.hasAttribute('data-fk')) {
          dlgDraft.filter.k = t.value;
        }
      });

      dlgEl.addEventListener('input', function (ev) {
        var t = ev.target;
        if (!t || !t.getAttribute) return;
        var nk = t.getAttribute('data-name');
        if (nk) {
          var hit2 = dlgFindCol(nk);
          if (hit2) hit2.label = t.value.slice(0, 16) || '未命名';
          return;
        }
        var wk = t.getAttribute('data-w');
        if (wk) {
          var hit3 = dlgFindCol(wk);
          if (!hit3) return;
          var v = Math.round(Number(t.value));
          if (!isFinite(v) || v <= 0) return;
          hit3.pw = Math.min(60, Math.max(5, v));
          refreshPct();
          return;
        }
        if (t.hasAttribute('data-fkw')) dlgDraft.filter.kw = t.value;
      });

      /* 序号列宽度：跟着敲就重算百分比，越界等失焦再规整（敲到一半不硬改用户输入） */
      dlgBd.addEventListener('input', function (ev) {
        var t = ev.target;
        if (!t || !t.hasAttribute || !t.hasAttribute('data-seqw')) return;
        var v = Math.round(Number(t.value));
        if (isFinite(v) && v >= SEQ_MIN && v <= SEQ_MAX) {
          dlgDraft.seqW = v;
          var lab = dlgBd.querySelector('.ls-pct[data-seqw-pct]');
          if (lab) lab.textContent = v + '%';
          refreshPct();
        }
      });
      dlgBd.addEventListener('change', function (ev) {
        var t = ev.target;
        if (!t || !t.hasAttribute || !t.hasAttribute('data-seqw')) return;
        dlgDraft.seqW = normSeqW(t.value);
        t.value = dlgDraft.seqW;
        renderDlg();
      });

      /* 点遮罩关掉；点弹窗本体不关 */
      dlgEl.addEventListener('mousedown', function (ev) {
        if (ev.target === dlgEl) closeCfg();
      });

      /* --- 启动 --- */

      paint();
      var cleanup = function () {
        closePick();
        closeMenu();
        closeCfg();
        bodyEl.querySelectorAll('textarea').forEach(function (ta) {
          ta.style.height = '';
        });
      };
      return Promise.all([
        ctx.data
          .get(identKey())
          .then(function (identRaw) {
            return ctx.data.get(SUPPLY).then(function (supplyRaw) {
              var hasIdent = applyRows('ident', identRaw);
              var hasSupply = applyRows('supply', supplyRaw);
              return ctx.data.get(CFG).then(function (craw) {
                var hasCfg = applySavedCfg(craw);
                /* 三个新键都没有 → 老版本的单键 items 需要搬一次 */
                return ctx.data.get(LEGACY).then(function (lraw) {
                  var leg = readLegacy(lraw);
                  var moved = false;
                  if (leg) {
                    if (!hasIdent && leg.ident && leg.ident.length) {
                      state.ident.items = leg.ident.filter(function (x) {
                        return x && typeof x === 'object';
                      });
                      moved = true;
                    }
                    if (!hasSupply && leg.supply && leg.supply.length) {
                      state.supply.items = leg.supply.filter(function (x) {
                        return x && typeof x === 'object';
                      });
                      moved = true;
                    }
                    if (!hasCfg && leg.L) {
                      applyCfgObject(leg.L, leg.v);
                      dirtyCfg = true;
                    }
                  }
                  paint();
                  if (state.__migratedPw) {
                    state.__migratedPw = false;
                    dirtyCfg = true;
                  }
                  if (moved || dirtyCfg) {
                    writeNow();
                    /* 老键只剩一份过期副本：清空结构，标记已搬走（不删键，免得看起来像数据丢了） */
                    if (moved) ctx.data.set(LEGACY, '{"v":5,"moved":true}').catch(function () {});
                    if (moved && leg && leg.ident && leg.ident.length) {
                      say(
                        '识别台账原有 ' + leg.ident.length + ' 行已归入当前工程「' +
                          (ctx.project.name || '未命名') + '」，其他工程从空白开始',
                      );
                    }
                  }
                });
              });
            });
          })
          .catch(function (e) {
            bodyEl.innerHTML = '';
            say('台账数据读取失败：' + e, true);
          }),
        loadMeta(),
      ]).then(function () {
        return cleanup;
      });
    },
  });
})();