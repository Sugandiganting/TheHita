'use client';

import { useActionState, useState, useTransition, type FormEvent } from 'react';
import Link from 'next/link';
import { imporProyek, type HasilImporProyek } from '@/app/proyek/impor/actions';
import { formatDate, formatRupiah } from '@/lib/format';
import { Badge } from './ui';

const LABEL_KEADAAN = { BARU: 'Proyek baru', TIMPA: 'Ganti isi Draft', DITOLAK: 'Tidak diimpor' } as const;
const NADA_KEADAAN = { BARU: 'green', TIMPA: 'amber', DITOLAK: 'red' } as const;

/**
 * Formulir impor proyek. Periksa menjalankan semua pemeriksaan tanpa menulis;
 * Impor menyimpannya. Dikirim lewat onSubmit supaya berkas yang sudah dipilih
 * tidak dikosongkan React setelah Periksa.
 */
export function ImporProyekForm() {
  const [hasil, kirim] = useActionState(imporProyek, null);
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
          <label className="label" htmlFor="impor-proyek-file">Berkas Excel proyek (.xlsx)</label>
          <input id="impor-proyek-file" name="file" type="file" accept=".xlsx" className="input" required />
          <p className="mt-1 text-xs text-slate-500">
            Template dari tombol di atas. Sheet Petunjuk, Contoh, dan Daftar tidak ikut diimpor; sheet yang masih kosong dilewati.
          </p>
        </div>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" name="timpa" value="ya" className="mt-1 h-4 w-4 rounded border-slate-300" />
          <span>
            Timpa proyek Draft yang namanya sama
            <span className="block text-xs text-slate-500">
              Data proyek dan seluruh itemnya diganti dengan isi Excel. Proyek yang sudah diajukan tidak pernah disentuh.
            </span>
          </span>
        </label>
        <div className="flex flex-wrap gap-2">
          <button type="submit" value="periksa" disabled={sibuk} className="btn-secondary">
            {sibuk && mode === 'periksa' ? 'Memeriksa…' : 'Periksa dulu'}
          </button>
          <button type="submit" value="impor" disabled={sibuk} className="btn-primary">
            {sibuk && mode === 'impor' ? 'Mengimpor…' : 'Impor sebagai Draft'}
          </button>
        </div>
      </form>

      {hasil && <HasilImpor hasil={hasil} />}
    </div>
  );
}

function HasilImpor({ hasil }: { hasil: HasilImporProyek }) {
  return (
    <div className="space-y-4">
      <p className={`rounded-lg border p-3 text-sm ${
        !hasil.ok ? 'border-red-200 bg-red-50 text-red-800'
          : hasil.ditulis ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
            : 'border-brand-200 bg-brand-50 text-brand-900'
      }`}>
        {hasil.pesan}
        {hasil.ditulis && <> <Link href="/proyek" className="font-medium underline">Lihat daftar proyek →</Link></>}
      </p>

      {hasil.proyek.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px]">
            <thead className="border-b border-slate-200">
              <tr>
                <th className="th">Proyek</th>
                <th className="th">Cabang</th>
                <th className="th">Mulai</th>
                <th className="th num">Item</th>
                <th className="th num">Anggaran</th>
                <th className="th">Keadaan</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {hasil.proyek.map((p) => (
                <tr key={p.sheet}>
                  <td className="td">{p.nama}<span className="block text-xs text-slate-500">sheet {p.sheet}</span></td>
                  <td className="td text-sm">{p.pemilik || '—'}</td>
                  <td className="td whitespace-nowrap">{p.mulai ? formatDate(new Date(p.mulai)) : '—'}</td>
                  <td className="td num">{p.item}</td>
                  <td className="td num whitespace-nowrap">{formatRupiah(p.total)}</td>
                  <td className="td"><Badge tone={NADA_KEADAAN[p.keadaan]}>{LABEL_KEADAAN[p.keadaan]}</Badge></td>
                </tr>
              ))}
            </tbody>
            <tfoot className="border-t-2 border-slate-200 font-semibold">
              <tr>
                <td className="td" colSpan={3}>Total</td>
                <td className="td num">{hasil.proyek.reduce((t, p) => t + p.item, 0)}</td>
                <td className="td num whitespace-nowrap">{formatRupiah(hasil.proyek.reduce((t, p) => t + p.total, 0))}</td>
                <td className="td" />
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
