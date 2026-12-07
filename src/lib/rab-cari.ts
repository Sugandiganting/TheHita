/**
 * Penyaring daftar RAB di menu Input RAB.
 *
 * Dua tingkat:
 * - RAB-nya sendiri: jenis, pemilik, status (draf/disahkan), rentang bulan;
 * - baris rinciannya: kata kunci (barang, akun, catatan), status realisasi,
 *   dan rentang tanggal rencana atau realisasi.
 *
 * Bila penyaring tingkat baris aktif, sebuah RAB hanya tampil bila punya
 * baris yang cocok, dan totalnya dihitung dari baris-baris itu saja — supaya
 * pertanyaan seperti "berapa total STAAH di semua RAB" terjawab langsung.
 */

export type StatusBarisRab = 'BELUM' | 'SEBAGIAN' | 'SELESAI';

export type BarisRabCari = {
  budgetId: string;
  lineId: string;
  /** Barang (kode + nama) atau akun (kode + nama). */
  label: string;
  akun: string;
  catatan: string | null;
  /** Tanggal rencana belanja. */
  tanggal: Date | null;
  anggaran: number;
  /** Realisasi yang dilaporkan; 0 bila belum. */
  realisasi: number;
  status: StatusBarisRab;
  /** Pembayaran terakhir. */
  tanggalRealisasi: Date | null;
};

export type RabCari = {
  id: string;
  scope: string;
  /** "YYYY-MM" */
  period: string;
  kind: string;
  /** Nama jenisnya: HR, Purchasing, … */
  jenis: string;
  status: string;
  totalAnggaran: number;
  realisasiDilaporkan: number;
  jumlahBaris: number;
};

export type SaringanRab = {
  cari: string;
  /** Nama-nama jenis yang dipilih; kosong = semua. */
  jenis: string[];
  /** Kode pemilik (THU, THL+SKR, …); kosong = semua. */
  pemilik: string;
  statusRab: 'SEMUA' | 'DRAFT' | 'ACTIVE';
  statusRealisasi: 'SEMUA' | 'BELUM' | 'SUDAH' | 'SEBAGIAN' | 'SELESAI';
  /** "YYYY-MM", inklusif. */
  bulanDari: string;
  bulanSampai: string;
  dasarTanggal: 'RENCANA' | 'REALISASI';
  /** "YYYY-MM-DD", inklusif. */
  tanggalDari: string;
  tanggalSampai: string;
};

export const SARINGAN_RAB_KOSONG: SaringanRab = {
  cari: '', jenis: [], pemilik: '', statusRab: 'SEMUA', statusRealisasi: 'SEMUA',
  bulanDari: '', bulanSampai: '', dasarTanggal: 'RENCANA', tanggalDari: '', tanggalSampai: '',
};

export type HasilSaringRab = {
  rab: { rab: RabCari; anggaran: number; realisasi: number; baris: number }[];
  /** Baris rincian yang cocok — hanya diisi bila penyaring tingkat baris aktif. */
  baris: (BarisRabCari & { rab: RabCari })[];
  /** Ada penyaring tingkat baris yang aktif. */
  perBaris: boolean;
  total: { anggaran: number; realisasi: number; jumlahRab: number; jumlahBaris: number };
};

const hari = (d: Date) => d.toISOString().slice(0, 10);

export function saringRab(daftar: readonly RabCari[], semuaBaris: readonly BarisRabCari[], f: SaringanRab): HasilSaringRab {
  const cari = f.cari.trim().toLowerCase();
  const adaTanggal = Boolean(f.tanggalDari || f.tanggalSampai);
  const perBaris = Boolean(cari) || f.statusRealisasi !== 'SEMUA' || adaTanggal;

  const perRab = new Map<string, BarisRabCari[]>();
  for (const b of semuaBaris) perRab.set(b.budgetId, [...(perRab.get(b.budgetId) ?? []), b]);

  const cocokBaris = (b: BarisRabCari, cariLewatRab: boolean) => {
    if (cari && !cariLewatRab && !`${b.label} ${b.akun} ${b.catatan ?? ''}`.toLowerCase().includes(cari)) return false;
    const s = f.statusRealisasi;
    if (s === 'BELUM' && b.status !== 'BELUM') return false;
    if (s === 'SUDAH' && b.status === 'BELUM') return false;
    if (s === 'SEBAGIAN' && b.status !== 'SEBAGIAN') return false;
    if (s === 'SELESAI' && b.status !== 'SELESAI') return false;
    if (adaTanggal) {
      const t = f.dasarTanggal === 'REALISASI' ? b.tanggalRealisasi : b.tanggal;
      if (!t) return false;
      if (f.tanggalDari && hari(t) < f.tanggalDari) return false;
      if (f.tanggalSampai && hari(t) > f.tanggalSampai) return false;
    }
    return true;
  };

  const hasil: HasilSaringRab = { rab: [], baris: [], perBaris, total: { anggaran: 0, realisasi: 0, jumlahRab: 0, jumlahBaris: 0 } };
  for (const r of daftar) {
    if (f.jenis.length > 0 && !f.jenis.includes(r.jenis)) continue;
    if (f.pemilik && r.scope !== f.pemilik) continue;
    if (f.statusRab !== 'SEMUA' && r.status !== f.statusRab) continue;
    if (f.bulanDari && r.period < f.bulanDari) continue;
    if (f.bulanSampai && r.period > f.bulanSampai) continue;

    if (!perBaris) {
      hasil.rab.push({ rab: r, anggaran: r.totalAnggaran, realisasi: r.realisasiDilaporkan, baris: r.jumlahBaris });
      continue;
    }
    // Kata kunci yang cocok dengan pemilik atau jenisnya berlaku untuk seluruh RAB.
    const cariLewatRab = Boolean(cari) && `${r.scope} ${r.jenis}`.toLowerCase().includes(cari);
    const cocok = (perRab.get(r.id) ?? []).filter((b) => cocokBaris(b, cariLewatRab));
    if (cocok.length === 0) continue;
    hasil.rab.push({
      rab: r,
      anggaran: cocok.reduce((t, b) => t + b.anggaran, 0),
      realisasi: cocok.reduce((t, b) => t + b.realisasi, 0),
      baris: cocok.length,
    });
    hasil.baris.push(...cocok.map((b) => ({ ...b, rab: r })));
  }
  for (const x of hasil.rab) {
    hasil.total.anggaran += x.anggaran;
    hasil.total.realisasi += x.realisasi;
    hasil.total.jumlahBaris += x.baris;
  }
  hasil.total.jumlahRab = hasil.rab.length;
  return hasil;
}
