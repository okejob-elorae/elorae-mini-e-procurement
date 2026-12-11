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
import { injectWorksheetDataValidations, type WorksheetListValidation } from "./xlsx-dropdowns";

const TEMPLATE_GUIDE: string[][] = [
  ["Kolom", "Wajib", "Keterangan"],
  [
    "Grup PO",
    "Ya",
    "Penanda pengelompokan baris, misalnya PO-1, PO-2. Baris dengan Grup PO yang sama akan dibuat menjadi SATU Purchase Order dengan beberapa baris barang.",
  ],
  [
    "Kode Pemasok",
    "Ya",
    "Pilih dari dropdown (berasal dari sheet Master Pemasok). Pemasok harus sudah aktif & disetujui di sistem dan tidak dibuat otomatis lewat Excel.",
  ],
  [
    "SKU Barang",
    "Ya",
    "Pilih dari dropdown (berasal dari sheet Master Barang). Barang harus sudah ada dan aktif di Master Produk.",
  ],
  [
    "SKU Varian",
    "Kondisional",
    "Wajib dipilih dari dropdown (sheet Master Varian) jika barang memiliki varian. Harus dikosongkan jika barang tidak memiliki varian.",
  ],
  ["Qty", "Ya", "Jumlah pesanan, angka positif lebih dari 0 (maksimal 2 angka di belakang koma)."],
  ["Harga Satuan", "Ya", "Harga satuan dalam Rupiah, angka 0 atau lebih (tanpa simbol Rp)."],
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
    "Data referensi ketat",
    "",
    "Pemasok, Barang, Varian, dan Satuan wajib berasal dari data master yang sudah ada di sistem. Import Excel tidak pernah membuat data master baru.",
  ],
  [
    "Semua atau tidak sama sekali",
    "",
    "Jika ada satu saja error, tidak ada PO yang dibuat. Perbaiki file lalu upload ulang. Semua PO hasil import dibuat dengan status DRAFT.",
  ],
];

function sheetFormulaRange(sheetName: string, lastRow: number): string {
  const escaped = sheetName.replaceAll("'", "''");
  return `'${escaped}'!$A$2:$A$${lastRow}`;
}

export function buildPoImportTemplate(master: PoTemplateMasterData): Buffer {
  const workbook = XLSX.utils.book_new();

  // 1. Main PO entry sheet (header only — clean for users to pick from dropdowns)
  const poSheet = XLSX.utils.aoa_to_sheet([PO_IMPORT_COLUMNS.map((c) => c.header)]);
  poSheet["!cols"] = [
    { wch: 14 }, // Grup PO
    { wch: 20 }, // Kode Pemasok
    { wch: 22 }, // SKU Barang
    { wch: 26 }, // SKU Varian
    { wch: 10 }, // Qty
    { wch: 16 }, // Harga Satuan
    { wch: 12 }, // Satuan
    { wch: 15 }, // Termasuk PPN
    { wch: 15 }, // Tanggal ETA
    { wch: 15 }, // Termin (Hari)
    { wch: 15 }, // Jatuh Tempo
    { wch: 28 }, // Catatan PO
    { wch: 28 }, // Syarat & Ketentuan
    { wch: 28 }, // Catatan Baris
  ];
  XLSX.utils.book_append_sheet(workbook, poSheet, PO_IMPORT_SHEET);

  // 2. Master Pemasok
  const suppliersRows: unknown[][] = [
    ["Kode Pemasok", "Nama Pemasok", "Termin Default (Hari)"],
    ...master.suppliers.map((s) => [s.code, s.name, s.paymentTermsDays ?? ""]),
  ];
  const suppliersSheet = XLSX.utils.aoa_to_sheet(suppliersRows);
  suppliersSheet["!cols"] = [{ wch: 20 }, { wch: 36 }, { wch: 22 }];
  XLSX.utils.book_append_sheet(workbook, suppliersSheet, PO_IMPORT_SUPPLIERS_SHEET);

  // 3. Master Barang
  const itemsRows: unknown[][] = [
    ["SKU Barang", "Nama Barang", "Satuan Default", "Punya Varian"],
    ...master.items.map((item) => [item.sku, item.nameId, item.uomCode, item.hasVariants ? "Ya" : "Tidak"]),
  ];
  const itemsSheet = XLSX.utils.aoa_to_sheet(itemsRows);
  itemsSheet["!cols"] = [{ wch: 22 }, { wch: 40 }, { wch: 16 }, { wch: 14 }];
  XLSX.utils.book_append_sheet(workbook, itemsSheet, PO_IMPORT_ITEMS_SHEET);

  // 4. Master Varian
  const variantsRows: unknown[][] = [
    ["SKU Varian", "SKU Barang", "Nama Barang", "Atribut"],
    ...master.variants.map((v) => [v.variantSku, v.itemSku, v.itemName, v.attributes]),
  ];
  const variantsSheet = XLSX.utils.aoa_to_sheet(variantsRows);
  variantsSheet["!cols"] = [{ wch: 26 }, { wch: 22 }, { wch: 36 }, { wch: 28 }];
  XLSX.utils.book_append_sheet(workbook, variantsSheet, PO_IMPORT_VARIANTS_SHEET);

  // 5. Master Satuan
  const uomsRows: unknown[][] = [
    ["Kode Satuan", "Nama Satuan"],
    ...master.uoms.map((u) => [u.code, u.nameId]),
  ];
  const uomsSheet = XLSX.utils.aoa_to_sheet(uomsRows);
  uomsSheet["!cols"] = [{ wch: 16 }, { wch: 28 }];
  XLSX.utils.book_append_sheet(workbook, uomsSheet, PO_IMPORT_UOMS_SHEET);

  // 6. Petunjuk
  const guideSheet = XLSX.utils.aoa_to_sheet(TEMPLATE_GUIDE);
  guideSheet["!cols"] = [{ wch: 24 }, { wch: 14 }, { wch: 92 }];
  XLSX.utils.book_append_sheet(workbook, guideSheet, PO_IMPORT_GUIDE_SHEET);

  const rawBuffer = XLSX.write(workbook, { bookType: "xlsx", type: "buffer" }) as Buffer;

  const lastRow = PO_IMPORT_DROPDOWN_LAST_ROW;
  const validations: WorksheetListValidation[] = [];

  if (master.suppliers.length > 0) {
    validations.push({
      sqref: `B2:B${lastRow}`,
      formula1: sheetFormulaRange(PO_IMPORT_SUPPLIERS_SHEET, master.suppliers.length + 1),
      allowBlank: false,
      promptTitle: "Kode Pemasok",
      prompt: "Pilih Kode Pemasok dari sheet Master Pemasok.",
      errorTitle: "Pemasok tidak valid",
      error: "Pilih Kode Pemasok yang tersedia di sheet Master Pemasok.",
    });
  }

  if (master.items.length > 0) {
    validations.push({
      sqref: `C2:C${lastRow}`,
      formula1: sheetFormulaRange(PO_IMPORT_ITEMS_SHEET, master.items.length + 1),
      allowBlank: false,
      promptTitle: "SKU Barang",
      prompt: "Pilih SKU Barang dari sheet Master Barang.",
      errorTitle: "Barang tidak valid",
      error: "Pilih SKU Barang yang tersedia di sheet Master Barang.",
    });
  }

  if (master.variants.length > 0) {
    validations.push({
      sqref: `D2:D${lastRow}`,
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
      sqref: `G2:G${lastRow}`,
      formula1: sheetFormulaRange(PO_IMPORT_UOMS_SHEET, master.uoms.length + 1),
      allowBlank: true,
      promptTitle: "Satuan",
      prompt: "Pilih Kode Satuan dari sheet Master Satuan (kosong = satuan bawaan barang).",
      errorTitle: "Satuan tidak valid",
      error: "Pilih Kode Satuan yang tersedia di sheet Master Satuan.",
    });
  }

  validations.push({
    sqref: `H2:H${lastRow}`,
    formula1: `"Ya,Tidak"`,
    allowBlank: true,
    promptTitle: "Termasuk PPN",
    prompt: "Pilih Ya atau Tidak (kosong = Ya).",
    errorTitle: "Pilihan tidak valid",
    error: "Pilih Ya atau Tidak.",
  });

  return injectWorksheetDataValidations(rawBuffer, "xl/worksheets/sheet1.xml", validations);
}
