/**
 * Membaca lembar RAB Purchasing dari Excel — dipakai bersama oleh menu
 * RAB › Impor dari Excel dan oleh scripts/impor-rab.ts.
 *
 * Satu sheet per cabang, satu baris per barang. Kolom bulannya bisa satu
 * ("Des 2026", template bulanan) atau beberapa (lembar setahun). Template
 * bulanan juga boleh membawa TOTAL REALISASI dan EXECUTION DATE.
 */
import type { Worksheet } from 'exceljs';
import { cocokkanAkun, type AkunRingkas } from './impor-barang';
import { periodeDariJudul, type BarisRab, type BarisSiap, type KolomBulan } from './impor-rab';

/** Sheet yang bukan RAB cabang. */
export const BUKAN_CABANG = /^summary/i;

const JUDUL = {
  code: ['code', 'kode', 'kode item'],
  name: ['nama barang', 'nama item', 'nama'],
  satuan: ['satuan'],
  harga: ['harga'],
  type: ['type', 'tipe'],
  department: ['department', 'departemen'],
  coa: ['coa', 'akun'],
} as const;

/** Kolom yang boleh tidak ada: lembar lama tidak membawanya. */
const JUDUL_OPSIONAL = {
  realisasi: ['total realisasi', 'realisasi'],
  tanggal: ['execution date', 'tanggal rencana', 'tanggal', 'tanggal belanja'],
  urgensi: ['urgensi', 'urgency'],
} as const;

type Kolom = { [K in keyof typeof JUDUL]: number } & { [K in keyof typeof JUDUL_OPSIONAL]: number };

/** Teks sebuah sel, termasuk hasil rumus dan rich text. */
export const teksSel = (v: unknown): string => {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'object') {
    const o = v as { result?: unknown; richText?: { text: string }[]; text?: string };
    if (o.result !== undefined) return teksSel(o.result);
    if (o.richText) return o.richText.map((t) => t.text).join('');
    if (o.text !== undefined) return String(o.text);
  }
  return String(v);
};

const angka = (v: unknown): number | null => {
  if (typeof v === 'number') return v;
  if (v && typeof v === 'object' && typeof (v as { result?: unknown }).result === 'number') {
    return (v as { result: number }).result;
  }
  return null;
};

const tanggalSel = (v: unknown): Date | null => {
  const isi = v && typeof v === 'object' && !(v instanceof Date) && 'result' in (v as object)
    ? (v as { result: unknown }).result : v;
  if (!(isi instanceof Date) || Number.isNaN(isi.getTime())) return null;
  return new Date(Date.UTC(isi.getUTCFullYear(), isi.getUTCMonth(), isi.getUTCDate()));
};

/**
 * Nomor kolom tiap bidang beserta kolom-kolom bulannya.
 *
 * Judul yang sama muncul dua kali di baris yang sama: sekali untuk kolom
 * datanya, sekali lagi di blok rekapitulasi di sebelah kanan lembar. Yang
 * dipakai selalu yang PERTAMA — blok kanan itu ringkasan per COA, bukan data
 * per baris.
 */
function cariKolom(ws: Worksheet): { kolom: Kolom; bulan: KolomBulan[]; barisJudul: number } {
  for (let r = 1; r <= Math.min(ws.rowCount, 10); r += 1) {
    if (teksSel(ws.getCell(r, 1).value).trim().toUpperCase() !== 'CODE') continue;

    const judul = new Map<string, number>();
    const bulan: KolomBulan[] = [];
    for (let c = 1; c <= ws.columnCount; c += 1) {
      const mentah = ws.getCell(r, c).value;
      const periode = periodeDariJudul(mentah);
      if (periode) {
        bulan.push({ kolom: c, periode });
        continue;
      }
      const t = teksSel(mentah).trim().toLowerCase();
      if (t && !judul.has(t)) judul.set(t, c);
    }
    const temu = (pilihan: readonly string[]) => {
      for (const p of pilihan) {
        const c = judul.get(p);
        if (c) return c;
      }
      return 0;
    };
    const kolom = {
      code: temu(JUDUL.code), name: temu(JUDUL.name), satuan: temu(JUDUL.satuan),
      harga: temu(JUDUL.harga), type: temu(JUDUL.type),
      department: temu(JUDUL.department), coa: temu(JUDUL.coa),
      realisasi: temu(JUDUL_OPSIONAL.realisasi), tanggal: temu(JUDUL_OPSIONAL.tanggal),
      urgensi: temu(JUDUL_OPSIONAL.urgensi),
    };
    const kurang = (Object.keys(JUDUL) as (keyof typeof JUDUL)[]).filter((k) => kolom[k] === 0);
    if (kurang.length > 0) {
      throw new Error(`Lembar "${ws.name}": kolom ${kurang.join(', ')} tidak ada di baris judulnya (baris ${r}).`);
    }
    if (bulan.length === 0) {
      throw new Error(`Lembar "${ws.name}": tidak ada satu pun kolom bulan (mis. "Des 2026") di baris judul ${r}.`);
    }
    return { kolom, bulan, barisJudul: r };
  }
  throw new Error(`Lembar "${ws.name}": baris judul (yang kolom A-nya "CODE") tidak ketemu.`);
}

/** Seluruh baris barang di satu lembar cabang, apa adanya. */
export function bacaLembar(ws: Worksheet): BarisRab[] {
  const { kolom, bulan, barisJudul } = cariKolom(ws);
  const hasil: BarisRab[] = [];
  for (let r = barisJudul + 1; r <= ws.rowCount; r += 1) {
    const ambil = (c: number) => (c ? teksSel(ws.getCell(r, c).value).trim() : '');
    const code = ambil(kolom.code);
    // Baris kosong dan baris jumlah bukan barang; itu tata letak lembarnya.
    if (!code || /^(total|grand|sub)/i.test(code)) continue;
    hasil.push({
      sheet: ws.name,
      baris: r,
      code,
      name: ambil(kolom.name),
      type: ambil(kolom.type),
      department: ambil(kolom.department),
      coa: ambil(kolom.coa),
      satuan: ambil(kolom.satuan),
      harga: angka(ws.getCell(r, kolom.harga).value),
      bulanan: bulan.map((b) => ({ periode: b.periode, jumlah: angka(ws.getCell(r, b.kolom).value) ?? 0 })),
      realisasi: kolom.realisasi ? angka(ws.getCell(r, kolom.realisasi).value) : null,
      tanggal: kolom.tanggal ? tanggalSel(ws.getCell(r, kolom.tanggal).value) : null,
      urgensi: ambil(kolom.urgensi) || null,
    });
  }
  return hasil;
}

/* ------------------------------------------------------------------ cabang */

/** Nama sheet yang tidak sama persis dengan nama cabangnya di aplikasi. */
export const ALIAS_CABANG: Record<string, string> = {
  srk: 'SKR',
  'sri krisna': 'SKR',
  'play laundry': 'PLD',
  laundry: 'PLD',
  igyt: 'IGYT',
};

/** Kode cabang untuk sebuah nama sheet, atau null bila tidak dikenali. */
export function cocokkanCabang(sheet: string, unit: readonly { code: string; name: string }[]): string | null {
  const k = sheet.trim().toLowerCase();
  const hit = unit.find((u) => u.name.toLowerCase() === k || u.code.toLowerCase() === k)
    ?? unit.find((u) => u.code === ALIAS_CABANG[k]);
  return hit?.code ?? null;
}

/* ------------------------------------------------------------------- barang */

export type ItemRingkas = {
  id: string; code: string; name: string;
  kategori: string; departemen: string; accountId: string; accountCode: string; accountName: string;
};

/**
 * Mencari barang yang dimaksud satu baris RAB.
 *
 * Dua lapis. Pertama kategori + departemen + kode, persis seperti barangnya
 * didaftarkan. Kalau tidak ketemu, kodenya dicari sendirian lalu disaring
 * dengan AKUN dari kolom COA — karena akunlah yang sebenarnya membedakan dua
 * barang berkode sama, dan departemen di lembar anggaran menyebut siapa yang
 * membeli, yang tidak selalu sama dengan departemen tempat barangnya terdaftar.
 * Kode yang hanya dimiliki satu barang dipakai barang itu, walau akunnya beda.
 *
 * Kalau penyaringan menyisakan lebih dari satu, impornya berhenti. Memilih
 * salah satu berarti menebak akun sebuah pengeluaran.
 */
export function cariBarang(
  b: BarisSiap,
  perKunci: Map<string, ItemRingkas>,
  perKode: Map<string, ItemRingkas[]>,
  akun: AkunRingkas[],
): { ok: true; item: ItemRingkas; lewatAkun: boolean } | { ok: false; sebab: string } {
  const persis = perKunci.get(`${b.type}|${b.department.toLowerCase()}|${b.code}`);
  if (persis) return { ok: true, item: persis, lewatAkun: false };

  const sekode = perKode.get(b.code) ?? [];
  if (sekode.length === 0) {
    return { ok: false, sebab: `${b.code} "${b.name}" belum ada di master barang sama sekali.` };
  }

  const hasil = cocokkanAkun(b.coa, akun);
  const cocok = hasil.ok ? sekode.filter((i) => i.accountId === hasil.akun.id) : [];
  if (cocok.length === 1) return { ok: true, item: cocok[0], lewatAkun: true };
  // Satu-satunya barang berkode itu: tidak ada yang perlu ditebak.
  if (cocok.length === 0 && sekode.length === 1) return { ok: true, item: sekode[0], lewatAkun: true };
  if (cocok.length === 0) {
    return {
      ok: false,
      sebab: `${b.code} "${b.name}" di lembar masuk ${b.type}/${b.department} dengan akun "${b.coa}", `
        + 'tetapi tidak ada barang berkode itu yang akunnya sama. '
        + `Yang ada: ${sekode.map((i) => `${i.kategori}/${i.departemen} → ${i.accountCode}`).join(', ')}.`,
    };
  }
  return {
    ok: false,
    sebab: `${b.code} "${b.name}" cocok dengan ${cocok.length} barang sekaligus `
      + `(${cocok.map((i) => `${i.kategori}/${i.departemen}`).join(', ')}). Sebutkan departemennya `
      + 'di lembar RAB supaya tidak perlu ditebak.',
  };
}
