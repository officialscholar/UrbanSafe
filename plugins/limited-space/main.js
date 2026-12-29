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
  /* 作业许可证：全项目共用一套票（不分工程）。老版本按工程分键，首次启动把当前工程那份搬过来 */
  var PERMIT = 'permit';
  var PERMIT_PREFIX = 'permit/';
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
        /* 部位：许可票里的「作业部位」直接取这一列，一个空间可以有多个部位；
           单元格可选可填 —— ▾ 里给「基础数据 · 部位树」+ 本表已填过的写法 */
        { k: 'part', label: '部位', w: 1400, kind: 'pick', ph: '如：基坑东侧、地下室负二层' },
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

  /* 四个页签：两个台账走通用表格引擎，许可证与标准速查走各自的渲染 */
  var VIEWS = [
    { key: 'ident', name: '识别台账', kind: 'ledger' },
    { key: 'supply', name: '应急物资台账', kind: 'ledger' },
    { key: 'permit', name: '作业许可证', kind: 'permit' },
    { key: 'refs', name: '标准速查', kind: 'refs' },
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

  /* ---------------- 参考表（随许可证一起出 5 张表里的后 3 张，只读） ----------------
   * 内容一字不改地来自《有限空间作业许可证》模板（GB 46768—2025 / 建办质〔2025〕45 号 /
   * 川府令第 366 号），是规范条文的速查页；要改先改出处，不要在这里顺手润色。
   */
  var REF_TABLES = [
    {
      key: 'params',
      name: '参数速查',
      title: '有限空间作业关键参数速查（标准值／参考区间）',
      widths: [7.8, 18.6, 37.5, 36.1],
      xw: [10, 24, 48.4, 46.6],
      bold0: false,
      align: ['center', 'center', 'left', 'left'],
      head: ['类别', '参数', '标准值／参考区间', '依据（条款）'],
      rows: [
        ['气体', '氧含量合格范围', '19.5% VOL ～ 23.5% VOL', 'GB 46768—2025 3.9（1）；报警值 2.5（2）c'],
        ['气体', '可燃性气体', '≤ 爆炸下限（LEL）的 10%', 'GB 46768—2025 3.9（1）'],
        ['气体', '硫化氢', '7 ppm（10 mg/m³）', 'GB 46768—2025 附录 C；指南 表 2'],
        ['气体', '一氧化碳', '25 ppm（30 mg/m³）', 'GB 46768—2025 附录 C；指南 表 2'],
        ['气体', '氨／苯', '氨 42 ppm（30 mg/m³）；苯 1.8 ppm（6 mg/m³）', 'GB 46768—2025 附录 C（指南表 2 苯为 3 ppm，按附录 C 从严）'],
        ['气体', '必测项目', '至少 O₂、可燃气、H₂S、CO；其他按可能存在的气体增测', 'GB 46768—2025 3.8（2）；川府令第 366 号 第二十三条'],
        ['检测', '检测点（竖向）', '≥3 点；上下点距顶底 ≤1 m；点间距 ≤8 m；竖向 <2 m 设 2 点', 'GB 46768—2025 3.8（6）；指南 4.6（7）'],
        ['检测', '检测点（横向）', '≥2 点；近端 ≥0.5 m、远端 ≥2 m；横向 <2 m 取最远处', 'GB 46768—2025 3.8（6）；指南 4.6（7）'],
        ['检测', '仪器响应与停留', '停留 ≥60 s；泵吸管 ≤15 m、采气 ≤30 s', '指南 4.6（3）、3.4（3）'],
        ['检测', '过程记录频次', '每 15 min 记录 1 个瞬时值（指南另定监护人 30 min，取严）', 'GB 46768—2025 4.2（3）；指南 4.6（8）'],
        ['检测', '报警仪校准／检验', '校准 ≤1 年；定期检验 ≤3 年', '指南 3.4（6）；GB 46768—2025 2.5（2）d'],
        ['通风', '作业前通风', '保持空气流通 ≥30 min', '指南 4.5（1）'],
        ['通风', '通风量与漏风', '新风量 ≥30 m³/(h·人)；换气 ≥12 次/h；外部漏风率 ≤5%', '指南 3.3（2）（3）'],
        ['通风', '通风方式', '1 个出入口：风管置底部送风；≥2 个：近送远排；禁用纯氧', 'GB 46768—2025 3.10；指南 4.5（5）'],
        ['作业', '作业票有效期', '当班作业结束，最长 ≤12 h；五种变化情形重新办票', '指南 4.3（5）'],
        ['作业', '单人连续作业', '≤2 h，轮换作业', '指南 4.7（6）'],
        ['作业', '空间内同时作业人数', '≤2 人；超过须在施工方案中明确并加强措施', '指南 4.7（3）'],
        ['作业', '中断后再进入', '中断 >30 min：重新通风 + 气体检测合格', '指南 4.7（7）；川府令第 366 号 第二十五条'],
        ['作业', '积水', '水位 >0.3 m 先抽水；有淤泥先清淤', '指南 4.4（7）'],
        ['用电', '照明电压', '≤36 V；金属结构 ≤24 V；积水结露潮湿 ≤12 V', 'GB 46768—2025 2.5（2）g；指南 3.5（3）'],
        ['用电', '手持电动工具', 'Ⅲ类工具；漏电保护 ≤30 mA／0.1 s；潮湿腐蚀场所 ≤15 mA／0.1 s', '指南 3.5（2）'],
        ['人员', '专项培训', '每年至少 1 次；持续作业每季度轮训；考核合格上岗', 'GB 46768—2025 2.4（3）；指南 4.2（4）'],
        ['人员', '应急演练', '专项预案每年 ≥1 次；现场处置方案每半年 ≥1 次', 'GB 46768—2025 2.6（2）；指南 5.2（3）'],
        ['人员', '呼吸器气瓶检验', '每 3 年检验 1 次，合格后使用', '指南 5.1（3）'],
        ['救援', '救援撤离与轮换', '气瓶压力 <（5.5±0.5）MPa 或报警即撤离；救援 >30 min 轮换', '指南 5.3（7）'],
        ['管理', '作业票份数与保存', '一式两份：班组公示、施工单位保存 ≥1 年', '指南 4.3（3）'],
        ['管理', '事故报告', '接报后 1 h 内报属地应急管理部门及有关部门', '指南 5.3（2）'],
      ],
    },
    {
      key: 'roles',
      name: '人员与时效',
      title: '有限空间作业角色、职责与时效',
      widths: [16, 32, 12.5, 9, 30.5],
      xw: [20, 40, 16, 12, 36],
      align: ['left', 'left', 'left', 'left', 'left'],
      head: ['角色', '关键职责', '资格／标识', '时效节点', '依据（条款）'],
      rows: [
        ['作业班组现场负责人（申请人）', '申请作业票；组织安全交底并签字；进入前确认条件', '专项培训考核合格', '作业前；交底、进入时签字', '指南 4.3（3）；GB 46768—2025 3.3'],
        ['施工单位现场管理人员（核准人）', '核准备案作业票；核查隔离、通风、检测、装备；完工确认签字', '专项培训考核合格', '作业前核准；作业后完工签字', '指南 4.3（3）（6）'],
        ['作业审批人', '审批作业审批表；确认风险与控制措施', '每年 ≥1 次专题培训', '作业前', 'GB 46768—2025 3.2（1）、2.4（3）'],
        ['单位主要负责人／书面委托人', '对 H₂S、CO、CO₂ 等中毒窒息风险作业审批；委托审批责任仍由主要负责人承担', '书面委托并归档', '作业前', '川府令第 366 号 第二十二条'],
        ['发包单位作业审批人', '审批发包作业；统一协调管理并开展现场安全检查', '专题培训', '作业前及作业期间', 'GB 46768—2025 3.2（1）、2.7（3）'],
        ['作业负责人', '同意作业；安全交底；进入确认；完工验收', '培训合格', '作业前至验收', 'GB 46768—2025 3.2、3.3、4.1、5.1'],
        ['监护人', '全程监护、防止误入、异常时下令撤离；不得离开现场、不得进入空间参与作业', '铭牌／袖标等可视化标识', '全程；每 15 min 记录（取严）', 'GB 46768—2025 4.3；指南 4.8；川府令 第二十五条'],
        ['作业人', '正确佩戴防护用品、关注检测数据、保持通讯；异常立即撤离；违章指挥时有权拒绝', '培训合格，持标识上岗', '单人连续 ≤2 h', 'GB 46768—2025 4.2；指南 4.7；川府令 第二十七条'],
        ['检测人', '上风侧泵吸式检测；按点位布点；如实记录并签字', '经培训，会使用检测仪', '作业前及每次再进入', 'GB 46768—2025 3.8（5）（7）'],
        ['监督人员', '核查作业票、培训标识、装备与措施；不符合条件严禁作业', '专职安全生产管理人员', '作业期间巡查', '指南 4.9'],
        ['应急救援人员', '按预案救援；做好危害控制与自身防护；严禁盲目施救', '经培训并熟练使用装备', '事故时；气瓶 <5.5 MPa 撤离', 'GB 46768—2025 4.2（8）；指南 5.3；川府令 第二十八条'],
      ],
    },
    {
      key: 'approve',
      name: '审批岗位对照',
      title: '有限空间作业票 五类签批岗位对照（房屋市政工程）',
      widths: [8.3, 25, 22, 20, 24.7],
      xw: [11, 30, 26, 24, 30],
      align: ['center', 'left', 'left', 'left', 'left'],
      head: ['环节', '规范要求的角色与原文口径', '房屋市政工程对应岗位', '岗位依据（条款）', '说明／易错点'],
      rows: [
        ['① 申请', '作业班组现场负责人提出申请（指南 4.3(3)）；作业前填写审批表（GB 3.2(1)）', '施工班组长／劳务班组带班人；专业分包作业时为分包单位现场负责人', '建办质〔2025〕45号 指南 4.3(3)；GB 46768—2025 3.2(1)', '项目管理人员可代填，但须班组长本人签字；劳务班组无安全管理人员的，由分包现场负责人签'],
        ['② 现场确认', '监护人全程监护，不得离开现场、不得进入空间参与作业（GB 4.3；指南 4.8）；气体检测上风侧泵吸式实施并签字（GB 3.8(5)(7)）', '监护人＝经培训、佩戴可视化标识的专职监护人（班组指定）；检测人＝项目专职安全生产管理人员或经培训的检测人员', 'GB 46768—2025 3.8(5)(7)、4.3；指南 4.6(3)、4.8；住建部令第17号 第二十条', '监护人不得兼作业；检测人须会用泵吸式仪器，仪器校准 ≤1 年、检验 ≤3 年'],
        ['③ 核准', '作业票由施工单位现场管理人员核准确认，作业结束由其完工确认签字（指南 4.3(3)(6)）', '项目专职安全生产管理人员（项目安全员）；设项目安全总监的由安全总监核准', '指南 4.3(3)(6)；住建部令第17号 第二十条、第二十二条；建质规〔2025〕3号 第二十五条', '施工员、专业工长参与现场核查但不替代安全员签字；多安全员按作业区域分工签，不代签'],
        ['④ 审批', '应经作业负责人同意和作业审批人审批；H₂S、CO、CO₂ 风险由主要负责人或其书面委托人审批，委托不免责（GB 3.2(1)；川令第二十二条）', '项目负责人（项目经理）；经企业法定代表人书面授权，可由项目安全总监或项目技术负责人担任；触及 H₂S／CO／CO₂ 时上报施工企业主要负责人（董事长／总经理／分管安全副总）或其书面委托人', 'GB 46768—2025 3.2(1)；川府令第366号 第二十二条；住建部令第17号 第十七、十八条；建质规〔2025〕3号 第二条', '审批权不得下放给安全员或班组长；书面委托随票归档；项目经理不得同时兼监护人、检测人'],
        ['⑤ 发包审批', '涉及发包作业的，还应经发包单位作业审批人审批（GB 3.2(1)）', '建设单位项目负责人（甲方项目负责人／工程部经理）；代建、EPC 模式为代建单位项目负责人；专业发包时为发包方（总包）项目负责人', 'GB 46768—2025 3.2(1)；川府令第366号 第二十二条；旁证：四川省危大工程实施细则 第十三条', '缺发包审批即属“未批作业”；监理单位不是审批主体，只按指南 4.9 监督核查'],
      ],
      notes: [
        '边界一：监理不是审批主体。总监理工程师只按危大规定审查方案、巡视检查、必要时要求停工；指南 4.9 把监理定位为“监督人员”，核查作业票、培训标识与防护措施，不符合条件严禁作业，不在作业票上签字。',
        '边界二：H₂S／CO／CO₂ 风险须升级审批。不是项目经理签完即可，按川府令第366号 第二十二条须由生产经营单位主要负责人或其书面委托人审批；书面委托不免除主要负责人责任，委托书应随票归档。',
        '边界三：审批权不可下放、不可一人一条线签到底。安全员、施工员、班组长不得代行“作业审批人”职责；项目经理可兼核准人，但不得同时任监护人、检测人；签批顺序为 申请 → 现场确认 → 核准 → 审批 →（发包时）发包审批 → 完工确认。',
      ],
    },
  ];

  /* ---------------- 真 .xlsx（多 sheet + 合并单元格 + 细边框） ----------------
   * 不引第三方库：xlsx 本质是个 zip 里放几段 XML，store-only 压缩已经给 Word 写过了。
   * 约定 sheet = { name, cols:[{w}], rows:[{ h, cells:[{ t, s, span }] }] }，
   * s 是 cellXfs 序号（0 默认 / 1 边框居中 / 2 边框加粗居中 / 3 边框左对齐 / 4 大标题）。
   */
  function xlColName(i) {
    var s = '';
    var n = i + 1;
    while (n > 0) {
      var m = (n - 1) % 26;
      s = String.fromCharCode(65 + m) + s;
      n = Math.floor((n - 1) / 26);
    }
    return s;
  }

  /* cellXfs 序号（Excel 用）：
     0 默认 / 1 正文左 / 2 正文中 / 3 标签左加粗 / 4 标签中加粗 / 5 表头（灰底中）/ 6 小节（灰底左）/ 7 大标题 / 8 说明
     对齐照原表：标签与正文左对齐、表头居中；`xlS()` 按 s+a 求序号。 */
  var XL_STYLES =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<fonts count="7">' +
    '<font><sz val="10"/><name val="宋体"/><charset val="134"/></font>' +
    '<font><b/><sz val="10"/><name val="宋体"/><charset val="134"/></font>' +
    '<font><b/><sz val="16"/><name val="黑体"/><charset val="134"/></font>' +
    '<font><sz val="7"/><name val="宋体"/><charset val="134"/></font>' +
    '<font><b/><sz val="7"/><name val="宋体"/><charset val="134"/></font>' +
    '<font><b/><sz val="8"/><name val="黑体"/><charset val="134"/></font>' +
    '<font><sz val="7"/><name val="宋体"/><charset val="134"/></font>' +
    '</fonts>' +
    '<fills count="3"><fill><patternFill patternType="none"/></fill>' +
    '<fill><patternFill patternType="gray125"/></fill>' +
    '<fill><patternFill patternType="solid"><fgColor rgb="FFF2F2F7"/><bgColor indexed="64"/></patternFill></fill>' +
    '</fills>' +
    '<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border>' +
    '<border><left style="thin"><color rgb="FF000000"/></left><right style="thin"><color rgb="FF000000"/></right>' +
    '<top style="thin"><color rgb="FF000000"/></top><bottom style="thin"><color rgb="FF000000"/></bottom><diagonal/></border>' +
    '</borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="9">' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
    '<xf numFmtId="0" fontId="3" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1">' +
    '<alignment horizontal="left" vertical="center" wrapText="1"/></xf>' +
    '<xf numFmtId="0" fontId="3" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1">' +
    '<alignment horizontal="center" vertical="center" wrapText="1"/></xf>' +
    '<xf numFmtId="0" fontId="4" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1">' +
    '<alignment horizontal="left" vertical="center" wrapText="1"/></xf>' +
    '<xf numFmtId="0" fontId="4" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1">' +
    '<alignment horizontal="center" vertical="center" wrapText="1"/></xf>' +
    '<xf numFmtId="0" fontId="4" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">' +
    '<alignment horizontal="center" vertical="center" wrapText="1"/></xf>' +
    '<xf numFmtId="0" fontId="5" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">' +
    '<alignment horizontal="left" vertical="center" wrapText="1"/></xf>' +
    '<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1">' +
    '<alignment horizontal="center" vertical="center"/></xf>' +
    '<xf numFmtId="0" fontId="6" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1">' +
    '<alignment horizontal="left" vertical="top" wrapText="1"/></xf>' +
    '</cellXfs>' +
    '<cellStyles count="1"><cellStyle name="常规" xfId="0" builtinId="0"/></cellStyles>' +
    '</styleSheet>';

  /** s + 对齐 → cellXfs 序号 */
  function xlS(s, a) {
    if (s === 'title') return 7;
    if (s === 'sec') return 6;
    if (s === 'h') return 5;
    if (s === 'k') return 8;
    if (s === 'c') return 2;
    if (s === 'lbl') return a === 'center' ? 4 : 3;
    return a === 'center' ? 2 : 1;
  }

  /* A4 纵向 + 页边距（左右 0.3"、上下 0.35"）下的可打印区：宽 552pt、高 785pt。
     Excel 的列宽单位是"字符"（实测 1 字符 ≈ 5.41pt）、行高单位是"磅"。
     做法：**不用 fitToPage 缩放**（Excel 的 fit 换算是等比的、还带 ~10% 系统偏差，撑不满也压不准），
     直接把列宽定到可打印宽、行高补到可打印高，打印 1:1 —— 屏幕、分页预览、打印三者完全一致，
     也不会出现分页符切过表格右边框的情况。 */
  var XL_TOTW = 101.5;
  var XL_PW = 552;
  var XL_PH = 785;

  function xlSheetXml(sh) {
    var merges = [];
    var body = '';
    var cols0 = sh.cols || [];
    var sumW = cols0.reduce(function (n, c) {
      return n + (c.w || 8);
    }, 0) || 1;
    /* 列宽等比放到可打印宽 */
    var cw = cols0.map(function (c) {
      return Math.round(((c.w || 8) * XL_TOTW * 10) / sumW) / 10;
    });
    /* 行高总和的目标值：留 3% 余量，防止估算偏低时内容撑开把表顶到第二页 */
    var targetH = Math.round(XL_PH * 0.97);
    /* 每行先按"每列能放几个汉字"估折行数，再定行高；整表不足版心高就把余额均分 */
    var heights = (sh.rows || []).map(function (r) {
      if (r.h) return r.h;
      var ci = 0;
      var lines = 1;
      (r.cells || []).forEach(function (c) {
        var span = c.span || 1;
        var w = 0;
        for (var i = 0; i < span; i += 1) w += cw[ci + i] || 10;
        ci += span;
        var txt = String(c.t == null ? '' : c.t);
        var perLine = Math.max(1, Math.floor((w - 1) / 2));
        var n = 0;
        txt.split(/\r\n|\r|\n/).forEach(function (seg) {
          n += Math.max(1, Math.ceil(seg.length / perLine));
        });
        if (n > lines) lines = n;
      });
      return Math.max(13, lines * 10 + 3);
    });
    var totalH = heights.reduce(function (n, h) {
      return n + h;
    }, 0);
    var extraH = totalH < targetH ? (targetH - totalH) / Math.max(1, heights.length) : 0;
    (sh.rows || []).forEach(function (r, ri) {
      var rowNo = ri + 1;
      var ci = 0;
      var cells = '';
      (r.cells || []).forEach(function (c) {
        var ref = xlColName(ci) + rowNo;
        var span = c.span || 1;
        if (span > 1) merges.push(ref + ':' + xlColName(ci + span - 1) + rowNo);
        var st = c.s == null ? 1 : c.s;
        cells +=
          '<c r="' + ref + '" s="' + st + '" t="inlineStr"><is><t xml:space="preserve">' +
          xesc(c.t == null ? '' : c.t) +
          '</t></is></c>';
        /* 合并区域里的每个格子都要写出来（值空、样式同左上角）：
           Excel 只按"实际存在的单元格"画边框，缺格子的合并区右边框会被吞掉——用户反馈的"边框缺失"就是这个 */
        for (var k = 1; k < span; k += 1) {
          cells += '<c r="' + xlColName(ci + k) + rowNo + '" s="' + st + '"/>';
        }
        ci += span;
      });
      var ht = Math.round((heights[ri] + extraH) * 10) / 10;
      body += '<row r="' + rowNo + '" ht="' + ht + '" customHeight="1">' + cells + '</row>';
    });
    var cols = '';
    if (cw.length) {
      cols =
        '<cols>' +
        cw
          .map(function (w, i) {
            return '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + w + '" customWidth="1"/>';
          })
          .join('') +
        '</cols>';
    }
    var mc = merges.length
      ? '<mergeCells count="' + merges.length + '">' +
        merges.map(function (m) { return '<mergeCell ref="' + m + '"/>'; }).join('') +
        '</mergeCells>'
      : '';
    return (
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<sheetPr/>' +
      '<sheetViews><sheetView workbookViewId="0" showGridLines="0"/></sheetViews>' +
      '<sheetFormatPr defaultRowHeight="19.5"/>' +
      cols +
      '<sheetData>' + body + '</sheetData>' +
      mc +
      '<printOptions horizontalCentered="1"/>' +
      '<pageMargins left="0.3" right="0.3" top="0.35" bottom="0.35" header="0.2" footer="0.2"/>' +
      /* 1:1 打印：列宽行高已按可打印区定死，不交给 Excel 缩放（避免分页符切边框、避免缩放偏差） */
      '<pageSetup paperSize="9" orientation="portrait" scale="100"/>' +
      '</worksheet>'
    );
  }

  /** sheets → xlsx 字节（store-only zip，和 .docx 同一套 zip 写入器） */
  function buildXlsx(sheets) {
    var n = sheets.length;
    var ct =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      sheets
        .map(function (s, i) {
          return (
            '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ' +
            'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
          );
        })
        .join('') +
      '</Types>';
    var rootRels =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      '</Relationships>';
    var wb =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
      sheets
        .map(function (s, i) {
          return '<sheet name="' + xesc(s.name) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>';
        })
        .join('') +
      '</sheets></workbook>';
    var wbRels =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      sheets
        .map(function (s, i) {
          return (
            '<Relationship Id="rId' + (i + 1) + '" ' +
            'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" ' +
            'Target="worksheets/sheet' + (i + 1) + '.xml"/>'
          );
        })
        .join('') +
      '<Relationship Id="rId' + (n + 1) + '" ' +
      'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
      '</Relationships>';
    var files = [
      { name: '[Content_Types].xml', data: ct },
      { name: '_rels/.rels', data: rootRels },
      { name: 'xl/workbook.xml', data: wb },
      { name: 'xl/_rels/workbook.xml.rels', data: wbRels },
      { name: 'xl/styles.xml', data: XL_STYLES },
    ];
    sheets.forEach(function (s, i) {
      files.push({ name: 'xl/worksheets/sheet' + (i + 1) + '.xml', data: xlSheetXml(s) });
    });
    return zipStore(files);
  }

  /* ---------------- 作业许可证：一张票的排版（Excel / Word / PDF 共用一份） ----------------
   * 三处导出都吃同一份 `sheet = { name, cols, rows:[{h, cells:[{t,span,s}]}] }`：
   *   cols 是相对宽度（Excel 直接当字符宽、Word 按 CONTENT_W 分、PDF 转百分比）；
   *   s 只有 6 种语义：title / sec / h / lbl / v / k。
   * 排版按《有限空间作业许可证.xlsx》原样复刻（合并关系照抄，别顺手改行）。
   */
  var PM_HAZ = ['缺氧', '有毒有害气体', '可燃气体／粉尘', '淹溺', '坍塌', '其他'];

  var PM_CHK = [
    '隔离封堵、上锁挂牌',
    '清空、清洗或置换',
    '出入口开启（上风侧、防爆）',
    '准入检测四项全部达标',
    '检测点数量与位置达标',
    '扩散式报警仪随身、常开',
    '应急装备：正压呼吸器／三脚架／速差器／应急灯',
    '作业前通风 ≥30 min',
    '全程机械通风（近送远排）',
    '照明 ≤36 V／金属 24 V／潮湿 12 V',
    'Ⅲ类电动工具，漏保 ≤30 mA',
    '个体防护：帽、安全带、绳、呼吸器',
    '对讲机等通讯畅通',
    '安全交底 + 培训合格标识',
  ];

  var PM_APPR = [
    { k: 'app1', name: '① 申请', role: '施工班组长（劳务带班）；分包作业为分包单位现场负责人', tag: '□ 同意申请' },
    { k: 'app2', name: '② 现场确认', role: '专职监护人；检测人为项目安全员或经培训检测人员', tag: '□ 已逐项核查' },
    { k: 'app3', name: '③ 核准', role: '项目专职安全员（或项目安全总监）', tag: '□ 已核验' },
    {
      k: 'app4',
      name: '④ 审批',
      role: '项目经理（项目负责人）；H₂S／CO／CO₂ 风险 → 企业主要负责人或书面委托人',
      tag: '□ 主要负责人／□ 书面委托',
    },
    { k: 'app5', name: '⑤ 发包审批', role: '建设单位项目负责人（代建／EPC 为代建单位项目负责人）', tag: '（涉及发包时）' },
  ];

  var PM_GAS_ROWS = 2;
  var PM_MON_ROWS = 24;

  /* 单元格默认对齐：照《有限空间作业许可证.xlsx》原表取——
     标题/表头/编号居中，小节标题与标签、正文一律左对齐（监护表例外，整表居中）。
     `a` 可以逐格覆盖，三格式（Excel / Word / PDF）都读同一个 a。 */
  var PM_AL = { title: 'center', sec: 'left', h: 'center', lbl: 'left', v: 'left', c: 'center', k: 'left' };

  function c(t, span, s, a) {
    return { t: t == null ? '' : String(t), span: span || 1, s: s || 'v', a: a || PM_AL[s || 'v'] };
  }

  /** 一张空白许可证（新开票直接拿它） */
  function blankPermit(no) {
    var gas = [];
    for (var g = 0; g < PM_GAS_ROWS; g += 1) gas.push({ o2: '', lel: '', h2s: '', co: '', other: '', ok: '' });
    var mon = [];
    for (var m = 0; m < PM_MON_ROWS; m += 1) {
      mon.push({ t: '', o2: '', lel: '', h2s: '', co: '', vent: '', cnt: '', ab: '', sig: '' });
    }
    var appr = {};
    PM_APPR.forEach(function (a) {
      appr[a.k] = { who: '', at: '', tag: '' };
    });
    return {
      id: uid(),
      no: no || '',
      project: '',
      unit: '',
      part: '',
      space: '',
      work: '',
      hazards: [],
      hazardOther: '',
      persons: '2',
      crew: '',
      leader: '',
      leaderPhone: '',
      guard: '',
      guardPhone: '',
      timeFrom: '',
      timeTo: '',
      /* 结束时间是不是「选开始时间后自动 +12 h」推出来的；手改过就置 false */
      timeToAuto: false,
      /* 检测时间默认「今天此刻」，清掉也允许（这一栏可以不填） */
      gas: { rows: gas, time: nowStamp(), meter: '', tester: '' },
      chk: PM_CHK.map(function () {
        return false;
      }),
      appr: appr,
      mon: mon,
      closeDone: [],
      closeNote: '',
      cancelNote: '',
      cancelBy: '',
      cancelApprove: '',
    };
  }

  /** 缺字段的老数据补全（读库时过一遍，界面上就不必到处判空） */
  function normPermit(raw) {
    var base = blankPermit();
    if (!raw || typeof raw !== 'object') return base;
    var out = base;
    Object.keys(base).forEach(function (k) {
      if (raw[k] !== undefined && raw[k] !== null) out[k] = raw[k];
    });
    out.id = raw.id || base.id;
    /* 行数变了（以后加一项措施）也要对齐，别让老票少一列 */
    out.chk = PM_CHK.map(function (_, i) {
      return !!(raw.chk && raw.chk[i]);
    });
    out.gas = {
      rows: (raw.gas && raw.gas.rows ? raw.gas.rows : base.gas.rows).slice(0, PM_GAS_ROWS).map(function (r) {
        return { o2: r.o2 || '', lel: r.lel || '', h2s: r.h2s || '', co: r.co || '', other: r.other || '', ok: r.ok || '' };
      }),
      time: (raw.gas && raw.gas.time) || '',
      meter: (raw.gas && raw.gas.meter) || '',
      tester: (raw.gas && raw.gas.tester) || '',
    };
    while (out.gas.rows.length < PM_GAS_ROWS) out.gas.rows.push({ o2: '', lel: '', h2s: '', co: '', other: '', ok: '' });
    /* 老票的时间存的是 datetime-local 的「2026-12-22T08:30」，收成带空格的统一写法 */
    out.timeFrom = String(out.timeFrom || '').replace('T', ' ').slice(0, 16);
    out.timeTo = String(out.timeTo || '').replace('T', ' ').slice(0, 16);
    out.gas.time = String(out.gas.time || '').replace('T', ' ').slice(0, 16);
    out.timeToAuto = !!out.timeToAuto;
    out.mon = (raw.mon || []).slice(0, PM_MON_ROWS).map(function (r) {
      return {
        t: r.t || '',
        o2: r.o2 || '',
        lel: r.lel || '',
        h2s: r.h2s || '',
        co: r.co || '',
        vent: r.vent || '',
        cnt: r.cnt || '',
        ab: r.ab || '',
        sig: r.sig || '',
      };
    });
    while (out.mon.length < PM_MON_ROWS) {
      out.mon.push({ t: '', o2: '', lel: '', h2s: '', co: '', vent: '', cnt: '', ab: '', sig: '' });
    }
    out.appr = {};
    PM_APPR.forEach(function (a) {
      var s = (raw.appr && raw.appr[a.k]) || {};
      out.appr[a.k] = { who: s.who || '', at: s.at || '', tag: s.tag || '' };
    });
    out.hazards = Array.isArray(raw.hazards) ? raw.hazards.slice() : [];
    out.closeDone = Array.isArray(raw.closeDone) ? raw.closeDone.slice() : [];
    return out;
  }

  function pmHazText(p) {
    if (!p.hazards.length && !p.hazardOther) return '□ 缺氧　□ 有毒有害气体　□ 可燃气体／粉尘　□ 淹溺　□ 坍塌　□ 其他：________';
    return PM_HAZ.map(function (h) {
      if (h === '其他') {
        return (p.hazards.indexOf('其他') >= 0 ? '☑' : '□') + ' 其他：' + (p.hazardOther || '________');
      }
      return (p.hazards.indexOf(h) >= 0 ? '☑' : '□') + ' ' + h;
    }).join('　');
  }

  function pmCnTime(v) {
    var m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(String(v || ''));
    return m ? m[1] + ' 年 ' + m[2] + ' 月 ' + m[3] + ' 日 ' + m[4] + ' 时 ' + m[5] + ' 分' : String(v || '');
  }

  function pmTimeText(p) {
    if (!p.timeFrom && !p.timeTo) return '自 ____ 年 __ 月 __ 日 __ 时 __ 分　至 ____ 年 __ 月 __ 日 __ 时 __ 分（当班作业结束）';
    return '自 ' + pmCnTime(p.timeFrom) + '　至 ' + pmCnTime(p.timeTo) + '（当班作业结束）';
  }

  /** 许可证那张表（7 列） */
  function pmPermitSheet(p, info) {
    var cols = [
      { w: 15.7 },
      { w: 13.7 },
      { w: 10 },
      { w: 12 },
      { w: 12 },
      { w: 10 },
      { w: 13 },
    ];
    var rows = [];
    rows.push({ h: 34, cells: [c('有限空间作业许可证', 7, 'title')] });
    rows.push({
      cells: [
        c(
          '编号：' + (p.no || '________') +
            '　　（一式两份：班组现场公示 / 施工单位保存 ≥1 年）　　GB 46768—2025｜建办质〔2025〕45 号｜川府令第 366 号',
          7,
          'k',
        ),
      ],
    });
    rows.push({ cells: [c('一、作业基本信息', 7, 'sec')] });
    rows.push({ cells: [c('项目名称', 1, 'lbl'), c(p.project || info.project, 3), c('作业单位', 1, 'lbl'), c(p.unit || info.company, 2)] });
    rows.push({ cells: [c('作业部位', 1, 'lbl'), c(p.part, 3), c('有限空间名称', 1, 'lbl'), c(p.space, 2)] });
    rows.push({ cells: [c('作业内容', 1, 'lbl'), c(p.work, 6)] });
    rows.push({ cells: [c('危险因素', 1, 'lbl'), c(pmHazText(p), 6)] });
    rows.push({ cells: [c('作业人数（≤2 人）', 1, 'lbl'), c(p.persons, 3), c('作业班组', 1, 'lbl'), c(p.crew, 2)] });
    rows.push({ cells: [c('作业负责人', 1, 'lbl'), c(p.leader, 3), c('联系电话', 1, 'lbl'), c(p.leaderPhone, 2)] });
    rows.push({ cells: [c('监护人', 1, 'lbl'), c(p.guard, 3), c('联系电话', 1, 'lbl'), c(p.guardPhone, 2)] });
    rows.push({ cells: [c('二、作业时间与有效期', 7, 'sec')] });
    rows.push({ cells: [c('作业时间', 1, 'lbl'), c(pmTimeText(p), 6)] });
    rows.push({
      cells: [
        c('有效期', 1, 'lbl'),
        c(
          '≤12 h。① 超出审批时间　② 部位或范围扩大　③ 作业或监护人员变化　④ 作业内容或工艺变化　⑤ 环境条件较大变化 → 重新办票',
          6,
        ),
      ],
    });
    rows.push({
      cells: [c('作业节奏', 1, 'lbl'), c('单人连续作业 ≤2 h（轮换）；中断 >30 min 再进入，须重新通风并检测合格', 6)],
    });
    rows.push({ cells: [c('三、气体检测（准入检测：上风侧泵吸式；必测 O₂、可燃气、H₂S、CO）', 7, 'sec')] });
    rows.push({
      cells: [
        c('检测项目', 1, 'h'),
        c('氧含量', 1, 'h'),
        c('可燃气体', 1, 'h'),
        c('硫化氢', 1, 'h'),
        c('一氧化碳', 1, 'h'),
        c('其他气体', 1, 'h'),
        c('单项判定', 1, 'h'),
      ],
    });
    rows.push({
      cells: [
        c('标准值', 1, 'lbl'),
        c('19.5%～23.5%'),
        c('≤10% LEL'),
        c('≤7 ppm'),
        c('≤25 ppm'),
        c('按 GBZ 2.1'),
        c('达标／超标'),
      ],
    });
    p.gas.rows.forEach(function (g, i) {
      rows.push({
        cells: [
          c('实测 ' + (i + 1), 1, 'lbl'),
          c(g.o2),
          c(g.lel),
          c(g.h2s),
          c(g.co),
          c(g.other),
          c(g.ok),
        ],
      });
    });
    rows.push({
      cells: [
        c('检测记录', 1, 'lbl'),
        c(
          '时间 ' + (p.gas.time || '______') + '　仪器编号 ' + (p.gas.meter || '______') + '　检测人签字 ' +
            (p.gas.tester || '______') +
            '　（竖向 ≥3 点：上下距顶底 ≤1 m、点距 ≤8 m，竖向 <2 m 设 2 点；横向 ≥2 点：近端 ≥0.5 m、远端 ≥2 m）',
          6,
        ),
      ],
    });
    rows.push({ cells: [c('四、安全措施确认（逐项确认，缺一项不得作业）', 7, 'sec')] });
    for (var i = 0; i < PM_CHK.length; i += 2) {
      rows.push({
        cells: [
          c((p.chk[i] ? '☑ ' : '□ ') + (i + 1) + ' ' + PM_CHK[i], 4),
          c((p.chk[i + 1] ? '☑ ' : '□ ') + (i + 2) + ' ' + PM_CHK[i + 1], 3),
        ],
      });
    }
    rows.push({ cells: [c('五、审批（签字即确认责任；五类签批岗位对应见表「审批岗位对照」）', 7, 'sec')] });
    PM_APPR.forEach(function (a) {
      var v = p.appr[a.k] || {};
      rows.push({
        cells: [
          c(a.name, 1, 'lbl'),
          c(a.role, 2),
          c('签字：' + (v.who || '________') + '　时间：' + (v.at || '________'), 2),
          c(v.tag || a.tag, 2),
        ],
      });
    });
    rows.push({ cells: [c('六、过程记录与关闭', 7, 'sec')] });
    rows.push({
      cells: [
        c('过程监护', 1, 'lbl'),
        c('每 15 min 记录 1 次（见「过程监护记录」表）；报警、身体不适、装备失效 → 立即撤离并终止作业', 6),
      ],
    });
    rows.push({
      cells: [
        c('完工确认', 1, 'lbl'),
        c(
          '人员与工器具全部撤出 ' + (p.closeDone.indexOf('1') >= 0 ? '☑' : '□') +
            '　出入口已关闭 ' + (p.closeDone.indexOf('2') >= 0 ? '☑' : '□') +
            '　隔离已解除 ' + (p.closeDone.indexOf('3') >= 0 ? '☑' : '□') +
            '　签字：' + (p.closeNote || '______'),
          6,
        ),
      ],
    });
    rows.push({
      cells: [
        c('取消／作废', 1, 'lbl'),
        c(
          '原因 ' + (p.cancelNote || '____________') + '　申请人：' + (p.cancelBy || '________') +
            '　批准人：' + (p.cancelApprove || '________'),
          6,
        ),
      ],
    });
    rows.push({
      cells: [
        c(
          '说明：本票一式两份，作业班组现场公示、施工单位保存 ≥1 年；悬挂于作业区醒目位置；A4 打印；与动火等作业同时进行时另办相应审批。',
          7,
          'k',
        ),
      ],
    });
    return { name: '作业许可证', cols: cols, rows: rows };
  }

  /** 过程监护记录那张表（10 列、24 行） */
  function pmMonSheet(p) {
    var cols = [
      { w: 5 }, { w: 11 }, { w: 10 }, { w: 13 }, { w: 10 },
      { w: 10 }, { w: 8 }, { w: 9 }, { w: 26 }, { w: 12 },
    ];
    var rows = [];
    rows.push({ h: 30, cells: [c('有限空间作业过程监护记录', 10, 'title')] });
    rows.push({
      cells: [
        c(
          '作业票编号：' + (p.no || '__________') + '　有限空间名称：' + (p.space || '__________') +
            '　日期：' + (p.timeFrom || '____ 年 __ 月 __ 日').slice(0, 10) + '　作业人数：' +
            (p.persons || '____') + '（≤2 人）　监护人：' + (p.guard || '__________'),
          10,
          'k',
          'center',
        ),
      ],
    });
    rows.push({
      cells: [
        c('序号', 1, 'h'), c('时间', 1, 'h'), c('O₂ (%)', 1, 'h'), c('可燃气 (%LEL)', 1, 'h'),
        c('H₂S (ppm)', 1, 'h'), c('CO (ppm)', 1, 'h'), c('通风', 1, 'h'), c('人数', 1, 'h'),
        c('异常情况及处置', 1, 'h'), c('监护人签字', 1, 'h'),
      ],
    });
    rows.push({
      cells: [
        c('标准', 1, 'lbl', 'center'), c('每 15 min', 1, 'c'), c('19.5～23.5', 1, 'c'), c('≤10', 1, 'c'), c('≤7', 1, 'c'), c('≤25', 1, 'c'),
        c('全程', 1, 'c'), c('≤2', 1, 'c'), c('—', 1, 'c'), c('—', 1, 'c'),
      ],
    });
    p.mon.forEach(function (m, i) {
      rows.push({
        cells: [
          c(String(i + 1), 1, 'c'), c(m.t, 1, 'c'), c(m.o2, 1, 'c'), c(m.lel, 1, 'c'), c(m.h2s, 1, 'c'),
          c(m.co, 1, 'c'), c(m.vent, 1, 'c'), c(m.cnt, 1, 'c'), c(m.ab, 1, 'c'), c(m.sig, 1, 'c'),
        ],
      });
    });
    rows.push({
      cells: [
        c(
          '说明：① 本页 24 条＝6 h，作业票最长 12 h，需 2 页；② 浓度接近或超过报警值时，立即加强通风、加密检测；' +
            '③ 中断 >30 min 再进入，须重新通风、检测并在本表记录；④ 报警或身体不适，立即撤离并终止作业。',
          10,
          'k',
          'center',
        ),
      ],
    });
    return { name: '过程监护记录', cols: cols, rows: rows };
  }

  /** 三张参考表 → 同一份 sheet 结构 */
  function pmRefSheet(t) {
    var n = t.head.length;
    var al = t.align || [];
    var rows = [];
    rows.push({ h: 30, cells: [c(t.title, n, 'title')] });
    rows.push({ cells: t.head.map(function (h) { return c(h, 1, 'h'); }) });
    t.rows.forEach(function (r) {
      rows.push({
        cells: r.map(function (v, i) {
          /* 源表：类别/参数/环节居中，其余左对齐；第一列加粗 */
          return c(v, 1, i === 0 && t.bold0 !== false ? 'lbl' : 'v', al[i] || (i === 0 ? 'center' : 'left'));
        }),
      });
    });
    (t.notes || []).forEach(function (x) {
      rows.push({ cells: [c(x, n, 'k')] });
    });
    return {
      name: t.name,
      cols: t.widths.map(function (w) { return { w: w }; }),
      /* Excel 的列宽单位是「字符」，和 Word/PDF 的相对比例不是一回事，源表有原值就照抄 */
      xcols: (t.xw || t.widths).map(function (w) { return { w: w }; }),
      rows: rows,
    };
  }

  /** 一张票的全套 5 张表 */
  function pmSheets(p, info) {
    var out = [pmPermitSheet(p, info), pmMonSheet(p)];
    REF_TABLES.forEach(function (t) {
      out.push(pmRefSheet(t));
    });
    return out;
  }

  /* --- Excel：sheet → xlsx 表格 --- */

  function pmXlSheets(sheets) {
    return sheets.map(function (s) {
      return {
        name: s.name,
        cols: s.xcols || s.cols,
        rows: s.rows.map(function (r) {
          return {
            h: r.h,
            cells: r.cells.map(function (x) {
              return { t: x.t, span: x.span, s: xlS(x.s, x.a) };
            }),
          };
        }),
      };
    });
  }

  /* --- Word：sheet → docx 表格 --- */

  /* Word 字号取原表：标题 18pt、小节 10pt、表头与正文 9pt、说明 8pt；
     对齐读单元格自己的 a（原表标签与正文左对齐、表头居中）。 */
  var WD_S = {
    title: { b: true, sz: 36, cn: '黑体', align: 'center' },
    sec: { b: true, sz: 20, cn: '黑体', align: 'left' },
    h: { b: true, sz: 18, cn: '黑体', align: 'center' },
    lbl: { b: true, sz: 18, align: 'left' },
    v: { sz: 18, align: 'left' },
    c: { sz: 18, align: 'center' },
    k: { sz: 16, align: 'left' },
  };

  /** 估一行在 Word 里的自然高度（twips）：按列宽算能放几个字、折几行，再叠行距与单元格白边。
      返回的是"接近真实"的估值（字宽按 0.9 倍算，略保守），调用方再按需加余量 */
  function estRowTwips(cells, marT) {
    var lh = 0;
    var pad = (marT == null ? 14 : marT) * 2 + 4;
    cells.forEach(function (c) {
      var sz = c.sz || 18;
      /* 汉字在 Word 里的宽度就是字号本身（twips = 半磅值 × 10），再加 6 给标点避头尾的损耗 */
      var charW = Math.max(120, sz * 10 + 6);
      var perLine = Math.max(1, Math.floor((c.w - 170) / charW));
      var lines = 0;
      String(c.text == null ? '' : c.text)
        .split('\n')
        .forEach(function (seg) {
          lines += Math.max(1, Math.ceil(seg.length / perLine));
        });
      var h = lines * Math.max(200, sz * 13.5) + pad;
      if (h > lh) lh = h;
    });
    return Math.round(lh);
  }

  function pmDocxBody(sheets) {
    var out = '';
    /* 版心可用高：A4 高 - 上下页边距 - 页脚与分页段落的余量（1000 twips ≈ 1.76cm）。
       一表一页的判据用 availH，最终行高总和也不超过它 */
    var availH = PG_H - MAR.t - MAR.b - 1400;
    sheets.forEach(function (s, si) {
      var sum = s.cols.reduce(function (n, x) {
        return n + x.w;
      }, 0) || 1;
      var widths = s.cols.map(function (x) {
        return Math.round((CONTENT_W * x.w) / sum);
      });

      /* 按给定字号缩放与单元格白边生成行；行高取"估值 × 1.1"（略高于内容，避免被内容撑开） */
      function mkRows(scale, marT) {
        var rows = s.rows.map(function (r) {
          var ci = 0;
          var cells = r.cells.map(function (x) {
            var w = 0;
            for (var i = 0; i < (x.span || 1); i += 1) w += widths[ci + i] || 0;
            ci += x.span || 1;
            var st = WD_S[x.s] || WD_S.v;
            return {
              w: w,
              span: x.span || 1,
              text: x.t,
              b: st.b,
              sz: Math.max(14, Math.round(st.sz * scale)),
              cn: st.cn,
              align: x.a || st.align,
              valign: 'center',
            };
          });
          return { cells: cells, height: r.h ? Math.round(r.h * 20) : undefined };
        });
        var est = rows.map(function (r) {
          return Math.max(r.height || 0, Math.round(estRowTwips(r.cells, marT) * 1.1));
        });
        return {
          rows: rows,
          est: est,
          total: est.reduce(function (n, h) {
            return n + h;
          }, 0),
        };
      }

      /* 一表一页：内容放得下就把空白按 85% 均分给各行（撑满）；放不下先收单元格白边、
         再按面积比小幅缩字号（最低 7.5pt）。Word 的 atLeast 压不动内容，只能靠减字号 */
      var marT = 14;
      var scale = 1;
      var best = mkRows(scale, marT);
      if (best.total > availH) {
        marT = 6;
        best = mkRows(scale, marT);
      }
      var guard = 0;
      while (best.total > availH && guard < 8 && scale > 0.75) {
        scale = Math.max(0.75, scale * Math.sqrt(availH / best.total) * 0.96);
        best = mkRows(scale, marT);
        guard += 1;
      }
      var extra =
        best.total < availH ? Math.floor(((availH - best.total) / Math.max(1, best.rows.length)) * 0.85) : 0;
      best.rows.forEach(function (r, i) {
        r.height = best.est[i] + extra;
      });
      out +=
        (si ? para({ text: '', pageBreak: true, sz: 2, line: 20, before: 0, after: 0 }) : '') +
        table(best.rows, widths, { align: 'center', marT: marT, line: 230 });
    });
    return out;
  }

  /* --- PDF：sheet → 打印 HTML --- */

  /* 打印用 CSS：字号照原表（标题 18pt / 小节 10pt / 正文 9pt / 说明 8pt），
     页边距收到 8mm 让版心更宽；行数不多的一页用 is-fill 把表格拉到版心高度，
     内容少也不至于半页空着。 */
  var PM_PRINT_CSS = [
    '*{box-sizing:border-box}',
    'body{margin:0;font-family:"SimSun","Songti SC",serif;font-size:9pt;color:#000;background:#fff}',
    'table{width:100%;border-collapse:collapse;table-layout:fixed;margin:0}',
    'th,td{border:1px solid #000;padding:2.5pt 3pt;font-size:9pt;line-height:1.3;vertical-align:middle;text-align:center;word-break:break-all}',
    'td.v,td.lbl{text-align:left}',
    'td.k{border:0;font-size:8pt;color:#222;padding:3pt 1pt;text-align:left}',
    'td.title{border:0;text-align:center;font-family:"SimHei","Heiti SC",sans-serif;font-size:18pt;font-weight:700;letter-spacing:2pt;padding:0 0 5pt}',
    'td.sec{background:#f5f5f7;font-family:"SimHei","Heiti SC",sans-serif;font-size:10pt;font-weight:700;text-align:left;letter-spacing:.5pt}',
    'td.h{background:#f5f5f7;font-family:"SimHei","Heiti SC",sans-serif;font-weight:700;text-align:center}',
    'td.lbl{font-weight:700}',
    '.pg{page-break-after:always}',
    '.pg:last-child{page-break-after:auto}',
    '.pg.is-fill{height:281mm}',
    '.pg.is-fill table{height:100%}',
  ].join('');

  function pmPdfHtmlOf(sheets, title) {
    var body = sheets
      .map(function (s) {
        var sum = s.cols.reduce(function (n, x) {
          return n + x.w;
        }, 0) || 1;
        var cols = s.cols
          .map(function (x) {
            return '<col style="width:' + ((x.w / sum) * 100).toFixed(2) + '%">';
          })
          .join('');
        /* 一表一页：每页都撑满版心（39 行的许可证一页也放得下，拉满不会溢出） */
        var fill = true;
        var trs = s.rows
          .map(function (r) {
            return (
              '<tr>' +
              r.cells
                .map(function (x) {
                  var cls = x.s === 'title' ? 'title' : x.s === 'sec' ? 'sec' : x.s === 'h' ? 'h' : x.s === 'lbl' ? 'lbl' : x.s === 'k' ? 'k' : x.s === 'c' ? 'c' : 'v';
                  var sp = x.span > 1 ? ' colspan="' + x.span + '"' : '';
                  var st = (r.h ? 'height:' + r.h + 'pt;' : '') + (x.a ? 'text-align:' + x.a : '');
                  return '<td class="' + cls + '"' + sp + (st ? ' style="' + st + '"' : '') + '>' + esc(x.t).replace(/\n/g, '<br>') + '</td>';
                })
                .join('') +
              '</tr>'
            );
          })
          .join('');
        return '<div class="pg' + (fill ? ' is-fill' : '') + '"><table><colgroup>' + cols + '</colgroup><tbody>' + trs + '</tbody></table></div>';
      })
      .join('');
    return (
      '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">' +
      '<title>' + esc(title || '有限空间作业许可证') + '</title><style>' + PM_PRINT_CSS +
      '@page{size:A4;margin:8mm}</style></head><body>' +
      body +
      '</body></html>'
    );
  }

  var PG_W = 11906;
  var PG_H = 16838;
  var MAR = { t: 720, b: 720, l: 567, r: 567 };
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
      '<w:tblCellMar><w:top w:w="' +
      (opt.marT == null ? 14 : opt.marT) +
      '" w:type="dxa"/><w:left w:w="85" w:type="dxa"/>' +
      '<w:bottom w:w="' +
      (opt.marT == null ? 14 : opt.marT) +
      '" w:type="dxa"/><w:right w:w="85" w:type="dxa"/></w:tblCellMar>' +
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
          s += para({
            text: c.text,
            align: c.align || 'center',
            b: c.b,
            sz: c.sz,
            cn: c.cn,
            line: opt.line == null ? 240 : opt.line,
          });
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

/* ---------------- 日期 + 时间：口径统一成「YYYY-MM-DD HH:MM」 ---------------- */

/** 现在（本地时区）的 YYYY-MM-DD HH:MM */
function nowStamp() {
  var d = new Date();
  var p = function (v) {
    return String(v).padStart(2, '0');
  };
  return todayIso() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

/** YYYY-MM-DD HH:MM 往后推 n 小时（跨天照算）；认不出就返回空串 */
function addHoursStamp(stamp, n) {
  var m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/.exec(String(stamp || '').trim());
  if (!m) return '';
  var dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), 0, 0);
  dt.setMinutes(dt.getMinutes() + Math.round(n * 60));
  var p = function (v) {
    return String(v).padStart(2, '0');
  };
  return (
    dt.getFullYear() + '-' + p(dt.getMonth() + 1) + '-' + p(dt.getDate()) + ' ' + p(dt.getHours()) + ':' + p(dt.getMinutes())
  );
}

/** 把手敲的「日期 + 时间」收成 YYYY-MM-DD HH:MM。
 *  认：2026-12-29 08:30 / 2026/12/29 8:30 / 2026.12.29 08:30 / 20261229 0830 /
 *  202612290830 / 08:30（今天这个点）/ 2026-12-29（这天 00:00）/ 2026年12月29日 8时30分。
 *  空串返回 ''（表示清空），看不懂返回 null。 */
function normalizeStamp(raw) {
  var s = String(raw == null ? '' : raw)
    .trim();
  if (!s) return '';
  s = s
    .replace(/[Tt]/g, ' ')
    .replace(/[年月]/g, '-')
    .replace(/[日号]/g, ' ')
    .replace(/[时点]/g, ':')
    .replace(/分/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  var p = function (v) {
    return String(v).padStart(2, '0');
  };
  var dateStr = '';
  var hh = 0;
  var mi = 0;
  /* 「12-29 08:30」这种省年份的，按今年算；只写了钟点（08 或 08:30 之前）也算，分钟当 0 */
  var short = /^(\d{1,2})[-/.](\d{1,2})(?:[\s,]+(\d{1,2})(?::(\d{1,2}))?)?$/.exec(s);
  var full = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[\s,]+(\d{1,2})(?::(\d{1,2}))?)?$/.exec(s);
  var timeOnly = /^(\d{1,2}):(\d{1,2})$/.exec(s);
  var digits = s.replace(/\D/g, '');
  if (full) {
    dateStr = full[1] + '-' + p(full[2]) + '-' + p(full[3]);
    if (full[4]) {
      hh = Number(full[4]);
      mi = Number(full[5] || 0);
    }
  } else if (short) {
    dateStr = new Date().getFullYear() + '-' + p(short[1]) + '-' + p(short[2]);
    if (short[3]) {
      hh = Number(short[3]);
      mi = Number(short[4] || 0);
    }
  } else if (timeOnly) {
    dateStr = todayIso();
    hh = Number(timeOnly[1]);
    mi = Number(timeOnly[2]);
  } else if (digits.length === 12) {
    dateStr = digits.slice(0, 4) + '-' + digits.slice(4, 6) + '-' + digits.slice(6, 8);
    hh = Number(digits.slice(8, 10));
    mi = Number(digits.slice(10, 12));
  } else if (digits.length === 8) {
    dateStr = digits.slice(0, 4) + '-' + digits.slice(4, 6) + '-' + digits.slice(6, 8);
  } else {
    return null;
  }
  var d2 = normalizeDate(dateStr);
  if (!d2) return null;
  if (hh > 23 || mi > 59) return null;
  return d2 + ' ' + p(hh) + ':' + p(mi);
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
  /* 「开始 / 结束 / 检测时间」右侧的钟表按钮：点开自绘的日期时间面板 */
  var ICON_CLOCK = SVG('<circle cx="12" cy="12" r="8.3"/><path d="M12 7.4V12l3.3 2"/>');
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

      /* --- 作业许可证：按工程分键存一套票（识别台账也按工程，物资台账全工程共用） --- */
      state.permit = { items: [], cur: '' };

      /* 导出内容可选（默认全选）：许可票五张表、速查三张表各自一份勾选，全项目共用 */
      var EXP_ALL = {
        permit: ['作业许可证', '过程监护记录', '参数速查', '人员与时效', '审批岗位对照'],
        refs: ['参数速查', '人员与时效', '审批岗位对照'],
      };
      state.expPick = {
        permit: EXP_ALL.permit.slice(),
        refs: EXP_ALL.refs.slice(),
      };
      /* 标准速查：每张表可折叠，折叠状态也记住 */
      state.refFold = {};
      /* 速查单表导出默认跟着菜单上次用的格式走 */
      var refFmt = 'xlsx';

      /* 作业许可证全项目共用一套（换工程照样看得到、能续开），不再按工程分键 */
      function permitKey() {
        return PERMIT;
      }
      function viewOf(key) {
        for (var i = 0; i < VIEWS.length; i += 1) if (VIEWS[i].key === key) return VIEWS[i];
        return VIEWS[0];
      }
      function curPermit() {
        var list = state.permit.items;
        for (var i = 0; i < list.length; i += 1) if (list[i].id === state.permit.cur) return list[i];
        return null;
      }
      function dayCode() {
        var d = new Date();
        return '' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate());
      }
      /** 编号 = YXKJ-年月日-当日序号，同日递增；用户也能自己改 */
      function nextPermitNo(items) {
        var pre = 'YXKJ-' + dayCode() + '-';
        var n = 0;
        (items || []).forEach(function (p) {
          var s = String(p.no || '');
          if (s.indexOf(pre) === 0) {
            var k = parseInt(s.slice(pre.length), 10);
            if (isFinite(k) && k > n) n = k;
          }
        });
        return pre + pad(n + 1);
      }
      function permitStateText(p) {
        if (!p) return '';
        if (String(p.cancelNote || '').trim()) return '已作废';
        if ((p.closeDone || []).length) return '已关闭';
        if (p.appr && p.appr.app4 && p.appr.app4.who) return '已开具';
        return '草稿';
      }
      /** 新开一票；from 有值时按上一张的「作业对象」复制，签字与检测值一律清空 */
      function newPermit(from) {
        var p = blankPermit(nextPermitNo(state.permit.items));
        p.project = ctx.project.name || '';
        p.unit = meta.company || '';
        if (from) {
          ['part', 'space', 'work', 'crew', 'persons', 'leader', 'leaderPhone', 'guard', 'guardPhone', 'hazards', 'hazardOther'].forEach(
            function (k) {
              p[k] = JSON.parse(JSON.stringify(from[k]));
            },
          );
          p.chk = from.chk.slice();
        }
        state.permit.items.unshift(p);
        state.permit.cur = p.id;
        return p;
      }
      function pmTimeTextOf(v) {
        return pmCnTime(v);
      }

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
        '  <div class="ls-alt" data-alt hidden></div>' +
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
      var altEl = $('[data-alt]');
      var cardEl = $('.ls-card');
      var addBtn = $('[data-act="add"]');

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
          ctx.data.set(permitKey(), dumpPermit()),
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

      /** 一个工程的票：{ v:1, cur, items:[…] } */
      function dumpPermit() {
        return JSON.stringify({ v: 1, cur: state.permit.cur, items: state.permit.items });
      }

      /** 读回来时把缺字段补齐，老票也能正常显示与导出 */
      function applyPermit(raw) {
        var o = null;
        try {
          o = typeof raw === 'string' ? JSON.parse(raw) : raw;
        } catch (e) {
          o = null;
        }
        if (!o || !Array.isArray(o.items)) return false;
        state.permit.items = o.items.map(normPermit);
        var has = state.permit.items.some(function (p) {
          return p.id === o.cur;
        });
        state.permit.cur = has ? o.cur : state.permit.items.length ? state.permit.items[0].id : '';
        return true;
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
        o.expPick = state.expPick;
        o.refFold = state.refFold;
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
        /* 老设置里缺的新列（如 v1.2 加的「部位」）按出厂顺序插回去，
         别一律堆到末尾——否则用户看到多出一列排在「备注」后面，还得自己拖回来 */
        def.forEach(function (d, di) {
          var has = out.some(function (x) {
            return x.k === d.k;
          });
          if (has) return;
          var at = 0;
          for (var j = di - 1; j >= 0; j -= 1) {
            var pi = -1;
            for (var m = 0; m < out.length; m += 1) if (out[m].k === def[j].k) pi = m;
            if (pi >= 0) {
              at = pi + 1;
              break;
            }
          }
          out.splice(at, 0, d);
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
        return applyCfgObject(o && o.L, 3, o);
      }

      /** L:{ident:{cols,sort,filter}}；v<3 是老的列宽默认值，顺手换成新的 */
      function applyCfgObject(L, v, whole) {
        if (!L) return false;
        if (whole) {
          if (whole.expPick && typeof whole.expPick === 'object') {
            ['permit', 'refs'].forEach(function (k) {
              if (!Array.isArray(whole.expPick[k])) return;
              state.expPick[k] = whole.expPick[k].filter(function (n) {
                return (EXP_ALL[k] || []).indexOf(n) >= 0;
              });
            });
          }
          if (whole.refFold && typeof whole.refFold === 'object') {
            state.refFold = {};
            Object.keys(whole.refFold).forEach(function (k) {
              if (whole.refFold[k]) state.refFold[k] = true;
            });
          }
        }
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

      function paintTabs() {
        tabsEl.innerHTML = VIEWS.map(function (v) {
          return (
            '<button type="button" class="ls-tab' + (v.key === cur ? ' is-on' : '') + '" data-tab="' + v.key + '">' +
            esc(v.name) +
            '</button>'
          );
        }).join('');
      }

      /** 工具条跟着页签走：台账有「新增」+「表格设置」，许可证只换成「新开一票」，速查两者都没有 */
      function paintBar(v) {
        var isLedger = v.kind === 'ledger';
        cardEl.hidden = !isLedger;
        altEl.hidden = isLedger;
        cfgBtn.hidden = !isLedger;
        addBtn.hidden = v.kind === 'refs';
        addBtn.textContent = isLedger ? '＋ 新增' : '＋ 新开一票';
        var picks = v.kind === 'permit' || v.kind === 'refs' ? pickHtml(v.kind) : '';
        menuEl.innerHTML =
          picks +
          (isLedger
            ? '<button type="button" data-act="docx">Word（.docx）</button>' +
              '<button type="button" data-act="pdf">PDF</button>'
            : '<button type="button" data-act="xlsx">Excel（.xlsx）</button>' +
              '<button type="button" data-act="docx">Word（.docx）</button>' +
              '<button type="button" data-act="pdf">PDF</button>');
      }

      /* 导出内容可选（默认全选）：勾哪几张就出哪几张，选择记在表格设置里，下次打开还在 */
      function pickHtml(kind) {
        var all = EXP_ALL[kind] || [];
        var on = state.expPick[kind] || [];
        return (
          '<div class="ls-menu-hd">导出内容<span>点一下切换</span></div>' +
          '<div class="ls-menu-picks">' +
          all
            .map(function (n) {
              var k = on.indexOf(n) >= 0;
              return (
                '<label class="ls-menu-pick" data-exp-pick="' + esc(n) + '"><input type="checkbox"' +
                (k ? ' checked' : '') + '><span>' + esc(n) + '</span></label>'
              );
            })
            .join('') +
          '</div><div class="ls-menu-sep"></div>'
        );
      }

      function expPicked(kind) {
        var all = EXP_ALL[kind] || [];
        return (state.expPick[kind] || []).filter(function (n) {
          return all.indexOf(n) >= 0;
        });
      }

      function paint() {
        var v = viewOf(cur);
        paintTabs();
        paintBar(v);
        if (v.kind !== 'ledger') {
          if (projEl) {
            projEl.textContent = (ctx.project.name || '当前工程') + ' ·';
            projEl.title =
              v.kind === 'permit'
                ? '作业许可证按工程分开记录：' + (ctx.project.name || '')
                : '标准速查与工程无关，四份票表通用同一套口径';
          }
          paintAlt();
          return;
        }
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
                  if (c.kind === 'pick') {
                    /* 可选可填：既能直接敲，也能点右侧 ▾ 从部位树 / 已填过的写法里挑 */
                    return (
                      '<td><div class="ls-cellpick">' +
                      '<input class="ls-cellpick-in" data-f="' + esc(c.k) + '" value="' + esc(v) +
                      '" placeholder="' + esc(c.ph) + '" aria-label="' + esc(c.label) + '">' +
                      '<button type="button" class="ls-cellpick-btn" data-cellpick="' + esc(c.k) +
                      '" aria-label="选择' + esc(c.label) + '" title="可选可填：从基础数据部位树或已填过的写法里挑">' +
                      ICON_CHEV + '</button></div></td>'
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

      /* ---------------- 作业许可证 / 标准速查：整页渲染 ---------------- */

      /* 基础数据：人员、班组用来填票；读不到就退化成手填，不拦流程 */
      var basic = { persons: [], crews: [], orgs: [], locations: [] };

      function loadBasic() {
        return ctx.api
          .basicData()
          .then(function (d) {
            basic.persons = (d && d.persons) || [];
            basic.crews = (d && d.crews) || [];
            basic.orgs = (d && d.orgs) || [];
            /* 基础数据 · 部位树（单体 → 楼层 → 部位），与检查记录同一个口径 */
            basic.locations = (d && d.locations) || [];
          })
          .catch(function () {
            /* 浏览器预览、没开权限：从空开始，手填照样能开票 */
          });
      }

      /** 部位树拼成「单体 / 楼层 / 部位」的完整路径，最左是最末级；顺带给出末级名称 */
      function locPaths() {
        var items = (basic.locations || []).filter(function (x) {
          return x && String(x.name || '').trim();
        });
        var byId = {};
        items.forEach(function (x) {
          byId[x.id] = x;
        });
        var out = [];
        items.forEach(function (x) {
          var chain = [];
          var cur = x;
          for (var i = 0; i < 8 && cur; i += 1) {
            chain.push(String(cur.name || '').trim());
            cur = cur.parentId ? byId[cur.parentId] : null;
          }
          chain.reverse();
          out.push({ path: chain.join(' / '), leaf: chain[chain.length - 1] || '' });
        });
        return out;
      }

      var ppickEl = null;

      function closePpick() {
        if (ppickEl && ppickEl.parentNode) ppickEl.parentNode.removeChild(ppickEl);
        ppickEl = null;
      }

      /* ---- 日期 + 时间面板（自绘）：左边日历、右边「时 / 分」两列，选完分钟自己关 ---- */

      var dtpEl = null;

      function closeDtp() {
        if (dtpEl && dtpEl.parentNode) dtpEl.parentNode.removeChild(dtpEl);
        dtpEl = null;
      }

      function pad2(v) {
        return String(v).padStart(2, '0');
      }

      /** 字段当前值：timeFrom / timeTo / gas.time */
      function dtGet(f) {
        var p = curPermit();
        if (!p) return '';
        if (f === 'gas.time') return (p.gas && p.gas.time) || '';
        return p[f] || '';
      }

      function dtInputOf(f) {
        return altEl.querySelector('[data-pmdt="' + f + '"]');
      }

      /** 结束时间比开始时间超 12 h 只说一句，不拦手（先把票开出来再补正是常事） */
      function checkSpan(p) {
        var from = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/.exec(String(p.timeFrom || ''));
        var to = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/.exec(String(p.timeTo || ''));
        if (!from || !to) return;
        var a = new Date(Number(from[1]), Number(from[2]) - 1, Number(from[3]), Number(from[4]), Number(from[5]));
        var b = new Date(Number(to[1]), Number(to[2]) - 1, Number(to[3]), Number(to[4]), Number(to[5]));
        var h = (b.getTime() - a.getTime()) / 3600000;
        if (h > 12.001) say('有效期 ' + Math.round(h * 10) / 10 + ' h，超过 12 h 了，请核对', true);
      }

      /** 写回一个时间字段：开始时间一改，空着（或本来就是自动推的）结束时间跟着 +12 h */
      function setStamp(f, v) {
        var p = curPermit();
        if (!p) return;
        var val = v == null ? '' : String(v);
        if (f === 'gas.time') p.gas.time = val;
        else p[f] = val;
        var inp = dtInputOf(f);
        if (inp && inp.value !== val) inp.value = val;
        if (f === 'timeFrom') {
          if (val && (!p.timeTo || p.timeToAuto)) {
            var to = addHoursStamp(val, 12);
            if (to) {
              p.timeTo = to;
              p.timeToAuto = true;
              var ti = dtInputOf('timeTo');
              if (ti) ti.value = to;
            }
          }
          checkSpan(p);
        } else if (f === 'timeTo') {
          /* 手改过结束时间就不再自动跟：标记一下，下次改开始时间不覆盖它 */
          p.timeToAuto = false;
          checkSpan(p);
        }
        save();
      }

      /** 手敲的时间收口：看不懂就退回上一次的值并提示；清空＝这一栏不填 */
      function commitStamp(input) {
        var f = input.getAttribute('data-pmdt');
        if (!f) return;
        var n = normalizeStamp(input.value);
        if (n === null) {
          input.value = dtGet(f);
          say('时间没看懂，写成 2026-12-29 08:30 或 20261229 0830 都行', true);
          return;
        }
        if (n === dtGet(f)) {
          input.value = n;
          return;
        }
        setStamp(f, n);
      }

      function openDtp(btn) {
        if (dtpEl && dtpEl.__btn === btn) {
          closeDtp();
          return;
        }
        closeDtp();
        var f = btn.getAttribute('data-dtpick');
        var inp = btn.parentNode ? btn.parentNode.querySelector('input') : null;
        var base = normalizeStamp((inp && inp.value) || '') || dtGet(f) || nowStamp();
        var m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/.exec(base);
        var box = document.createElement('div');
        box.className = 'ls-dtp';
        box.setAttribute('role', 'dialog');
        box.setAttribute('aria-label', '选择日期和时间');
        box.innerHTML =
          '<div class="ls-dtp-main">' +
          '<div class="ls-dtp-cal">' +
          '<div class="ls-dtp-h">' +
          '<button type="button" class="ls-dtp-nav" data-dtp-prev aria-label="上个月">‹</button>' +
          '<b data-dtp-title></b>' +
          '<button type="button" class="ls-dtp-nav" data-dtp-next aria-label="下个月">›</button>' +
          '<button type="button" class="ls-dtp-today" data-dtp-today>今天</button>' +
          '</div>' +
          '<div class="ls-dtp-wk"><span>日</span><span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span></div>' +
          '<div class="ls-dtp-days" data-dtp-days></div>' +
          '</div>' +
          '<div class="ls-dtp-time">' +
          '<div class="ls-dtp-col"><span class="ls-dtp-colh">时</span><div class="ls-dtp-scroll" data-dtp-hh></div></div>' +
          '<div class="ls-dtp-col"><span class="ls-dtp-colh">分</span><div class="ls-dtp-scroll" data-dtp-mm></div></div>' +
          '</div>' +
          '</div>' +
          '<div class="ls-dtp-foot">' +
          '<button type="button" class="ls-dtp-ghost" data-dtp-clear>清空</button>' +
          '<span class="ls-dtp-tip">选完分钟自动关</span>' +
          '<button type="button" class="ls-dtp-ok" data-dtp-ok>完成</button>' +
          '</div>';
        document.body.appendChild(box);
        /* 位置按控件实时量：先摆一次，两帧后再校一次——开面板那一下页面常会重排
           （多行框重新量高、边填边存刷新统计），只量一次会把面板摆到控件身上 */
        function place() {
          if (!box.parentNode) return;
          var r = (inp || btn).getBoundingClientRect();
          var w = box.offsetWidth || 366;
          var h = box.offsetHeight || 320;
          var left = Math.round(r.left);
          if (left + w > window.innerWidth - 8) left = Math.max(8, window.innerWidth - w - 8);
          box.style.left = left + 'px';
          var below = window.innerHeight - r.bottom;
          var top = below > h + 8 ? Math.round(r.bottom + 4) : Math.round(r.top - h - 4);
          if (top < 8) top = 8;
          if (top + h > window.innerHeight - 8) top = Math.max(8, window.innerHeight - h - 8);
          box.style.top = top + 'px';
        }
        place();
        window.requestAnimationFrame(function () {
          window.requestAnimationFrame(place);
        });
        box.__btn = btn;
        box.__f = f;
        var now = new Date();
        box.__sel = {
          y: m ? Number(m[1]) : now.getFullYear(),
          mo: m ? Number(m[2]) - 1 : now.getMonth(),
          d: m ? Number(m[3]) : now.getDate(),
          hh: m ? Number(m[4]) : now.getHours(),
          mi: m ? Number(m[5]) : now.getMinutes(),
        };
        box.__view = { y: box.__sel.y, mo: box.__sel.mo };

        function paintDays() {
          var y = box.__view.y;
          var mo = box.__view.mo;
          box.querySelector('[data-dtp-title]').textContent = y + ' 年 ' + (mo + 1) + ' 月';
          var first = new Date(y, mo, 1).getDay();
          var days = new Date(y, mo + 1, 0).getDate();
          var todayS = todayIso();
          var html = '';
          for (var i = 0; i < first; i += 1) html += '<span class="ls-dtp-pad"></span>';
          for (var d = 1; d <= days; d += 1) {
            var iso = y + '-' + pad2(mo + 1) + '-' + pad2(d);
            var cls = 'ls-dtp-day';
            if (box.__sel.y === y && box.__sel.mo === mo && box.__sel.d === d) cls += ' is-on';
            if (iso === todayS) cls += ' is-today';
            html += '<button type="button" class="' + cls + '" data-dtp-day="' + d + '">' + d + '</button>';
          }
          box.querySelector('[data-dtp-days]').innerHTML = html;
        }

        function scrollOn(col) {
          var on = col.querySelector('.is-on');
          if (!on) return;
          /* 自己算 scrollTop：scrollIntoView 会把整页一起带着滚 */
          col.scrollTop = Math.max(0, on.offsetTop - col.clientHeight / 2 + on.offsetHeight / 2);
        }

        function paintTime() {
          var hhEl = box.querySelector('[data-dtp-hh]');
          var mmEl = box.querySelector('[data-dtp-mm]');
          var h = '';
          for (var i = 0; i < 24; i += 1) {
            h += '<button type="button" class="ls-dtp-t' + (i === box.__sel.hh ? ' is-on' : '') +
              '" data-dtp-h="' + i + '">' + pad2(i) + '</button>';
          }
          hhEl.innerHTML = h;
          var mm = '';
          for (var k = 0; k < 60; k += 5) {
            mm += '<button type="button" class="ls-dtp-t' + (k === box.__sel.mi ? ' is-on' : '') +
              '" data-dtp-m="' + k + '">' + pad2(k) + '</button>';
          }
          mmEl.innerHTML = mm;
          scrollOn(hhEl);
          scrollOn(mmEl);
        }

        function stampOf() {
          return box.__sel.y + '-' + pad2(box.__sel.mo + 1) + '-' + pad2(box.__sel.d) + ' ' +
            pad2(box.__sel.hh) + ':' + pad2(box.__sel.mi);
        }

        function apply() {
          setStamp(box.__f, stampOf());
        }

        paintDays();
        paintTime();

        box.addEventListener('click', function (ev) {
          var t = ev.target;
          if (!t.closest) return;
          if (t.closest('[data-dtp-prev]')) {
            box.__view.mo -= 1;
            if (box.__view.mo < 0) {
              box.__view.mo = 11;
              box.__view.y -= 1;
            }
            paintDays();
            return;
          }
          if (t.closest('[data-dtp-next]')) {
            box.__view.mo += 1;
            if (box.__view.mo > 11) {
              box.__view.mo = 0;
              box.__view.y += 1;
            }
            paintDays();
            return;
          }
          if (t.closest('[data-dtp-today]')) {
            var iso = todayIso().split('-');
            box.__sel.y = Number(iso[0]);
            box.__sel.mo = Number(iso[1]) - 1;
            box.__sel.d = Number(iso[2]);
            box.__view = { y: box.__sel.y, mo: box.__sel.mo };
            paintDays();
            apply();
            return;
          }
          var day = t.closest('[data-dtp-day]');
          if (day) {
            box.__sel.d = Number(day.getAttribute('data-dtp-day'));
            paintDays();
            apply();
            return;
          }
          var hb = t.closest('[data-dtp-h]');
          if (hb) {
            box.__sel.hh = Number(hb.getAttribute('data-dtp-h'));
            paintTime();
            apply();
            return;
          }
          var mb = t.closest('[data-dtp-m]');
          if (mb) {
            /* 点完分钟就收工：自动关面板，省一次「确定」 */
            box.__sel.mi = Number(mb.getAttribute('data-dtp-m'));
            paintTime();
            apply();
            closeDtp();
            return;
          }
          if (t.closest('[data-dtp-clear]')) {
            setStamp(box.__f, '');
            closeDtp();
            return;
          }
          if (t.closest('[data-dtp-ok]')) {
            apply();
            closeDtp();
          }
        });

        dtpEl = box;
      }

      document.addEventListener('pointerdown', function (ev) {
        if (!dtpEl) return;
        var t = ev.target;
        if (dtpEl.contains(t)) return;
        if (!t.closest || !t.closest('[data-dtpick]')) closeDtp();
      });

      document.addEventListener('keydown', function (ev) {
        if (dtpEl && ev.key === 'Escape') closeDtp();
      });

      /* 外面一滚就把面板收掉（面板自己的时分列表滚动不算）——固定定位的面板不跟着走，留着只会错位 */
      document.addEventListener(
        'scroll',
        function (ev) {
          if (!dtpEl) return;
          if (dtpEl.contains(ev.target)) return;
          closeDtp();
        },
        true,
      );

      /* ---- 基础数据下拉（自绘） ---- */

      /** 下拉数据源：人员 / 班组 / 作业单位 / 有限空间名称 / 部位
       *  人员带电话（选了自动回填联系电话）；名称带部位（选名称顺手补部位） */
      function pickSource(kind) {
        var out = [];
        if (kind === 'org') {
          (basic.orgs || []).forEach(function (o) {
            if (!o || !o.name) return;
            /* 作业单位＝施工单位与分包；建设、监理、检测、供应这些不是进场干活的主体 */
            if (o.kind !== '施工' && o.kind !== '分包') return;
            out.push({ n: o.name, s: [o.kind, o.phone].filter(Boolean).join(' · ') });
          });
        } else if (kind === 'space' || kind === 'part') {
          var seen = {};
          (state.ident.items || []).forEach(function (r) {
            var v = String((kind === 'space' ? r.name : r.part) || '').trim();
            if (!v || seen[v]) return;
            seen[v] = 1;
            out.push({
              n: v,
              s: kind === 'space' ? String(r.part || '') : '识别台账 · ' + String(r.name || ''),
              fill: kind === 'space' && r.part ? { part: r.part } : null,
            });
          });
          /* 部位还要接上「基础数据 · 部位树」：两个来源合并去重，树路径在前 */
          if (kind === 'part') {
            var tree = [];
            locPaths().forEach(function (p) {
              if (!p.path || seen[p.path]) return;
              seen[p.path] = 1;
              tree.push({ n: p.path, s: '基础数据 · 部位树' });
            });
            out = tree.concat(out);
          }
        } else if (kind === 'crew') {
          (basic.crews || []).forEach(function (x) {
            if (!x || !x.name) return;
            out.push({
              n: x.name,
              s: [x.leader ? '负责人 ' + x.leader : '', x.phone || '', x.headcount ? x.headcount + ' 人' : '']
                .filter(Boolean)
                .join(' · '),
            });
          });
        } else {
          (basic.persons || []).forEach(function (x) {
            if (!x || !x.name) return;
            out.push({ n: x.name, s: [x.role || '', x.phone || ''].filter(Boolean).join(' · '), phone: x.phone || '' });
          });
        }
        return out;
      }

      var PICK_EMPTY = {
        org: '基础数据里还没有「施工／分包」单位，先去「基础数据 · 参建单位」加一条',
        crew: '基础数据里还没有班组，先去「基础数据」加班组',
        space: '识别台账里还没有登记有限空间，先去「识别台账」加一行',
        part: '识别台账里还没有填「部位」，先补一列再回来选',
        appr: '基础数据里还没有人员，先去「基础数据 · 人员台账」加人',
      };

      function paintPpickList(box, q) {
        var listEl = box.querySelector('[data-ppick-list]');
        var all = box.__all || [];
        var kw = String(q || '').trim().toLowerCase();
        var hit = kw
          ? all.filter(function (x) {
              return (x.n + ' ' + (x.s || '')).toLowerCase().indexOf(kw) >= 0;
            })
          : all;
        box.__list = hit;
        var cur = String(box.__cur || '').trim();
        listEl.innerHTML = hit.length
          ? hit
              .map(function (x, i) {
                return (
                  '<button type="button" data-ppick="' + i + '"' +
                  (cur && x.n === cur ? ' class="is-on"' : '') +
                  '><b>' + esc(x.n) + '</b>' +
                  (x.s ? '<span>' + esc(x.s) + '</span>' : '') +
                  '</button>'
                );
              })
              .join('')
          : '<p class="ls-ppick-empty">' + (all.length ? '没有匹配的项' : esc(box.__empty || '这里还没有数据')) + '</p>';
      }

      /** 输入框右侧的小面板：先在框里打字，也可以点开列表挑；面板与输入框左沿、宽度对齐 */
      function openPpick(btn) {
        if (ppickEl && ppickEl.__btn === btn) {
          closePpick();
          return;
        }
        closePpick();
        var kind = btn.getAttribute('data-pmpick') || btn.getAttribute('data-cellpick');
        var inp = btn.parentNode ? btn.parentNode.querySelector('input') : null;
        var all = pickSource(kind);
        var box = document.createElement('div');
        box.className = 'ls-ppick';
        var rect = (inp || btn).getBoundingClientRect();
        var w = Math.max(260, Math.round(rect.width));
        var left = Math.round(rect.left);
        if (left + w > window.innerWidth - 8) left = Math.max(8, window.innerWidth - w - 8);
        var below = window.innerHeight - rect.bottom;
        var top = below > 240 ? Math.round(rect.bottom + 4) : Math.max(8, Math.round(rect.top - 244));
        box.style.left = left + 'px';
        box.style.top = top + 'px';
        box.style.width = w + 'px';
        box.innerHTML =
          '<div class="ls-ppick-q"><input type="text" placeholder="输入可筛选，也可以直接手填" aria-label="筛选">' +
          '<button type="button" data-ppick-close aria-label="关闭">×</button></div>' +
          '<div class="ls-ppick-list" data-ppick-list></div>';
        document.body.appendChild(box);
        box.__all = all;
        box.__kind = kind;
        box.__btn = btn;
        box.__empty = PICK_EMPTY[kind] || '这里还没有数据';
        /* 已选中的那一项只做高亮，不进筛选词 —— 否则再点开只剩它自己，换不了别的 */
        box.__cur = inp ? inp.value : '';
        paintPpickList(box, '');
        /* 面板自己的点击：选一项就填进去并关掉；点 × 关闭。挂在 click 上，
           不依赖 pointerdown 先后顺序，鼠标、键盘、脚本都能走通 */
        box.addEventListener('click', function (ev) {
          var t = ev.target;
          if (t.closest('[data-ppick-close]')) {
            closePpick();
            return;
          }
          var b = t.closest('[data-ppick]');
          if (!b) return;
          var item = box.__list[Number(b.getAttribute('data-ppick'))];
          if (item) applyPpick(box.__kind, item, box.__btn);
          closePpick();
        });
        ppickEl = box;
        var qi = box.querySelector('.ls-ppick-q input');
        if (qi) {
          qi.focus();
          qi.select();
        }
      }

      function setPmFld(k, v) {
        var i = altEl.querySelector('[data-pm="' + k + '"]');
        if (i) i.value = v;
      }

      /** 选中一项：填主字段；人员顺带把电话回填；空间名称顺带补部位 */
      function applyPpick(kind, item, btn) {
        /* 台账单元格里的「部位」：写回这一格并立即落库 */
        if (btn && btn.hasAttribute('data-cellpick')) {
          var f = btn.getAttribute('data-cellpick');
          var cellInp = btn.parentNode ? btn.parentNode.querySelector('input') : null;
          if (cellInp) cellInp.value = item.n;
          var tr = btn.closest('tr');
          var row = tr && rowById(tr.getAttribute('data-id'));
          if (row) {
            row[f] = item.n;
            save();
          }
          return;
        }
        var p = curPermit();
        if (!p) return;
        if (kind === 'appr') {
          var ref = btn && btn.getAttribute('data-appr');
          if (ref && p.appr[ref]) {
            p.appr[ref].who = item.n;
            var inp = altEl.querySelector('[data-pmappr="' + ref + '.who"]');
            if (inp) inp.value = item.n;
            save();
            if (ref === 'app4') refreshSt();
          }
          return;
        }
        var key = kind === 'org' ? 'unit' : kind;
        p[key] = item.n;
        setPmFld(key, item.n);
        if (item.phone) {
          var pf = kind === 'crew' ? '' : key + 'Phone';
          if (pf) {
            p[pf] = item.phone;
            setPmFld(pf, item.phone);
          }
        }
        if (item.fill) {
          Object.keys(item.fill).forEach(function (k) {
            if (!String(p[k] || '').trim() || k === 'part') {
              p[k] = item.fill[k];
              setPmFld(k, item.fill[k]);
            }
          });
        }
        save();
      }

      document.addEventListener('pointerdown', function (ev) {
        if (!ppickEl) return;
        var t = ev.target;
        /* 面板内部（含选项、关闭键）交给面板自己的 click 处理；点外面才关 */
        if (ppickEl.contains(t)) return;
        if (!t.closest || (!t.closest('[data-pmpick]') && !t.closest('[data-cellpick]'))) closePpick();
      });

      document.addEventListener('input', function (ev) {
        if (!ppickEl) return;
        var t = ev.target;
        if (!t || !t.closest || !t.closest('.ls-ppick-q')) return;
        paintPpickList(ppickEl, t.value);
      });

      document.addEventListener('keydown', function (ev) {
        if (!ppickEl) return;
        var t = ev.target;
        if (!t || !t.closest || !t.closest('.ls-ppick-q')) return;
        if (ev.key === 'Escape') {
          closePpick();
          ev.preventDefault();
        } else if (ev.key === 'Enter') {
          var first = ppickEl.__list && ppickEl.__list[0];
          if (first) applyPpick(ppickEl.__kind, first, ppickEl.__btn);
          closePpick();
          ev.preventDefault();
        }
      });

      function paintAlt() {
        if (cur === 'refs') {
          paintRefs();
          return;
        }
        paintPermit();
      }

      function fld(label, val, attr, ph, cls) {
        return (
          '<label class="ls-f' + (cls ? ' ' + cls : '') + '"><span>' + esc(label) + '</span>' +
          '<input ' + attr + ' value="' + esc(val == null ? '' : val) + '" placeholder="' + esc(ph || '') + '"></label>'
        );
      }

      /** 带「从基础数据选」的字段：右边一个小三角，点开列人员／班组 */
      function fldPick(label, val, attr, ph, kind) {
        return (
          '<label class="ls-f"><span>' + esc(label) + '</span>' +
          '<div class="ls-f-pick">' +
          '<input ' + attr + ' value="' + esc(val == null ? '' : val) + '" placeholder="' + esc(ph || '') + '">' +
          '<button type="button" class="ls-pickbtn" data-pmpick="' + kind + '" aria-label="从基础数据选' + esc(label) + '" title="从基础数据选">' +
          ICON_CHEV +
          '</button></div></label>'
        );
      }

      /** 日期 + 时间字段：可直接敲（20261229 0830 也认），也可以点右侧钟表选；留空＝这栏不填 */
      function fldStamp(label, val, key, ph) {
        return (
          '<label class="ls-f"><span>' + esc(label) + '</span>' +
          '<div class="ls-dt">' +
          '<input class="ls-dt-in" data-pmdt="' + esc(key) + '" inputmode="numeric" value="' +
          esc(val == null ? '' : val) + '" placeholder="' + esc(ph || '') + '" aria-label="' + esc(label) +
          '" title="可以直接敲 20261229 0830，也可以点右侧钟表选；留空＝这一栏不填">' +
          '<button type="button" class="ls-dt-pick" data-dtpick="' + esc(key) +
          '" aria-label="打开日期时间选择" title="打开日期时间选择">' +
          ICON_CLOCK +
          '</button></div></label>'
        );
      }

      function secHtml(no, title, body, cls) {
        return (
          '<section class="ls-pm-sec' + (cls ? ' ' + cls : '') + '">' +
          '<h3 class="ls-pm-sec-h">' + (no ? '<span class="ls-pm-sec-n">' + esc(no) + '</span>' : '') + esc(title) + '</h3>' +
          '<div class="ls-pm-sec-b">' + body + '</div>' +
          '</section>'
        );
      }

      function pmStateCls(p) {
        var s = permitStateText(p);
        return s === '已开具' ? 'is-open' : s === '已关闭' ? 'is-closed' : s === '已作废' ? 'is-void' : 'is-draft';
      }

      function permBarHtml(p) {
        var opts = state.permit.items
          .map(function (x) {
            return (
              '<option value="' + esc(x.id) + '"' + (x.id === p.id ? ' selected' : '') + '>' +
              esc((x.no || '未编号') + '　' + (x.space || '未填空间') + '　' + permitStateText(x)) +
              '</option>'
            );
          })
          .join('');
        return (
          '<div class="ls-permbar">' +
          '<label class="ls-f is-inline"><span>当前单据</span><select data-pmsel>' + opts + '</select></label>' +
          '<span class="ls-badge ' + pmStateCls(p) + '" data-pmst>' + esc(permitStateText(p)) + '</span>' +
          '<span class="ls-grow"></span>' +
          '<button type="button" class="ls-btn" data-pmact="copy">复制为新票</button>' +
          '<button type="button" class="ls-btn is-danger" data-pmact="del">删除此票</button>' +
          '</div>'
        );
      }

      function pmHazHtml(p) {
        return (
          '<div class="ls-chips">' +
          PM_HAZ.map(function (h) {
            var on = p.hazards.indexOf(h) >= 0;
            return (
              '<button type="button" class="ls-tog' + (on ? ' is-on' : '') + '" data-pmhaz="' + esc(h) + '" aria-pressed="' +
              (on ? 'true' : 'false') + '">' + (on ? '☑' : '☐') + ' ' + esc(h) + '</button>'
            );
          }).join('') +
          '<input class="ls-haz-other" data-pm="hazardOther" value="' + esc(p.hazardOther) +
          '" placeholder="其他危险因素（选填）" aria-label="其他危险因素">' +
          '</div>'
        );
      }

      function pmGasHtml(p) {
        var head =
          '<tr><th>检测项目</th><th>氧含量</th><th>可燃气体</th><th>硫化氢</th><th>一氧化碳</th><th>其他气体</th><th>单项判定</th></tr>';
        var std =
          '<tr class="is-std"><td>标准值</td><td>19.5%～23.5%</td><td>≤10% LEL</td><td>≤7 ppm</td><td>≤25 ppm</td>' +
          '<td>按 GBZ 2.1</td><td>达标／超标</td></tr>';
        var rows = p.gas.rows
          .map(function (g, i) {
            return (
              '<tr><td class="is-lb">实测 ' + (i + 1) + '</td>' +
              ['o2', 'lel', 'h2s', 'co', 'other', 'ok']
                .map(function (k) {
                  return (
                    '<td><input class="ls-in-c" data-pmgas="' + i + '.' + k + '" value="' + esc(g[k]) +
                    '" placeholder="' + (k === 'ok' ? '达标' : '') + '"></td>'
                  );
                })
                .join('') +
              '</tr>'
            );
          })
          .join('');
        return (
          '<div class="ls-scroll"><table class="ls-mini">' +
          '<colgroup><col style="width:12%"><col style="width:13%"><col style="width:14%"><col style="width:13%"><col style="width:13%"><col style="width:17%"><col style="width:18%"></colgroup>' +
          '<thead>' + head + '</thead><tbody>' + std + rows + '</tbody></table></div>' +
          '<div class="ls-grid4">' +
          fldStamp('检测时间', p.gas.time, 'gas.time', '默认今天此刻，可清空') +
          fld('仪器编号', p.gas.meter, 'data-pmgas="meter"', '如：BX-2024-01') +
          fld('检测人', p.gas.tester, 'data-pmgas="tester"', '签字人姓名') +
          '<p class="ls-tip">竖向 ≥3 点（上下距顶底 ≤1 m、点距 ≤8 m；竖向 <2 m 设 2 点）；横向 ≥2 点（近端 ≥0.5 m、远端 ≥2 m）。</p>' +
          '</div>'
        );
      }

      function pmChkHtml(p) {
        return (
          '<div class="ls-chks">' +
          PM_CHK.map(function (t, i) {
            return (
              '<label class="ls-chk"><input type="checkbox" data-pmchk="' + i + '"' + (p.chk[i] ? ' checked' : '') +
              '><span>' + (i + 1) + '. ' + esc(t) + '</span></label>'
            );
          }).join('') +
          '</div>'
        );
      }

      function pmApprHtml(p) {
        return (
          '<div class="ls-apprs">' +
          PM_APPR.map(function (a) {
            var v = p.appr[a.k] || {};
            return (
              '<div class="ls-appr">' +
              '<div class="ls-appr-role"><b>' + esc(a.name) + '</b><span>' + esc(a.role) + '</span>' +
              '<em class="ls-appr-tag">' + esc(a.tag) + '</em></div>' +
              '<div class="ls-appr-in">' +
              '<div class="ls-f-pick"><input data-pmappr="' + a.k + '.who" value="' + esc(v.who) + '" placeholder="签字人姓名（可选可填）" aria-label="' +
              esc(a.name) + '签字人">' +
              '<button type="button" class="ls-pickbtn" data-pmpick="appr" data-appr="' + a.k +
              '" aria-label="从人员台账选' + esc(a.name) + '签字人" title="从人员台账选">' + ICON_CHEV + '</button></div>' +
              '<input data-pmappr="' + a.k + '.at" value="' + esc(v.at) + '" placeholder="2026-12-22 09:00" aria-label="' +
              esc(a.name) + '时间">' +
              '</div></div>'
            );
          }).join('') +
          '</div>'
        );
      }

      function pmCloseHtml(p) {
        var done = function (v, t) {
          return (
            '<label class="ls-chk"><input type="checkbox" data-pmdone="' + v + '"' +
            (p.closeDone.indexOf(v) >= 0 ? ' checked' : '') + '><span>' + t + '</span></label>'
          );
        };
        return (
          '<div class="ls-chks is-3">' + done('1', '人员与工器具全部撤出') + done('2', '出入口已关闭') + done('3', '隔离已解除') + '</div>' +
          '<div class="ls-grid3">' +
          fld('完工签字', p.closeNote, 'data-pm="closeNote"', '签字人姓名') +
          fld('作废原因', p.cancelNote, 'data-pm="cancelNote"', '仅在取消／作废时填') +
          fld('作废申请人', p.cancelBy, 'data-pm="cancelBy"', '姓名') +
          '</div>'
        );
      }

      function pmMonHtml(p) {
        var head =
          '<tr><th class="c-no">序号</th><th>时间</th><th>O₂ (%)</th><th>可燃气 (%LEL)</th><th>H₂S (ppm)</th>' +
          '<th>CO (ppm)</th><th>通风</th><th>人数</th><th>异常情况及处置</th><th>监护人签字</th></tr>';
        var std =
          '<tr class="is-std"><td>标准</td><td>每 15 min</td><td>19.5～23.5</td><td>≤10</td><td>≤7</td><td>≤25</td>' +
          '<td>全程</td><td>≤2</td><td>—</td><td>—</td></tr>';
        var rows = p.mon
          .map(function (m, i) {
            var cells = ['t', 'o2', 'lel', 'h2s', 'co', 'vent', 'cnt', 'ab', 'sig']
              .map(function (k) {
                return (
                  '<td><input class="ls-in-c" data-pmmon="' + i + '.' + k + '" value="' + esc(m[k]) +
                  '" placeholder="' + (k === 't' ? '08:15' : '') + '"></td>'
                );
              })
              .join('');
            return '<tr><td class="ls-no">' + (i + 1) + '</td>' + cells + '</tr>';
          })
          .join('');
        return (
          '<div class="ls-scroll is-mon"><table class="ls-mini is-mon">' +
          '<colgroup><col style="width:5%"><col style="width:9%"><col style="width:9%"><col style="width:11%">' +
          '<col style="width:9%"><col style="width:9%"><col style="width:8%"><col style="width:7%"><col style="width:25%"><col style="width:8%"></colgroup>' +
          '<thead>' + head + '</thead><tbody>' + std + rows + '</tbody></table></div>' +
          '<p class="ls-tip">24 行＝6 h；作业票最长 12 h，第二页接着记。中断 >30 min 再进入，须重新通风检测并补记一行。</p>'
        );
      }

      function permFormHtml(p) {
        return (
          '<div class="ls-perm">' +
          secHtml(
            '一',
            '作业基本信息',
            '<div class="ls-grid3">' +
              fld('编号', p.no, 'data-pm="no"', 'YXKJ-20261222-01') +
              fld('项目名称', p.project, 'data-pm="project"', '', 'is-2') +
              fldPick('作业单位', p.unit, 'data-pm="unit"', '选择或直接输入', 'org') +
              '</div>' +
              '<div class="ls-grid3">' +
              fldPick('有限空间名称', p.space, 'data-pm="space"', '从识别台账选，或直接输入', 'space') +
              fldPick('作业部位', p.part, 'data-pm="part"', '从识别台账选，或直接输入', 'part') +
              fldPick('作业班组', p.crew, 'data-pm="crew"', '如：土建一班', 'crew') +
              '</div>' +
              '<div class="ls-grid3">' +
              fld('作业内容', p.work, 'data-pm="work"', '如：清掏淤泥', 'is-2') +
              fld('作业人数（≤2 人）', p.persons, 'data-pm="persons"', '2') +
              '</div>' +
              '<div class="ls-grid3">' +
              fldPick('作业负责人', p.leader, 'data-pm="leader"', '姓名', 'leader') +
              fld('负责人电话', p.leaderPhone, 'data-pm="leaderPhone"', '手机号') +
              fldPick('监护人', p.guard, 'data-pm="guard"', '姓名', 'guard') +
              '</div>' +
              '<div class="ls-grid3">' +
              fld('监护人电话', p.guardPhone, 'data-pm="guardPhone"', '手机号') +
              '<div class="ls-f is-2"><span>危险因素</span>' + pmHazHtml(p) + '</div>' +
              '</div>',
          ) +
          secHtml(
            '二',
            '作业时间与有效期',
            '<div class="ls-grid3">' +
              fldStamp('开始时间', p.timeFrom, 'timeFrom', '可留空；点右侧钟表选') +
              fldStamp('结束时间', p.timeTo, 'timeTo', '选开始时间自动 +12 h，可改') +
              '<p class="ls-tip">有效期 ≤12 h。超出审批时间／部位扩大／作业或监护人员变化／内容或工艺变化／环境条件较大变化 → 重新办票。</p>' +
              '</div>',
          ) +
          secHtml('三', '气体检测（准入检测：上风侧泵吸式，必测 O₂、可燃气、H₂S、CO）', pmGasHtml(p)) +
          secHtml('四', '安全措施确认（逐项确认，缺一项不得作业）', pmChkHtml(p)) +
          secHtml('五', '审批（签字即确认责任）', pmApprHtml(p)) +
          secHtml('六', '过程记录与关闭', pmCloseHtml(p)) +
          secHtml('', '过程监护记录（每 15 min 一条）', pmMonHtml(p), 'is-mon') +
          '</div>'
        );
      }

      function paintPermit() {
        var p = curPermit();
        if (!p) {
          altEl.innerHTML =
            '<div class="ls-empty is-alt"><p class="ls-empty-t">还没有开具过作业许可证</p>' +
            '<p class="ls-empty-s">点右上「＋ 新开一票」，编号按当天日期自动生成；本工程的票都留在这里，随时可续填。</p></div>';
          countEl.textContent = '';
          return;
        }
        countEl.textContent = '共 ' + state.permit.items.length + ' 张';
        altEl.innerHTML = permBarHtml(p) + permFormHtml(p);
      }

      function paintRefs() {
        countEl.textContent = REF_TABLES.length + ' 张速查表';
        altEl.innerHTML =
          '<div class="ls-perm">' +
          REF_TABLES.map(function (t) {
            var fold = !!state.refFold[t.key];
            var cols = t.widths
              .map(function (w) {
                return '<col style="width:' + w + '%">';
              })
              .join('');
            return (
              '<section class="ls-pm-sec is-refcard' + (fold ? ' is-fold' : '') + '" data-ref="' + esc(t.key) + '">' +
              '<h3 class="ls-pm-sec-h is-refhead">' +
              '<button type="button" class="ls-ref-tog" data-ref-fold="' + esc(t.key) + '" aria-expanded="' +
              (fold ? 'false' : 'true') + '" aria-label="' + (fold ? '展开' : '折叠') + '这张表" title="' +
              (fold ? '展开' : '折叠') + '">' + (fold ? '▸' : '▾') + '</button>' +
              '<span class="ls-ref-t">' + esc(t.title) + '</span>' +
              '<span class="ls-grow"></span>' +
              '<button type="button" class="ls-btn is-quiet is-sm" data-ref-exp="' + esc(t.key) +
              '" title="只导出这一张表">导出此表</button>' +
              '</h3>' +
              '<div class="ls-pm-sec-b"' + (fold ? ' hidden' : '') + '>' +
              '<div class="ls-scroll"><table class="ls-mini is-ref">' +
              '<colgroup>' + cols + '</colgroup>' +
              '<thead><tr>' + t.head.map(function (h) { return '<th>' + esc(h) + '</th>'; }).join('') + '</tr></thead>' +
              '<tbody>' + t.rows.map(function (r) {
                return '<tr>' + r.map(function (v) { return '<td>' + esc(v) + '</td>'; }).join('') + '</tr>';
              }).join('') + '</tbody></table></div>' +
              (t.notes || []).map(function (n) { return '<p class="ls-tip">' + esc(n) + '</p>'; }).join('') +
              '</div></section>'
            );
          }).join('') +
          '</div>';
      }

      /* --- 许可证：录入即保存（改哪个字段写哪个，不重绘整页，焦点不丢） --- */

      function pmSet(path, val) {
        var p = curPermit();
        if (!p) return false;
        var seg = path.split('.');
        if (seg.length === 1) {
          p[seg[0]] = val;
        } else if (seg.length === 2) {
          var m = /^(\d+)$/.exec(seg[0]);
          if (m) {
            var arr = p[seg[0] === 'mon' ? 'mon' : seg[0]] || [];
            var i = Number(m[1]);
            if (arr[i]) arr[i][seg[1]] = val;
          } else if (seg[0] === 'appr') {
            /* appr 是对象：路径 appr.<k>.<f> 由调用方拆好，不会走到这里 */
          }
        }
        return true;
      }

      altEl.addEventListener('input', function (ev) {
        var t = ev.target;
        if (!t || !t.getAttribute) return;
        var p = curPermit();
        if (!p) return;
        var f = t.getAttribute('data-pm');
        if (f) {
          p[f] = t.value;
          save();
          if (f === 'no') refreshSt();
          return;
        }
        var g = t.getAttribute('data-pmgas');
        if (g) {
          var gg = g.split('.');
          if (gg.length === 1) p.gas[gg[0]] = t.value;
          else if (p.gas.rows[Number(gg[0])]) p.gas.rows[Number(gg[0])][gg[1]] = t.value;
          save();
          return;
        }
        var mo = t.getAttribute('data-pmmon');
        if (mo) {
          var mm = mo.split('.');
          var row = p.mon[Number(mm[0])];
          if (row) row[mm[1]] = t.value;
          save();
          return;
        }
        var ap = t.getAttribute('data-pmappr');
        if (ap) {
          var aa = ap.split('.');
          if (p.appr[aa[0]]) p.appr[aa[0]][aa[1]] = t.value;
          save();
          if (aa[1] === 'who' && aa[0] === 'app4') refreshSt();
        }
      });

      function refreshSt() {
        var p = curPermit();
        var el2 = altEl.querySelector('[data-pmst]');
        if (p && el2) {
          el2.className = 'ls-badge ' + pmStateCls(p);
          el2.textContent = permitStateText(p);
        }
        /* 单据下拉里的状态文字也顺手更新 */
        var opt = altEl.querySelector('[data-pmsel] option[value="' + (p ? p.id : '') + '"]');
        if (p && opt) opt.textContent = (p.no || '未编号') + '　' + (p.space || '未填空间') + '　' + permitStateText(p);
      }

      altEl.addEventListener('change', function (ev) {
        var t = ev.target;
        if (!t || !t.getAttribute) return;
        var p = curPermit();
        if (!p) return;
        if (t.hasAttribute('data-pmsel')) {
          state.permit.cur = t.value;
          paint();
          save();
          return;
        }
        var chk = t.getAttribute('data-pmchk');
        if (chk !== null && chk !== undefined) {
          p.chk[Number(chk)] = !!t.checked;
          save();
          return;
        }
        var done = t.getAttribute('data-pmdone');
        if (done) {
          if (t.checked) {
            if (p.closeDone.indexOf(done) < 0) p.closeDone.push(done);
          } else {
            p.closeDone = p.closeDone.filter(function (x) {
              return x !== done;
            });
          }
          save();
          refreshSt();
        }
      });

      /* 时间框：敲完失焦 / 回车才收成 YYYY-MM-DD HH:MM 落库，Esc 还原（和日期格同一套脾气） */
      altEl.addEventListener('focusout', function (ev) {
        var t = ev.target;
        if (t && t.getAttribute && t.hasAttribute('data-pmdt')) commitStamp(t);
      });

      altEl.addEventListener('keydown', function (ev) {
        var t = ev.target;
        if (!t || !t.getAttribute || !t.hasAttribute('data-pmdt')) return;
        if (ev.key === 'Enter') {
          ev.preventDefault();
          commitStamp(t);
          t.blur();
        } else if (ev.key === 'Escape') {
          t.value = dtGet(t.getAttribute('data-pmdt'));
          t.blur();
        }
      });

      altEl.addEventListener('click', function (ev) {
        var t = ev.target;
        if (!t || !t.closest) return;
        var dtb = t.closest('[data-dtpick]');
        if (dtb) {
          openDtp(dtb);
          return;
        }
        var pk = t.closest('[data-pmpick]');
        if (pk) {
          openPpick(pk);
          return;
        }
        var haz = t.closest('[data-pmhaz]');
        if (haz) {
          var p = curPermit();
          if (!p) return;
          var h = haz.getAttribute('data-pmhaz');
          var at = p.hazards.indexOf(h);
          if (at >= 0) p.hazards.splice(at, 1);
          else p.hazards.push(h);
          var on = p.hazards.indexOf(h) >= 0;
          haz.classList.toggle('is-on', on);
          haz.setAttribute('aria-pressed', on ? 'true' : 'false');
          haz.textContent = (on ? '☑ ' : '☐') + ' ' + h;
          save();
          return;
        }
        var a = t.closest('[data-pmact]');
        if (!a) return;
        var act = a.getAttribute('data-pmact');
        var cp = curPermit();
        if (act === 'copy') {
          newPermit(cp || null);
          paint();
          save();
          say('已复制为新票，签字与检测值已清空');
        } else if (act === 'del') {
          if (!cp) return;
          if (!window.confirm('删除这张票（' + (cp.no || '未编号') + '）？删了不能恢复。')) return;
          state.permit.items = state.permit.items.filter(function (x) {
            return x.id !== cp.id;
          });
          state.permit.cur = state.permit.items.length ? state.permit.items[0].id : '';
          paint();
          save();
          say('已删除该票');
        }
      });

      /** 多行输入框跟着内容长高：进页面、打字、切换台账都要重新量 */
      function fitTa(ta) {        ta.style.height = 'auto';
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
        var cellPick = t.closest && t.closest('[data-cellpick]');
        if (cellPick) {
          openPpick(cellPick);
          return;
        }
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

      /** 勾选/取消一张要导出的表；选择存进表格设置，下次打开菜单还是这套 */
      function togglePick(name, on) {
        var kind = cur === 'permit' ? 'permit' : 'refs';
        var list = (state.expPick[kind] || []).slice();
        var i = list.indexOf(name);
        if (on && i < 0) list.push(name);
        if (!on && i >= 0) list.splice(i, 1);
        /* 按出厂顺序存，避免勾选顺序把导出顺序带歪 */
        state.expPick[kind] = (EXP_ALL[kind] || []).filter(function (n) {
          return list.indexOf(n) >= 0;
        });
        dirtyCfg = true;
        save();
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
        var foldBtn = t.closest && t.closest('[data-ref-fold]');
        if (foldBtn) {
          var fk = foldBtn.getAttribute('data-ref-fold');
          state.refFold[fk] = !state.refFold[fk];
          dirtyCfg = true;
          save();
          paintRefs();
          return;
        }
        var oneBtn = t.closest && t.closest('[data-ref-exp]');
        if (oneBtn) {
          exportOneRef(oneBtn.getAttribute('data-ref-exp'));
          return;
        }
        var pk = t.closest && t.closest('[data-exp-pick]');
        if (pk && !act) {
          var cb = pk.querySelector('input');
          togglePick(pk.getAttribute('data-exp-pick'), cb ? cb.checked : false);
          return;
        }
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
          if (cur === 'permit') {
            newPermit(curPermit());
            paint();
            save();
            say('已新建一张空白票，编号可改');
            return;
          }
          state[cur].items.push(blankRow());
          paint();
          save();
          var rows = bodyEl.querySelectorAll('tr');
          var lastInput = rows.length ? rows[rows.length - 1].querySelector('[data-f]') : null;
          if (lastInput) lastInput.focus();
        } else if (name === 'docx') doExport('docx');
        else if (name === 'pdf') doExport('pdf');
        else if (name === 'xlsx') doExport('xlsx');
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
        if (cur === 'permit') {
          exportPermit(fmt);
          return;
        }
        if (cur === 'refs') {
          refFmt = fmt;
          exportRefs(fmt);
          return;
        }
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

      /* --- 许可证 / 速查：Excel、Word、PDF 三格式共用一套 sheet，排版只维护一份 --- */

      function exportSheets(title, baseName, sheets, fmt) {
        var base = safeName(baseName);
        var label = fmt === 'xlsx' ? 'Excel' : fmt === 'docx' ? 'Word' : 'PDF';
        busy = true;
        say('正在生成' + label + '…');
        Promise.resolve()
          .then(function () {
            if (fmt === 'xlsx') {
              return ctx.api.saveBinaryExport(OUT_CATEGORY, base + '.xlsx', b64(buildXlsx(pmXlSheets(sheets))));
            }
            if (fmt === 'docx') {
              return ctx.api.saveBinaryExport(OUT_CATEGORY, base + '.docx', b64(buildDocx(title, pmDocxBody(sheets))));
            }
            return ctx.api.savePdfExport(OUT_CATEGORY, base + '.pdf', pmPdfHtmlOf(sheets, title));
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

      function exportPermit(fmt) {
        var p = curPermit();
        if (!p) {
          say('还没有票据：先点右上「＋ 新开一票」', true);
          return;
        }
        var picked = expPicked('permit');
        if (!picked.length) {
          say('「导出」菜单里一张表都没勾，先勾上要导出的内容', true);
          return;
        }
        if (!String(meta.company || '').trim()) {
          say('工程档案里没有施工单位，导出的抬头会缺一项（可先在「基础数据 · 工程档案」补上）', true);
        }
        var info = { project: meta.project, company: meta.company };
        var no = p.no || '未编号';
        var sheets = pmSheets(p, info).filter(function (s) {
          return picked.indexOf(s.name) >= 0;
        });
        /* 文件名照实际勾选的内容起：全选才叫「作业许可证」，只勾一两张就用那几张的名字 */
        var full = EXP_ALL.permit;
        var onlyPermit = picked.length === 1 && picked[0] === '作业许可证';
        var name = picked.length >= full.length
          ? '有限空间作业许可证_' + no
          : (onlyPermit ? '有限空间作业许可证_' + no : '有限空间_' + picked[0] + (picked.length > 1 ? '等' + picked.length + '表' : '') + '_' + no);
        exportSheets('有限空间作业许可证（' + no + '）· ' + picked.join('、'), name + '_' + stamp(), sheets, fmt);
      }

      function exportRefs(fmt) {
        var picked = expPicked('refs');
        if (!picked.length) {
          say('「导出」菜单里一张表都没勾，先勾上要导出的内容', true);
          return;
        }
        var sheets = REF_TABLES.map(pmRefSheet).filter(function (s) {
          return picked.indexOf(s.name) >= 0;
        });
        var name = picked.length >= EXP_ALL.refs.length
          ? '有限空间作业票标准速查'
          : '有限空间作业票_' + picked[0] + (picked.length > 1 ? '等' + picked.length + '表' : '');
        exportSheets('有限空间作业票标准速查 · ' + picked.join('、'), name + '_' + stamp(), sheets, fmt);
      }

      /** 速查卡片上的「导出此表」：只出这一张，格式跟菜单最后一次用的一致（默认 Excel） */
      function exportOneRef(key) {
        var t = REF_TABLES.filter(function (x) {
          return x.key === key;
        })[0];
        if (!t) return;
        exportSheets('有限空间作业票标准速查 · ' + t.name, '有限空间作业票_' + t.name + '_' + stamp(), [pmRefSheet(t)], refFmt);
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
              return ctx.data
                .get(permitKey())
                .then(function (praw) {
                  if (praw) {
                    applyPermit(praw);
                    return null;
                  }
                  /* 老版本：permit/<工程id>。只搬当前工程那份，搬完删旧键，
                     否则切到第二个工程又会再搬一次，等于把 A 的票复制进共用池 */
                  return ctx.data.get(PERMIT_PREFIX + pid).then(function (old) {
                    if (!old) return null;
                    applyPermit(old);
                    var n = state.permit.items.length;
                    return ctx.data
                      .set(permitKey(), dumpPermit())
                      .then(function () {
                        return ctx.data.delete(PERMIT_PREFIX + pid);
                      })
                      .then(function () {
                        if (n) say('作业许可证已改为全项目共用，原有 ' + n + ' 张票已并入');
                      })
                      .catch(function () {});
                  });
                })
                .then(function () {
                  return ctx.data.get(CFG);
                })
                .then(function (craw) {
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
        loadBasic(),
      ]).then(function () {
        return cleanup;
      });
    },
  });
})();