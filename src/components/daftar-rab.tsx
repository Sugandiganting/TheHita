'use client';

import Link from 'next/link';
import { useState } from 'react';
import { formatDate, formatPeriod, formatRupiah } from '@/lib/format';
import {
  SARINGAN_RAB_KOSONG, saringRab, type BarisRabCari, type RabCari, type SaringanRab,
} from '@/lib/rab-cari';
import { Badge, EmptyState } from './ui';

export type RabTampil = RabCari & {
  bersama: boolean;
  akunTumpang: number;
  /** Realisasi menurut jurnal, sebagai pembanding. */
  realisasiJurnal: number;
  perBarang: boolean;
};

const LABEL_STATUS_BARIS = { BELUM: 'Belum', SEBAGIAN: 'Sebagian', SELESAI: 'Selesai' } as const;
const NADA_STATUS_BARIS = { BELUM: 'amber', SEBAGIAN: 'blue', SELESAI: 'green' } as const;
/** Batas baris rincian yang dirender; totalnya tetap dari seluruh yang cocok. */
const MAKS_RINCIAN = 300;

/**
 * Daftar RAB dengan penyaring dua tingkat (RAB-nya dan baris rinciannya)
 * beserta total dari hasil saringan — lihat src/lib/rab-cari.ts.
 */
export function DaftarRab({
  daftar, baris, jenis, pemilik, kini, bulanAwal,
}: {
  daftar: RabTampil[];
  baris: BarisRabCari[];
  /** Nama-nama jenis RAB, urut seperti di Master Data. */
  jenis: string[];
  pemilik: string[];
  kini: string;
  /** Bulan dari tautan rekap (?bulan=), bila ada. */
  bulanAwal: string | null;
}) {
  const [f, setF] = useState<SaringanRab>({
    ...SARINGAN_RAB_KOSONG, bulanDari: bulanAwal ?? '', bulanSampai: bulanAwal ?? '',
  });
  const ubah = (x: Partial<SaringanRab>) => setF((lama) => ({ ...lama, ...x }));
  const hasil = saringRab(daftar, baris, f);
  const disaring = JSON.stringify(f) !== JSON.stringify(SARINGAN_RAB_KOSONG);
  const tampil = hasil.rab as { rab: RabTampil; anggaran: number; realisasi: number; baris: number }[];
  const sisa = hasil.total.anggaran - hasil.total.realisasi;

  if (daftar.length === 0) {
    return (
      <EmptyState
        title="Belum ada RAB"
        description="Buat RAB pertama lewat tombol RAB baru di atas, lalu isi rinciannya — per barang untuk Purchasing, per akun untuk yang lain."
      />
    );
  }

  return (
    <div className="space-y-4">
      <div className="grid gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="sm:col-span-2">
          <label className="label" htmlFor="rc-cari">Cari</label>
          <input id="rc-cari" className="input" value={f.cari} onChange={(e) => ubah({ cari: e.target.value })}
            placeholder="Barang, akun, atau catatan — mis. STAAH, Gaji, HK-001" />
        </div>
        <div>
          <label className="label" htmlFor="rc-jenis">Jenis RAB</label>
          <select id="rc-jenis" className="input" value={f.jenis} onChange={(e) => ubah({ jenis: e.target.value })}>
            <option value="">Semua jenis</option>
            {jenis.map((j) => <option key={j} value={j}>{j}</option>)}
          </select>
        </div>
        <div>
          <label className="label" htmlFor="rc-pemilik">Pemilik</label>
          <select id="rc-pemilik" className="input" value={f.pemilik} onChange={(e) => ubah({ pemilik: e.target.value })}>
            <option value="">Semua pemilik</option>
            {pemilik.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
        </div>
        <div>
          <label className="label" htmlFor="rc-status">Status RAB</label>
          <select id="rc-status" className="input" value={f.statusRab}
            onChange={(e) => ubah({ statusRab: e.target.value as SaringanRab['statusRab'] })}>
            <option value="SEMUA">Semua</option>
            <option value="DRAFT">Draf</option>
            <option value="ACTIVE">Disahkan</option>
          </select>
        </div>
        <div>
          <label className="label" htmlFor="rc-real">Status realisasi</label>
          <select id="rc-real" className="input" value={f.statusRealisasi}
            onChange={(e) => ubah({ statusRealisasi: e.target.value as SaringanRab['statusRealisasi'] })}>
            <option value="SEMUA">Semua</option>
            <option value="BELUM">Belum realisasi</option>
            <option value="SUDAH">Sudah realisasi</option>
            <option value="SEBAGIAN">Sebagian</option>
            <option value="SELESAI">Selesai</option>
          </select>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:col-span-2">
          <div>
            <label className="label" htmlFor="rc-bdari">Bulan dari</label>
            <input id="rc-bdari" type="month" className="input" value={f.bulanDari} onChange={(e) => ubah({ bulanDari: e.target.value })} />
          </div>
          <div>
            <label className="label" htmlFor="rc-bsampai">Bulan sampai</label>
            <input id="rc-bsampai" type="month" className="input" value={f.bulanSampai} onChange={(e) => ubah({ bulanSampai: e.target.value })} />
          </div>
        </div>
        <div>
          <label className="label" htmlFor="rc-dasar">Tanggal</label>
          <select id="rc-dasar" className="input" value={f.dasarTanggal}
            onChange={(e) => ubah({ dasarTanggal: e.target.value as SaringanRab['dasarTanggal'] })}>
            <option value="RENCANA">Tanggal rencana</option>
            <option value="REALISASI">Tanggal realisasi</option>
          </select>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:col-span-1 lg:col-span-1">
          <div>
            <label className="label" htmlFor="rc-tdari">Dari</label>
            <input id="rc-tdari" type="date" className="input px-2" value={f.tanggalDari} onChange={(e) => ubah({ tanggalDari: e.target.value })} />
          </div>
          <div>
            <label className="label" htmlFor="rc-tsampai">Sampai</label>
            <input id="rc-tsampai" type="date" className="input px-2" value={f.tanggalSampai} onChange={(e) => ubah({ tanggalSampai: e.target.value })} />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600 sm:col-span-2 lg:col-span-4">
          <span>
            Menampilkan <strong>{hasil.total.jumlahRab}</strong> dari {daftar.length} RAB
            {hasil.perBaris && <> · <strong>{hasil.total.jumlahBaris}</strong> baris rincian cocok</>}.
          </span>
          {disaring && (
            <button type="button" className="font-medium text-brand-700 hover:underline" onClick={() => setF(SARINGAN_RAB_KOSONG)}>
              Hapus penyaring
            </button>
          )}
        </div>
      </div>

      {/* Total dari hasil saringan. */}
      <dl className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-lg border border-slate-200 p-3">
          <dt className="text-xs uppercase tracking-wide text-slate-500">Dianggarkan{hasil.perBaris ? ' (yang cocok)' : ''}</dt>
          <dd className="text-lg font-semibold tabular-nums text-slate-900">{formatRupiah(hasil.total.anggaran)}</dd>
        </div>
        <div className="rounded-lg border border-slate-200 p-3">
          <dt className="text-xs uppercase tracking-wide text-slate-500">Realisasi dilaporkan</dt>
          <dd className="text-lg font-semibold tabular-nums text-slate-900">{formatRupiah(hasil.total.realisasi)}</dd>
        </div>
        <div className="rounded-lg border border-slate-200 p-3">
          <dt className="text-xs uppercase tracking-wide text-slate-500">Sisa</dt>
          <dd className={`text-lg font-semibold tabular-nums ${sisa < 0 ? 'text-red-600' : 'text-emerald-700'}`}>{formatRupiah(sisa)}</dd>
        </div>
      </dl>

      {tampil.length === 0 ? (
        <p className="py-6 text-center text-sm text-slate-500">Tidak ada RAB yang cocok dengan penyaring.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px]">
            <thead className="border-b border-slate-200">
              <tr>
                <th className="th">Pemilik</th>
                <th className="th">Jenis</th>
                <th className="th">Bulan</th>
                <th className="th">Status</th>
                <th className="th num">Baris</th>
                <th className="th num">Dianggarkan</th>
                <th className="th num">Realisasi</th>
                <th className="th num">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {tampil.map(({ rab: r, anggaran, realisasi, baris: n }) => (
                <tr key={r.id} className="hover:bg-slate-50">
                  <td className="td">
                    <Link href={`/rab/${r.id}`} className="font-medium text-brand-700 hover:underline">{r.scope}</Link>
                    {r.bersama && <span className="ml-2 text-xs text-slate-500">ditanggung bersama</span>}
                    {r.akunTumpang > 0 && (
                      <span className="mt-0.5 block text-xs text-amber-700">{r.akunTumpang} akun juga dianggarkan di RAB lain</span>
                    )}
                  </td>
                  <td className="td"><Badge tone={r.perBarang ? 'brand' : 'slate'}>{r.jenis}</Badge></td>
                  <td className="td">
                    {formatPeriod(r.period)}
                    {r.period === kini && <span className="ml-2 text-xs font-medium text-brand-700">bulan ini</span>}
                  </td>
                  <td className="td">
                    <Badge tone={r.status === 'ACTIVE' ? 'brand' : 'slate'}>{r.status === 'ACTIVE' ? 'Disahkan' : 'Draf'}</Badge>
                  </td>
                  <td className="td num">
                    {hasil.perBaris ? <>{n}<span className="text-xs text-slate-400">/{r.jumlahBaris}</span></> : r.jumlahBaris}
                  </td>
                  <td className="td num whitespace-nowrap">
                    {formatRupiah(anggaran)}
                    {hasil.perBaris && anggaran !== r.totalAnggaran && (
                      <span className="block text-[11px] text-slate-400">dari {formatRupiah(r.totalAnggaran)}</span>
                    )}
                  </td>
                  <td className="td num whitespace-nowrap">
                    {formatRupiah(realisasi)}
                    {!hasil.perBaris && r.realisasiJurnal !== 0 && Math.round(r.realisasiJurnal) !== Math.round(realisasi) && (
                      <span className="block text-[11px] text-slate-400">jurnal {formatRupiah(r.realisasiJurnal)}</span>
                    )}
                  </td>
                  <td className="td num">
                    <Link href={`/rab/${r.id}`} className="text-xs font-medium text-brand-700 hover:underline">
                      {r.jumlahBaris === 0 ? 'Isi anggaran →' : 'Buka →'}
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot className="border-t-2 border-slate-200 font-semibold">
              <tr>
                <td className="td" colSpan={4}>{disaring ? 'Total yang ditampilkan' : 'Total'}</td>
                <td className="td num">{hasil.total.jumlahBaris}</td>
                <td className="td num whitespace-nowrap">{formatRupiah(hasil.total.anggaran)}</td>
                <td className="td num whitespace-nowrap">{formatRupiah(hasil.total.realisasi)}</td>
                <td className="td" />
              </tr>
            </tfoot>
          </table>
        </div>
      )}

      {hasil.perBaris && hasil.baris.length > 0 && (
        <div>
          <h3 className="mb-2 text-sm font-semibold text-slate-900">
            Rincian yang cocok <span className="font-normal text-slate-500">— {hasil.baris.length} baris</span>
          </h3>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[860px]">
              <thead className="border-b border-slate-200">
                <tr>
                  <th className="th">Bulan</th>
                  <th className="th">RAB</th>
                  <th className="th">Rincian</th>
                  <th className="th">Rencana</th>
                  <th className="th num">Anggaran</th>
                  <th className="th num">Realisasi</th>
                  <th className="th">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {hasil.baris.slice(0, MAKS_RINCIAN).map((b) => (
                  <tr key={b.lineId} className="hover:bg-slate-50">
                    <td className="td whitespace-nowrap">{formatPeriod(b.rab.period)}</td>
                    <td className="td whitespace-nowrap">
                      <Link href={`/rab/${b.rab.id}`} className="text-brand-700 hover:underline">{b.rab.scope}</Link>
                      <span className="block text-xs text-slate-500">{b.rab.jenis}</span>
                    </td>
                    <td className="td min-w-[220px]">
                      <span className="text-slate-900">{b.label}</span>
                      {b.catatan && <span className="block text-xs text-slate-600">{b.catatan}</span>}
                      {!b.label.startsWith(b.akun.split(' ')[0]) && <span className="block text-xs text-slate-400">{b.akun}</span>}
                    </td>
                    <td className="td whitespace-nowrap">{b.tanggal ? formatDate(b.tanggal) : <span className="text-xs text-slate-400">—</span>}</td>
                    <td className="td num whitespace-nowrap">{formatRupiah(b.anggaran)}</td>
                    <td className="td num whitespace-nowrap">
                      {b.realisasi > 0 ? formatRupiah(b.realisasi) : <span className="text-slate-400">—</span>}
                      {b.tanggalRealisasi && <span className="block text-[11px] text-slate-500">tgl {formatDate(b.tanggalRealisasi)}</span>}
                    </td>
                    <td className="td"><Badge tone={NADA_STATUS_BARIS[b.status]}>{LABEL_STATUS_BARIS[b.status]}</Badge></td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="border-t-2 border-slate-200 font-semibold">
                <tr>
                  <td className="td" colSpan={4}>Total {hasil.baris.length} baris</td>
                  <td className="td num whitespace-nowrap">{formatRupiah(hasil.total.anggaran)}</td>
                  <td className="td num whitespace-nowrap">{formatRupiah(hasil.total.realisasi)}</td>
                  <td className="td" />
                </tr>
              </tfoot>
            </table>
          </div>
          {hasil.baris.length > MAKS_RINCIAN && (
            <p className="mt-2 text-xs text-slate-500">
              Ditampilkan {MAKS_RINCIAN} baris pertama; totalnya tetap dari seluruh {hasil.baris.length} baris. Persempit penyaringnya untuk melihat sisanya.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
