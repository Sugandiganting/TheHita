/**
 * Paging untuk daftar yang sudah lengkap di browser (bukan paging di server).
 * Penyaring dan total tetap dihitung dari seluruh data; yang dipotong hanya
 * baris yang digambar.
 */

export const PILIHAN_PER_HALAMAN = [10, 25, 50, 100] as const;
export const PER_HALAMAN_BAWAAN = 10;

export type PotonganHalaman<T> = {
  isi: T[];
  /** Halaman yang benar-benar dipakai, sudah dijepit ke 1..jumlahHalaman. */
  halaman: number;
  jumlahHalaman: number;
  /** Nomor urut baris pertama dan terakhir yang tampil (mulai 1); 0 bila kosong. */
  dari: number;
  sampai: number;
};

/** Ukuran per halaman yang sah; nilai lain (mis. dari penyimpanan lama) kembali ke bawaan. */
export function bacaPerHalaman(nilai: unknown): number {
  const n = Number(nilai);
  return (PILIHAN_PER_HALAMAN as readonly number[]).includes(n) ? n : PER_HALAMAN_BAWAAN;
}

export function potongHalaman<T>(semua: readonly T[], halaman: number, perHalaman: number): PotonganHalaman<T> {
  const ukuran = Math.max(1, Math.floor(perHalaman) || PER_HALAMAN_BAWAAN);
  const jumlahHalaman = Math.max(1, Math.ceil(semua.length / ukuran));
  // Halaman lewat batas (mis. sesudah penyaring mempersempit data) ditarik ke halaman terakhir.
  const h = Math.min(Math.max(1, Math.floor(halaman) || 1), jumlahHalaman);
  const awal = (h - 1) * ukuran;
  const isi = semua.slice(awal, awal + ukuran);
  return {
    isi,
    halaman: h,
    jumlahHalaman,
    dari: isi.length ? awal + 1 : 0,
    sampai: awal + isi.length,
  };
}
