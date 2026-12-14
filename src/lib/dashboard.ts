/**
 * Hitungan untuk Dashboard.
 *
 * Dashboard tidak menghitung sendiri dari awal: semua angkanya diturunkan dari
 * Rencana Kas bulan berjalan (laporan posisi kas yang diketik tiap minggu dan
 * proyeksi tiga skenarionya) dan dari data proyek. Dengan begitu angka di
 * Dashboard selalu sama dengan yang terbaca di menu asalnya.
 */

import { SKENARIO, type Skenario } from './rencana-kas';
import { hariDalamBulan, hitungTren, type PosisiTren } from './tren-masuk';
import { itemBerlaku, rekapRealisasiItem, statusEfektif, type StatusProyek } from './proyek';
import type { Period } from './period';

const bulat = (n: number) => Math.round(n);

// ---------------------------------------------------------------------------
// Uang masuk, dipakai, sisa
// ---------------------------------------------------------------------------

export type KasBulanIni = {
  /** Tanggal laporan posisi kas terakhir. */
  tanggal: Date;
  /** Uang masuk kumulatif bulan ini sampai tanggal itu. */
  masuk: number;
  /**
   * Uang yang sudah keluar bulan ini, diukur dari pergerakan saldo:
   * saldo akhir bulan lalu + masuk − saldo sekarang. null bila saldo akhir
   * bulan lalu belum pernah dilaporkan — tanpa titik awal, berapa yang keluar
   * tidak bisa diukur.
   */
  dipakai: number | null;
  /** Masuk dikurangi dipakai: berapa yang tersisa dari uang masuk bulan ini. */
  sisa: number | null;
  saldoAwal: number | null;
  saldoKini: number;
};

export function kasBulanIni(
  saldoAwal: number | null,
  terakhir: { date: Date; cashOnHand: number; incomeToDate: number } | null,
): KasBulanIni | null {
  if (!terakhir) return null;
  const dipakai = saldoAwal === null ? null : bulat(saldoAwal + terakhir.incomeToDate - terakhir.cashOnHand);
  return {
    tanggal: terakhir.date,
    masuk: bulat(terakhir.incomeToDate),
    dipakai,
    sisa: dipakai === null ? null : bulat(terakhir.incomeToDate - dipakai),
    saldoAwal,
    saldoKini: bulat(terakhir.cashOnHand),
  };
}

// ---------------------------------------------------------------------------
// Laju uang masuk per tanggal laporan
// ---------------------------------------------------------------------------

export type BarisLaju = {
  tanggal: Date;
  /** Tanggal dalam bulan, 1–31. */
  hari: number;
  /** Kumulatif sampai tanggal itu. */
  masuk: number;
  /** Yang masuk sejak laporan sebelumnya (atau sejak awal bulan). */
  tambahan: number;
  /** Panjang rentang itu, dalam hari. */
  rentangHari: number;
  /** Rata-rata per hari di dalam rentang itu. */
  perHari: number;
  /** Yang seharusnya sudah masuk sampai tanggal itu menurut skenario normal. */
  seharusnyaNormal: number;
  selisihNormal: number;
  /** Skenario yang paling dekat bila laju sampai tanggal itu bertahan sebulan. */
  condong: Skenario;
  posisi: PosisiTren;
};

/**
 * Satu baris untuk tiap laporan posisi kas bulan ini. Laporan bertanggal di
 * luar bulannya, atau tanggal yang sama dua kali, diabaikan — yang kedua
 * hampir pasti salah ketik.
 */
export function lajuPerLaporan(
  period: Period,
  laporan: readonly { date: Date; incomeToDate: number }[],
  proyeksi: Record<Skenario, number>,
): BarisLaju[] {
  const hariSebulan = hariDalamBulan(period);
  const urut = laporan
    .filter((l) => periodeDari(l.date) === period)
    .map((l) => ({ tanggal: l.date, hari: l.date.getUTCDate(), masuk: l.incomeToDate }))
    .sort((a, b) => a.hari - b.hari)
    .filter((l, i, a) => i === 0 || a[i - 1].hari !== l.hari);

  const hasil: BarisLaju[] = [];
  let hariLalu = 0;
  let masukLalu = 0;
  for (let i = 0; i < urut.length; i++) {
    const l = urut[i];
    const tren = hitungTren(period, urut.slice(0, i + 1).map((x) => ({ hari: x.hari, masuk: x.masuk })), proyeksi);
    if (!tren) continue;
    const rentangHari = l.hari - hariLalu;
    const tambahan = l.masuk - masukLalu;
    const seharusnyaNormal = proyeksi.NORMAL * (l.hari / hariSebulan);
    hasil.push({
      tanggal: l.tanggal,
      hari: l.hari,
      masuk: bulat(l.masuk),
      tambahan: bulat(tambahan),
      rentangHari,
      perHari: rentangHari > 0 ? bulat(tambahan / rentangHari) : 0,
      seharusnyaNormal: bulat(seharusnyaNormal),
      selisihNormal: bulat(l.masuk - seharusnyaNormal),
      condong: tren.terdekat,
      posisi: tren.posisi,
    });
    hariLalu = l.hari;
    masukLalu = l.masuk;
  }
  return hasil;
}

function periodeDari(d: Date): Period {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/**
 * Titik-titik grafik kumulatif: hari ke-0 sampai akhir bulan. Garis skenario
 * lurus dari nol ke proyeksi sebulannya — sama dengan cara Rencana Kas
 * menilai "seharusnya sudah masuk" — dan garis kenyataan hanya di hari yang
 * dilaporkan.
 */
export type TitikLaju = { hari: number; masuk?: number } & Record<Skenario, number>;

export function titikGrafikLaju(
  period: Period,
  baris: readonly BarisLaju[],
  proyeksi: Record<Skenario, number>,
): TitikLaju[] {
  const hariSebulan = hariDalamBulan(period);
  const masukPada = new Map(baris.map((b) => [b.hari, b.masuk]));
  const titik: TitikLaju[] = [];
  for (let h = 0; h <= hariSebulan; h++) {
    const garis = Object.fromEntries(
      SKENARIO.map((s) => [s, bulat(proyeksi[s] * (h / hariSebulan))]),
    ) as Record<Skenario, number>;
    const masuk = h === 0 && baris.length > 0 ? 0 : masukPada.get(h);
    titik.push(masuk === undefined ? { hari: h, ...garis } : { hari: h, masuk, ...garis });
  }
  return titik;
}

// ---------------------------------------------------------------------------
// Ke mana proyeksi condong
// ---------------------------------------------------------------------------

/**
 * Letak tiap skenario dan perkiraan akhir bulan pada satu garis, dalam persen
 * lebar. Ujung kiri nol supaya jaraknya jujur; ujung kanan sedikit di atas
 * yang terbesar supaya penanda tidak menempel di tepi.
 */
export function skalaCondong(
  proyeksi: Record<Skenario, number>,
  perkiraan: number,
): { skenario: Record<Skenario, number>; perkiraan: number } {
  const puncak = Math.max(perkiraan, ...SKENARIO.map((s) => proyeksi[s])) * 1.08 || 1;
  const letak = (n: number) => Math.min(100, Math.max(0, (n / puncak) * 100));
  return {
    skenario: Object.fromEntries(SKENARIO.map((s) => [s, letak(proyeksi[s])])) as Record<Skenario, number>,
    perkiraan: letak(perkiraan),
  };
}

// ---------------------------------------------------------------------------
// Proyek
// ---------------------------------------------------------------------------

type ProyekMentah = {
  id: string;
  name: string;
  status: string;
  startDate: Date;
  endDate: Date | null;
  items: {
    amount: number; paid: boolean; done: boolean;
    addendum?: { status: string } | null;
    pembayaran: { amount: number }[];
  }[];
};

export type RingkasProyek = {
  id: string;
  nama: string;
  status: StatusProyek;
  mulai: Date;
  selesai: Date | null;
  total: number;
  terbayar: number;
  /** Hari sampai tanggal mulai; negatif bila sudah lewat. */
  mulaiDalamHari: number;
};

const HARI = 24 * 60 * 60 * 1000;
const tengahMalam = (d: Date) => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());

export function ringkasProyek<P extends ProyekMentah>(p: P, hariIni: Date): RingkasProyek & { asal: P } {
  const items = p.items.filter(itemBerlaku);
  return {
    id: p.id,
    nama: p.name,
    status: statusEfektif(p.status, p.startDate, hariIni),
    mulai: p.startDate,
    selesai: p.endDate,
    total: bulat(items.reduce((t, i) => t + i.amount, 0)),
    terbayar: bulat(items.reduce((t, i) => t + rekapRealisasiItem(i, i.pembayaran).realisasi, 0)),
    mulaiDalamHari: Math.round((tengahMalam(p.startDate) - tengahMalam(hariIni)) / HARI),
    asal: p,
  };
}

/**
 * Sedang berjalan: In Progress (termasuk Approved yang tanggal mulainya sudah
 * tiba). Akan berjalan: Approved yang belum mulai, paling dekat lebih dulu.
 * Pengajuan yang belum disetujui dananya tidak ikut — belum pasti jalan.
 */
export function kelompokkanProyek<P extends ProyekMentah>(daftar: readonly P[], hariIni: Date) {
  const semua = daftar.map((p) => ringkasProyek(p, hariIni));
  return {
    berjalan: semua
      .filter((p) => p.status === 'ONGOING')
      .sort((a, b) => a.mulai.getTime() - b.mulai.getTime()),
    akanBerjalan: semua
      .filter((p) => p.status === 'APPROVED')
      .sort((a, b) => a.mulai.getTime() - b.mulai.getTime()),
  };
}

export type Penolakan = {
  proyekId: string;
  nama: string;
  /** Nomor tambahan bila yang ditolak pengajuan tambahan, bukan proyeknya. */
  tambahan: number | null;
  alasan: string | null;
  oleh: string;
  tanggal: Date;
};

/**
 * Penolakan terbaru lebih dulu. Untuk tiap proyek atau pengajuan tambahan
 * yang statusnya kini Rejected, alasannya diambil dari catatan penolakan
 * terakhirnya — pengajuan yang pernah ditolak lalu diajukan ulang dan
 * disetujui tidak ikut, karena statusnya sudah bukan Rejected.
 */
export function daftarPenolakan(
  log: readonly {
    projectId: string; toStatus: string; note: string | null; userName: string; createdAt: Date;
    addendumId: string | null;
  }[],
  proyek: readonly { id: string; name: string; status: string; updatedAt: Date }[],
  tambahan: readonly { id: string; projectId: string; number: number; status: string }[],
): Penolakan[] {
  const namaProyek = new Map(proyek.map((p) => [p.id, p.name]));
  const proyekDitolak = new Set(proyek.filter((p) => p.status === 'REJECTED').map((p) => p.id));
  const tambahanDitolak = new Map(tambahan.filter((t) => t.status === 'REJECTED').map((t) => [t.id, t]));

  const terakhir = new Map<string, Penolakan>();
  for (const l of log) {
    if (l.toStatus !== 'REJECTED') continue;
    const kunci = l.addendumId ?? `proyek:${l.projectId}`;
    if (l.addendumId ? !tambahanDitolak.has(l.addendumId) : !proyekDitolak.has(l.projectId)) continue;
    const lama = terakhir.get(kunci);
    if (lama && lama.tanggal >= l.createdAt) continue;
    terakhir.set(kunci, {
      proyekId: l.projectId,
      nama: namaProyek.get(l.projectId) ?? '(proyek terhapus)',
      tambahan: l.addendumId ? tambahanDitolak.get(l.addendumId)!.number : null,
      alasan: l.note?.trim() || null,
      oleh: l.userName,
      tanggal: l.createdAt,
    });
  }
  // Proyek yang ditolak sebelum riwayat status dicatat tetap ditampilkan,
  // walau alasannya tidak diketahui.
  for (const p of proyek) {
    if (p.status !== 'REJECTED' || terakhir.has(`proyek:${p.id}`)) continue;
    terakhir.set(`proyek:${p.id}`, {
      proyekId: p.id, nama: p.name, tambahan: null, alasan: null, oleh: '—', tanggal: p.updatedAt,
    });
  }
  return [...terakhir.values()].sort((a, b) => b.tanggal.getTime() - a.tanggal.getTime());
}
