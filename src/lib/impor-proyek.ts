/**
 * Impor proyek dari Excel: template-nya dan pembacanya.
 *
 * Satu sheet = satu proyek yang AKAN berjalan. Bagian atas sheet berisi data
 * proyek (nama, cabang atau pembagian penanggung, tanggal, mark up bawaan),
 * di bawahnya tabel item. Realisasi tidak ikut: proyek yang diimpor belum
 * dibelanjakan, dan pembayarannya dicatat di aplikasi setelah Approved.
 *
 * Template dibuat dari basis data saat diunduh, supaya daftar cabang dan COA
 * di dropdown-nya selalu sama dengan yang ada di sistem. Pembacanya mencari
 * label dan judul kolom, bukan posisi sel, sehingga baris kosong yang
 * disisipkan di atas tabel tidak merusak impor.
 */

import ExcelJS, { type Worksheet } from 'exceljs';
import { cocokkanAkun, type AkunRingkas } from './impor-barang';
import { bacaTeksPembagian, normalScope, type Pembagian } from './proyek-bersama';

/* -------------------------------------------------------------- tata letak */

/** Sheet yang bukan proyek. */
export const BUKAN_PROYEK = /^(petunjuk|contoh|daftar)$/i;

const LABEL = {
  nama: 'Nama Proyek',
  cabang: 'Cabang',
  mulai: 'Tanggal Mulai',
  selesai: 'Target Selesai',
  markup: 'Mark Up Bawaan',
  catatan: 'Catatan',
} as const;

const JUDUL = {
  no: 'No',
  nama: 'Nama Item',
  qty: 'Qty',
  satuan: 'Satuan',
  harga: 'Harga Perkiraan (Rp)',
  markup: 'Mark Up %',
  anggaran: 'Anggaran (Rp)',
  tanggal: 'Rencana Dibayar',
  akun: 'Akun COA',
  catatan: 'Catatan',
} as const;

/** Judul yang juga diterima pembaca, untuk lembar yang judulnya sedikit berbeda. */
const JUDUL_LAIN: Record<keyof typeof JUDUL, string[]> = {
  no: ['no', 'no.'],
  nama: ['nama item', 'nama barang', 'item'],
  qty: ['qty', 'jumlah unit', 'kuantitas'],
  satuan: ['satuan'],
  harga: ['harga perkiraan (rp)', 'harga perkiraan', 'harga satuan', 'harga'],
  markup: ['mark up %', 'mark up', 'markup', 'markup %'],
  anggaran: ['anggaran (rp)', 'anggaran', 'jumlah'],
  tanggal: ['rencana dibayar', 'tanggal rencana', 'execution date'],
  akun: ['akun coa', 'coa', 'akun'],
  catatan: ['catatan', 'keterangan'],
};

const URUT_KOLOM = Object.keys(JUDUL) as (keyof typeof JUDUL)[];
const BARIS_JUDUL = 11;
const BARIS_ITEM = 100;

/* ---------------------------------------------------------------- template */

const WARNA = {
  hijau: 'FF2F6B55',
  abu: 'FF64748B',
  input: 'FFFFF7CC',
  rumus: 'FFF1F5F9',
  garis: 'FFCBD5E1',
  biru: 'FF0000FF',
  redup: 'FF64748B',
};
const isi = (argb: string): ExcelJS.Fill => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });
const garis: Partial<ExcelJS.Borders> = (() => {
  const s = { style: 'thin' as const, color: { argb: WARNA.garis } };
  return { top: s, left: s, bottom: s, right: s };
})();
const F = 'Arial';
const RP = '#,##0;-#,##0;"-"';
const PCT = '0%';
const TGL = 'dd/mm/yyyy';

export type DataTemplate = {
  cabang: { code: string; name: string }[];
  /** Pilihan pembagian bersama yang disodorkan, mis. "THU+IGYT 50%; THL+SKR 50%". */
  bersama: { teks: string; keterangan: string }[];
  /** "6180.05 Biaya Pemeliharaan Public Area". */
  akun: string[];
};

/** Isi satu sheet proyek. Isian null/kosong dibiarkan kosong untuk dilengkapi sendiri. */
export type ContohProyek = {
  nama: string; cabang: string; mulai: Date | null; selesai: Date | null; markup: number | null; catatan: string;
  item: {
    nama: string; qty: number; satuan?: string | null;
    /** Angka, atau rumus Excel tanpa "=" untuk harga yang dihitung dari baris lain. */
    harga: number | { formula: string };
    markup?: number; tanggal?: Date | null; akun: string; catatan?: string;
  }[];
};

function lembarProyek(ws: Worksheet, d: DataTemplate, contoh?: ContohProyek) {
  ws.views = [{ state: 'frozen', xSplit: 2, ySplit: BARIS_JUDUL, showGridLines: false }];
  const lebar = [6, 40, 8, 10, 18, 11, 17, 15, 46, 30];
  lebar.forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  ws.getColumn(1).width = 17; // kolom A juga memuat label bagian atas

  const judul = ws.getCell('A1');
  judul.value = 'RAB PROYEK';
  judul.font = { name: F, size: 14, bold: true, color: { argb: WARNA.hijau } };
  const ket = ws.getCell('A2');
  ket.value = 'Kuning = diisi. Abu-abu = dihitung sendiri. Satu sheet = satu proyek yang akan berjalan.';
  ket.font = { name: F, size: 9, italic: true, color: { argb: WARNA.redup } };

  const nCabang = d.cabang.length + d.bersama.length;
  const kepala: [number, string, string | null][] = [
    [4, LABEL.nama, null], [5, LABEL.cabang, null], [6, LABEL.mulai, TGL],
    [7, LABEL.selesai, TGL], [8, LABEL.markup, PCT], [9, LABEL.catatan, null],
  ];
  for (const [r, label, fmt] of kepala) {
    const l = ws.getCell(r, 1);
    l.value = label;
    l.font = { name: F, size: 10, bold: true };
    const v = ws.getCell(r, 2);
    v.fill = isi(WARNA.input);
    v.font = { name: F, size: 10, color: { argb: WARNA.biru } };
    v.border = garis;
    v.alignment = { horizontal: 'left' };
    if (fmt) v.numFmt = fmt;
  }
  const catatanKanan: [string, ExcelJS.CellValue][] = [
    ['C4', 'wajib'],
    ['C5', { formula: `IF(B5="","wajib: pilih kode cabang atau pembagian bersama",IFERROR(VLOOKUP(B5,Daftar!$A$2:$B$${nCabang + 1},2,FALSE),"ditanggung bersama"))` }],
    ['C6', 'wajib'],
    ['C8', 'mengisi Mark Up % tiap item; boleh diubah per item'],
  ];
  for (const [ref, v] of catatanKanan) {
    const c = ws.getCell(ref);
    c.value = v;
    c.font = { name: F, size: 9, italic: true, color: { argb: WARNA.redup } };
  }

  const a = BARIS_JUDUL + 1;
  const b = BARIS_JUDUL + BARIS_ITEM;
  const ringkas: [number, string, string, string][] = [
    [4, 'Total qty × harga', `SUMPRODUCT(N(+C${a}:C${b}),N(+E${a}:E${b}))`, RP],
    [5, 'Total mark up', 'I7-I4', RP],
    [6, 'Jumlah item', `COUNTIF(B${a}:B${b},"?*")`, '0'],
    [7, 'Total anggaran', `SUM(G${a}:G${b})`, RP],
  ];
  for (const [r, label, rumus, fmt] of ringkas) {
    const l = ws.getCell(r, 8);
    l.value = label;
    l.font = { name: F, size: 10, bold: r === 7 };
    const c = ws.getCell(r, 9);
    c.value = { formula: rumus };
    c.numFmt = fmt;
    c.font = { name: F, size: 10, bold: r === 7 };
    c.fill = isi(WARNA.rumus);
    c.border = garis;
  }

  const opsional = new Set<keyof typeof JUDUL>(['satuan', 'markup', 'tanggal', 'catatan']);
  const otomatis = new Set<keyof typeof JUDUL>(['no', 'anggaran']);
  const ketTabel = ws.getCell(10, 1);
  ketTabel.value = 'Judul hijau = wajib, abu-abu = opsional. Mark Up % terisi dari bawaan (boleh diubah per item); Rencana Dibayar kosong = Tanggal Mulai.';
  ketTabel.font = { name: F, size: 9, italic: true, color: { argb: WARNA.redup } };
  URUT_KOLOM.forEach((k, i) => {
    const c = ws.getCell(BARIS_JUDUL, i + 1);
    c.value = JUDUL[k];
    c.font = { name: F, size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
    c.fill = isi(opsional.has(k) ? WARNA.abu : WARNA.hijau);
    c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    c.border = garis;
  });
  ws.getRow(BARIS_JUDUL).height = 30;
  // Tanpa komentar sel: berkas berkomentar yang sudah disimpan ulang aplikasi
  // lain kadang tidak bisa dibaca kembali oleh exceljs. Petunjuknya cukup di
  // baris 10 dan di sheet Petunjuk.

  const kolom = (k: keyof typeof JUDUL) => URUT_KOLOM.indexOf(k) + 1;
  for (let r = a; r <= b; r += 1) {
    ws.getCell(r, kolom('no')).value = { formula: `IF(B${r}="","",ROW()-${BARIS_JUDUL})` };
    ws.getCell(r, kolom('markup')).value = { formula: `IF(B${r}="","",$B$8)` };
    ws.getCell(r, kolom('anggaran')).value = { formula: `IF(OR(B${r}="",C${r}="",E${r}=""),"",C${r}*E${r}*(1+N(F${r})))` };
    URUT_KOLOM.forEach((k, i) => {
      const c = ws.getCell(r, i + 1);
      c.border = garis;
      c.fill = isi(otomatis.has(k) ? WARNA.rumus : WARNA.input);
      c.font = { name: F, size: 10, color: { argb: otomatis.has(k) ? 'FF000000' : WARNA.biru } };
    });
    ws.getCell(r, kolom('no')).alignment = { horizontal: 'center' };
    ws.getCell(r, kolom('qty')).numFmt = 'General'; // '#,##0.##' menyisakan koma pada bilangan bulat ("1,")
    ws.getCell(r, kolom('harga')).numFmt = RP;
    ws.getCell(r, kolom('markup')).numFmt = PCT;
    ws.getCell(r, kolom('anggaran')).numFmt = RP;
    ws.getCell(r, kolom('tanggal')).numFmt = TGL;

    ws.getCell(r, kolom('qty')).dataValidation = {
      type: 'decimal', operator: 'greaterThan', formulae: [0], allowBlank: true,
      showErrorMessage: true, errorTitle: 'Qty', error: 'Qty harus lebih dari 0.',
    };
    ws.getCell(r, kolom('harga')).dataValidation = {
      type: 'decimal', operator: 'greaterThanOrEqual', formulae: [0], allowBlank: true,
      showErrorMessage: true, errorTitle: 'Harga', error: 'Isi angka rupiah saja, tanpa Rp dan titik.',
    };
    ws.getCell(r, kolom('markup')).dataValidation = {
      type: 'decimal', operator: 'between', formulae: [0, 10], allowBlank: true,
      showErrorMessage: true, errorTitle: 'Mark up', error: 'Isi persen, mis. 10%.',
    };
    ws.getCell(r, kolom('tanggal')).dataValidation = {
      type: 'date', operator: 'greaterThan', formulae: [new Date(Date.UTC(2020, 0, 1))], allowBlank: true,
      showErrorMessage: true, errorTitle: 'Tanggal', error: 'Isi tanggal, mis. 12/12/2026.',
    };
    ws.getCell(r, kolom('akun')).dataValidation = {
      type: 'list', formulae: [`Daftar!$D$2:$D$${d.akun.length + 1}`], allowBlank: true,
      showErrorMessage: true, errorTitle: 'Akun COA', error: 'Pilih akun dari daftar (sheet Daftar).',
    };
  }
  ws.getCell('B5').dataValidation = {
    type: 'list', formulae: [`Daftar!$A$2:$A$${nCabang + 1}`], allowBlank: true,
    // Peringatan, bukan larangan: pembagian bersama lain boleh diketik sendiri.
    showErrorMessage: true, errorStyle: 'warning', errorTitle: 'Cabang',
    error: 'Bukan pilihan di daftar. Untuk pembagian lain tulis seperti "THU+IGYT 50%; THL+SKR 50%". Lanjutkan?',
  };
  for (const ref of ['B6', 'B7']) {
    ws.getCell(ref).dataValidation = {
      type: 'date', operator: 'greaterThan', formulae: [new Date(Date.UTC(2020, 0, 1))], allowBlank: true,
      showErrorMessage: true, errorTitle: 'Tanggal', error: 'Isi tanggal, mis. 10/12/2026.',
    };
  }
  ws.getCell('B8').dataValidation = {
    type: 'decimal', operator: 'between', formulae: [0, 10], allowBlank: true,
    showErrorMessage: true, errorTitle: 'Mark up', error: 'Isi persen, mis. 10%.',
  };

  if (!contoh) return;
  ws.getCell('B4').value = contoh.nama || null;
  ws.getCell('B5').value = contoh.cabang || null;
  ws.getCell('B6').value = contoh.mulai;
  ws.getCell('B7').value = contoh.selesai;
  ws.getCell('B8').value = contoh.markup;
  ws.getCell('B9').value = contoh.catatan || null;
  contoh.item.forEach((it, i) => {
    const r = a + i;
    ws.getCell(r, kolom('nama')).value = it.nama;
    ws.getCell(r, kolom('qty')).value = it.qty;
    if (it.satuan) ws.getCell(r, kolom('satuan')).value = it.satuan;
    ws.getCell(r, kolom('harga')).value = it.harga;
    if (it.markup !== undefined) ws.getCell(r, kolom('markup')).value = it.markup;
    if (it.tanggal) ws.getCell(r, kolom('tanggal')).value = it.tanggal;
    ws.getCell(r, kolom('akun')).value = it.akun;
    if (it.catatan) ws.getCell(r, kolom('catatan')).value = it.catatan;
  });
}

const PETUNJUK = [
  ['Cara pakai', true],
  ['1. Satu sheet = satu proyek yang akan berjalan. Untuk proyek berikutnya: klik kanan tab "Proyek 1" › Move or Copy › Create a copy, lalu ganti nama tab-nya.', false],
  ['2. Isi bagian atas: Nama Proyek, Cabang, Tanggal Mulai, Target Selesai, dan Mark Up Bawaan.', false],
  ['3. Cabang: pilih kode cabang (THU, THL, …) untuk proyek satu cabang. Untuk proyek yang ditanggung beberapa cabang — mis. laptop Management — pilih baris pembagian bersama, atau tulis sendiri seperti "THU+IGYT 50%; THL+SKR 50%".', false],
  ['4. Isi item mulai baris 12: Nama Item, Qty, Harga Perkiraan, dan Akun COA (pilih dari daftar). Satu baris = satu item.', false],
  ['5. Mark Up % terisi sendiri dari Mark Up Bawaan. Ketik persen lain bila item itu berbeda, mis. 0% untuk harga yang sudah pasti.', false],
  ['6. Anggaran dihitung sendiri: Qty × Harga Perkiraan × (1 + Mark Up). Angka inilah yang masuk Rencana Kas setelah proyek Approved.', false],
  ['7. Rencana Dibayar boleh kosong: dianggap sama dengan Tanggal Mulai proyek.', false],
  ['8. Unggah di menu Proyek › Impor dari Excel. Tekan "Periksa dulu"; bila tidak ada yang perlu dibetulkan, tekan Impor. Semua proyek masuk sebagai Draft.', false],
  ['', false],
  ['Hal yang sebaiknya dihindari', true],
  ['• Jangan menambah baris "Biaya lain-lain 10%" bila sudah memakai mark up — cadangannya jadi dobel.', false],
  ['• Jangan menulis total di bawah tabel item; totalnya sudah ada di kanan atas.', false],
  ['• Jangan mengubah judul kolom atau label di kolom A — sistem membacanya untuk menemukan isian.', false],
  ['• Harga ditulis angka saja (60000), tanpa "Rp" atau titik ribuan.', false],
  ['• Realisasi tidak diisi di sini. Pembayaran dicatat di aplikasi setelah proyek Approved.', false],
  ['', false],
  ['Sheet lain', true],
  ['Contoh — proyek yang sudah terisi sebagai acuan. Tidak ikut diimpor.', false],
  ['Daftar — pilihan Cabang dan Akun COA, diambil dari sistem saat template diunduh. Tidak ikut diimpor.', false],
] as const;

/**
 * Template impor proyek, lengkap dengan dropdown cabang dan COA dari sistem.
 * `lembar` mengganti sheet kosong "Proyek 1" dengan sheet-sheet yang sudah
 * terisi — dipakai untuk memindahkan RAB proyek dari format lama.
 */
export function buatTemplateProyek(
  d: DataTemplate, contoh?: ContohProyek, lembar?: { nama: string; isi: ContohProyek }[],
): ExcelJS.Workbook {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'The Hita Finance';

  const pt = wb.addWorksheet('Petunjuk', { views: [{ showGridLines: false }] });
  pt.getColumn(1).width = 3;
  pt.getColumn(2).width = 115;
  const j = pt.getCell('B1');
  j.value = 'Template Impor Proyek — The Hita Finance';
  j.font = { name: F, size: 14, bold: true, color: { argb: WARNA.hijau } };
  PETUNJUK.forEach(([t, tebal], i) => {
    const c = pt.getCell(i + 3, 2);
    c.value = t;
    c.font = { name: F, size: 10, bold: tebal };
    c.alignment = { wrapText: true, vertical: 'top' };
  });

  if (contoh) {
    const wc = wb.addWorksheet('Contoh', { properties: { tabColor: { argb: 'FF94A3B8' } } });
    lembarProyek(wc, d, contoh);
  }
  if (lembar?.length) {
    for (const l of lembar) {
      const w = wb.addWorksheet(l.nama.slice(0, 31), { properties: { tabColor: { argb: WARNA.hijau } } });
      lembarProyek(w, d, l.isi);
    }
  } else {
    const w1 = wb.addWorksheet('Proyek 1', { properties: { tabColor: { argb: WARNA.hijau } } });
    lembarProyek(w1, d);
  }

  const df = wb.addWorksheet('Daftar');
  df.getColumn(1).width = 30;
  df.getColumn(2).width = 40;
  df.getColumn(4).width = 52;
  const kepala: [string, string][] = [['A1', 'Cabang / pembagian'], ['B1', 'Keterangan'], ['D1', 'Akun COA (beban / aset tetap)']];
  for (const [ref, t] of kepala) {
    const c = df.getCell(ref);
    c.value = t;
    c.font = { name: F, size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
    c.fill = isi(WARNA.hijau);
  }
  const baris: [string, string][] = [
    ...d.cabang.map((c) => [c.code, c.name] as [string, string]),
    ...d.bersama.map((b) => [b.teks, b.keterangan] as [string, string]),
  ];
  baris.forEach(([k, n], i) => {
    df.getCell(i + 2, 1).value = k;
    df.getCell(i + 2, 2).value = n;
  });
  d.akun.forEach((x, i) => { df.getCell(i + 2, 4).value = x; });
  const kd = df.getCell('F1');
  kd.value = 'Dipakai dropdown Cabang dan Akun COA. Jangan diubah; unduh template baru bila COA bertambah.';
  kd.font = { name: F, size: 9, italic: true, color: { argb: WARNA.redup } };
  df.eachRow((row) => row.eachCell((c) => { if (!c.font) c.font = { name: F, size: 10 }; }));

  wb.views = [{ x: 0, y: 0, width: 20000, height: 12000, firstSheet: 0, activeTab: contoh ? 2 : 1, visibility: 'visible' }];
  return wb;
}

/* ------------------------------------------------------------------ membaca */

export type ItemImpor = {
  baris: number;
  nama: string;
  qty: number;
  satuan: string | null;
  harga: number;
  markupPct: number;
  /** null = pakai tanggal mulai proyek. */
  tanggal: Date | null;
  akun: string;
  catatan: string | null;
};

export type ProyekImpor = {
  sheet: string;
  nama: string;
  /** Kode cabang, atau pembagian bila ditanggung bersama. */
  cabang: string;
  pembagian: Pembagian | null;
  mulai: Date | null;
  selesai: Date | null;
  markupPct: number;
  catatan: string | null;
  item: ItemImpor[];
};

export type HasilBaca = { proyek: ProyekImpor[]; kosong: string[]; masalah: string[] };

/** Isi sel apa adanya, dengan hasil rumus dan rich text dibuka. */
export function nilaiSel(v: unknown): unknown {
  if (v && typeof v === 'object' && !(v instanceof Date)) {
    const o = v as { result?: unknown; richText?: { text: string }[]; text?: unknown; formula?: unknown; sharedFormula?: unknown };
    if ('result' in o) return nilaiSel(o.result);
    if (o.richText) return o.richText.map((t) => t.text).join('');
    if (o.text !== undefined) return nilaiSel(o.text);
    if (o.formula !== undefined || o.sharedFormula !== undefined) return null; // rumus tanpa hasil tersimpan
  }
  return v;
}

const teks = (v: unknown): string => {
  const x = nilaiSel(v);
  if (x === null || x === undefined) return '';
  if (x instanceof Date) return x.toISOString().slice(0, 10);
  return String(x).trim();
};

/** Angka dari sel: angka asli, atau teks "60.000" / "60000" / "1,5". */
export function angkaSel(v: unknown): number | null {
  const x = nilaiSel(v);
  if (typeof x === 'number') return Number.isFinite(x) ? x : null;
  if (typeof x !== 'string') return null;
  const t = x.replace(/rp/i, '').replace(/\s/g, '').trim();
  if (!t) return null;
  // Titik sebagai pemisah ribuan ("60.000"), koma sebagai desimal ("1,5").
  const baku = /^\d{1,3}(\.\d{3})+(,\d+)?$/.test(t) ? t.replace(/\./g, '').replace(',', '.') : t.replace(',', '.');
  const n = Number(baku);
  return Number.isFinite(n) ? n : null;
}

/** Tanggal dari sel: tanggal Excel, atau teks "12/12/2026" / "2026-12-12". */
export function tanggalSel(v: unknown): Date | null {
  const x = nilaiSel(v);
  if (x instanceof Date && !Number.isNaN(x.getTime())) {
    return new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth(), x.getUTCDate()));
  }
  if (typeof x === 'number' && x > 30000 && x < 80000) {
    // Nomor seri Excel (hari sejak 30 Des 1899).
    return new Date(Date.UTC(1899, 11, 30) + Math.round(x) * 86_400_000);
  }
  if (typeof x !== 'string') return null;
  const t = x.trim();
  let m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(t);
  if (m) return new Date(Date.UTC(Number(m[3]), Number(m[2]) - 1, Number(m[1])));
  m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
  if (m) return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return null;
}

/**
 * Persen dari sel. Sel berformat persen menyimpan 10% sebagai 0,1; yang
 * diketik tanpa format persen menyimpan 10. Angka di atas 1 dibaca sebagai
 * persen yang ditulis langsung — mark up di atas 100% praktis tidak ada.
 */
export function persenSel(v: unknown): number | null {
  const x = nilaiSel(v);
  if (typeof x === 'string' && x.trim().endsWith('%')) {
    const n = angkaSel(x.trim().slice(0, -1));
    return n === null ? null : n;
  }
  const n = angkaSel(x);
  if (n === null) return null;
  return Math.round((n > 1 ? n : n * 100) * 100) / 100;
}

const bakuJudul = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

/** Satu sheet proyek; null bila sheet itu kosong sama sekali. */
export function bacaLembarProyek(ws: Worksheet): { proyek: ProyekImpor | null; masalah: string[] } {
  const masalah: string[] = [];
  const sel = (r: number, c: number) => ws.getCell(r, c).value;
  const maxBaris = Math.max(ws.rowCount, 1);

  // Bagian atas: label di kolom A, isinya di kolom B.
  const isian = new Map<string, unknown>();
  let barisJudul = 0;
  for (let r = 1; r <= Math.min(maxBaris, 40); r += 1) {
    const label = bakuJudul(teks(sel(r, 1)));
    for (const [k, l] of Object.entries(LABEL)) {
      if (label === bakuJudul(l) && !isian.has(k)) isian.set(k, sel(r, 2));
    }
    for (let c = 1; c <= 12; c += 1) {
      if (JUDUL_LAIN.nama.includes(bakuJudul(teks(sel(r, c))))) { barisJudul = r; break; }
    }
    if (barisJudul) break;
  }
  if (!barisJudul) {
    return { proyek: null, masalah: [`Sheet "${ws.name}": judul kolom tabel (Nama Item) tidak ketemu.`] };
  }

  const kolom = new Map<keyof typeof JUDUL, number>();
  for (let c = 1; c <= Math.max(ws.columnCount, 12); c += 1) {
    const j = bakuJudul(teks(sel(barisJudul, c)));
    if (!j) continue;
    for (const k of URUT_KOLOM) {
      if (!kolom.has(k) && JUDUL_LAIN[k].includes(j)) kolom.set(k, c);
    }
  }
  const wajib: (keyof typeof JUDUL)[] = ['nama', 'qty', 'harga', 'akun'];
  const kurang = wajib.filter((k) => !kolom.has(k));
  if (kurang.length > 0) {
    return { proyek: null, masalah: [`Sheet "${ws.name}": kolom ${kurang.map((k) => JUDUL[k]).join(', ')} tidak ada di baris judul ${barisJudul}.`] };
  }
  const ambil = (r: number, k: keyof typeof JUDUL) => (kolom.has(k) ? sel(r, kolom.get(k)!) : null);

  const nama = teks(isian.get('nama'));
  const cabang = teks(isian.get('cabang'));
  const markupBawaan = isian.has('markup') && teks(isian.get('markup')) !== '' ? persenSel(isian.get('markup')) : 0;
  const mulai = tanggalSel(isian.get('mulai'));
  const selesai = teks(isian.get('selesai')) ? tanggalSel(isian.get('selesai')) : null;
  const tempat = `Sheet "${ws.name}"`;

  const item: ItemImpor[] = [];
  for (let r = barisJudul + 1; r <= maxBaris; r += 1) {
    const namaItem = teks(ambil(r, 'nama'));
    if (!namaItem) continue;
    const di = `${tempat} baris ${r} (${namaItem})`;
    const qty = angkaSel(ambil(r, 'qty'));
    const harga = angkaSel(ambil(r, 'harga'));
    const mentahMarkup = ambil(r, 'markup');
    const markup = teks(mentahMarkup) === '' ? markupBawaan : persenSel(mentahMarkup);
    const mentahTgl = ambil(r, 'tanggal');
    const tanggal = teks(mentahTgl) ? tanggalSel(mentahTgl) : null;
    const akun = teks(ambil(r, 'akun'));
    if (qty === null || qty <= 0) masalah.push(`${di}: Qty harus angka lebih dari 0.`);
    if (harga === null || harga <= 0) masalah.push(`${di}: Harga Perkiraan harus angka lebih dari 0.`);
    if (markup === null || markup < 0) masalah.push(`${di}: Mark Up % tidak terbaca; isi persen, mis. 10%.`);
    if (teks(mentahTgl) && !tanggal) masalah.push(`${di}: Rencana Dibayar "${teks(mentahTgl)}" bukan tanggal.`);
    if (!akun) masalah.push(`${di}: Akun COA belum dipilih.`);
    item.push({
      baris: r, nama: namaItem, qty: qty ?? 0, satuan: teks(ambil(r, 'satuan')) || null,
      harga: harga ?? 0, markupPct: markup ?? 0, tanggal, akun,
      catatan: teks(ambil(r, 'catatan')) || null,
    });
  }

  // Sheet salinan yang belum diisi apa-apa dilewati diam-diam.
  if (!nama && !cabang && item.length === 0) return { proyek: null, masalah: [] };

  if (!nama) masalah.push(`${tempat}: Nama Proyek belum diisi.`);
  if (!cabang) masalah.push(`${tempat}: Cabang belum diisi.`);
  if (!mulai) masalah.push(`${tempat}: Tanggal Mulai belum diisi atau bukan tanggal.`);
  if (teks(isian.get('selesai')) && !selesai) masalah.push(`${tempat}: Target Selesai bukan tanggal.`);
  if (mulai && selesai && selesai < mulai) masalah.push(`${tempat}: Target Selesai lebih awal dari Tanggal Mulai.`);
  if (markupBawaan === null) masalah.push(`${tempat}: Mark Up Bawaan tidak terbaca; isi persen, mis. 10%.`);
  if (item.length === 0) masalah.push(`${tempat}: belum ada item.`);

  let pembagian: Pembagian | null = null;
  if (cabang && /[+;,%=]/.test(cabang)) {
    const p = bacaTeksPembagian(cabang);
    if ('salah' in p) masalah.push(`${tempat}: Cabang — ${p.salah}`);
    else pembagian = p;
  }

  return {
    proyek: {
      sheet: ws.name, nama, cabang: pembagian ? cabang : normalScope(cabang), pembagian,
      mulai, selesai, markupPct: markupBawaan ?? 0, catatan: teks(isian.get('catatan')) || null, item,
    },
    masalah,
  };
}

/** Seluruh sheet proyek di satu berkas. */
export function bacaBukuProyek(wb: ExcelJS.Workbook): HasilBaca {
  const proyek: ProyekImpor[] = [];
  const kosong: string[] = [];
  const masalah: string[] = [];
  for (const ws of wb.worksheets) {
    if (BUKAN_PROYEK.test(ws.name.trim())) continue;
    const h = bacaLembarProyek(ws);
    masalah.push(...h.masalah);
    if (h.proyek) proyek.push(h.proyek);
    else if (h.masalah.length === 0) kosong.push(ws.name);
  }
  return { proyek, kosong, masalah };
}

/**
 * Akun dari isian "6180.05 Biaya Pemeliharaan Public Area": kodenya bila ada
 * dan termasuk akun yang boleh dipakai proyek, selain itu namanya.
 */
export function cariAkunProyek(isian: string, daftar: AkunRingkas[]): { ok: true; akun: AkunRingkas } | { ok: false; sebab: string } {
  const kode = /^(\d{3,4}(?:\.\d+)?)\b/.exec(isian.trim())?.[1];
  if (kode) {
    const akun = daftar.find((a) => a.code === kode);
    if (akun) return { ok: true, akun };
  }
  const nama = kode ? isian.trim().slice(kode.length).trim() : isian;
  const h = cocokkanAkun(nama, daftar);
  if (h.ok) return { ok: true, akun: h.akun };
  return {
    ok: false,
    sebab: `akun "${isian}" tidak ada atau bukan akun beban/aset tetap.`
      + (h.kandidat.length ? ` Mungkin: ${h.kandidat.map((a) => `${a.code} ${a.name}`).join('; ')}.` : ''),
  };
}
