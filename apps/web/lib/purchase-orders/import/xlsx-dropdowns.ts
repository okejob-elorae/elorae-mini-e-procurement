import { deflateRawSync, inflateRawSync } from "node:zlib";

export type WorksheetListValidation = {
  sqref: string;
  formula1: string;
  allowBlank?: boolean;
  promptTitle?: string;
  prompt?: string;
  errorTitle?: string;
  error?: string;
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

export function buildDataValidationsXml(validations: WorksheetListValidation[]): string {
  if (validations.length === 0) return "";
  const items = validations.map((v) => {
    const attrs = [
      `type="list"`,
      `allowBlank="${v.allowBlank === false ? "0" : "1"}"`,
      `showInputMessage="1"`,
      `showErrorMessage="1"`,
      `errorStyle="stop"`,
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
  // Locate End of Central Directory record (signature 0x06054b50)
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

/**
 * Injects standard OOXML `<dataValidations>` into a SheetJS-generated `.xlsx` worksheet
 * (ECMA-376 §18.3.1.33) so Excel, Google Sheets, and LibreOffice show native dropdown lists
 * sourced from the workbook's master data sheets.
 */
export function injectWorksheetDataValidations(
  xlsxBuffer: Buffer,
  worksheetPath: string,
  validations: WorksheetListValidation[],
): Buffer {
  if (validations.length === 0) return xlsxBuffer;
  const entries = readZipEntries(xlsxBuffer);
  const target = entries.find((e) => e.name === worksheetPath);
  if (!target) {
    throw new Error(`Worksheet ${worksheetPath} not found in XLSX archive`);
  }

  const xml = target.data.toString("utf8");
  const dvXml = buildDataValidationsXml(validations);
  const cleaned = xml.replace(/<dataValidations\b[^>]*>[\s\S]*?<\/dataValidations>/, "");
  const anchor = "</sheetData>";
  const idx = cleaned.indexOf(anchor);
  if (idx < 0) {
    throw new Error(`Worksheet ${worksheetPath} missing ${anchor}`);
  }
  const insertAt = idx + anchor.length;
  const patched = `${cleaned.slice(0, insertAt)}${dvXml}${cleaned.slice(insertAt)}`;
  target.data = Buffer.from(patched, "utf8");

  return writeZipEntries(entries);
}
