'use client';

import { useActionState, useState, useTransition, type FormEvent } from 'react';
import Link from 'next/link';
import { imporRab, type HasilImporRab } from '@/app/rab/impor/actions';
import { formatPeriod, formatRupiah } from '@/lib/format';
import { Badge } from './ui';

const LABEL_KEADAAN = { BARU: 'RAB baru', TIMPA: 'Ganti isi draf', DITOLAK: 'Tidak diimpor' } as const;
const NADA_KEADAAN = { BARU: 'green', TIMPA: 'amber', DITOLAK: 'red' } as const;

/**
 * Formulir impor RAB. Tombol Periksa menjalankan semua pemeriksaan tanpa
 * menulis; Impor menyimpannya. Dikirim lewat onSubmit, bukan form action,
 * supaya berkas yang sudah dipilih tidak dikosongkan setelah Periksa — React
 * mengosongkan formulir setiap kali form action selesai.
 */
export function ImporRabForm() {
  const [hasil, kirim] = useActionState(imporRab, null);
  const [sibuk, mulai] = useTransition();
  const [mode, setMode] = useState<'periksa' | 'impor'>('periksa');

  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const tombol = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    const pilihan = tombol?.value === 'impor' ? 'impor' : 'periksa';
    setMode(pilihan);
    const data = new FormData(e.currentTarget);
    data.set('mode', pilihan);
    mulai(() => kirim(data));
  };

  return (
    <div className="space-y-6">
      <form onSubmit={onSubmit} className="space-y-4">
        <div>
          <label className="label" htmlFor="impor-rab-file">Berkas Excel RAB (.xlsx)</label>
          <input id="impor-rab-file" name="file" type="file" accept=".xlsx" className="input" required />
          <p className="mt-1 text-xs text-slate-500">
            Satu sheet per cabang (nama sheet = nama atau kode cabang), kolom CODE, NAMA BARANG, kolom bulan
            mis. &ldquo;Des 2026&rdquo;, SATUAN, HARGA, TYPE, COA, DEPARTMENT; boleh juga TOTAL REALISASI,
            EXECUTION DATE, dan URGENSI. Sheet Summary diabaikan.
          </p>
        </div>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" name="timpa" value="ya" defaultChecked className="mt-1 h-4 w-4 rounded border-slate-300" />
          <span>
            Timpa RAB draf yang sudah ada untuk cabang dan bulan yang sama
            <span className="block text-xs text-slate-500">
              Isinya diganti seluruhnya dengan isi Excel, termasuk realisasinya. RAB yang sudah disahkan tidak pernah disentuh.
            </span>
          </span>
        </label>
        <div className="flex flex-wrap gap-2">
          <button type="submit" value="periksa" disabled={sibuk} className="btn-secondary">
            {sibuk && mode === 'periksa' ? 'Memeriksa…' : 'Periksa dulu'}
          </button>
          <button type="submit" value="impor" disabled={sibuk} className="btn-primary">
            {sibuk && mode === 'impor' ? 'Mengimpor…' : 'Impor sebagai draf'}
          </button>
        </div>
      </form>

      {hasil && <HasilImpor hasil={hasil} />}
    </div>
  );
}

function HasilImpor({ hasil }: { hasil: HasilImporRab }) {
  return (
    <div className="space-y-4">
      <p className={`rounded-lg border p-3 text-sm ${
        !hasil.ok ? 'border-red-200 bg-red-50 text-red-800'
          : hasil.ditulis ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
            : 'border-brand-200 bg-brand-50 text-brand-900'
      }`}>
        {hasil.pesan}
        {hasil.ditulis && (
          <> <Link href="/rab" className="font-medium underline">Lihat daftar RAB →</Link></>
        )}
      </p>

      {hasil.rab.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px]">
            <thead className="border-b border-slate-200">
              <tr>
                <th className="th">Sheet / cabang</th>
                <th className="th">Bulan</th>
                <th className="th num">Baris</th>
                <th className="th num">Anggaran</th>
                <th className="th num">Realisasi</th>
                <th className="th num">Bertanggal</th>
                <th className="th">Keadaan</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {hasil.rab.map((r) => (
                <tr key={`${r.scope}-${r.period}`}>
                  <td className="td">{r.scope}<span className="block text-xs text-slate-500">{r.sheet}</span></td>
                  <td className="td whitespace-nowrap">{formatPeriod(r.period)}</td>
                  <td className="td num">{r.baris}</td>
                  <td className="td num whitespace-nowrap">{formatRupiah(r.total)}</td>
                  <td className="td num whitespace-nowrap">{r.realisasi > 0 ? formatRupiah(r.realisasi) : '—'}</td>
                  <td className="td num">{r.bertanggal}/{r.baris}</td>
                  <td className="td">
                    <Badge tone={NADA_KEADAAN[r.keadaan]}>{LABEL_KEADAAN[r.keadaan]}</Badge>
                    {r.keadaan === 'TIMPA' && <span className="block text-[11px] text-slate-500">{r.barisLama} baris lama diganti</span>}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot className="border-t-2 border-slate-200 font-semibold">
              <tr>
                <td className="td" colSpan={2}>Total</td>
                <td className="td num">{hasil.rab.reduce((t, r) => t + r.baris, 0)}</td>
                <td className="td num whitespace-nowrap">{formatRupiah(hasil.rab.reduce((t, r) => t + r.total, 0))}</td>
                <td className="td num whitespace-nowrap">{formatRupiah(hasil.rab.reduce((t, r) => t + r.realisasi, 0))}</td>
                <td className="td" colSpan={2} />
              </tr>
            </tfoot>
          </table>
        </div>
      )}

      {hasil.galat.length > 0 && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
          <p className="mb-1 font-medium">Harus dibereskan dulu ({hasil.galat.length}):</p>
          <ul className="list-disc space-y-1 pl-5">{hasil.galat.map((g, i) => <li key={i}>{g}</li>)}</ul>
        </div>
      )}

      {hasil.peringatan.length > 0 && (
        <details className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          <summary className="cursor-pointer font-medium">Catatan ({hasil.peringatan.length}) — tidak menghentikan impor</summary>
          <ul className="mt-2 list-disc space-y-1 pl-5">{hasil.peringatan.map((g, i) => <li key={i}>{g}</li>)}</ul>
        </details>
      )}
    </div>
  );
}
