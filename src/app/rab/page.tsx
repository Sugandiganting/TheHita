import Link from 'next/link';
import { prisma } from '@/lib/db';
import { getBarisRabCari, getBudgetList, getJenisRab } from '@/lib/queries';
import { currentPeriod } from '@/lib/period';
import { formatPeriod, formatPeriodShort, formatRupiah, formatRupiahShort } from '@/lib/format';
import { PMS_SOURCES, type PmsSource } from '@/lib/coa-legacy';
import { COA_TEMPLATE } from '@/lib/coa-template';
import { namaPenanggung, penanggungBeban } from '@/lib/beban-bersama';
import { jenisPerBarang, kodePerBarang, namaJenis, rekapJenisPerBulan, urutkanRabTerdekat } from '@/lib/rab';
import type { SearchParams } from '@/lib/search-params';
import { type ScopeOption } from '@/components/budget-form';
import { RabBaruDialog } from '@/components/budget-dialog';
import { DaftarRab, type RabTampil } from '@/components/daftar-rab';
import { Badge, Card, EmptyState, PageHeader, SectionTitle } from '@/components/ui';
import { CABANG_SAJA } from '@/lib/penampung-master';

import { hakSaya } from '@/lib/hak-akses-server';

export const dynamic = 'force-dynamic';

/**
 * Pemilik RAB yang tersedia: tiap cabang aktif, ditambah tiap kelompok
 * penanggung yang benar-benar dipakai aturan beban bersama. Daftarnya
 * diturunkan dari aturan itu, bukan diketik ulang, supaya tidak pernah
 * berbeda dengan cara realisasinya dikelompokkan.
 */
async function daftarScope(): Promise<ScopeOption[]> {
  const units = await prisma.businessUnit.findMany({
    where: CABANG_SAJA,
    orderBy: { code: 'asc' },
    select: { code: true, name: true },
  });
  const opsi: ScopeOption[] = units.map((u) => ({
    code: u.code,
    label: `${u.code} — ${u.name}`,
    bersama: false,
  }));

  const namaUnit = new Map(units.map((u) => [u.code, u.name]));
  const kelompok = new Set<string>();
  for (const pms of Object.keys(PMS_SOURCES) as PmsSource[]) {
    for (const akun of COA_TEMPLATE) {
      if (akun.isHeader) continue;
      const nama = namaPenanggung(penanggungBeban(akun.code, pms));
      if (nama) kelompok.add(nama);
    }
  }
  for (const k of [...kelompok].sort()) {
    opsi.push({
      code: k,
      label: `${k} — ${k.split('+').map((c) => namaUnit.get(c) ?? c).join(' & ')}`,
      bersama: true,
    });
  }
  return opsi;
}

export default async function RabPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = await searchParams;
  const [semua, scopes, jenis, barisCari] = await Promise.all([
    getBudgetList(), daftarScope(), getJenisRab(), getBarisRabCari(),
  ]);
  // Bulan berjalan di atas, lalu bulan-bulan depan, baru yang sudah lewat.
  const kini = currentPeriod();
  const rekap = rekapJenisPerBulan(semua, jenis.map((j) => j.code));
  const perBarang = kodePerBarang(jenis);
  // Saringan bulan dari tabel rekap; bulan yang tidak punya RAB diabaikan.
  const mintaBulan = Array.isArray(params.bulan) ? params.bulan[0] : params.bulan;
  const bulanDipilih = mintaBulan && rekap.bulan.includes(mintaBulan) ? mintaBulan : null;
  const bolehImpor = (await hakSaya()).has('rab.impor');
  // Seluruh RAB, diurutkan; saringannya (termasuk bulan dari tabel rekap)
  // dikerjakan di daftarnya sendiri supaya totalnya ikut hasil saringan.
  const daftar: RabTampil[] = urutkanRabTerdekat(semua, kini, jenis.map((j) => j.code)).map((r) => ({
    id: r.id, scope: r.scope, period: r.period, kind: r.kind, jenis: namaJenis(jenis, r.kind), status: r.status,
    totalAnggaran: r.totalAnggaran, realisasiDilaporkan: r.realisasiDilaporkan, jumlahBaris: r.jumlahBaris,
    bersama: r.bersama, akunTumpang: r.akunTumpang.length, realisasiJurnal: r.totalRealisasi,
    perBarang: jenisPerBarang(r.kind, perBarang),
  }));
  const pemilik = [...new Set(semua.map((r) => r.scope))].sort();

  return (
    <>
      <PageHeader
        title="Input RAB"
        description="Rencana Anggaran Biaya per bulan. Satu RAB dimiliki satu cabang, atau satu kelompok cabang untuk biaya yang ditanggung bersama. RAB Purchasing disusun per barang; Umum, HR, dan jenis lain per akun."
        action={
          <div className="flex flex-wrap gap-2">
            {bolehImpor && <Link href="/rab/impor" className="btn-secondary">Impor dari Excel</Link>}
            <RabBaruDialog scopes={scopes} jenis={jenis} defaultPeriod={currentPeriod()} />
          </div>
        }
      />

      {rekap.bulan.length > 0 && (
        <Card className="card-pad mb-6 min-w-0">
          <SectionTitle hint="Total anggaran seluruh pemilik, per jenis RAB dan per bulan — draf maupun yang sudah disahkan. Klik nama bulan untuk menampilkan RAB bulan itu saja di daftar di bawah.">
            Rekap per jenis
          </SectionTitle>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px]">
              <thead className="border-b border-slate-200">
                <tr>
                  <th className="th">Jenis</th>
                  {rekap.bulan.map((p) => (
                    <th key={p} className={`th num whitespace-nowrap ${p === kini ? 'bg-brand-50/60' : ''}`}>
                      <Link
                        href={bulanDipilih === p ? '/rab' : `/rab?bulan=${p}`}
                        className={`hover:underline ${bulanDipilih === p ? 'text-brand-700 underline' : ''}`}
                        title={bulanDipilih === p ? 'Tampilkan semua bulan' : `Tampilkan RAB ${formatPeriod(p)} saja`}
                      >
                        {formatPeriodShort(p)}
                      </Link>
                      {p === kini && <span className="block text-[10px] font-normal normal-case text-brand-700">bulan ini</span>}
                    </th>
                  ))}
                  <th className="th num">Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rekap.baris.map((b) => (
                  <tr key={b.kind}>
                    <td className="td whitespace-nowrap">
                      <Badge tone={jenisPerBarang(b.kind, perBarang) ? 'brand' : 'slate'}>{namaJenis(jenis, b.kind)}</Badge>
                    </td>
                    {rekap.bulan.map((p) => {
                      const sel = b.perBulan.get(p);
                      return (
                        <td
                          key={p}
                          className={`td num whitespace-nowrap ${p === kini ? 'bg-brand-50/60' : ''}`}
                          title={sel ? `${formatRupiah(sel.anggaran)} dari ${sel.jumlah} RAB` : undefined}
                        >
                          {sel ? (
                            <>
                              {formatRupiahShort(sel.anggaran)}
                              <span className="block text-[11px] text-slate-400">{sel.jumlah} RAB</span>
                            </>
                          ) : (
                            <span className="text-slate-300">—</span>
                          )}
                        </td>
                      );
                    })}
                    <td className="td num whitespace-nowrap font-medium">{formatRupiahShort(b.total)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="border-t-2 border-slate-200 font-semibold">
                <tr>
                  <td className="td">Total</td>
                  {rekap.bulan.map((p) => (
                    <td key={p} className={`td num whitespace-nowrap ${p === kini ? 'bg-brand-50/60' : ''}`} title={formatRupiah(rekap.totalBulan.get(p) ?? 0)}>
                      {formatRupiahShort(rekap.totalBulan.get(p) ?? 0)}
                    </td>
                  ))}
                  <td className="td num whitespace-nowrap">{formatRupiahShort(rekap.total)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </Card>
      )}

      <Card className="card-pad min-w-0">
        <SectionTitle hint="Rincian anggaran diisi di dalam RAB — klik nama pemiliknya untuk membuka. Penyaring bisa mencari sampai ke baris rincian (barang, akun, catatan); total di bawahnya mengikuti hasil saringan.">
          Daftar RAB
        </SectionTitle>
        <DaftarRab
          key={bulanDipilih ?? 'semua'}
          daftar={daftar}
          baris={barisCari}
          jenis={jenis.map((j) => j.name)}
          pemilik={pemilik}
          kini={kini}
          bulanAwal={bulanDipilih}
        />
      </Card>
    </>
  );
}
