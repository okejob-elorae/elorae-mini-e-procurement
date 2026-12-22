import type { EntriBantuan } from "../jenis";

export const ENTRI: EntriBantuan[] = [
  {
    rute: "/backoffice/forecast",
    bagian: "production",
    judul: { kunci: "forecast.title" },
    isi: [
      { kunci: "forecast.subtitle" },
      "Forecast dihitung per artikel dari data penjualan marketplace yang diimpor di Impor data penjualan, untuk tahun yang dipilih di kanan atas. Pengaturan lookback, faktor pertumbuhan, dan peluruhan bobot disimpan per tahun.",
      "Tahun yang bisa dipilih: dua tahun ke belakang sampai dua tahun ke depan. Mulai Juli (WIB) halaman ini langsung membuka tahun depan, karena saat itulah produksi tahun depan direncanakan.",
      "Jalankan forecast mati selama belum ada data penjualan sama sekali. Dengan data kurang dari 12 bulan forecast tetap bisa dijalankan, tetapi pola musimannya belum terbaca.",
      "Melihat cukup dengan izin melihat forecast; mengubah pengaturan, menjalankan forecast, dan mengimpor data butuh izin mengelola forecast.",
    ],
    kartu: [
      {
        judul: { kunci: "forecast.tabs.abc" },
        isi: "Artikel dikelompokkan menurut omzet (A tinggi, B sedang, C rendah) dan kestabilan permintaannya (X stabil, Y berubah-ubah, Z tidak menentu). Setiap kotak memuat saran singkat; klik kotaknya untuk melihat artikelnya.",
      },
      { judul: { kunci: "forecast.bridge.title" }, isi: { kunci: "forecast.bridge.catatan" } },
    ],
  },
  {
    rute: "/backoffice/forecast/import",
    bagian: "production",
    judul: { kunci: "forecast.import.judulKalimat" },
    isi: [
      "Tempat mengunggah berkas penjualan Shopee atau TikTok (.xlsx) per bulan sebagai bahan forecast. Hanya baris pesanan selesai yang disimpan; baris dengan channel, ID pesanan, dan SKU yang sama dengan impor sebelumnya dilewati.",
      "Satu channel dan satu bulan hanya bisa diimpor sekali. Untuk mengimpor ulang, hapus dulu impor lamanya di Riwayat Impor. Halaman ini butuh izin mengelola forecast.",
    ],
    kartu: [
      {
        judul: { kunci: "forecast.import.coverage" },
        isi: "Bulan mana saja yang sudah punya data per channel. Analisis musiman butuh minimal 12 bulan data.",
      },
    ],
  },
  {
    rute: "/backoffice/forecast/reconciliation",
    bagian: "production",
    judul: { kunci: "forecast.reconciliation.title" },
    isi: [
      { kunci: "forecast.reconciliation.subtitle" },
      { kunci: "forecast.reconciliation.stockDisclaimer" },
      "Halaman ini dibuka dari Forecast; tombol kembali menuju Forecast. Bila belum ada data penjualan yang diimpor, halaman menawarkan tombol ke Impor data penjualan.",
    ],
    kartu: [{ judul: { kunci: "forecast.reconciliation.unmappedTitle" }, isi: { kunci: "forecast.reconciliation.unmappedHint" } }],
  },
  {
    rute: "/backoffice/production/planning",
    bagian: "production",
    judul: { kunci: "planning.title" },
    isi: [
      { kunci: "planning.subtitleKalimat" },
      "Satu plan per tahun, diisi lewat tab Isi grid atau diimpor dari Excel dengan template yang bisa diunduh. Plan berstatus draf sampai diaktifkan; perintah kerja dibuat dari tab Pembagian jahitan setelah plan aktif.",
      "Membuat dan mengubah plan butuh izin mengelola plan kerja. Mengunci dan membuka kunci plan juga memakai izin itu (sama seperti Aktifkan dan Buka kembali ke draf); plan yang terkunci tidak bisa diubah, tetapi perintah kerja tetap bisa dibuat.",
      "Tahun plan baru dibuat lewat tombol Tambah tahun. Usulan tahunnya sama dengan tahun bawaan Forecast (mulai Juli tahun depan), dan tahun yang sudah punya plan dilewati. Tahun yang sedang dibuka tersimpan di alamat halaman (?tahun=), jadi tautannya bisa dibagikan.",
      "Buat perintah kerja dari satu tahap butuh vendor CMT dan varian SKU di tahap itu, dan barang jadi bervarian di kategorinya. Bila berhasil, halaman pindah ke perintah kerja yang baru; bila tidak, alasannya disebut.",
      "Bulan target dan varian setiap tahap dipilih langsung di baris tahapnya. Bulan target menentukan di bulan mana tahap muncul di tab Kalender, dan varian dipilih dari varian barang jadi yang terhubung ke jenis itu — tanpa varian, \"Buat WO\" dari tahap ditolak. Sesudah plan diaktifkan atau dikunci, bulan, varian, dan penjahit tahap masih bisa diubah (nama dan qty tidak), tetapi varian dikunci selama tahap punya WO aktif.",
      "Tautan Ruang kerja di baris tahap membuka jadwal proses, dokumen (SPK dan PO), dan kebutuhan bahan tahap itu. Lencana di sampingnya meringkas jadwalnya: belum dijadwalkan, berapa proses selesai, berapa yang terlambat.",
    ],
    kartu: [
      { judul: { kunci: "planning.tabs.jahitan" }, isi: { kunci: "planning.cmt.subtitle" } },
      {
        judul: { kunci: "jadwalProduksi.plan.tabKalender" },
        isi: [
          "Tab Kalender menampilkan dua belas bulan tahun plan: banyaknya tahap dan qty per bulan target, langkah jadwal yang terlambat, serta tahap yang belum punya jadwal atau PO — tahap tanpa bulan target tidak ikut terhitung.",
          "Klik satu bulan untuk melihat tahapnya beserta ringkasan jadwal, WO, dan PO, lalu buka ruang kerja tahap untuk mengatur jadwal prosesnya. Tab dan bulan yang dibuka tersimpan di alamat halaman (?tab=kalender&bulan=), jadi bisa dibagikan.",
          "Kolom PO menyebut nomor setiap PO tahap itu yang tidak batal; klik nomornya untuk membuka PO. Tahap yang belum punya PO sama sekali diberi latar kuning lembut dan lencana Belum ada PO, supaya batch yang bahannya belum dipesan terlihat sekilas. Kolom PO dan penanda ini hanya tampil bagi yang boleh melihat PO.",
        ],
      },
      {
        judul: { kunci: "planning.tabs.dashboard" },
        isi: [
          "Dasbor membandingkan target plan dengan yang sudah terpenuhi, per jenis dan per bulan.",
          "Sudah ada PO = jumlah qty tahap yang punya paling sedikit satu PO yang tidak batal, per jenis (jenis induk menjumlah semua turunannya), ditaruh di samping Terpenuhi. Kartu Sudah ada PO di atas menjumlah seluruh plan dan menyebut persennya terhadap total plan. Definisi \"punya PO\" sama dengan penanda Belum ada PO di tab Kalender. Angka ini hanya tampil bagi yang boleh melihat PO.",
        ],
      },
    ],
  },
  {
    rute: "/backoffice/production/planning/tahap/[id]",
    bagian: "production",
    judul: "Ruang kerja tahap",
    isi: [
      "Ruang kerja satu tahap Plan Kerja, yaitu satu batch jahit: jadwal proses bertanggal, SPK dan PO tahap, dan kebutuhan bahannya. Dibuka dari tautan Ruang kerja di baris tahap, dari tab Kalender Plan Kerja, atau dari Follow-up produksi.",
      "Kepala halaman menyebut jenis, barang dan varian, qty, bulan target, penjahit, status plan, dan ringkasan jadwal: berapa proses selesai, berapa yang terlambat, dan perkiraan tanggal selesai.",
      "Jadwal tetap boleh diubah walau plan sudah aktif atau terkunci, karena jadwal adalah pekerjaan yang sedang berjalan. Melihat butuh izin melihat plan kerja; mengubah jadwal butuh izin mengelola plan kerja. SPK hanya tampil bagi yang boleh melihat perintah kerja, dan PO hanya bagi yang boleh melihat PO.",
    ],
    kartu: [
      {
        judul: "Jadwal proses",
        isi: [
          "Proses berurutan dengan pemasoknya, lama dalam hari kerja, tanggal target, dan tanggal selesai. Tanggal target dihitung dalam hari kerja produksi: hari libur mingguan dan tanggal merah di Lead Time → Hari kerja & libur dilewati, dan hari mulai tidak ikut dihitung.",
          "Proses bisa ditambah manual, diubah, dipindah naik atau turun, dan dihapus. Setiap perubahan menyusun ulang tanggal semua proses di tahap itu.",
          "Urutan juga bisa diubah dengan menyeret pegangan ⠿ di depan nomor proses, dengan mouse atau jari. Selama diseret, garis menunjukkan posisi jatuhnya, tanggal target yang akan berubah tampil di kolom Target, dan perkiraan selesai tahap tampil di atas tabel — dihitung dengan hari kerja yang sama dengan saat disimpan. Lepas untuk menyimpan; Esc membatalkan. Tombol panah naik/turun tetap ada untuk papan ketik.",
          "Tombol WhatsApp di samping pemasok membuka percakapan dengan pesan siap kirim yang menyebut proses, tahap, dan tanggal targetnya.",
        ],
      },
      {
        judul: "Tarik dari Lead Time",
        isi: [
          "Mengambil proses dari rantai Lead Time pemasok. Pemasok dipilih berurutan dan boleh lebih dari satu, misalnya pabrik kain, lalu penjahit, lalu sablon; langkah tiap pemasok bisa dicentang satu per satu. Lama proses per qty dihitung sebanding qty tahap.",
          "Maju: isi tanggal mulai, tanggal target dihitung ke depan. Mundur: isi tenggat, tanggal mulai dihitung mundur dari tenggat itu.",
          "Tambah menyambung proses baru di akhir jadwal. Ganti mengganti seluruh jadwal, dan ditolak bila sudah ada proses yang sedang dikerjakan atau selesai. Tanggal hasilnya tampil sebagai pratinjau sebelum disimpan.",
        ],
      },
      {
        judul: "Status dan tanggal selesai",
        isi: [
          "Status proses: Belum, Proses, Selesai. Menandai Selesai meminta tanggal selesai sebenarnya, bawaan hari ini dan tidak boleh sesudah hari ini.",
          "Proses sesudahnya bergeser mengikuti tanggal selesai itu: selesai lebih cepat menarik maju, selesai lebih lambat mendorong mundur. Status Proses tidak menggeser apa pun.",
          "Proses yang belum selesai ditandai terlambat baru sesudah hari targetnya lewat.",
        ],
      },
      {
        judul: "Dokumen",
        isi: "SPK: tombol Buat WO dari tahap ini, atau tautan ke SPK yang sudah ada. PO tahap: semua PO yang dibuat untuk tahap ini (kain, aksesoris, sablon); Buat PO membuka formulir PO yang sudah terhubung ke tahap ini.",
      },
      {
        judul: "Kebutuhan bahan",
        isi: [
          "Kebutuhan tiap bahan = aturan konsumsi barang jadi tahap ini × qty tahap, ditambah susut. Di-PO dan diterima menjumlah baris PO tahap yang tidak batal untuk bahan itu, jadi terlihat bahan mana yang masih kurang, pas, atau lebih. Kosong bila tahap belum punya barang jadi.",
          "Buat PO di baris bahan yang kurang membuka formulir PO baru untuk tahap ini dengan bahan itu dan qty kekurangannya sudah terisi; Buat PO semua yang kurang mengisi semua bahan yang kurang sekaligus. Catatan PO terisi \"Produksi <tahap> · <jenis>\". Tombolnya hanya ada bagi yang boleh melihat dan membuat PO.",
        ],
      },
    ],
  },
  {
    rute: "/backoffice/production/follow-up",
    bagian: "production",
    judul: { kunci: "jadwalProduksi.followUp.judul" },
    isi: [
      "Proses jadwal produksi yang belum selesai dari semua tahap, untuk ditanyakan ke pemasok setiap hari. Prosesnya berasal dari jadwal yang disusun di ruang kerja tahap.",
      "Tab Hari ini berisi proses yang targetnya hari ini; Terlambat, yang targetnya sudah lewat; Minggu ini, dari hari ini sampai enam hari ke depan; Semua, seluruh proses yang belum selesai. Angka di tab memakai saringan pemasok yang sama.",
      "Baris Beranda \"Proses produksi terlambat\" dan \"Proses produksi jatuh tempo hari ini\" membuka tab yang sama, dan angkanya dihitung dengan definisi yang sama.",
      "Tab, pemasok, halaman, tampilan, dan bulan kalender tersimpan di alamat halaman, jadi daftar yang tersaring bisa dibagikan.",
      "Melihat cukup dengan izin melihat plan kerja; mengubah status butuh izin mengelola plan kerja.",
    ],
    kartu: [
      {
        judul: { kunci: "jadwalProduksi.followUp.tampilan.daftar" },
        isi: "Satu baris per proses: tanggal target dan berapa hari lagi atau sudah lewat, lama proses dalam hari kerja, tahap beserta jenis, qty, dan tahun plan, pemasok, serta status. Nama tahap membuka ruang kerja tahap. Lima puluh baris per halaman, urut tanggal target.",
      },
      {
        judul: { kunci: "jadwalProduksi.followUp.tampilan.kalender" },
        isi: "Proses diletakkan pada tanggal targetnya, satu chip per proses, termasuk yang sudah selesai (dicoret). Merah berarti terlambat, kuning hari ini, biru mendatang, hijau selesai. Hari libur mingguan dan tanggal merah dari Lead Time diberi latar redup. Klik chip untuk mengubah status prosesnya.",
      },
      {
        judul: "WhatsApp ke pemasok",
        isi: "Tombol WhatsApp membuka percakapan dengan pemasok berisi pesan siap kirim yang menyebut proses, tahap, dan tanggal targetnya, selalu dalam bahasa Indonesia. Tombolnya hanya muncul bila nomor pemasok adalah nomor HP. Anda sendiri yang menekan kirim.",
      },
      {
        judul: { kunci: "jadwalProduksi.followUp.ubahStatus" },
        isi: "Belum, Proses, atau Selesai. Selesai meminta tanggal selesai sebenarnya, bawaan hari ini dan tidak boleh sesudah hari ini. Tanggal itu menggeser target proses sesudahnya di tahap yang sama; status Proses tidak menggeser apa pun.",
      },
    ],
  },
  {
    rute: "/backoffice/production/colors",
    bagian: "production",
    judul: { kunci: "navigation.navProductionColors" },
    isi: [
      { kunci: "productionColors.subtitle" },
      "Tab Semua warna untuk mencari dan menyaring warna, Buku Warna menampilkan warna sesuai halaman fan deck Pantone, Favorit berisi warna yang Anda tandai dengan ikon hati, dan Analisis Foto mencocokkan warna dari gambar yang diunggah ke warna Pantone terdekat.",
    ],
  },
  {
    rute: "/backoffice/production/palette",
    bagian: "production",
    judul: { kunci: "productionPalette.title" },
    isi: [
      { kunci: "productionPalette.description" },
      "Dengan warna kain dinyalakan, palet menjadi palet sablon: tintanya disusun di atas kain itu. Membuka halaman cukup dengan izin melihat warna produksi; menyimpan palet dan daftar tinta dasar butuh izin mengelola warna produksi.",
    ],
    kartu: [
      { judul: { kunci: "productionPalette.bestSellers.title" }, isi: { kunci: "productionPalette.bestSellers.description" } },
      {
        judul: { kunci: "productionPalette.wheelTitle" },
        isi: [
          { kunci: "productionPalette.dragHint" },
          { kunci: "productionPalette.customHint" },
          { kunci: "productionPalette.inkDragHint" },
          { kunci: "productionPalette.inkDragHintLinked" },
          "Aturan harmoni: Analog (warna bertetangga), Monokromatik (satu rona), Triadik (tiga rona berjarak sama), Komplementer (warna dan lawannya), Komplementer terbelah, Persegi (empat rona), Majemuk, Gradasi terang-gelap, dan Bebas (setiap warna digeser sendiri).",
        ],
      },
      {
        judul: { kunci: "productionPalette.imageTitle" },
        isi: [
          { kunci: "productionPalette.imageDescription" },
          { kunci: "productionPalette.imagePrivacy" },
          { kunci: "productionPalette.imageAccuracy" },
        ],
      },
      { judul: { kunci: "productionPalette.design.title" }, isi: { kunci: "productionPalette.design.description" } },
      { judul: { kunci: "productionPalette.swatchesTitle" }, isi: { kunci: "productionPalette.swatchesHint" } },
      {
        judul: "CMYK dan Pantone di rincian warna",
        isi: [{ kunci: "productionPalette.cmykNote" }, { kunci: "productionPalette.pantoneNote" }],
      },
      { judul: { kunci: "productionPalette.inksTitle" }, isi: { kunci: "productionPalette.inksHint" } },
      { judul: { kunci: "productionPrint.printTitle" }, isi: { kunci: "productionPrint.printDescription" } },
      {
        judul: { kunci: "productionPalette.readabilityBook.title" },
        isi: "Setiap Pantone C ditampilkan sebagai tulisan di atas warna kain yang dipilih, dengan angka kontrasnya — makin besar makin mudah dibaca. Pilih satu warna untuk melihat contoh tulisannya.",
      },
      { judul: { kunci: "productionPrint.inksTitle" }, isi: { kunci: "productionPrint.inksDescription" } },
      { judul: { kunci: "productionPalette.contrastTitle" }, isi: { kunci: "productionPalette.contrastDescription" } },
      {
        judul: { kunci: "productionPalette.contrastTitleFabric" },
        isi: "Tiap tinta sebagai tulisan di atas warna kain. Angkanya rasio kontras; labelnya memakai skala sablon yang sama dengan di baris tinta, bukan WCAG.",
      },
    ],
  },
  {
    rute: "/backoffice/work-orders",
    bagian: "production",
    judul: { kunci: "workOrders.pageTitle" },
    isi: [
      { kunci: "workOrders.pageDescription" },
      "Pencarian mencari nomor perintah kerja, vendor, dan nama atau SKU barang jadi di seluruh data, bukan hanya halaman yang tampil. Saringan status, cari, dan \"Terlambat saja\" tersimpan di alamat halaman, jadi bisa dibagikan.",
      "Lencana \"Terlambat N hari\" muncul pada perintah kerja yang masih berjalan (diterbitkan, sedang diproduksi, atau sebagian) dan sudah lewat tanggal targetnya, dihitung per hari kalender WIB. Draf, selesai, dan batal tidak pernah terlambat.",
      "Menerbitkan dan membatalkan selalu lewat kotak konfirmasi. Pembatalan wajib memakai alasan, dan ditolak selama masih ada bahan di CMT: kembalikan bahannya dulu di rincian perintah kerja.",
    ],
  },
  {
    rute: "/backoffice/work-orders/new",
    bagian: "production",
    judul: { kunci: "workOrders.formulir.judulBaru" },
    isi: [
      { kunci: "workOrders.form.newDescription" },
      "Jumlah pcs bisa diisi dengan dua cara. \"Ketik jumlah pcs\" (bawaan): isi jumlah pcs langsung, lalu kebutuhan bahan utama dihitung dari BOM. \"Hitung dari bahan utama\": isi berapa bahan utama (kain) yang tersedia, lalu jumlah pcs dihitung dari konsumsi per pcs dan susutnya; sisa bahan yang tidak cukup untuk satu pcs ditampilkan.",
      "Barang jadi yang punya varian otomatis memakai mode \"SKU (per varian)\", supaya hasil produksinya masuk stok per ukuran. Mode \"Umum (pcs)\" tetap bisa dipilih untuk barang tanpa varian.",
      "Isi baris Jasa (jenis + pemasok + harga/pcs) sejak awal — ini yang nanti bisa ditagih di Tagihan vendor setelah barang jadi diterima. Baris pertama mengikuti vendor tujuan bahan bila belum diganti.",
      "Bila tombol Buat perintah kerja mati, kekurangan pertamanya menurut urutan isian ditulis di bawah tombol (mis. vendor belum dipilih, jasa belum lengkap, atau stok bahan kurang).",
    ],
    kartu: [
      { judul: { kunci: "workOrders.form.cardTitle" }, isi: { kunci: "workOrders.form.cardDescription" } },
      { judul: { kunci: "workOrders.form.materialPlanTitle" }, isi: { kunci: "workOrders.form.materialPlanDesc" } },
    ],
  },
  {
    rute: "/backoffice/work-orders/[id]",
    bagian: "production",
    judul: "Rincian perintah kerja",
    isi: [
      "Satu perintah kerja: kemajuan setoran, roll kain yang sudah keluar, bahan (rencana, keluar, kembali, masih di CMT), pengeluaran bahan, dan penerimaan barang jadi. Rekonsiliasi pemakaian dibuka dari tombol Rekonsiliasi di atas. Di tab Pengeluaran bahan, centang beberapa dokumen lalu Cetak Surat Jalan untuk menggabungkan kain dan aksesoris dalam satu surat jalan ke vendor.",
      "Angka setoran di kartu Kemajuan, di layar Terima barang jadi, di rekonsiliasi, dan di daftar perintah kerja dihitung dengan cara yang sama dari dokumen penerimaan: disetor (termasuk cacat), cacat, masuk stok (lolos QC), dan kurang = target − masuk stok. Bila catatan setoran lama tidak cocok dengan dokumennya, selisihnya disebut di bawah kartu.",
      "Kartu Jasa menampilkan jenis jasa dan harga per pcs. Tombol Buat tagihan vendor membuka formulir tagihan dengan sisa qty jasa yang sudah bisa ditagih (setelah terima barang jadi); bila ada beberapa pemasok, pilih dulu pemasoknya. Kartu Tagihan vendor di bawahnya menampilkan nomor tagihan, nomor invoice vendor, nama vendor, tanggal, item/langkah, dan statusnya (Ditagih / Dibayar sebagian / Lunas) — tanpa qty, nilai, atau tombol Bayar; klik nomor tagihan untuk membuka rinciannya. Sisa yang belum ditagih tetap terlihat di tombol Buat tagihan.",
      "WO mode custody (bawaan WO baru): kartu Hasil tahap mencatat serah terima atau laporan CMT antar vendor (barang setengah jadi inden — bukan stok gudang) dengan hasil Lolos, Reject, Hilang, atau Kerja ulang ke tahap sebelumnya. Qty lolos tahap = yang terbesar dari jumlah serah terima dan jumlah laporan CMT, bukan totalnya. Hasil yang salah dibatalkan dengan alasan (tidak dihapus), dan ditolak bila tahap sesudahnya jadi lebih banyak. Kartu Custody aksesoris menampilkan proyeksi sementara per pemasok × barang (keluar dikonfirmasi/belum, kembali, jatah, dibebaskan, ditagihkan). Pengeluaran aksesoris harus dikonfirmasi sebelum Tutup custody. Kekurangan yang dimaafkan dicatat sebagai pembebasan dengan alasan. Tutup tanpa sisa menutup custody; Tutup + nota debet (izin Putuskan nota debet aksesoris CMT) membuat nota debet yang dipotong di tagihan vendor berikutnya — tidak mengubah jumlah jasa langkah WO dan bukan piutang toko. Buka lagi custody (izin yang sama, dengan alasan) membatalkan nota debet yang belum dipotong.",
      "Perintah kerja draf bisa diubah, diterbitkan, atau dibatalkan dari sini. Setelah terbit, bahan dikeluarkan lewat Keluarkan bahan dan hasil jadi diterima lewat Terima barang jadi. Perintah kerja yang sudah selesai tidak bisa mengeluarkan bahan atau menerima barang jadi lagi. Pada WO custody yang sudah mengeluarkan aksesoris, selesai/batal ditolak sampai custody ditutup (semua dikonfirmasi + sisa dijelaskan), dan WO baru menjadi Selesai saat Tutup custody, bukan saat barang jadi diterima. Setelah custody ditutup, pengeluaran, pengembalian, hasil tahap, dan penerimaan barang jadi ditolak sampai custody dibuka lagi. Langkah WO tidak bisa diganti pemasok atau urutannya setelah ada hasil tahap atau pengeluaran per langkah.",
      "DRAFT boleh disimpan meski stok kurang (peringatan saja). Perintah kerja hanya memuat total kebutuhan kain; roll dipilih saat Keluarkan bahan. Terbitkan ditahan bila stok kain di gudang kurang dari total kebutuhannya — daftar kekurangannya muncul di dialog Terbitkan. Kekurangan aksesoris tidak menahan terbit; Request Item dibuat otomatis sesudah terbit tanpa menggandakan yang sudah ada PO-nya. Buat / Perbarui Request Item tetap ada untuk penyesuaian manual.",
      "Pembatalan butuh alasan dan hanya bisa selama belum ada penerimaan barang jadi dan tidak ada bahan yang masih di CMT. Bila masih ada, penolakannya menyebut bahan dan jumlahnya; kembalikan dulu lewat Kembalikan bahan.",
      { kunci: "workOrders.detail.additionalDesc" },
    ],
    kartu: [
      {
        judul: { kunci: "workOrders.allocationPerRoll" },
        isi: [{ kunci: "workOrders.notaKainPerRollDesc" }, { kunci: "workOrders.detail.rollStatusHint" }],
      },
      {
        judul: { kunci: "workOrders.detail.hppTitle" },
        isi: [
          { kunci: "workOrders.detail.hppDescription" },
          "Biaya tambahan di sini dihitung per pcs dan ikut HPP barang jadi yang diterima SESUDAH diisi (per pcs lolos QC), dicatat sebagai biaya yang masih harus dibayar. Mengubahnya tidak mengubah penerimaan yang sudah dicatat. Tidak ada markup per perintah kerja: rekomendasi harga jual ada di barangnya sendiri.",
        ],
      },
      {
        judul: { kunci: "workOrders.fgReceipts" },
        isi: "Kolom Nilai HPP: nilai persediaan barang jadi dari setoran itu. Di bawahnya rinciannya — bahan, tagihan jasa langkah perintah kerja (termasuk PPN yang dipungut pemasok), dan biaya tambahan. Bila Elorae PKP, PPN jasa tidak ikut HPP (dicatat sebagai PPN Masukan), jadi nilai HPP bisa lebih kecil dari jumlah rinciannya. Penerimaan yang dicatat sebelum ongkos jahit masuk HPP hanya menampilkan nilainya.",
      },
      {
        judul: "Bahan",
        isi: [
          "Per bahan: kebutuhan per pcs dari BOM (beserta susutnya), kebutuhan total seluruh perintah kerja (rencana), yang sudah dikeluarkan, yang sudah kembali ke gudang, dan yang masih di CMT. Angka keluar dan kembali dibaca dari dokumen pengeluaran dan pengembalian, bukan dari salinan di rencana.",
          "Kembalikan bahan: isi jumlah yang benar-benar kembali dari CMT (sisa potong, atau supaya perintah kerja bisa dibatalkan). Jumlahnya tidak boleh melebihi yang masih di CMT. Stok bahan di gudang bertambah dan dinilai pada harga saat bahan itu keluar ke perintah kerja ini, bukan harga gudang hari ini. Setiap pengembalian tercatat sebagai penyesuaian stok (nomor ADJ) bersumber pengembalian bahan perintah kerja, dan masuk riwayat di bawah tabel. Bila kartu stok tidak menyimpan nilai saat bahan keluar (data lama atau data yang dibuat di luar layar), harganya diambil dari dokumen pengeluaran bahan dan riwayatnya ditandai harga dokumen; bila dokumen itu pun tanpa harga, pengembalian ditolak sampai admin sistem membetulkan data dokumen itu.",
          "Nilai bahan yang sudah kembali tidak ikut dibebankan ke barang jadi yang diterima sesudahnya. Kain yang kembali masuk ke stok, tetapi tidak dikembalikan ke roll tertentu.",
          "Bila barang jadi sudah diterima, sebagian (atau seluruh) biaya bahan sudah masuk HPP barang jadi itu. Bahan yang kembali sesudahnya dinilai paling banyak sebesar biaya bahan yang belum dibebankan; sesudah penerimaan penutup nilainya 0, supaya nilai persediaan tidak terhitung dua kali. Pesan sesudah simpan menyebut bila nilainya dibatasi. Aturan ini sementara, menunggu keputusan pemilik.",
          "Menekan Simpan dua kali (atau mengulang sesudah sambungan putus) tanpa mengubah isian tidak mengembalikan bahan dua kali.",
        ],
      },
    ],
  },
  {
    rute: "/backoffice/work-orders/[id]/edit",
    bagian: "production",
    judul: { kunci: "workOrders.formulir.judulUbah" },
    isi: [
      "Hanya perintah kerja draf yang bisa diubah.",
      "Kartu Rencana bahan sama dengan formulir perintah kerja baru, termasuk pilihan \"Ketik jumlah pcs\" atau \"Hitung dari bahan utama\". Saat dibuka, cara isinya mengikuti angka yang tersimpan: perintah kerja yang dibuat dari jumlah pcs dibuka dengan jumlah pcs, yang dibuat dari jumlah bahan dibuka dengan jumlah bahannya, supaya menyimpan tanpa perubahan tidak menggeser angkanya.",
      "Baris Jasa wajib diisi (jenis + pemasok). Menyimpan menimpa seluruh baris jasa perintah kerja ini.",
      "Bila tombol simpan mati, kekurangan pertamanya ditulis di bawah tombol.",
      "Vendor di kepala perintah kerja boleh dikosongkan: sistem mengisinya otomatis dari langkah jasa pertama yang punya pemasok (label \"otomatis dari tahap\" hanya muncul selama header belum diubah tangan). Pemasok tiap langkah tetap sumber detail; daftar dan cetak menampilkan semua pemasok langkah dengan header sebagai ringkasan. Vendor yang sudah tercatat tetap ada di pilihan walaupun belum (atau tidak lagi) disetujui, ditandai \"belum disetujui\".",
    ],
    kartu: [
      { judul: { kunci: "workOrders.form.cardTitle" }, isi: { kunci: "workOrders.form.cardDescription" } },
      { judul: { kunci: "workOrders.form.materialPlanTitle" }, isi: { kunci: "workOrders.form.materialPlanDesc" } },
    ],
  },
  {
    rute: "/backoffice/work-orders/[id]/issue",
    bagian: "production",
    judul: { kunci: "workOrders.issueMaterials" },
    isi: [
      "Mengeluarkan kain dan/atau aksesoris dari gudang ke vendor untuk satu perintah kerja di satu formulir. Menyimpan tetap membuat dokumen pengeluaran terpisah per jenis (kain / aksesoris) supaya HPP dan register nota tetap benar. Roll kain dipilih di sini, bukan di perintah kerja: sistem mengisinya otomatis menurut qty, dan mengisi ulang bila qty berubah selama pilihannya belum Anda ubah. Cocokkan dengan kain yang benar-benar disiapkan gudang. Kain yang masih punya roll di gudang tidak bisa keluar tanpa roll terpilih; total roll minimal sama dengan qty kain yang dikeluarkan. Roll yang keluar tercatat di dokumen pengeluarannya dan tampil di tab Alokasi per roll pada rincian perintah kerja.",
      "Pada WO custody, pilih Penerima (vendor WO atau pemasok salah satu langkah). Qty aksesoris dibatasi jatah kumulatif untuk WO ini dari hasil tahap pembuka (BOM × qty lolos − yang sudah dikeluarkan ke semua pemasok WO + yang sudah dikembalikan); memilih penerima lain tidak menambah jatah. Penerima hanya menentukan siapa yang memegang aksesori di kartu Custody. Dua baris barang yang sama dihitung bersama. Melebihi jatah ditolak dengan menyebut barang dan kekurangannya. Baris tanpa tahap pembuka di BOM tetap mengikuti cara lama. Setelah keluar, konfirmasi penerimaan di kartu Custody sebelum Tutup. Tahap pembuka dan tahap pemakaian diatur di BOM barang jadi (kolom Boleh keluar setelah tahap / Terpakai di tahap).",
      "Bila simpan gagal (mis. sambungan putus), tekan Simpan lagi tanpa mengubah isian: pengeluaran yang sudah tercatat tidak dikeluarkan dua kali.",
      "Nilai bahan yang dicatat adalah nilai yang benar-benar keluar dari stok (jumlah × biaya rata-rata gudang saat itu), sama dengan kartu stok. Surat jalan ke CMT hanya memuat qty — tidak ada harga di formulir maupun di cetakan.",
    ],
    kartu: [
      { judul: { kunci: "workOrders.form.materialPlanTitle" }, isi: { kunci: "workOrders.plannedVsIssued" } },
      { judul: { kunci: "workOrders.issuePage.formTitle" }, isi: { kunci: "workOrders.issuePage.formDescription" } },
    ],
  },
  {
    rute: "/backoffice/work-orders/[id]/receive",
    bagian: "production",
    judul: { kunci: "workOrders.receive.title" },
    isi: [
      "Mencatat barang jadi yang disetor vendor untuk satu perintah kerja: yang lolos QC dan yang cacat, dirinci per varian.",
      "Jumlah disetor adalah SEMUA yang diserahkan CMT, termasuk yang cacat. Yang masuk stok = disetor − cacat. Contoh: CMT menyerahkan 30 bagus dan 2 cacat → isi disetor 32 dan cacat 2; masuk stok 30.",
      "Di atas formulir tampil target, yang sudah disetor (beserta cacatnya), yang masuk stok, dan kekurangannya — angka yang sama dengan rincian dan daftar perintah kerja. Kurang = target − masuk stok, karena barang cacat harus diganti. Setoran yang membuat masuk stok melebihi target tetap boleh dicatat (lebih produksi) dan diberi peringatan.",
      "Biaya bahan: setiap penerimaan memikul bagian sisa biaya bahan sebanding jumlah yang disetor terhadap sisa target; penerimaan yang menutup target memikul seluruh sisanya. Bahan yang sudah kembali ke gudang tidak ikut dibebankan. Pratinjau di layar memakai rumus yang sama dengan yang dicatat.",
      "Ongkos jahit (CMT) dan jasa langkah lain masuk HPP barang jadi: harga jasa per pcs setiap langkah perintah kerja dikalikan jumlah yang LOLOS QC (barang cacat tidak dibayar ke pemasok jasa). Langkah \"Belum termasuk PPN\" berarti pemasok menambahkan PPN di atas harga, sama dengan baris PO. Bila Elorae PKP, PPN jasa dicatat sebagai PPN Masukan dan HPP memikul nilai jasa tanpa PPN; bila belum PKP, PPN jasa ikut HPP. Biaya tambahan per pcs (kemasan, dll., di tab HPP perintah kerja) juga ikut, per pcs lolos.",
      "Jurnalnya: persediaan barang jadi bertambah sebesar HPP setoran; persediaan bahan berkurang sebesar bagian bahannya; tagihan jasa menjadi utang usaha kepada pemasok jasa; biaya tambahan dicatat sebagai biaya yang masih harus dibayar. Penerimaan yang dicatat sebelum aturan ini tidak diubah.",
      "Penerimaan barang jadi tidak pernah mengubah harga jual: harga jual diketik sendiri di formulir barang, yang menampilkan HPP terbaru dan rekomendasi harga di samping harga jual; HPP setiap penerimaan tercatat di tab Riwayat HPP barang (keputusan pemilik 2026-10-08 dan 2026-11-01).",
    ],
    kartu: [{ judul: { kunci: "workOrders.receive.cardTitle" }, isi: { kunci: "workOrders.receive.cardDescription" } }],
  },
  {
    rute: "/backoffice/work-orders/[id]/reconciliation",
    bagian: "production",
    judul: "Rekonsiliasi perintah kerja",
    isi: [
      "Membandingkan pemakaian material sebenarnya dengan rencananya untuk satu perintah kerja, beserta selisih biayanya. Hasilnya bisa dicetak atau disimpan sebagai PDF.",
      "Terpakai = bahan yang dikeluarkan dikurangi yang kembali ke gudang (Kembalikan bahan) dan yang diretur ke pemasok. Retur dihitung begitu diproses (stoknya keluar), termasuk yang sudah diselesaikan; retur draf belum dihitung.",
    ],
    kartu: [
      {
        judul: { kunci: "workOrders.recon.efficiency" },
        isi: "Nilai pemakaian teoretis dibagi nilai yang benar-benar terpakai. 100% berarti pas; di bawah 100% berarti boros (kain yang terpakai 154% lebih banyak dari teori menghasilkan sekitar 39%); di atas 100% berarti hemat. Kosong bila belum ada bahan terpakai.",
      },
      {
        judul: "Selisih per bahan",
        isi: [
          "Per bahan: kebutuhan total (rencana), yang dikirim ke CMT, yang dikembalikan, yang terpakai, dan pemakaian teoretis (barang jadi yang diterima × kebutuhan per pcs × susut), beserta selisih qty, persen, dan nilainya.",
          "Status: Sesuai (selisih dalam 1%), Lebih pakai, Di bawah teori, atau Belum dikirim (bahan belum keluar sama sekali, jadi bukan penghematan). Di layar selebar 1280 kolom rencana dan dikembalikan disembunyikan; keduanya tetap ada di cetakan.",
        ],
      },
    ],
  },
  {
    rute: "/backoffice/work-orders/nota-register",
    bagian: "production",
    judul: { kunci: "notaRegister.pageTitle" },
    isi: [
      { kunci: "notaRegister.pageSubtitle" },
      "Saring menurut vendor, tanggal, dan jenis bahan; saringan langsung berlaku dan tersimpan di alamat halaman. Tanggal \"sampai\" ikut dihitung sampai akhir harinya (WIB). Nomor perintah kerja di daftar membuka rinciannya, dan notanya dicetak dari tombol cetak di setiap baris.",
    ],
  },
];
