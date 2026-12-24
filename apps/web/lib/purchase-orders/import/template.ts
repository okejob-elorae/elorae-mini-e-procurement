import * as XLSX from "xlsx";
import {
  PO_IMPORT_COLUMNS,
  PO_IMPORT_DROPDOWN_LAST_ROW,
  PO_IMPORT_GUIDE_SHEET,
  PO_IMPORT_ITEMS_SHEET,
  PO_IMPORT_SHEET,
  PO_IMPORT_SUPPLIERS_SHEET,
  PO_IMPORT_UOMS_SHEET,
  PO_IMPORT_VARIANTS_SHEET,
  type PoTemplateMasterData,
} from "./types";
import {
  enhanceTemplateWorkbook,
  STYLE_INDEX,
  type SheetEnhancement,
  type WorksheetListValidation,
} from "./xlsx-dropdowns";

const TEMPLATE_GUIDE: string[][] = [
  ["Kolom", "Wajib", "Keterangan"],
  [
    "No. PO",
    "Tidak",
    "Kosongkan untuk nomor otomatis dari sistem. Jika diisi (contoh: PO/2026/0007), nomor harus unik di file, belum dipakai di Daftar PO, dan sama di semua baris dalam satu Grup PO.",
  ],
  [
    "Grup PO *",
    "Ya",
    "Penanda pengelompokan baris, misalnya PO-1, PO-2. Baris dengan Grup PO yang sama akan dibuat menjadi SATU Purchase Order dengan beberapa baris barang.",
  ],
  [
    "Kode Pemasok *",
    "Ya",
    "Pilih dari dropdown (berasal dari sheet Master Pemasok). Pemasok harus sudah aktif & disetujui di sistem dan tidak dibuat otomatis lewat Excel.",
  ],
  [
    "SKU Barang *",
    "Ya",
    "Pilih dari dropdown (berasal dari sheet Master Barang). Barang harus sudah ada dan aktif di Master Produk.",
  ],
  [
    "SKU Varian",
    "Kondisional",
    "Wajib dipilih dari dropdown (sheet Master Varian) jika barang memiliki varian. Harus dikosongkan jika barang tidak memiliki varian.",
  ],
  ["Qty *", "Ya", "Jumlah pesanan, angka positif lebih dari 0 (tanpa titik ribuan, maksimal 2 angka di belakang koma)."],
  ["Harga Satuan *", "Ya", "Harga satuan dalam Rupiah, angka 0 atau lebih (tanpa simbol Rp dan tanpa titik ribuan). Lebih dari 2 angka di belakang koma dibulatkan otomatis menjadi 2."],
  [
    "Satuan",
    "Tidak",
    "Pilih dari dropdown (sheet Master Satuan). Jika dikosongkan, otomatis mengikuti satuan bawaan barang.",
  ],
  [
    "Termasuk PPN",
    "Tidak",
    "Pilih Ya atau Tidak dari dropdown. Jika dikosongkan, otomatis dianggap Ya (termasuk PPN).",
  ],
  [
    "Tanggal ETA",
    "Tidak",
    "Format YYYY-MM-DD (misalnya 2026-12-20). Harus sama di semua baris dalam satu Grup PO.",
  ],
  [
    "Termin (Hari)",
    "Tidak",
    "Bilangan bulat 0 sampai 365. Kosongkan untuk mengikuti termin bawaan pemasok. Harus sama di semua baris satu Grup PO.",
  ],
  [
    "Jatuh Tempo",
    "Tidak",
    "Format YYYY-MM-DD. Hanya dipakai bila Termin (Hari) tidak diisi dan pemasok tidak punya termin bawaan.",
  ],
  ["Catatan PO", "Tidak", "Catatan tingkat PO. Harus sama di semua baris dalam satu Grup PO."],
  ["Syarat & Ketentuan", "Tidak", "Syarat & ketentuan PO. Harus sama di semua baris dalam satu Grup PO."],
  ["Catatan Baris", "Tidak", "Catatan khusus untuk baris barang ini (maksimal 191 karakter)."],
  ["", "", ""],
  [
    "Tanda bintang (*)",
    "",
    "Kolom bertanda bintang (*) dengan header biru tua di sheet PO wajib diisi. Sel berwarna biru muda memiliki dropdown langsung dari data master.",
  ],
  [
    "Data referensi ketat",
    "",
    "Pemasok, Barang, Varian, dan Satuan wajib berasal dari data master yang sudah ada di sistem. Import Excel tidak pernah membuat data master baru.",
  ],
  [
    "Validasi dulu, buat per PO",
    "",
    "Semua error harus diperbaiki sebelum tombol Buat aktif. Saat membuat, setiap PO diproses sendiri — yang gagal ditandai dengan alasan, yang berhasil tetap tersimpan sebagai DRAFT.",
  ],
];

const PO_TEMPLATE_HEADERS = PO_IMPORT_COLUMNS.map((c) => (c.required ? `${c.header} *` : c.header));
const PO_COL_LETTERS = ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K", "L", "M", "N", "O"] as const;
const PO_DROPDOWN_COLS = new Set<string>(["C", "D", "E", "H", "I"]);
const PO_PREFORMATTED_LAST_ROW = 51;

function sheetFormulaRange(sheetName: string, lastRow: number): string {
  const escaped = sheetName.replaceAll("'", "''");
  return `'${escaped}'!$A$2:$A$${lastRow}`;
}

export function buildPoImportTemplate(master: PoTemplateMasterData): Buffer {
  const workbook = XLSX.utils.book_new();

  // 1. Petunjuk (FIRST sheet so operators see instructions immediately upon opening)
  const guideSheet = XLSX.utils.aoa_to_sheet(TEMPLATE_GUIDE);
  guideSheet["!cols"] = [{ wch: 24 }, { wch: 14 }, { wch: 96 }];
  XLSX.utils.book_append_sheet(workbook, guideSheet, PO_IMPORT_GUIDE_SHEET);

  // 2. Main PO entry sheet (required columns marked with *)
  const poSheet = XLSX.utils.aoa_to_sheet([PO_TEMPLATE_HEADERS]);
  poSheet["!cols"] = [
    { wch: 18 }, // No. PO
    { wch: 16 }, // Grup PO *
    { wch: 22 }, // Kode Pemasok *
    { wch: 24 }, // SKU Barang *
    { wch: 26 }, // SKU Varian
    { wch: 12 }, // Qty *
    { wch: 18 }, // Harga Satuan *
    { wch: 14 }, // Satuan
    { wch: 16 }, // Termasuk PPN
    { wch: 16 }, // Tanggal ETA
    { wch: 16 }, // Termin (Hari)
    { wch: 16 }, // Jatuh Tempo
    { wch: 28 }, // Catatan PO
    { wch: 28 }, // Syarat & Ketentuan
    { wch: 28 }, // Catatan Baris
  ];
  XLSX.utils.book_append_sheet(workbook, poSheet, PO_IMPORT_SHEET);

  // 3. Master Pemasok
  const suppliersRows: unknown[][] = [
    ["Kode Pemasok", "Nama Pemasok", "Termin Default (Hari)"],
    ...master.suppliers.map((s) => [s.code, s.name, s.paymentTermsDays ?? ""]),
  ];
  const suppliersSheet = XLSX.utils.aoa_to_sheet(suppliersRows);
  suppliersSheet["!cols"] = [{ wch: 20 }, { wch: 38 }, { wch: 22 }];
  XLSX.utils.book_append_sheet(workbook, suppliersSheet, PO_IMPORT_SUPPLIERS_SHEET);

  // 4. Master Barang
  const itemsRows: unknown[][] = [
    ["SKU Barang", "Nama Barang", "Satuan Default", "Punya Varian"],
    ...master.items.map((item) => [item.sku, item.nameId, item.uomCode, item.hasVariants ? "Ya" : "Tidak"]),
  ];
  const itemsSheet = XLSX.utils.aoa_to_sheet(itemsRows);
  itemsSheet["!cols"] = [{ wch: 24 }, { wch: 42 }, { wch: 16 }, { wch: 14 }];
  XLSX.utils.book_append_sheet(workbook, itemsSheet, PO_IMPORT_ITEMS_SHEET);

  // 5. Master Varian
  const variantsRows: unknown[][] = [
    ["SKU Varian", "SKU Barang", "Nama Barang", "Atribut"],
    ...master.variants.map((v) => [v.variantSku, v.itemSku, v.itemName, v.attributes]),
  ];
  const variantsSheet = XLSX.utils.aoa_to_sheet(variantsRows);
  variantsSheet["!cols"] = [{ wch: 26 }, { wch: 22 }, { wch: 38 }, { wch: 28 }];
  XLSX.utils.book_append_sheet(workbook, variantsSheet, PO_IMPORT_VARIANTS_SHEET);

  // 6. Master Satuan
  const uomsRows: unknown[][] = [
    ["Kode Satuan", "Nama Satuan"],
    ...master.uoms.map((u) => [u.code, u.nameId]),
  ];
  const uomsSheet = XLSX.utils.aoa_to_sheet(uomsRows);
  uomsSheet["!cols"] = [{ wch: 16 }, { wch: 30 }];
  XLSX.utils.book_append_sheet(workbook, uomsSheet, PO_IMPORT_UOMS_SHEET);

  const rawBuffer = XLSX.write(workbook, { bookType: "xlsx", type: "buffer" }) as Buffer;

  const lastRow = PO_IMPORT_DROPDOWN_LAST_ROW;
  const validations: WorksheetListValidation[] = [];

  if (master.suppliers.length > 0) {
    validations.push({
      sqref: `C2:C${lastRow}`,
      formula1: sheetFormulaRange(PO_IMPORT_SUPPLIERS_SHEET, master.suppliers.length + 1),
      allowBlank: false,
      promptTitle: "Kode Pemasok *",
      prompt: "Pilih Kode Pemasok dari sheet Master Pemasok.",
      errorTitle: "Pemasok tidak valid",
      error: "Pilih Kode Pemasok yang tersedia di sheet Master Pemasok.",
    });
  }

  if (master.items.length > 0) {
    validations.push({
      sqref: `D2:D${lastRow}`,
      formula1: sheetFormulaRange(PO_IMPORT_ITEMS_SHEET, master.items.length + 1),
      allowBlank: false,
      promptTitle: "SKU Barang *",
      prompt: "Pilih SKU Barang dari sheet Master Barang.",
      errorTitle: "Barang tidak valid",
      error: "Pilih SKU Barang yang tersedia di sheet Master Barang.",
    });
  }

  if (master.variants.length > 0) {
    validations.push({
      sqref: `E2:E${lastRow}`,
      formula1: sheetFormulaRange(PO_IMPORT_VARIANTS_SHEET, master.variants.length + 1),
      allowBlank: true,
      promptTitle: "SKU Varian",
      prompt: "Pilih SKU Varian dari sheet Master Varian (kosongkan jika barang tanpa varian).",
      errorTitle: "Varian tidak valid",
      error: "Pilih SKU Varian yang tersedia di sheet Master Varian.",
    });
  }

  if (master.uoms.length > 0) {
    validations.push({
      sqref: `H2:H${lastRow}`,
      formula1: sheetFormulaRange(PO_IMPORT_UOMS_SHEET, master.uoms.length + 1),
      allowBlank: true,
      promptTitle: "Satuan",
      prompt: "Pilih Kode Satuan dari sheet Master Satuan (kosong = satuan bawaan barang).",
      errorTitle: "Satuan tidak valid",
      error: "Pilih Kode Satuan yang tersedia di sheet Master Satuan.",
    });
  }

  validations.push({
    sqref: `I2:I${lastRow}`,
    formula1: `"Ya,Tidak"`,
    allowBlank: true,
    promptTitle: "Termasuk PPN",
    prompt: "Pilih Ya atau Tidak (kosong = Ya).",
    errorTitle: "Pilihan tidak valid",
    error: "Pilih Ya atau Tidak.",
  });

  const poHeaderStylesByCol: Record<string, number> = {};
  PO_IMPORT_COLUMNS.forEach((col, i) => {
    poHeaderStylesByCol[PO_COL_LETTERS[i]] = col.required
      ? STYLE_INDEX.HEADER_REQUIRED
      : STYLE_INDEX.HEADER_OPTIONAL;
  });

  const enhancements: SheetEnhancement[] = [
    // sheet1.xml = Petunjuk
    {
      worksheetPath: "xl/worksheets/sheet1.xml",
      tabSelected: true,
      freezeTopRow: true,
      headerRowHeight: 28,
      defaultHeaderStyle: STYLE_INDEX.HEADER_REQUIRED,
      dataRowStyleByCol: { A: STYLE_INDEX.GUIDE_LABEL },
      defaultDataStyle: STYLE_INDEX.GUIDE_TEXT,
      highlightRows: [18, 19, 20],
      highlightRowStyle: STYLE_INDEX.GUIDE_CALLOUT,
    },
    // sheet2.xml = PO
    {
      worksheetPath: "xl/worksheets/sheet2.xml",
      tabSelected: false,
      freezeTopRow: true,
      headerRowHeight: 30,
      headerStylesByCol: poHeaderStylesByCol,
      defaultHeaderStyle: STYLE_INDEX.HEADER_OPTIONAL,
      emptyGrid: {
        fromRow: 2,
        toRow: PO_PREFORMATTED_LAST_ROW,
        rowHeight: 22,
        cols: PO_COL_LETTERS.map((col) => ({
          col,
          style: PO_DROPDOWN_COLS.has(col) ? STYLE_INDEX.PO_DROPDOWN : STYLE_INDEX.PO_INPUT,
        })),
      },
      validations,
    },
    // sheet3.xml = Master Pemasok
    {
      worksheetPath: "xl/worksheets/sheet3.xml",
      tabSelected: false,
      freezeTopRow: true,
      headerRowHeight: 26,
      defaultHeaderStyle: STYLE_INDEX.HEADER_OPTIONAL,
      defaultDataStyle: STYLE_INDEX.MASTER_CELL,
      autoFilterRef: `A1:C${Math.max(1, suppliersRows.length)}`,
    },
    // sheet4.xml = Master Barang
    {
      worksheetPath: "xl/worksheets/sheet4.xml",
      tabSelected: false,
      freezeTopRow: true,
      headerRowHeight: 26,
      defaultHeaderStyle: STYLE_INDEX.HEADER_OPTIONAL,
      defaultDataStyle: STYLE_INDEX.MASTER_CELL,
      autoFilterRef: `A1:D${Math.max(1, itemsRows.length)}`,
    },
    // sheet5.xml = Master Varian
    {
      worksheetPath: "xl/worksheets/sheet5.xml",
      tabSelected: false,
      freezeTopRow: true,
      headerRowHeight: 26,
      defaultHeaderStyle: STYLE_INDEX.HEADER_OPTIONAL,
      defaultDataStyle: STYLE_INDEX.MASTER_CELL,
      autoFilterRef: `A1:D${Math.max(1, variantsRows.length)}`,
    },
    // sheet6.xml = Master Satuan
    {
      worksheetPath: "xl/worksheets/sheet6.xml",
      tabSelected: false,
      freezeTopRow: true,
      headerRowHeight: 26,
      defaultHeaderStyle: STYLE_INDEX.HEADER_OPTIONAL,
      defaultDataStyle: STYLE_INDEX.MASTER_CELL,
      autoFilterRef: `A1:B${Math.max(1, uomsRows.length)}`,
    },
  ];

  return enhanceTemplateWorkbook(rawBuffer, enhancements);
}
