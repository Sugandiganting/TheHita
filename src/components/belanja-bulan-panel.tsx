'use client';

import Link from 'next/link';
import { useState } from 'react';
import { formatDate, formatRupiah } from '@/lib/format';
import {
  LABEL_SUMBER, SARINGAN_KOSONG, jenisTersedia, keluarItem, rekapBelanja, saringBelanja,
  type ItemBelanja, type RekapBelanja, type SaringanBelanja, type SumberBelanja,
} from '@/lib/belanja-bulan';
import { CommitmentRow } from './rencana-kas-form';
import { Badge, Card, SectionTitle } from './ui';
import { PilihBanyak } from './pilih-banyak';
import { NavigasiHalaman, usePerHalaman } from './navigasi-halaman';
import { potongHalaman } from '@/lib/halaman';

const NADA_SUMBER: Record<SumberBelanja, string> = {
  RAB: 'brand',
  PROYEK: 'blue',
  KOMITMEN: 'amber',
  KEWAJIBAN: 'slate',
  CICILAN: 'slate',
};

const LABEL_STATUS = { BELUM: 'Belum dibayar', SEBAGIAN: 'Sebagian', SELESAI: 'Selesai' } as const;
const NADA_STATUS = { BELUM: 'amber', SEBAGIAN: 'blue', SELESAI: 'green' } as const;

/**
 * Seluruh uang yang harus keluar bulan ini, dari sumbernya masing-masing.
 * Realisasinya dicatat di tempat asalnya — menu RAB, menu Proyek, atau tanda
 * dibayar komitmen di sini — bukan diketik ulang di Rencana Kas.
 */
export function BelanjaBulanPanel({
  items, rekap, rabDraf, cabangTanpaRab, tanggalPosisi,
}: {
  items: ItemBelanja[];
  rekap: RekapBelanja;
  rabDraf: { id: string; nama: string; total: number }[];
  cabangTanpaRab: string[];
  tanggalPosisi: Date | null;
}) {
  const [f, setF] = useState<SaringanBelanja>(SARINGAN_KOSONG);
  const [halaman, setHalaman] = useState(1);
  const [perHalaman, setPerHalaman] = usePerHalaman('hita:belanja-bulan:per-halaman');
  // Penyaring berubah = hasilnya lain, jadi kembali ke halaman pertama.
  const ubah = (sebagian: Partial<SaringanBelanja>) => {
    setF((lama) => ({ ...lama, ...sebagian }));
    setHalaman(1);
  };
  const tampil = saringBelanja(items, f);
  const potong = potongHalaman(tampil, halaman, perHalaman);
  const rekapTampil = rekapBelanja(tampil);
  const disaring = JSON.stringify(f) !== JSON.stringify(SARINGAN_KOSONG);
  const daftarJenis = jenisTersedia(items);

  const perSumber = (Object.keys(LABEL_SUMBER) as SumberBelanja[])
    .map((s) => ({ s, keluar: tampil.filter((i) => i.sumber === s).reduce((t, i) => t + keluarItem(i), 0) }))
    .filter((x) => tampil.some((i) => i.sumber === x.s));

  return (
    <Card className="card-pad min-w-0" id="belanja-bulan">
      <SectionTitle hint="Diambil langsung dari RAB yang sudah disahkan, item proyek Approved, komitmen, kewajiban terjadwal, dan cicilan rencana belanja. Yang belum selesai dihitung sisanya; yang sudah selesai hanya realisasinya. Pembayaran sebelum atau pada tanggal posisi kas sudah ada di saldo, jadi tidak dihitung lagi. Realisasi dicatat di menu asalnya.">
        Belanja bulan ini
      </SectionTitle>

      {perSumber.length > 0 && (
        <div className="mb-4 flex flex-wrap gap-2 text-xs">
          {perSumber.map(({ s, keluar }) => (
            <span key={s} className="rounded-full border border-slate-200 px-3 py-1 text-slate-600">
              {LABEL_SUMBER[s]} akan keluar <strong className="tabular-nums text-slate-900">{formatRupiah(keluar)}</strong>
            </span>
          ))}
        </div>
      )}

      {items.length > 0 && (
        <div className="mb-4 grid gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3 sm:grid-cols-2 lg:grid-cols-3">
          <div>
            <label className="label" htmlFor="bb-cari">Cari</label>
            <input id="bb-cari" className="input" placeholder="Nama item, akun, atau cabang" value={f.cari}
              onChange={(e) => ubah({ cari: e.target.value })} />
          </div>
          <div>
            <label className="label" htmlFor="bb-jenis">Jenis</label>
            <PilihBanyak id="bb-jenis" pilihan={daftarJenis} nilai={f.jenis} onChange={(v) => ubah({ jenis: v })} semuaLabel="Semua jenis" />
          </div>
          <div>
            <label className="label" htmlFor="bb-status">Status realisasi</label>
            <select id="bb-status" className="input" value={f.status}
              onChange={(e) => ubah({ status: e.target.value as SaringanBelanja['status'] })}>
              <option value="SEMUA">Semua</option>
              <option value="BELUM">Belum realisasi</option>
              <option value="SUDAH">Sudah realisasi (sebagian atau selesai)</option>
              <option value="SEBAGIAN">Sebagian</option>
              <option value="SELESAI">Selesai</option>
            </select>
          </div>
          <div>
            <label className="label" htmlFor="bb-dasar">Tanggal</label>
            <select id="bb-dasar" className="input" value={f.dasar}
              onChange={(e) => ubah({ dasar: e.target.value as SaringanBelanja['dasar'] })}>
              <option value="REALISASI">Tanggal realisasi</option>
              <option value="RENCANA">Tanggal rencana</option>
            </select>
          </div>
          <div className="grid grid-cols-2 gap-2 lg:col-span-2">
            <div>
              <label className="label" htmlFor="bb-dari">Dari</label>
              <input id="bb-dari" type="date" className="input" value={f.dari} onChange={(e) => ubah({ dari: e.target.value })} />
            </div>
            <div>
              <label className="label" htmlFor="bb-sampai">Sampai</label>
              <input id="bb-sampai" type="date" className="input" value={f.sampai} onChange={(e) => ubah({ sampai: e.target.value })} />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600 sm:col-span-2 lg:col-span-3">
            <span>Cocok <strong>{tampil.length}</strong> dari {items.length} item.</span>
            {disaring && (
              <button type="button" className="font-medium text-brand-700 hover:underline" onClick={() => { setF(SARINGAN_KOSONG); setHalaman(1); }}>
                Hapus penyaring
              </button>
            )}
            {(f.dari || f.sampai) && f.dasar === 'REALISASI' && (
              <span className="text-slate-500">Item yang belum ada realisasinya tidak ikut, karena belum punya tanggal realisasi.</span>
            )}
          </div>
        </div>
      )}

      {items.length === 0 ? (
        <p className="py-4 text-sm text-slate-500">
          Belum ada yang harus dibayar bulan ini. Sahkan RAB bulan ini di menu RAB, atau tambahkan komitmen
          lewat panel di samping.
        </p>
      ) : tampil.length === 0 ? (
        <p className="py-4 text-sm text-slate-500">Tidak ada item yang cocok dengan penyaring.</p>
      ) : (
        <>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px]">
            <thead className="border-b border-slate-200">
              <tr>
                <th className="th">Tanggal</th>
                <th className="th">Item</th>
                <th className="th num">Rencana</th>
                <th className="th num">Dibayar</th>
                <th className="th num">Akan keluar</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {potong.isi.map((i) => {
                const keluar = keluarItem(i);
                const hemat = i.status === 'SELESAI' && i.sumber !== 'KOMITMEN' ? i.anggaran - i.dibayar : null;
                return (
                  <tr key={i.kunci} className={i.diSaldo ? 'text-slate-400' : ''}>
                    <td className="td whitespace-nowrap">
                      {i.tanggal ? formatDate(i.tanggal) : <span className="text-xs text-slate-400">belum ditentukan</span>}
                      {i.terlambat && (
                        <span className="mt-0.5 block whitespace-normal text-[11px] font-medium leading-tight text-amber-700">lewat, belum dicatat</span>
                      )}
                    </td>
                    <td className="td min-w-[170px]">
                      <span className={i.diSaldo ? '' : 'text-slate-900'}>{i.label}</span>
                      <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
                        <Badge tone={NADA_SUMBER[i.sumber]}>{LABEL_SUMBER[i.sumber]}</Badge>
                        <Badge tone={NADA_STATUS[i.status]}>{LABEL_STATUS[i.status]}</Badge>
                        {i.href ? (
                          <Link href={i.href} className="hover:text-brand-700 hover:underline">{i.asal}</Link>
                        ) : (
                          i.asal
                        )}
                        {/* Realisasi dicatat di tempat asalnya; komitmen ditandai di sini. */}
                        {i.komitmenId ? (
                          <CommitmentRow id={i.komitmenId} paid={i.status === 'SELESAI'} />
                        ) : i.href && (i.sumber === 'RAB' || i.sumber === 'PROYEK') ? (
                          <Link href={i.href} className="font-medium text-brand-700 hover:underline">Catat realisasi →</Link>
                        ) : null}
                      </span>
                    </td>
                    <td className="td num whitespace-nowrap">{formatRupiah(i.anggaran)}</td>
                    <td className="td num whitespace-nowrap">
                      {i.dibayar > 0 ? formatRupiah(i.dibayar) : <span className="text-slate-400">—</span>}
                      {i.dibayar > 0 && i.tanggalRealisasi && (
                        <span className="mt-0.5 block whitespace-normal text-[11px] leading-tight text-slate-500">tgl {formatDate(i.tanggalRealisasi)}</span>
                      )}
                      {hemat !== null && hemat !== 0 && (
                        <span className={`mt-0.5 block text-[11px] ${hemat > 0 ? 'text-emerald-700' : 'text-red-600'}`}>
                          {hemat > 0 ? 'hemat' : 'lebih'} {formatRupiah(Math.abs(hemat))}
                        </span>
                      )}
                    </td>
                    <td className="td num whitespace-nowrap font-medium">
                      {keluar > 0 ? formatRupiah(keluar) : <span className="font-normal text-slate-400">—</span>}
                      {i.sesudahPosisi > 0 && (
                        <span className="mt-0.5 block whitespace-normal text-[11px] font-normal leading-tight text-slate-500">
                          {formatRupiah(i.sesudahPosisi)} belum di saldo
                        </span>
                      )}
                      {i.diSaldo && keluar === 0 && i.dibayar > 0 && (
                        <span className="mt-0.5 block text-[11px] font-normal">sudah di saldo</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot className="border-t-2 border-slate-200 font-semibold">
              <tr>
                <td className="td" colSpan={2}>
                  {disaring ? 'Total hasil saringan' : 'Total'}
                  {potong.jumlahHalaman > 1 && (
                    <span className="block text-[11px] font-normal text-slate-500">semua halaman, bukan hanya yang tampil</span>
                  )}
                </td>
                <td className="td num whitespace-nowrap">{formatRupiah(rekapTampil.anggaran)}</td>
                <td className="td num whitespace-nowrap">{formatRupiah(rekapTampil.dibayar)}</td>
                <td className="td num whitespace-nowrap">
                  {formatRupiah(rekapTampil.keluar)}
                  {disaring && (
                    <span className="block whitespace-normal text-[11px] font-normal leading-tight text-slate-500">dari {formatRupiah(rekap.keluar)} seluruhnya</span>
                  )}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
        <NavigasiHalaman id="bb-per-halaman" halaman={potong.halaman} jumlahHalaman={potong.jumlahHalaman}
            dari={potong.dari} sampai={potong.sampai} total={tampil.length} perHalaman={perHalaman}
            onHalaman={setHalaman}
            onPerHalaman={(n) => { setPerHalaman(n); setHalaman(1); }} />
        </>
      )}

      <p className="mt-3 text-xs text-slate-500">
        <strong>Akan keluar</strong> = sisa yang belum dibayar, ditambah yang sudah dibayar sesudah posisi kas
        {tanggalPosisi ? ` ${formatDate(tanggalPosisi)}` : ''} karena belum tercermin di saldo. Jumlahnya
        dikurangkan dari boleh belanja, dari saldo bulan ini di &ldquo;Kapan kas habis&rdquo;, dan dari kemampuan
        beli di rencana belanja. Hemat hanya informasi dan tidak ikut dihitung.
      </p>

      {(rabDraf.length > 0 || cabangTanpaRab.length > 0) && (
        <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          {rabDraf.length > 0 && (
            <p>
              RAB yang masih draf <strong>belum dihitung</strong>:{' '}
              {rabDraf.map((r, n) => (
                <span key={r.id}>
                  {n > 0 && ', '}
                  <Link href={`/rab/${r.id}`} className="underline">{r.nama}</Link> ({formatRupiah(r.total)})
                </span>
              ))}
              . Sahkan di menu RAB supaya ikut dihitung.
            </p>
          )}
          {cabangTanpaRab.length > 0 && (
            <p className={rabDraf.length > 0 ? 'mt-2' : ''}>
              Belum ada RAB yang disahkan bulan ini untuk <strong>{cabangTanpaRab.join(', ')}</strong> — belanja
              cabang itu belum terhitung sama sekali.
            </p>
          )}
        </div>
      )}
    </Card>
  );
}
