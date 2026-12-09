/**
 * Penomoran otomatis kode barang.
 *
 * Kode barang di master mengikuti pola AWALAN-NNN: awalan departemen lalu
 * nomor urut tiga angka (HK-001, LDR-017, FNB-019). Polanya tidak tertulis di
 * mana pun selain di daftar barang itu sendiri, jadi daftar itulah yang
 * dibaca untuk menentukan kode berikutnya — bukan aturan baru yang bisa
 * berbeda dari yang sudah ada.
 *
 * Awalan diambil dari barang yang sudah ada di departemen yang sama, karena
 * kode sub kategorinya tidak selalu sama dengan awalan barangnya (sub
 * kategori IGYT berisi barang FNB-xxx). Bila departemen itu belum punya
 * barang, dipakai awalan departemen bernama sama di kategori lain (Front
 * Office di CAPEX ikut FO), dan baru bila itu pun tidak ada, kode sub
 * kategorinya sendiri.
 *
 * Nomornya dihitung dari seluruh master, bukan hanya departemen itu: HK-027
 * di CAPEX dan HK-035 di OPEX berbagi satu deret, sehingga kode baru tidak
 * pernah kembar dengan barang lain yang awalannya sama.
 */

import { normalKode } from './barang';

export type BarangBerkode = { code: string; subCategoryId: string };
export type SubBerkode = { id: string; code: string; name: string };

/** Lebar nomor urut paling sedikit — HK-001, bukan HK-1. */
const LEBAR_NOMOR = 3;

/** Memecah "HK-012" menjadi awalan "HK" dan nomor 12. Awalan boleh berisi tanda hubung. */
export function pecahKode(code: string): { awalan: string; nomor: number; lebar: number } | null {
  const m = /^(.+?)-(\d+)$/.exec(normalKode(code));
  if (!m) return null;
  return { awalan: m[1], nomor: Number(m[2]), lebar: m[2].length };
}

/** Awalan yang paling sering dipakai di daftar kode ini; seri dimenangkan yang muncul lebih dulu. */
function awalanTerbanyak(kode: string[]): string | null {
  const hitung = new Map<string, number>();
  for (const k of kode) {
    const p = pecahKode(k);
    if (p) hitung.set(p.awalan, (hitung.get(p.awalan) ?? 0) + 1);
  }
  let terbaik: string | null = null;
  let jumlah = 0;
  for (const [awalan, n] of hitung) {
    if (n > jumlah) {
      terbaik = awalan;
      jumlah = n;
    }
  }
  return terbaik;
}

/** Awalan kode untuk barang baru di sub kategori (departemen) ini. */
export function awalanDepartemen(
  sub: SubBerkode,
  semuaSub: SubBerkode[],
  barang: BarangBerkode[],
): string {
  const diSini = awalanTerbanyak(barang.filter((b) => b.subCategoryId === sub.id).map((b) => b.code));
  if (diSini) return diSini;

  const nama = sub.name.trim().toLowerCase();
  const kembaran = new Set(
    semuaSub.filter((s) => s.id !== sub.id && s.name.trim().toLowerCase() === nama).map((s) => s.id),
  );
  const diKembaran = awalanTerbanyak(barang.filter((b) => kembaran.has(b.subCategoryId)).map((b) => b.code));
  if (diKembaran) return diKembaran;

  return normalKode(sub.code);
}

/** Kode berikutnya untuk awalan ini: nomor tertinggi di seluruh master ditambah satu. */
export function kodeBerikutnya(awalan: string, semuaKode: string[]): string {
  const a = normalKode(awalan);
  let tertinggi = 0;
  let lebar = LEBAR_NOMOR;
  for (const k of semuaKode) {
    const p = pecahKode(k);
    if (!p || p.awalan !== a) continue;
    tertinggi = Math.max(tertinggi, p.nomor);
    lebar = Math.max(lebar, p.lebar);
  }
  return `${a}-${String(tertinggi + 1).padStart(lebar, '0')}`;
}

/** Usulan kode untuk barang baru di sub kategori `subId`, atau '' bila sub kategorinya tidak dikenal. */
export function usulKodeBarang(
  subId: string,
  semuaSub: SubBerkode[],
  barang: BarangBerkode[],
): string {
  const sub = semuaSub.find((s) => s.id === subId);
  if (!sub) return '';
  return kodeBerikutnya(awalanDepartemen(sub, semuaSub, barang), barang.map((b) => b.code));
}
