import { deflateRawSync, inflateRawSync } from "node:zlib";

export type WorksheetListValidation = {
  sqref: string;
  formula1: string;
  allowBlank?: boolean;
  /** "warning" lets the operator keep a value outside the list; default "stop" refuses it. */
  errorStyle?: "stop" | "warning";
  promptTitle?: string;
  prompt?: string;
  errorTitle?: string;
  error?: string;
};

export type SheetEnhancement = {
  worksheetPath: string;
  tabSelected?: boolean;
  freezeTopRow?: boolean;
  headerRowHeight?: number;
  headerStylesByCol?: Record<string, number>;
  defaultHeaderStyle?: number;
  dataRowStyleByCol?: Record<string, number>;
  defaultDataStyle?: number;
  highlightRows?: number[];
  highlightRowStyle?: number;
  autoFilterRef?: string;
  /** Pre-create styled empty rows (e.g. 2..51) on an input sheet for clean visual grid & dropdown hints. */
  emptyGrid?: {
    fromRow: number;
    toRow: number;
    rowHeight: number;
    cols: Array<{ col: string; style: number }>;
  };
  validations?: WorksheetListValidation[];
};

type ZipEntry = {
  name: string;
  compressionMethod: number;
  modTime: number;
  modDate: number;
  data: Buffer;
  externalAttrs: number;
};

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function escapeXmlAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("\"", "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function escapeXmlText(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

/**
 * Style indices matching `TEMPLATE_STYLES_XML`:
 * - 0: Default
 * - 1: Required header (navy #1E3A5F, bold white, centered, wrap, bottom border)
 * - 2: Optional / master header (slate #475569, bold white, centered, wrap, bottom border)
 * - 3: Guide text cell (wrapped, top-aligned, light border)
 * - 4: Guide bold label cell (light slate fill #F8FAFC, bold, top-aligned, light border)
 * - 5: Guide callout row (soft blue fill #EFF6FF, bold, wrapped, light border)
 * - 6: Master data cell (light border, vertically centered)
 * - 7: PO input cell (crisp white, light border, vertically centered)
 * - 8: PO dropdown input cell (soft sky tint #F0F9FF, light border, vertically centered)
 * - 9: Text-formatted input cell (as 7, number format `@`: Excel keeps `3-4` and long digits as typed)
 * - 10: Text-formatted dropdown cell (as 8, number format `@`)
 */
export const STYLE_INDEX = {
  DEFAULT: 0,
  HEADER_REQUIRED: 1,
  HEADER_OPTIONAL: 2,
  GUIDE_TEXT: 3,
  GUIDE_LABEL: 4,
  GUIDE_CALLOUT: 5,
  MASTER_CELL: 6,
  PO_INPUT: 7,
  PO_DROPDOWN: 8,
  TEXT_INPUT: 9,
  TEXT_DROPDOWN: 10,
} as const;

const TEMPLATE_STYLES_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
  `<fonts count="3">` +
  `<font><sz val="11"/><color rgb="FF0F172A"/><name val="Calibri"/></font>` +
  `<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>` +
  `<font><b/><sz val="11"/><color rgb="FF0F172A"/><name val="Calibri"/></font>` +
  `</fonts>` +
  `<fills count="7">` +
  `<fill><patternFill patternType="none"/></fill>` +
  `<fill><patternFill patternType="gray125"/></fill>` +
  `<fill><patternFill patternType="solid"><fgColor rgb="FF1E3A5F"/><bgColor indexed="64"/></patternFill></fill>` +
  `<fill><patternFill patternType="solid"><fgColor rgb="FF475569"/><bgColor indexed="64"/></patternFill></fill>` +
  `<fill><patternFill patternType="solid"><fgColor rgb="FFF8FAFC"/><bgColor indexed="64"/></patternFill></fill>` +
  `<fill><patternFill patternType="solid"><fgColor rgb="FFEFF6FF"/><bgColor indexed="64"/></patternFill></fill>` +
  `<fill><patternFill patternType="solid"><fgColor rgb="FFF0F9FF"/><bgColor indexed="64"/></patternFill></fill>` +
  `</fills>` +
  `<borders count="3">` +
  `<border><left/><right/><top/><bottom/><diagonal/></border>` +
  `<border>` +
  `<left style="thin"><color rgb="FFCBD5E1"/></left>` +
  `<right style="thin"><color rgb="FFCBD5E1"/></right>` +
  `<top style="thin"><color rgb="FFCBD5E1"/></top>` +
  `<bottom style="thin"><color rgb="FFCBD5E1"/></bottom>` +
  `<diagonal/>` +
  `</border>` +
  `<border>` +
  `<left style="thin"><color rgb="FF334155"/></left>` +
  `<right style="thin"><color rgb="FF334155"/></right>` +
  `<top style="thin"><color rgb="FF334155"/></top>` +
  `<bottom style="medium"><color rgb="FF0F172A"/></bottom>` +
  `<diagonal/>` +
  `</border>` +
  `</borders>` +
  `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
  `<cellXfs count="11">` +
  `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>` +
  `<xf numFmtId="0" fontId="1" fillId="2" borderId="2" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>` +
  `<xf numFmtId="0" fontId="1" fillId="3" borderId="2" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>` +
  `<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>` +
  `<xf numFmtId="0" fontId="2" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>` +
  `<xf numFmtId="0" fontId="2" fillId="5" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>` +
  `<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>` +
  `<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>` +
  `<xf numFmtId="0" fontId="0" fillId="6" borderId="1" xfId="0" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>` +
  `<xf numFmtId="49" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>` +
  `<xf numFmtId="49" fontId="0" fillId="6" borderId="1" xfId="0" applyNumberFormat="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>` +
  `</cellXfs>` +
  `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>` +
  `</styleSheet>`;

export function buildDataValidationsXml(validations: WorksheetListValidation[]): string {
  if (validations.length === 0) return "";
  const items = validations.map((v) => {
    const attrs = [
      `type="list"`,
      `allowBlank="${v.allowBlank === false ? "0" : "1"}"`,
      `showInputMessage="1"`,
      `showErrorMessage="1"`,
      `errorStyle="${v.errorStyle ?? "stop"}"`,
      `sqref="${escapeXmlAttr(v.sqref)}"`,
    ];
    if (v.promptTitle) attrs.push(`promptTitle="${escapeXmlAttr(v.promptTitle)}"`);
    if (v.prompt) attrs.push(`prompt="${escapeXmlAttr(v.prompt)}"`);
    if (v.errorTitle) attrs.push(`errorTitle="${escapeXmlAttr(v.errorTitle)}"`);
    if (v.error) attrs.push(`error="${escapeXmlAttr(v.error)}"`);
    return `<dataValidation ${attrs.join(" ")}><formula1>${escapeXmlText(v.formula1)}</formula1></dataValidation>`;
  });
  return `<dataValidations count="${validations.length}">${items.join("")}</dataValidations>`;
}

export function readZipEntries(zip: Buffer): ZipEntry[] {
  let eocdOffset = -1;
  const minOffset = Math.max(0, zip.length - 65557);
  for (let i = zip.length - 22; i >= minOffset; i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error("Invalid XLSX archive: EOCD not found");
  }

  const totalEntries = zip.readUInt16LE(eocdOffset + 10);
  const centralDirOffset = zip.readUInt32LE(eocdOffset + 16);

  const entries: ZipEntry[] = [];
  let ptr = centralDirOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (zip.readUInt32LE(ptr) !== 0x02014b50) {
      throw new Error("Invalid XLSX archive: bad central directory header");
    }
    const compressionMethod = zip.readUInt16LE(ptr + 10);
    const modTime = zip.readUInt16LE(ptr + 12);
    const modDate = zip.readUInt16LE(ptr + 14);
    const compressedSize = zip.readUInt32LE(ptr + 20);
    const nameLen = zip.readUInt16LE(ptr + 28);
    const extraLen = zip.readUInt16LE(ptr + 30);
    const commentLen = zip.readUInt16LE(ptr + 32);
    const externalAttrs = zip.readUInt32LE(ptr + 38);
    const localHeaderOffset = zip.readUInt32LE(ptr + 42);
    const name = zip.subarray(ptr + 46, ptr + 46 + nameLen).toString("utf8");

    if (zip.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error(`Invalid XLSX archive: bad local header for ${name}`);
    }
    const localNameLen = zip.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = zip.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const rawSlice = zip.subarray(dataStart, dataStart + compressedSize);

    let data: Buffer;
    if (compressionMethod === 0) {
      data = Buffer.from(rawSlice);
    } else if (compressionMethod === 8) {
      data = inflateRawSync(rawSlice);
    } else {
      throw new Error(`Unsupported ZIP compression method ${compressionMethod} for ${name}`);
    }

    entries.push({ name, compressionMethod, modTime, modDate, data, externalAttrs });
    ptr += 46 + nameLen + extraLen + commentLen;
  }

  return entries;
}

function writeZipEntries(entries: ZipEntry[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const uncompressedSize = entry.data.length;
    const crc = crc32(entry.data);
    const method = entry.compressionMethod === 0 ? 0 : 8;
    const compressed = method === 8 ? deflateRawSync(entry.data) : entry.data;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(entry.modTime, 10);
    localHeader.writeUInt16LE(entry.modDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(uncompressedSize, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(entry.modTime, 12);
    centralHeader.writeUInt16LE(entry.modDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(uncompressedSize, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(entry.externalAttrs, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function setCellStyleAttr(cellTag: string, styleIndex: number): string {
  if (/\bs="\d+"/.test(cellTag)) {
    return cellTag.replace(/\bs="\d+"/, `s="${styleIndex}"`);
  }
  return cellTag.replace(/^<c\b/, `<c s="${styleIndex}"`);
}

function patchWorksheetXml(xml: string, config: SheetEnhancement): string {
  let out = xml;

  // 1. Sheet view (tabSelected + frozen top row)
  if (config.freezeTopRow || config.tabSelected !== undefined) {
    const tabAttr = config.tabSelected ? ` tabSelected="1"` : "";
    const paneXml = config.freezeTopRow
      ? `<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>`
      : "";
    const sheetViewsXml = `<sheetViews><sheetView${tabAttr} workbookViewId="0">${paneXml}</sheetView></sheetViews>`;
    if (/<sheetViews>[\s\S]*?<\/sheetViews>/.test(out)) {
      out = out.replace(/<sheetViews>[\s\S]*?<\/sheetViews>/, sheetViewsXml);
    } else if (/<dimension\b[^>]*\/>/.test(out)) {
      out = out.replace(/(<dimension\b[^>]*\/>)/, `$1${sheetViewsXml}`);
    }
  }

  // 2. Style header row (row 1) and existing data rows
  const highlightSet = new Set(config.highlightRows ?? []);
  out = out.replace(/<row\b([^>]*)>([\s\S]*?)<\/row>/g, (_full, attrs: string, inner: string) => {
    const rMatch = /\br="(\d+)"/.exec(attrs);
    if (!rMatch) return _full;
    const rowNum = Number(rMatch[1]);
    let nextAttrs = attrs;

    if (rowNum === 1 && config.headerRowHeight) {
      if (!/\bht="/.test(nextAttrs)) {
        nextAttrs = `${nextAttrs} ht="${config.headerRowHeight}" customHeight="1"`;
      }
    }

    const styledInner = inner.replace(/<c\b[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g, (cellXml: string) => {
      const refMatch = /\br="([A-Z]+)\d+"/.exec(cellXml);
      if (!refMatch) return cellXml;
      const col = refMatch[1];

      let styleIdx: number | undefined;
      if (rowNum === 1) {
        styleIdx = config.headerStylesByCol?.[col] ?? config.defaultHeaderStyle;
      } else if (highlightSet.has(rowNum) && config.highlightRowStyle !== undefined) {
        styleIdx = config.highlightRowStyle;
      } else {
        styleIdx = config.dataRowStyleByCol?.[col] ?? config.defaultDataStyle;
      }
      if (styleIdx === undefined) return cellXml;
      return setCellStyleAttr(cellXml, styleIdx);
    });

    return `<row${nextAttrs}>${styledInner}</row>`;
  });

  // 3. Append pre-styled empty input rows (e.g. PO sheet rows 2..51)
  if (config.emptyGrid) {
    const { fromRow, toRow, rowHeight, cols } = config.emptyGrid;
    const rowsXml: string[] = [];
    for (let r = fromRow; r <= toRow; r++) {
      const cells = cols.map((c) => `<c r="${c.col}${r}" s="${c.style}"/>`).join("");
      rowsXml.push(`<row r="${r}" ht="${rowHeight}" customHeight="1">${cells}</row>`);
    }
    out = out.replace("</sheetData>", `${rowsXml.join("")}</sheetData>`);
  }

  // 4. Insert optional <autoFilter> and <dataValidations> right after </sheetData>
  const afterSheetData: string[] = [];
  if (config.autoFilterRef) {
    out = out.replace(/<autoFilter\b[^>]*\/>/, "");
    afterSheetData.push(`<autoFilter ref="${escapeXmlAttr(config.autoFilterRef)}"/>`);
  }
  if (config.validations && config.validations.length > 0) {
    out = out.replace(/<dataValidations\b[^>]*>[\s\S]*?<\/dataValidations>/, "");
    afterSheetData.push(buildDataValidationsXml(config.validations));
  }
  if (afterSheetData.length > 0) {
    const anchor = "</sheetData>";
    const idx = out.indexOf(anchor);
    if (idx < 0) throw new Error(`Worksheet ${config.worksheetPath} missing ${anchor}`);
    const insertAt = idx + anchor.length;
    out = `${out.slice(0, insertAt)}${afterSheetData.join("")}${out.slice(insertAt)}`;
  }

  return out;
}

/**
 * Enhances a SheetJS-generated `.xlsx` buffer with clean OOXML styles, frozen header rows,
 * auto-filters, styled input grids, and native `<dataValidations>` dropdown lists.
 */
export function enhanceTemplateWorkbook(xlsxBuffer: Buffer, sheets: SheetEnhancement[]): Buffer {
  const entries = readZipEntries(xlsxBuffer);

  const stylesEntry = entries.find((e) => e.name === "xl/styles.xml");
  if (stylesEntry) {
    stylesEntry.data = Buffer.from(TEMPLATE_STYLES_XML, "utf8");
  }

  for (const sheet of sheets) {
    const target = entries.find((e) => e.name === sheet.worksheetPath);
    if (!target) {
      throw new Error(`Worksheet ${sheet.worksheetPath} not found in XLSX archive`);
    }
    const patched = patchWorksheetXml(target.data.toString("utf8"), sheet);
    target.data = Buffer.from(patched, "utf8");
  }

  return writeZipEntries(entries);
}
