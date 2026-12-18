/** 工程概况表 → 真 .docx：A4 纵向，标准公文版式。
 *
 *  版式依据 GB/T 9704（党政机关公文格式）的常规做法：
 *  页边距 上 37 / 下 35 / 左 28 / 右 26 mm，标题黑体二号居中，
 *  正文仿宋 GB2312 三号，表格线框 + 表头浅底，落款右对齐。
 *
 *  纯前端拼 OOXML + store zip，复用机构图导出里的 zipStore，
 *  宿主不加命令、不动命令表；落盘仍走 save_binary_export。
 */
import { xesc, zipStore } from './orgchartDocx';

/* A4 纵向 210×297mm → 11906×16838 twips；页边距按公文标准 */
const PG_W = 11906;
const PG_H = 16838;
const MAR_TOP = 2098; // 37mm
const MAR_BOT = 1984; // 35mm
const MAR_LEFT = 1587; // 28mm
const MAR_RIGHT = 1474; // 26mm

const NAV =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

const SONG = '仿宋_GB2312';
const HEI = '黑体';

/** 半磅字号：二号 22pt=44，三号 16pt=32，小四 12pt=24，五号 10.5pt=21 */
const SZ_2 = 44;
const SZ_3 = 32;
const SZ_4 = 24;
/** 表头栏目用小五偏大的 11pt，长栏目名（安全文明施工费）不至于折行 */
const SZ_HEAD = 22;

const rpr = (sz: number, opts: { b?: boolean; cn?: string } = {}): string =>
  `<w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="${
    opts.cn ?? SONG
  }"/>${opts.b ? '<w:b/><w:bCs/>' : ''}<w:sz w:val="${sz}"/><w:szCs w:val="${sz}"/></w:rPr>`;

const run = (text: string, sz: number, opts: { b?: boolean; cn?: string } = {}): string =>
  `<w:r>${rpr(sz, opts)}<w:t xml:space="preserve">${xesc(text)}</w:t></w:r>`;

const para = (
  runs: string,
  opts: { align?: string; before?: number; after?: number; line?: number; ind?: number } = {},
): string =>
  `<w:p><w:pPr>${opts.align ? `<w:jc w:val="${opts.align}"/>` : ''}${
    opts.ind ? `<w:ind w:right="${opts.ind}"/>` : ''
  }<w:spacing w:before="${opts.before ?? 0}" w:after="${opts.after ?? 0}"${
    opts.line ? ` w:line="${opts.line}" w:lineRule="exact"` : ''
  }/></w:pPr>${runs}</w:p>`;

/** 单元格内容段落：行距固定 280（14pt），上下留 30 的余白 */
const cellPara = (text: string, opts: { center?: boolean; head?: boolean } = {}): string =>
  `<w:p><w:pPr>${opts.center ? '<w:jc w:val="center"/>' : ''}<w:spacing w:before="30" w:after="30" w:line="280" w:lineRule="exact"/></w:pPr>${
    text ? run(text, opts.head ? SZ_HEAD : SZ_4) : ''
  }</w:p>`;

type CellOpts = { head?: boolean; span?: number; pct?: number };

const cell = (text: string, o: CellOpts = {}): string => {
  const pct = o.pct ?? (o.head ? 23 : 27);
  return `<w:tc><w:tcPr><w:tcW w:w="${pct}" w:type="pct"/>${
    o.span ? `<w:gridSpan w:val="${o.span}"/>` : ''
  }${o.head ? '<w:shd w:val="clear" w:color="auto" w:fill="F2F2F7"/>' : ''}<w:vAlign w:val="center"/></w:tcPr>${cellPara(
    text,
    { center: o.head, head: o.head },
  )}</w:tc>`;
};

const TBL_BORDERS =
  '<w:tblBorders>' +
  ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
    .map((s) => `<w:${s} w:val="single" w:sz="4" w:space="0" w:color="000000"/>`)
    .join('') +
  '</w:tblBorders>';

const tblPr =
  `<w:tblPr><w:tblW w:w="5000" w:type="pct"/>${TBL_BORDERS}` +
  '<w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="28" w:type="dxa"/><w:left w:w="108" w:type="dxa"/>' +
  '<w:bottom w:w="28" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr>';

const trPr = '<w:trPr><w:cantSplit/><w:trHeight w:val="454" w:hRule="atLeast"/></w:trPr>';

/** 一行：四个值 = 两对「栏目 / 内容」；两个值 = 「栏目 + 跨三格内容」 */
export type RowDef = [string, string] | [string, string, string, string];

const row = (r: RowDef): string =>
  r.length === 4
    ? `<w:tr>${trPr}${cell(r[0], { head: true })}${cell(r[1])}${cell(r[2], { head: true })}${cell(r[3])}</w:tr>`
    : `<w:tr>${trPr}${cell(r[0], { head: true })}${cell(r[1], { span: 3, pct: 77 })}</w:tr>`;

const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles ${NAV}><w:docDefaults><w:rPrDefault><w:rPr>
<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="${SONG}"/>
<w:sz w:val="${SZ_3}"/><w:szCs w:val="${SZ_3}"/></w:rPr></w:rPrDefault>
<w:pPrDefault><w:pPr><w:spacing w:after="0" w:line="560" w:lineRule="exact"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:tblPr>${TBL_BORDERS}</w:tblPr></w:style>
</w:styles>`;

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
</Types>`;

const ROOT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>`;

const DOC_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

const APP_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Application>UrbanSafe</Application></Properties>`;

function coreXml(title: string): string {
  const now = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<dc:title>${xesc(title)}</dc:title><dc:creator>UrbanSafe</dc:creator><cp:lastModifiedBy>UrbanSafe</cp:lastModifiedBy>
<dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified>
</cp:coreProperties>`;
}

/** 工程概况表要用的字段（与 Project 一一对应，缺的按空处理） */
export type ProjectSheetData = {
  name: string;
  code: string;
  category: string;
  address: string;
  ownerOrg: string;
  surveyOrg: string;
  designOrg: string;
  contractorOrg: string;
  supervisorOrg: string;
  permitNo: string;
  buildArea: number;
  siteArea: number;
  investWan: number;
  safetyCost: number;
  unitCount: number;
  structureTypes: string;
  floorsAbove: number;
  floorsBelow: number;
  contractScope: string;
  startDate: string;
  endDate: string;
  status: string;
};

const num = (n: number | undefined): string => {
  const v = Number(n ?? 0);
  if (!Number.isFinite(v) || v <= 0) return '';
  return v.toLocaleString('zh-CN');
};

/** 2026-01-05 → 2026年1月5日 */
const cnDate = (s: string): string => {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec((s ?? '').trim());
  if (!m) return s ?? '';
  return `${m[1]}年${Number(m[2])}月${Number(m[3])}日`;
};

export function buildProjectDocx(d: ProjectSheetData, opts: { issueDate: string }): Uint8Array {
  const rows: RowDef[] = [
    ['工程名称', d.name, '工程编号', d.code],
    ['工程类别', d.category, '工程状态', d.status],
    ['工程地址', d.address],
    ['建设单位', d.ownerOrg, '勘察单位', d.surveyOrg],
    ['设计单位', d.designOrg, '施工单位', d.contractorOrg],
    ['监理单位', d.supervisorOrg, '施工许可证号', d.permitNo],
    ['建筑面积（㎡）', num(d.buildArea), '占地面积（㎡）', num(d.siteArea)],
    ['工程造价（万元）', num(d.investWan), '安全文明施工费（元）', num(d.safetyCost)],
    ['单体数量（栋）', num(d.unitCount), '结构形式', d.structureTypes.split(',').filter(Boolean).join('、')],
    ['地上层数（层）', num(d.floorsAbove), '地下层数（层）', num(d.floorsBelow)],
    ['开工日期', cnDate(d.startDate), '计划竣工日期', cnDate(d.endDate)],
    ['承包范围', d.contractScope],
  ];

  const table =
    `<w:tbl>${tblPr}<w:tblGrid><w:gridCol w:w="2034"/><w:gridCol w:w="2388"/><w:gridCol w:w="2034"/><w:gridCol w:w="2389"/></w:tblGrid>` +
    rows.map(row).join('') +
    '</w:tbl>';

  const title = para(run('工程概况表', SZ_2, { b: true, cn: HEI }), {
    align: 'center',
    after: 360,
  });

  const sig = d.contractorOrg || '　';
  const foot =
    para(run(`施工单位（盖章）：${sig}`, SZ_3), { align: 'right', before: 480, ind: 480 }) +
    para(run(opts.issueDate, SZ_3), { align: 'right', before: 120, ind: 960 });

  const sect =
    `<w:sectPr><w:pgSz w:w="${PG_W}" w:h="${PG_H}"/>` +
    `<w:pgMar w:top="${MAR_TOP}" w:right="${MAR_RIGHT}" w:bottom="${MAR_BOT}" w:left="${MAR_LEFT}" w:header="851" w:footer="992" w:gutter="0"/>` +
    '<w:cols w:num="1" w:space="425"/><w:docGrid w:type="lines" w:linePitch="312"/></w:sectPr>';

  const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${NAV}><w:body>${title}${table}${foot}${sect}</w:body></w:document>`;

  return zipStore([
    { name: '[Content_Types].xml', data: CONTENT_TYPES },
    { name: '_rels/.rels', data: ROOT_RELS },
    { name: 'docProps/core.xml', data: coreXml('工程概况表') },
    { name: 'docProps/app.xml', data: APP_XML },
    { name: 'word/document.xml', data: docXml },
    { name: 'word/styles.xml', data: STYLES_XML },
    { name: 'word/_rels/document.xml.rels', data: DOC_RELS },
  ]);
}