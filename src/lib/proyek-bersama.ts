/**
 * Proyek yang ditanggung beberapa cabang bersama.
 *
 * Contohnya laptop untuk Management, yang mengurus semua cabang. Proyek
 * seperti itu tidak dicatat di unit usaha "Management": unit semacam itu
 * tidak punya pendapatan, dan biayanya akan hilang dari cabang yang
 * sebenarnya membayar — laba cabang terlihat lebih baik dari kenyataannya,
 * dan peramalan per cabang tidak pernah melihat kas yang keluar.
 *
 * Sebagai gantinya proyek membawa pembagian per kelompok penanggung, dengan
 * bentuk yang sama dengan scope RAB dan `JournalLine.sharedGroup`
 * ("THU+IGYT", "THL+SKR"). Gaji Management dibagi dengan cara yang sama:
 * separuh THU+IGYT, separuh THL+SKR.
 *
 * Porsi satu kelompok dibagi rata ke cabang-cabang di dalamnya. Itulah yang
 * dipakai peramalan per cabang; rencana kas gabungan tidak terpengaruh,
 * karena di sana seluruh proyek memang dihitung penuh.
 */

export type BagianPenanggung = { scope: string; persen: number };
export type Pembagian = BagianPenanggung[];

/** Nilai isian "unit usaha" untuk proyek yang ditanggung bersama. */
export const UNIT_BERSAMA = 'BERSAMA';

/** Pembagian bawaan, sama dengan gaji Management. */
export const PEMBAGIAN_MANAGEMENT: Pembagian = [
  { scope: 'THU+IGYT', persen: 50 },
  { scope: 'THL+SKR', persen: 50 },
];

const bulat = (n: number) => Math.round(n * 100) / 100;

/**
 * Urutan cabang di dalam nama kelompok, sama dengan kelompok yang sudah
 * dipakai RAB dan jurnal: "THU+IGYT", "THL+SKR" — bukan abjad. Nama kelompok
 * dibandingkan apa adanya, jadi urutannya harus selalu sama.
 */
const URUT_CABANG = ['THU', 'THL', 'SKR', 'IGYT', 'PLD'];

export function urutCabang(kode: readonly string[]): string[] {
  const posisi = (k: string) => {
    const i = URUT_CABANG.indexOf(k);
    return i === -1 ? URUT_CABANG.length : i;
  };
  return [...kode].sort((a, b) => posisi(a) - posisi(b) || a.localeCompare(b));
}

/** "igyt + thu" → "THU+IGYT". */
export function normalScope(scope: string): string {
  return urutCabang(scope.split('+').map((s) => s.trim().toUpperCase()).filter(Boolean)).join('+');
}

export const cabangScope = (scope: string): string[] => normalScope(scope).split('+').filter(Boolean);

/** Pembagian dari kolom basis data; null bila proyek milik satu cabang atau isinya rusak. */
export function bacaPembagian(json: string | null | undefined): Pembagian | null {
  if (!json) return null;
  try {
    const isi = JSON.parse(json) as unknown;
    if (!Array.isArray(isi)) return null;
    const hasil = isi
      .filter((b): b is BagianPenanggung =>
        !!b && typeof b === 'object' && typeof (b as BagianPenanggung).scope === 'string'
        && typeof (b as BagianPenanggung).persen === 'number')
      .map((b) => ({ scope: normalScope(b.scope), persen: b.persen }));
    return hasil.length > 0 ? hasil : null;
  } catch {
    return null;
  }
}

export function tulisPembagian(p: Pembagian): string {
  return JSON.stringify(p.map((b) => ({ scope: normalScope(b.scope), persen: bulat(b.persen) })));
}

const teksPersen = (n: number) => `${n.toLocaleString('id-ID', { maximumFractionDigits: 2 })}%`;

/** "THU+IGYT 50% · THL+SKR 50%"; satu kelompok saja tanpa persen. */
export function teksPembagian(p: Pembagian): string {
  if (p.length === 1) return p[0].scope;
  return p.map((b) => `${b.scope} ${teksPersen(b.persen)}`).join(' · ');
}

/**
 * Pembagian dari teks Excel: "THU+IGYT 50%; THL+SKR 50%", "THU+IGYT=50, THL+SKR=50",
 * atau satu kelompok saja ("THL+SKR", berarti 100%). Persen yang tidak ditulis
 * dibagi rata dari sisanya.
 */
export function bacaTeksPembagian(teks: string): Pembagian | { salah: string } {
  const potong = teks.split(/[;,·\n]/).map((s) => s.trim()).filter(Boolean);
  if (potong.length === 0) return { salah: 'Pembagiannya kosong.' };
  const bagian: { scope: string; persen: number | null }[] = [];
  for (const p of potong) {
    const m = /^([A-Za-z0-9 +]+?)\s*(?:[=:]|\s)\s*(\d+(?:[.,]\d+)?)\s*%?$/.exec(p);
    if (m) {
      bagian.push({ scope: normalScope(m[1]), persen: Number(m[2].replace(',', '.')) });
    } else if (/^[A-Za-z0-9 +]+$/.test(p)) {
      bagian.push({ scope: normalScope(p), persen: null });
    } else {
      return { salah: `"${p}" tidak terbaca. Tulis seperti "THU+IGYT 50%; THL+SKR 50%".` };
    }
  }
  const tertulis = bagian.reduce((t, b) => t + (b.persen ?? 0), 0);
  const kosong = bagian.filter((b) => b.persen === null).length;
  const rata = kosong > 0 ? (100 - tertulis) / kosong : 0;
  return bagian.map((b) => ({ scope: b.scope, persen: bulat(b.persen ?? rata) }));
}

/**
 * Pembagian yang sah: cabangnya terdaftar, tiap cabang hanya sekali, persennya
 * positif dan berjumlah 100, dan penanggungnya lebih dari satu cabang —
 * proyek satu cabang cukup memilih cabangnya. Null bila sah.
 */
export function periksaPembagian(p: Pembagian, kodeCabang: readonly string[]): string | null {
  if (p.length === 0) return 'Isi minimal satu kelompok penanggung.';
  const terdaftar = new Set(kodeCabang.map((k) => k.toUpperCase()));
  const dipakai = new Set<string>();
  for (const b of p) {
    const cabang = cabangScope(b.scope);
    if (cabang.length === 0) return 'Ada kelompok penanggung yang belum memilih cabang.';
    for (const c of cabang) {
      if (!terdaftar.has(c)) return `Cabang ${c} tidak terdaftar. Yang ada: ${[...terdaftar].join(', ')}.`;
      if (dipakai.has(c)) return `Cabang ${c} muncul di dua kelompok. Satu cabang cukup di satu kelompok.`;
      dipakai.add(c);
    }
    if (!(b.persen > 0)) return `Persen ${b.scope} harus lebih dari 0.`;
  }
  const total = bulat(p.reduce((t, b) => t + b.persen, 0));
  if (Math.abs(total - 100) > 0.01) return `Jumlah persennya ${teksPersen(total)}, harus 100%.`;
  if (dipakai.size < 2) return 'Penanggungnya cuma satu cabang. Pilih cabang itu langsung sebagai unit usaha.';
  return null;
}

/** Bagian tiap cabang (0–1): porsi kelompoknya dibagi rata ke cabang di dalamnya. */
export function porsiCabang(p: Pembagian): Map<string, number> {
  const hasil = new Map<string, number>();
  for (const b of p) {
    const cabang = cabangScope(b.scope);
    for (const c of cabang) hasil.set(c, (hasil.get(c) ?? 0) + b.persen / 100 / cabang.length);
  }
  return hasil;
}

/** Cabang pencatat proyek bersama: cabang pertama di pembagiannya. */
export function cabangPencatat(p: Pembagian): string {
  return cabangScope(p[0].scope)[0];
}

/**
 * Bagian proyek yang jatuh ke cabang-cabang yang sedang dilihat (0–1).
 * `kodeDilihat` null berarti semua cabang: proyek dihitung penuh.
 */
export function porsiProyek(
  proyek: { unitCode: string; pembagian: Pembagian | null },
  kodeDilihat: readonly string[] | null,
): number {
  if (!kodeDilihat) return 1;
  if (!proyek.pembagian) return kodeDilihat.includes(proyek.unitCode) ? 1 : 0;
  const porsi = porsiCabang(proyek.pembagian);
  return Math.min(1, kodeDilihat.reduce((t, k) => t + (porsi.get(k) ?? 0), 0));
}

/** Label pemilik proyek untuk daftar dan judul. */
export function labelPemilik(unitCode: string, pembagian: Pembagian | null): string {
  return pembagian ? `Bersama: ${teksPembagian(pembagian)}` : unitCode;
}
