import * as XLSX from "xlsx";
import {
  enhanceTemplateWorkbook,
  STYLE_INDEX,
  type SheetEnhancement,
  type WorksheetListValidation,
} from "@/lib/purchase-orders/import/xlsx-dropdowns";
import {
  ITEM_IMPORT_CATEGORIES_SHEET,
  ITEM_IMPORT_COLORS_SHEET,
  ITEM_IMPORT_COLUMNS,
  ITEM_IMPORT_EXAMPLE_SHEET,
  ITEM_IMPORT_GUIDE_SHEET,
  ITEM_IMPORT_ITEMS_SHEET,
  ITEM_IMPORT_LAST_ROW,
  ITEM_IMPORT_SHEET,
  ITEM_IMPORT_SIZE_CHARTS_SHEET,
  ITEM_IMPORT_TYPE_LABEL,
  ITEM_IMPORT_TYPES_SHEET,
  ITEM_IMPORT_UOMS_SHEET,
  type ItemImportColumnKey,
  type ItemTemplateMasterData,
} from "./types";

const HELP: Record<ItemImportColumnKey, string> = {
  artikel: "SKU barang, harus belum ada di sheet Master Barang. Baris dengan Artikel yang sama menjadi SATU barang dengan beberapa varian.",
  nama: "Nama barang. Harus sama di semua baris satu Artikel.",
  namaEn: "Nama dalam bahasa Inggris. Kosong = sama dengan Nama.",
  jenis: "Pilih dari dropdown: Kain, Aksesoris, atau Barang Jadi.",
  kategori: "Pilih dari dropdown (sheet Master Kategori). Kode kategori juga diterima.",
  satuan: "Pilih dari dropdown (sheet Master Satuan), misalnya PCS atau YD. Satuan yang belum ada harus ditambahkan dulu di sistem.",
  hargaJual: "Angka dalam Rupiah tanpa Rp dan tanpa titik ribuan, misalnya 250000.",
  warna: "Atribut varian. Untuk Barang Jadi harus ada di sheet Master Warna; untuk Kain dan Aksesoris bebas.",
  ukuran: "Atribut varian, misalnya S, M, L atau 3-4.",
  skuVarian: "Kosong = dibuat otomatis dari Artikel, Warna dan Ukuran (misalnya KMJ-001-MERAH-M). Jika diisi, harus diawali Artikel atau kode Kategori; jika tidak, SKU akan diubah.",
  barcode: "Barcode varian. Hanya untuk baris yang punya Warna atau Ukuran.",
  deskripsi: "Keterangan barang, maksimal 191 karakter.",
  titikPesanUlang: "Batas stok untuk pesan ulang. Kosong = 0.",
  batasLebihTerima: "Jumlah yang boleh diterima melebihi pesanan, dalam satuan barang. Kosong = 0.",
  toleransiPersen: "Batas lebih terima dalam persen dari jumlah pesanan, 0 sampai 100.",
  pantone: "Kode Pantone TCX, misalnya 17-4017.",
  kgPerRoll: "Berat satu roll. Hanya untuk barang bersatuan KG.",
  markup: "Untuk rekomendasi harga saja, 0 sampai 999,99. Isi Markup ATAU Margin, tidak keduanya. Kosong = bawaan sistem.",
  margin: "Untuk rekomendasi harga saja, 0 sampai 99,99. Isi Markup ATAU Margin, tidak keduanya. Kosong = bawaan sistem.",
  biayaTambahan: "Bantalan margin per pcs dalam Rupiah, untuk rekomendasi harga saja. Kosong = bawaan sistem.",
  bahan: "Info produk untuk pembeli, misalnya Katun combed 30s.",
  caraRawat: "Info produk untuk pembeli, maksimal 2000 karakter.",
  tabelUkuran: "Pilih dari dropdown (sheet Master Tabel Ukuran). Kosong = ikut bawaan kategori.",
};

const SCOPE_NOTE = {
  ALL: "",
  MATERIAL: " Hanya untuk Kain dan Aksesoris; kosongkan untuk Barang Jadi.",
  FINISHED: " Hanya untuk Barang Jadi; kosongkan untuk Kain dan Aksesoris.",
} as const;

const GUIDE_NOTES: string[][] = [
  ["Tanda bintang (*)", "", "Kolom bertanda bintang (*) dengan header biru tua di sheet Produk wajib diisi. Sel berwarna biru muda memiliki dropdown langsung dari data master."],
  ["Barang tanpa varian", "", "Isi satu baris saja dan kosongkan Warna, Ukuran, SKU Varian dan Barcode. Contohnya ada di sheet Contoh."],
  ["Barang dengan varian", "", "Isi satu baris per varian. Setiap baris harus punya Warna atau Ukuran, dan kolom yang dipakai harus terisi di semua baris satu Artikel. Kolom selain varian harus sama di semua baris."],
  ["Data referensi ketat", "", "Kategori, Satuan, Warna, Kode Pantone dan Tabel Ukuran harus sudah ada di sistem. Import Excel tidak pernah membuat data master lain selain barang."],
  ["Angka", "", "Tanpa titik ribuan. Lebih dari 2 angka di belakang koma dibulatkan otomatis menjadi 2."],
  ["Validasi dulu, buat per barang", "", "Semua error harus diperbaiki sebelum tombol Buat aktif. Saat membuat, setiap barang diproses sendiri — yang gagal ditandai dengan alasan, yang berhasil tetap tersimpan."],
];

const EXAMPLE_ROWS: Array<Partial<Record<ItemImportColumnKey, string | number>>> = [
  { artikel: "NYLON COTTON VULCAN", nama: "NYLON COTTON VULCAN", jenis: "Kain", satuan: "YD", toleransiPersen: 5, pantone: "17-4017" },
  { artikel: "ZIPPER-580-6IN", nama: "ZIPPER METAL 580 6IN", jenis: "Aksesoris", satuan: "PCS", titikPesanUlang: 500 },
  ...(["Merah", "Biru"] as const).flatMap((warna) =>
    (["M", "L"] as const).map((ukuran) => ({
      artikel: "KMJ-001",
      nama: "Kemeja Batik Parang",
      namaEn: "Parang Batik Shirt",
      jenis: "Barang Jadi",
      satuan: "PCS",
      hargaJual: 250000,
      warna,
      ukuran,
      bahan: "Katun",
    })),
  ),
  { artikel: "SYL-001", nama: "Syal Tenun", jenis: "Barang Jadi", satuan: "PCS", hargaJual: 90000 },
];

const HEADERS = ITEM_IMPORT_COLUMNS.map((c) => (c.required ? `${c.header} *` : c.header));
const WIDE = new Set<ItemImportColumnKey>(["artikel", "nama", "namaEn", "skuVarian", "deskripsi", "caraRawat"]);
const COLUMN_WIDTHS = ITEM_IMPORT_COLUMNS.map((c, i) => ({ wch: WIDE.has(c.key) ? 28 : Math.max(14, HEADERS[i].length + 3) }));

function columnLetter(key: ItemImportColumnKey): string {
  return XLSX.utils.encode_col(ITEM_IMPORT_COLUMNS.findIndex((c) => c.key === key));
}

/** Every master sheet, in tab order. `dropdownFor` is the Produk column that lists its column A. */
function masterSheets(master: ItemTemplateMasterData): Array<{
  name: string;
  rows: unknown[][];
  widths: number[];
  dropdownFor?: ItemImportColumnKey;
  /** Why a value outside the list can still be right: Excel then warns with this text instead of refusing. */
  otherAllowed?: string;
}> {
  return [
    {
      name: ITEM_IMPORT_TYPES_SHEET,
      rows: [["Jenis"], ...Object.values(ITEM_IMPORT_TYPE_LABEL).map((label) => [label])],
      widths: [24],
      dropdownFor: "jenis",
    },
    {
      name: ITEM_IMPORT_CATEGORIES_SHEET,
      rows: [["Nama Kategori", "Kode Kategori"], ...master.categories.map((c) => [c.name, c.code ?? ""])],
      widths: [34, 18],
      dropdownFor: "kategori",
      otherAllowed: "Kode kategori juga diterima.",
    },
    {
      name: ITEM_IMPORT_UOMS_SHEET,
      rows: [["Kode Satuan", "Nama Satuan"], ...master.uoms.map((u) => [u.code, u.nameId])],
      widths: [16, 30],
      dropdownFor: "satuan",
    },
    {
      name: ITEM_IMPORT_COLORS_SHEET,
      rows: [["Warna", "Ejaan Lain"], ...master.colors.map((c) => [c.name, c.aliases.join(", ")])],
      widths: [28, 50],
      dropdownFor: "warna",
      // Kain and Aksesoris take any colour text, and a finished good may use an alias.
      otherAllowed: "Untuk Barang Jadi, warnanya harus sudah terdaftar.",
    },
    {
      name: ITEM_IMPORT_SIZE_CHARTS_SHEET,
      rows: [["Tabel Ukuran"], ...master.sizeCharts.map((s) => [s.name])],
      widths: [34],
      dropdownFor: "tabelUkuran",
    },
    {
      name: ITEM_IMPORT_ITEMS_SHEET,
      rows: [
        ["SKU Barang", "Nama Barang", "Jenis", "Satuan"],
        ...master.items.map((i) => [i.sku, i.nameId, ITEM_IMPORT_TYPE_LABEL[i.type], i.uomCode]),
      ],
      widths: [28, 60, 16, 12],
    },
  ];
}

export function buildItemImportTemplate(master: ItemTemplateMasterData): Buffer {
  const workbook = XLSX.utils.book_new();
  const enhancements: SheetEnhancement[] = [];
  /** Sheets are written as sheet1.xml, sheet2.xml, … in the order they are appended. */
  const append = (name: string, rows: unknown[][], widths: Array<{ wch: number }>, style: Omit<SheetEnhancement, "worksheetPath">) => {
    const sheet = XLSX.utils.aoa_to_sheet(rows);
    sheet["!cols"] = widths;
    XLSX.utils.book_append_sheet(workbook, sheet, name);
    enhancements.push({ tabSelected: false, freezeTopRow: true, ...style, worksheetPath: `xl/worksheets/sheet${enhancements.length + 1}.xml` });
  };

  const sheets = masterSheets(master);
  const dropdowns = new Map(sheets.flatMap((s) => (s.dropdownFor ? [[s.dropdownFor, s] as const] : [])));
  const headerStylesByCol = Object.fromEntries(
    ITEM_IMPORT_COLUMNS.map((c) => [columnLetter(c.key), c.required ? STYLE_INDEX.HEADER_REQUIRED : STYLE_INDEX.HEADER_OPTIONAL]),
  );

  const guide = [
    ["Kolom", "Wajib", "Keterangan"],
    ...ITEM_IMPORT_COLUMNS.map((c, i) => [HEADERS[i], c.required ? "Ya" : "Tidak", `${HELP[c.key]}${SCOPE_NOTE[c.scope]}`]),
    ["", "", ""],
    ...GUIDE_NOTES,
  ];
  append(ITEM_IMPORT_GUIDE_SHEET, guide, [{ wch: 30 }, { wch: 10 }, { wch: 100 }], {
    tabSelected: true,
    headerRowHeight: 28,
    defaultHeaderStyle: STYLE_INDEX.HEADER_REQUIRED,
    dataRowStyleByCol: { A: STYLE_INDEX.GUIDE_LABEL },
    defaultDataStyle: STYLE_INDEX.GUIDE_TEXT,
    highlightRows: GUIDE_NOTES.map((_, i) => guide.length - GUIDE_NOTES.length + i + 1),
    highlightRowStyle: STYLE_INDEX.GUIDE_CALLOUT,
  });

  const validations: WorksheetListValidation[] = [];
  for (const [key, s] of dropdowns) {
    const count = s.rows.length - 1;
    if (count === 0) continue;
    const column = ITEM_IMPORT_COLUMNS.find((c) => c.key === key);
    validations.push({
      sqref: `${columnLetter(key)}2:${columnLetter(key)}${ITEM_IMPORT_LAST_ROW}`,
      formula1: `'${s.name}'!$A$2:$A$${count + 1}`,
      allowBlank: !column?.required,
      errorStyle: s.otherAllowed ? "warning" : "stop",
      promptTitle: column?.header,
      prompt: `Pilih dari sheet ${s.name}.`,
      errorTitle: `${column?.header} tidak ada di daftar`,
      error: s.otherAllowed
        ? `Nilai ini tidak ada di sheet ${s.name}. ${s.otherAllowed}`
        : `Pilih nilai yang tersedia di sheet ${s.name}.`,
    });
  }

  append(ITEM_IMPORT_SHEET, [HEADERS], COLUMN_WIDTHS, {
    headerRowHeight: 32,
    headerStylesByCol,
    defaultHeaderStyle: STYLE_INDEX.HEADER_OPTIONAL,
    // Styled down to the last row: only a text-formatted cell keeps `3-4` or a long barcode as typed.
    emptyGrid: {
      fromRow: 2,
      toRow: ITEM_IMPORT_LAST_ROW,
      rowHeight: 20,
      cols: ITEM_IMPORT_COLUMNS.map((c) => ({
        col: columnLetter(c.key),
        style:
          c.kind === "amount"
            ? STYLE_INDEX.PO_INPUT
            : dropdowns.has(c.key)
              ? STYLE_INDEX.TEXT_DROPDOWN
              : STYLE_INDEX.TEXT_INPUT,
      })),
    },
    validations,
  });

  append(
    ITEM_IMPORT_EXAMPLE_SHEET,
    [HEADERS, ...EXAMPLE_ROWS.map((r) => ITEM_IMPORT_COLUMNS.map((c) => r[c.key] ?? ""))],
    COLUMN_WIDTHS,
    { headerRowHeight: 32, headerStylesByCol, defaultDataStyle: STYLE_INDEX.MASTER_CELL },
  );

  for (const s of sheets) {
    append(s.name, s.rows, s.widths.map((wch) => ({ wch })), {
      headerRowHeight: 26,
      defaultHeaderStyle: STYLE_INDEX.HEADER_OPTIONAL,
      defaultDataStyle: STYLE_INDEX.MASTER_CELL,
      autoFilterRef: `A1:${XLSX.utils.encode_col(s.widths.length - 1)}${s.rows.length}`,
    });
  }

  return enhanceTemplateWorkbook(XLSX.write(workbook, { bookType: "xlsx", type: "buffer" }) as Buffer, enhancements);
}
