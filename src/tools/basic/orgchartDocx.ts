/** 机构图 → 真 .docx：A4 横向，图名 + 整幅图表（内嵌 PNG）+ 页脚。
 *
 *  Word 里画正交连线表格代价高、还容易在别人机器上跑版，
 *  这里走「整版图 + 可改标题/页脚」的做法：图是 1:1 嵌入的位图，
 *  标题、编制/审核、图号都是真文字，能在 Word 里直接改。
 *
 *  纯前端拼 OOXML + store 压缩的 zip（.docx 本来就是 zip），
 *  与插件侧的写法同源，宿主不加命令、不动命令表。
 */

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

const crc32 = (bytes: Uint8Array): number => {
  let c = -1;
  for (let i = 0; i < bytes.length; i += 1) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
};

const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);

/** store（不压缩）zip：docx 只要求 zip 结构，Word 能直接打开 */
export function zipStore(files: { name: string; data: string | Uint8Array }[]): Uint8Array {
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;

  files.forEach((f) => {
    const name = utf8(f.name);
    const data = typeof f.data === 'string' ? utf8(f.data) : f.data;
    const crc = crc32(data);

    const lh = new Uint8Array(30 + name.length);
    const lv = new DataView(lh.buffer);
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

    const ch = new Uint8Array(46 + name.length);
    const cv = new DataView(ch.buffer);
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

  const cdSize = central.reduce((n, c) => n + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);

  const out = new Uint8Array(offset + cdSize + 22);
  let pos = 0;
  [...parts, ...central, end].forEach((p) => {
    out.set(p, pos);
    pos += p.length;
  });
  return out;
}

export const bytesToBase64 = (bytes: Uint8Array): string => {
  const CHUNK = 0x8000;
  let s = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    s += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + CHUNK)));
  }
  return btoa(s);
};

export const xesc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const NAV =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

/** A4 横向：210×297mm → 11906×16838 twips，横向即宽高互换 */
const PG_W = 16838;
const PG_H = 11906;
const MAR = 680; // 12mm
const CONTENT_W = PG_W - MAR * 2;

const para = (runs: string, opts: { align?: string; before?: number; after?: number; line?: number } = {}) =>
  `<w:p><w:pPr>${opts.align ? `<w:jc w:val="${opts.align}"/>` : ''}<w:spacing w:before="${
    opts.before ?? 0
  }" w:after="${opts.after ?? 0}"${opts.line ? ` w:line="${opts.line}" w:lineRule="auto"` : ''}/></w:pPr>${runs}</w:p>`;

const run = (text: string, opts: { sz?: number; b?: boolean; color?: string; cn?: string } = {}): string =>
  `<w:r><w:rPr><w:rFonts w:ascii="Segoe UI" w:hAnsi="Segoe UI" w:eastAsia="${opts.cn ?? '微软雅黑'}"/>${
    opts.b ? '<w:b/><w:bCs/>' : ''
  }${opts.color ? `<w:color w:val="${opts.color}"/>` : ''}<w:sz w:val="${opts.sz ?? 21}"/><w:szCs w:val="${
    opts.sz ?? 21
  }"/></w:rPr><w:t xml:space="preserve">${xesc(text)}</w:t></w:r>`;

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Default Extension="png" ContentType="image/png"/>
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
<Relationship Id="rIdImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/chart.png"/>
</Relationships>`;

const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles ${NAV}><w:docDefaults><w:rPrDefault><w:rPr>
<w:rFonts w:ascii="Segoe UI" w:hAnsi="Segoe UI" w:eastAsia="微软雅黑"/>
<w:sz w:val="21"/><w:szCs w:val="21"/></w:rPr></w:rPrDefault>
<w:pPrDefault><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
</w:styles>`;

function coreXml(title: string): string {
  const now = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<dc:title>${xesc(title)}</dc:title><dc:creator>UrbanSafe</dc:creator><cp:lastModifiedBy>UrbanSafe</cp:lastModifiedBy>
<dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified>
</cp:coreProperties>`;
}

const APP_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Application>UrbanSafe</Application></Properties>`;

/** 整幅 PNG 铺满可印宽度：宽 15478 twips，高按图比例 */
function imgParagraph(relId: string, wTw: number, hTw: number): string {
  const wEmu = wTw * 635;
  const hEmu = hTw * 635;
  const ns =
    ' xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"' +
    ' xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"' +
    ' xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';
  return `<w:p><w:pPr><w:jc w:val="center"/><w:spacing w:before="80" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr>
<w:r><w:drawing${ns}><wp:inline distT="0" distB="0" distL="0" distR="0">
<wp:extent cx="${wEmu}" cy="${hEmu}"/><wp:effectExtent l="0" t="0" r="0" b="0"/>
<wp:docPr id="1" name="组织机构图"/><wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>
<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
<pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="组织机构图"/><pic:cNvPicPr/></pic:nvPicPr>
<pic:blipFill><a:blip r:embed="${relId}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>
<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${wEmu}" cy="${hEmu}"/></a:xfrm>
<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>
</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
}

export type ChartDocxInput = {
  title: string;
  subtitle: string;
  png: Uint8Array;
  /** 图表 PNG 的宽高比（高 / 宽） */
  ratio: number;
  preparedBy: string;
  reviewedBy: string;
  date: string;
  sheetNo: string;
};

/** 生成 .docx 字节 */
export function buildChartDocx(input: ChartDocxInput): Uint8Array {
  const imgW = CONTENT_W;
  const imgH = Math.round(imgW * input.ratio);

  const header =
    para(run(input.title, { sz: 36, b: true, cn: '微软雅黑' }), { align: 'center', after: 60 }) +
    (input.subtitle
      ? para(run(input.subtitle, { sz: 19, color: '6E6E73' }), { align: 'center', after: 120 })
      : '');

  const foot = para(
    run(`编制：${input.preparedBy || '　'}　　审核：${input.reviewedBy || '　'}　　${input.date} · ${input.sheetNo}`, {
      sz: 17,
      color: '6E6E73',
    }),
    { align: 'center', before: 160 },
  );

  const body = header + imgParagraph('rIdImg', imgW, imgH) + foot;

  const sect =
    `<w:sectPr><w:pgSz w:w="${PG_W}" w:h="${PG_H}" w:orient="landscape"/>` +
    `<w:pgMar w:top="${MAR}" w:right="${MAR}" w:bottom="${MAR}" w:left="${MAR}" w:header="567" w:footer="567" w:gutter="0"/>` +
    `<w:cols w:num="1" w:space="425"/><w:docGrid w:linePitch="312"/></w:sectPr>`;

  const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${NAV}><w:body>${body}${sect}</w:body></w:document>`;

  return zipStore([
    { name: '[Content_Types].xml', data: CONTENT_TYPES },
    { name: '_rels/.rels', data: ROOT_RELS },
    { name: 'docProps/core.xml', data: coreXml(input.title) },
    { name: 'docProps/app.xml', data: APP_XML },
    { name: 'word/document.xml', data: docXml },
    { name: 'word/styles.xml', data: STYLES_XML },
    { name: 'word/_rels/document.xml.rels', data: DOC_RELS },
    { name: 'word/media/chart.png', data: input.png },
  ]);
}