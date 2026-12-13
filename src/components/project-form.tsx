'use client';

import Link from 'next/link';
import { useActionState, useState } from 'react';
import { useFormStatus } from 'react-dom';
import { deleteProject, saveProject, type ActionState } from '@/app/actions';
import { formatRupiah } from '@/lib/format';
import { monthlyInstallment } from '@/lib/forecast';
import { MoneyInput } from './money-input';
import { PilihBanyak } from './pilih-banyak';
import {
  PEMBAGIAN_MANAGEMENT, UNIT_BERSAMA, normalScope, periksaPembagian, porsiCabang, tulisPembagian, urutCabang,
  type Pembagian,
} from '@/lib/proyek-bersama';

const initial: ActionState = { ok: false, message: '' };

export type ProjectFormValues = {
  id?: string;
  name?: string;
  unitId?: string;
  status?: string;
  startDate?: string;
  endDate?: string;
  description?: string;
  fundingType?: string;
  fundingAmount?: number;
  fundingDate?: string;
  loanRatePct?: number;
  loanTenorMonths?: number;
  upliftRevenueMonthly?: number;
  upliftExpenseMonthly?: number;
  upliftStartDate?: string;
  markupPct?: number;
  /** Diisi bila proyek ditanggung beberapa cabang bersama. */
  pembagian?: Pembagian | null;
};

type BarisBagian = { cabang: string[]; persen: string };

/**
 * Isian penanggung proyek bersama: tiap baris satu kelompok cabang beserta
 * persennya. Bawaannya sama dengan gaji Management — separuh THU+IGYT,
 * separuh THL+SKR — bila cabang-cabang itu ada.
 */
function IsianPembagian({ kode, awal }: { kode: string[]; awal: Pembagian | null | undefined }) {
  const bawaan = awal ?? (PEMBAGIAN_MANAGEMENT.every((b) => b.scope.split('+').every((c) => kode.includes(c)))
    ? PEMBAGIAN_MANAGEMENT : null);
  const [baris, setBaris] = useState<BarisBagian[]>(
    bawaan
      ? bawaan.map((b) => ({ cabang: b.scope.split('+'), persen: String(b.persen).replace('.', ',') }))
      : [{ cabang: [], persen: '50' }, { cabang: [], persen: '50' }],
  );
  const pembagian: Pembagian = baris.map((b) => ({
    scope: normalScope(b.cabang.join('+')),
    persen: Number(b.persen.replace(',', '.')) || 0,
  }));
  const salah = periksaPembagian(pembagian, kode);
  const porsi = salah ? null : porsiCabang(pembagian);
  const ubah = (i: number, isi: Partial<BarisBagian>) =>
    setBaris((d) => d.map((b, j) => (j === i ? { ...b, ...isi } : b)));

  return (
    <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3 sm:col-span-2">
      <input type="hidden" name="pembagian" value={tulisPembagian(pembagian)} />
      <p className="text-xs text-slate-600">
        Biaya dibagi ke kelompok cabang di bawah ini, lalu rata ke cabang di dalam kelompoknya.
        Dipakai peramalan per cabang. Rencana kas gabungan tetap menghitung proyeknya penuh.
      </p>
      {baris.map((b, i) => (
        <div key={i} className="grid grid-cols-[1fr_5.5rem_auto] items-end gap-2">
          <div>
            {i === 0 && <span className="label">Kelompok cabang</span>}
            <PilihBanyak id={`p-bagian-${i}`} pilihan={urutCabang(kode)} nilai={b.cabang}
              onChange={(v) => ubah(i, { cabang: v })} semuaLabel="— pilih cabang —" />
          </div>
          <div>
            {i === 0 && <label className="label" htmlFor={`p-persen-${i}`}>Persen</label>}
            <input id={`p-persen-${i}`} inputMode="decimal" className="input" value={b.persen}
              onChange={(e) => ubah(i, { persen: e.target.value })} aria-label="Persen" />
          </div>
          <button type="button" className="mb-2 text-xs text-slate-400 hover:text-red-600 disabled:invisible"
            disabled={baris.length <= 1} onClick={() => setBaris((d) => d.filter((_, j) => j !== i))}>
            Hapus
          </button>
        </div>
      ))}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button type="button" className="text-xs font-medium text-brand-600 hover:underline"
          onClick={() => setBaris((d) => [...d, { cabang: [], persen: '' }])}>
          + Tambah kelompok
        </button>
        {salah
          ? <span className="text-xs text-red-600">{salah}</span>
          : <span className="text-xs text-slate-500">
              Per cabang: {urutCabang([...porsi!.keys()]).map((k) => [k, porsi!.get(k)!] as const).map(([k, v]) => `${k} ${Math.round(v * 10000) / 100}%`).join(' · ')}
            </span>}
      </div>
    </div>
  );
}

function SubmitButton() {
  const { pending } = useFormStatus();
  return (
    <button type="submit" className="btn-primary" disabled={pending}>
      {pending ? 'Menyimpan…' : 'Simpan proyek'}
    </button>
  );
}

/**
 * Formulir rencana proyek. Nilai yang diisi di sini langsung dipakai
 * mesin peramalan untuk menghitung dampaknya terhadap saldo kas.
 */
export function ProjectForm({
  units,
  values = {},
}: {
  units: { id: string; code: string; name: string }[];
  values?: ProjectFormValues;
}) {
  const [state, formAction] = useActionState(saveProject, initial);
  const [fundingType, setFundingType] = useState(values.fundingType ?? 'NONE');
  const [fundingAmount, setFundingAmount] = useState(String(values.fundingAmount ?? ''));
  const [rate, setRate] = useState(String(values.loanRatePct ?? 11));
  const [tenor, setTenor] = useState(String(values.loanTenorMonths ?? 60));
  const [unitPilih, setUnitPilih] = useState(values.pembagian ? UNIT_BERSAMA : (values.unitId ?? ''));

  const principal = Number(fundingAmount.replace(/[^\d]/g, '')) || 0;
  const installment =
    fundingType === 'LOAN' ? monthlyInstallment(principal, Number(rate) || 0, Number(tenor) || 0) : 0;

  return (
    <form action={formAction} className="space-y-5">
      {values.id && <input type="hidden" name="id" value={values.id} />}

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <label className="label" htmlFor="p-name">Nama proyek</label>
          <input
            id="p-name"
            name="name"
            className="input"
            defaultValue={values.name}
            placeholder="Penambahan 8 kamar baru"
            required
          />
        </div>
        <div>
          <label className="label" htmlFor="p-unit">Unit usaha</label>
          <select id="p-unit" name="unitId" className="input" value={unitPilih}
            onChange={(e) => setUnitPilih(e.target.value)} required>
            <option value="">— Pilih unit —</option>
            {units.map((u) => (
              <option key={u.id} value={u.id}>
                {u.code} — {u.name}
              </option>
            ))}
            <option value={UNIT_BERSAMA}>Bersama beberapa cabang (mis. Management)</option>
          </select>
        </div>
        <div>
          <label className="label" htmlFor="p-start">Tanggal mulai</label>
          <input id="p-start" name="startDate" type="date" className="input" defaultValue={values.startDate} required />
        </div>
        {unitPilih === UNIT_BERSAMA && <IsianPembagian kode={units.map((u) => u.code)} awal={values.pembagian} />}
        <div>
          <label className="label" htmlFor="p-end">Target selesai</label>
          <input id="p-end" name="endDate" type="date" className="input" defaultValue={values.endDate} />
        </div>
        <div>
          <label className="label" htmlFor="p-markup">Mark up bawaan item (%)</label>
          <input id="p-markup" name="markupPct" inputMode="decimal" className="input"
            defaultValue={values.markupPct ? String(values.markupPct).replace('.', ',') : ''} placeholder="10" />
          <p className="mt-1 text-xs text-slate-500">
            Cadangan karena harga pasti belum diketahui. Terisi sendiri di setiap item baru dan bisa
            diubah per item. Item yang sudah ada tidak ikut berubah.
          </p>
        </div>
        <div className="sm:col-span-2">
          <label className="label" htmlFor="p-desc">Catatan</label>
          <textarea id="p-desc" name="description" rows={2} className="input" defaultValue={values.description} />
        </div>
      </div>

      <fieldset className="rounded-lg border border-slate-200 p-4">
        <legend className="px-1 text-sm font-medium text-slate-700">Sumber dana tambahan</legend>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="p-ftype">Jenis pendanaan</label>
            <select
              id="p-ftype"
              name="fundingType"
              className="input"
              value={fundingType}
              onChange={(e) => setFundingType(e.target.value)}
            >
              <option value="NONE">Dana sendiri (kas operasional)</option>
              <option value="LOAN">Pinjaman bank</option>
              <option value="EQUITY">Setoran modal pemilik</option>
            </select>
          </div>
          <div>
            <label className="label" htmlFor="p-famount">Jumlah dana masuk</label>
            <MoneyInput
              id="p-famount"
              name="fundingAmount"
              value={fundingAmount}
              onChange={setFundingAmount}
              disabled={fundingType === 'NONE'}
            />
            {principal > 0 && <p className="mt-1 text-xs text-slate-500">{formatRupiah(principal)}</p>}
          </div>
          <div>
            <label className="label" htmlFor="p-fdate">Tanggal dana cair</label>
            <input
              id="p-fdate"
              name="fundingDate"
              type="date"
              className="input"
              defaultValue={values.fundingDate}
              disabled={fundingType === 'NONE'}
            />
          </div>
          {fundingType === 'LOAN' && (
            <>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="label" htmlFor="p-rate">Bunga (%/th)</label>
                  <input
                    id="p-rate"
                    name="loanRatePct"
                    type="number"
                    step="0.1"
                    className="input"
                    value={rate}
                    onChange={(e) => setRate(e.target.value)}
                  />
                </div>
                <div>
                  <label className="label" htmlFor="p-tenor">Tenor (bulan)</label>
                  <input
                    id="p-tenor"
                    name="loanTenorMonths"
                    type="number"
                    className="input"
                    value={tenor}
                    onChange={(e) => setTenor(e.target.value)}
                  />
                </div>
              </div>
              {installment > 0 && (
                <div className="sm:col-span-2 rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-700">
                  Cicilan per bulan: <strong>{formatRupiah(installment)}</strong>
                  <span className="block text-xs text-slate-500">
                    Total dibayar {formatRupiah(installment * (Number(tenor) || 0))} selama {tenor} bulan.
                    Cicilan mulai satu bulan setelah dana cair.
                  </span>
                </div>
              )}
            </>
          )}
        </div>
      </fieldset>

      <fieldset className="rounded-lg border border-slate-200 p-4">
        <legend className="px-1 text-sm font-medium text-slate-700">Perkiraan hasil setelah proyek jadi</legend>
        <p className="mb-3 text-xs text-slate-500">
          Opsional. Bila diisi, tambahan pendapatan dan biaya ini ikut dihitung di peramalan mulai bulan yang ditentukan.
        </p>
        <div className="grid gap-4 sm:grid-cols-3">
          <div>
            <label className="label" htmlFor="p-urev">Tambahan pendapatan/bulan</label>
            <MoneyInput
              id="p-urev"
              name="upliftRevenueMonthly"
              defaultValue={String(values.upliftRevenueMonthly || '')}
            />
          </div>
          <div>
            <label className="label" htmlFor="p-uexp">Tambahan biaya/bulan</label>
            <MoneyInput
              id="p-uexp"
              name="upliftExpenseMonthly"
              defaultValue={String(values.upliftExpenseMonthly || '')}
            />
          </div>
          <div>
            <label className="label" htmlFor="p-ustart">Mulai beroperasi</label>
            <input
              id="p-ustart"
              name="upliftStartDate"
              type="date"
              className="input"
              defaultValue={values.upliftStartDate}
            />
          </div>
        </div>
      </fieldset>

      {state.message && (
        <div
          className={`rounded-lg border px-3 py-2 text-sm ${
            state.ok ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-red-200 bg-red-50 text-red-700'
          }`}
        >
          {state.message}
          {/* Proyek baru: dua jalan sesudahnya, isi rinciannya atau kembali ke daftar. */}
          {state.ok && state.id && (
            <span className="mt-2 flex flex-wrap gap-2">
              <Link href={`/proyek/${state.id}`} className="btn-primary">Isi rincian biaya →</Link>
              <Link href="/proyek" className="btn-secondary">Ke daftar proyek</Link>
            </span>
          )}
        </div>
      )}

      <SubmitButton />
    </form>
  );
}

/**
 * Hapus proyek, dua langkah: sekali untuk bertanya, sekali untuk sungguhan.
 * Menghapus proyek ikut menghapus seluruh item biaya dan riwayat
 * persetujuannya, jadi tidak boleh terjadi karena satu klik yang meleset.
 */
export function HapusProyekTombol({ id, nama }: { id: string; nama: string }) {
  const [yakin, setYakin] = useState(false);
  if (!yakin) {
    return (
      <button type="button" className="btn-danger" onClick={() => setYakin(true)}>
        Hapus proyek
      </button>
    );
  }
  return (
    <form action={deleteProject} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="id" value={id} />
      <span className="text-sm text-slate-700">Hapus &ldquo;{nama}&rdquo; beserta item dan riwayatnya?</span>
      <button type="submit" className="btn-danger">Ya, hapus</button>
      <button type="button" className="btn-secondary" onClick={() => setYakin(false)}>Batal</button>
    </form>
  );
}
