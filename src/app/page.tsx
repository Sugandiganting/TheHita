import Link from 'next/link';
import { prisma } from '@/lib/db';
import { getRencanaKas } from '@/lib/queries';
import { currentPeriod } from '@/lib/period';
import { formatDate, formatPercent, formatPeriod, formatRupiah } from '@/lib/format';
import { NAMA_SKENARIO, SKENARIO, type Skenario } from '@/lib/rencana-kas';
import { pastikanBulanBerjalan } from '@/lib/rencana-berjalan';
import { dariJurnal, lajuHarian } from '@/lib/laju-harian';
import {
  daftarPenolakan, kasBulanIni, kelompokkanProyek, lajuPerLaporan, skalaCondong, titikGrafikLaju,
  type RingkasProyek,
} from '@/lib/dashboard';
import { bacaPembagian, teksPembagian } from '@/lib/proyek-bersama';
import { LajuHarianBlok } from '@/components/laju-harian';
import { LajuMasukChart } from '@/components/laju-masuk-chart';
import { Badge, Card, PageHeader, SectionTitle, StatCard } from '@/components/ui';

export const dynamic = 'force-dynamic';

/**
 * Dashboard: keadaan bulan berjalan dalam satu layar.
 *
 * Uang masuk, yang sudah dipakai, dan sisanya; ke mana bulan ini condong
 * (pesimis, normal, optimis) dan bagaimana uang masuk bertambah dari laporan
 * ke laporan; lalu proyek yang sedang dan akan berjalan, serta yang ditolak
 * beserta alasannya. Angka kas diambil dari Rencana Kas bulan berjalan,
 * sehingga selalu sama dengan yang terbaca di sana.
 */
export default async function DashboardPage() {
  const periode = currentPeriod();
  // Sama seperti membuka Rencana Kas: bulan berjalan dilanjutkan dari bulan
  // lalu bila belum ada, supaya Dashboard tidak kosong di awal bulan.
  await pastikanBulanBerjalan(periode);
  const hariIni = new Date();

  const [data, proyekAktif, ditolak, logTolak, tambahanDitolak] = await Promise.all([
    getRencanaKas(periode),
    prisma.project.findMany({
      where: { status: { in: ['PLANNED', 'APPROVED', 'ONGOING'] } },
      include: {
        items: { include: { pembayaran: { select: { amount: true } }, addendum: { select: { status: true } } } },
        unit: { select: { code: true } },
      },
    }),
    prisma.project.findMany({
      where: { OR: [{ status: 'REJECTED' }, { tambahan: { some: { status: 'REJECTED' } } }] },
      select: { id: true, name: true, status: true, updatedAt: true },
    }),
    prisma.projectStatusLog.findMany({
      where: { toStatus: 'REJECTED' },
      select: { projectId: true, toStatus: true, note: true, userName: true, createdAt: true, addendumId: true },
    }),
    prisma.projectAddendum.findMany({
      where: { status: 'REJECTED' },
      select: { id: true, projectId: true, number: true, status: true },
    }),
  ]);

  const kas = data ? kasBulanIni(data.saldoAkhirBulanLalu, data.terakhir) : null;
  const proyeksi = data?.dipakai ?? null;
  const baris = data && proyeksi ? lajuPerLaporan(data.period, data.checkpoint, proyeksi) : [];
  const proyek = kelompokkanProyek(proyekAktif, hariIni);
  const penolakan = daftarPenolakan(logTolak, ditolak, tambahanDitolak);
  const akanKeluar = data?.belanjaBulan.rekap.keluar ?? null;

  return (
    <>
      <PageHeader
        title="Dashboard"
        description={kas
          ? `${formatPeriod(periode)} · posisi kas per ${formatDate(kas.tanggal)}${
            umurLaporan(kas.tanggal, hariIni) > 7
              ? ` (${umurLaporan(kas.tanggal, hariIni)} hari lalu — perbarui di Rencana Kas supaya angkanya terkini)`
              : ''}.`
          : `${formatPeriod(periode)}.`}
        action={<Link href="/rencana-kas" className="btn-secondary">Buka Rencana Kas</Link>}
      />

      {/* ---- Uang masuk, dipakai, sisa ---- */}
      {kas ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <StatCard
            label="Uang masuk bulan ini"
            value={formatRupiah(kas.masuk)}
            hint={`Sampai ${formatDate(kas.tanggal)}`}
          />
          <StatCard
            label="Sudah dipakai"
            value={kas.dipakai === null ? '—' : formatRupiah(kas.dipakai)}
            hint={kas.dipakai === null
              ? 'Perlu posisi kas akhir bulan lalu untuk mengukurnya'
              : kas.masuk > 0
                ? `${formatPercent((kas.dipakai / kas.masuk) * 100, 0)} dari uang masuk · dari pergerakan saldo`
                : 'Dari pergerakan saldo'}
          />
          <StatCard
            label="Sisa"
            value={kas.sisa === null ? '—' : formatRupiah(kas.sisa)}
            tone={kas.sisa === null ? 'neutral' : kas.sisa < 0 ? 'negative' : 'positive'}
            hint={kas.sisa === null
              ? 'Uang masuk dikurangi yang dipakai'
              : kas.sisa < 0
                ? 'Yang dipakai melebihi uang masuk; selisihnya dari saldo awal bulan'
                : 'Uang masuk dikurangi yang dipakai'}
          />
          <StatCard
            label="Saldo kas sekarang"
            value={formatRupiah(kas.saldoKini)}
            tone={kas.saldoKini < 0 ? 'negative' : 'neutral'}
            hint={akanKeluar !== null && akanKeluar > 0
              ? `Masih akan keluar ${formatRupiah(akanKeluar)} bulan ini`
              : kas.saldoAwal !== null ? `Awal bulan ${formatRupiah(kas.saldoAwal)}` : undefined}
          />
        </div>
      ) : (
        <Card className="card-pad">
          <p className="text-sm text-slate-600">
            Belum ada laporan posisi kas untuk {formatPeriod(periode)}. Isi saldo kas dan uang masuk
            kumulatif di{' '}
            <Link href="/rencana-kas" className="font-medium text-brand-700 hover:underline">Rencana Kas</Link>
            {' '}supaya uang masuk, yang dipakai, dan sisanya tampil di sini.
          </p>
        </Card>
      )}

      {/* ---- Arah proyeksi dan laju uang masuk ---- */}
      {data?.tren && proyeksi && (
        <div className="mt-6 grid gap-6 lg:grid-cols-5">
          <Card className="card-pad min-w-0 lg:col-span-2">
            <SectionTitle hint="Bila laju uang masuk sampai laporan terakhir bertahan sampai akhir bulan, ke skenario mana bulan ini akan jatuh.">
              Proyeksi condong ke mana
            </SectionTitle>
            <ArahProyeksi
              proyeksi={proyeksi}
              perkiraan={data.tren.lajuAkhirBulan}
              terdekat={data.tren.terdekat}
              posisi={data.tren.posisi}
              hari={data.tren.hariTerakhir}
              hariSebulan={data.tren.hariSebulan}
              selisihNormal={data.tren.selisihNormal}
            />
          </Card>

          <Card className="card-pad min-w-0 lg:col-span-3">
            <SectionTitle hint="Uang masuk kumulatif di tiap tanggal laporan posisi kas, dibanding garis yang seharusnya dicapai tiap skenario sampai tanggal itu.">
              Laju uang masuk per tanggal tercatat
            </SectionTitle>
            <LajuMasukChart data={titikGrafikLaju(data.period, baris, proyeksi)} />
          </Card>

          <Card className="card-pad min-w-0 lg:col-span-5">
            <SectionTitle hint="Tiap baris satu laporan posisi kas bulan ini: berapa yang masuk sejak laporan sebelumnya, rata-ratanya per hari, dan ke skenario mana bulan ini condong pada tanggal itu.">
              Rincian laju per tanggal
            </SectionTitle>
            <div>
              <LajuHarianBlok
                laju={lajuHarian(data.tren.masukTerakhir, data.tren.hariTerakhir, {
                  laporan: data.riwayatLaporan,
                  jurnal: dariJurnal(data.riwayatMasuk),
                })}
                perluPerHari={data.tren.capaian.NORMAL.perHariSisa}
                sisaHari={data.tren.sisaHari}
                tercapai={data.tren.capaian.NORMAL.tercapai}
              />
            </div>
            <div className="mt-5 overflow-x-auto">
              <table className="w-full min-w-[620px]">
                <thead className="border-b border-slate-200">
                  <tr>
                    <th className="th">Tanggal</th>
                    <th className="th num">Masuk kumulatif</th>
                    <th className="th num">Tambahan</th>
                    <th className="th num">Per hari</th>
                    <th className="th num">Vs normal</th>
                    <th className="th">Condong</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {baris.map((b) => (
                    <tr key={b.hari}>
                      <td className="td whitespace-nowrap">{formatDate(b.tanggal)}</td>
                      <td className="td num whitespace-nowrap">{formatRupiah(b.masuk)}</td>
                      <td className="td num whitespace-nowrap">
                        {formatRupiah(b.tambahan)}
                        <span className="block text-[11px] text-slate-500">{b.rentangHari} hari</span>
                      </td>
                      <td className="td num whitespace-nowrap">{formatRupiah(b.perHari)}</td>
                      <td className={`td num whitespace-nowrap ${b.selisihNormal < 0 ? 'text-amber-700' : 'text-emerald-700'}`}>
                        {b.selisihNormal >= 0 ? '+' : '−'}{formatRupiah(Math.abs(b.selisihNormal))}
                      </td>
                      <td className="td whitespace-nowrap">
                        <Badge tone={NADA_SKENARIO[b.condong]}>{NAMA_SKENARIO[b.condong]}</Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-3 text-xs text-slate-500">
              <strong>Per hari</strong> = tambahan dibagi jumlah hari sejak laporan sebelumnya.{' '}
              <strong>Vs normal</strong> = uang masuk kumulatif dikurangi yang seharusnya sudah masuk menurut
              skenario normal sampai tanggal itu.
            </p>
          </Card>
        </div>
      )}
      {data && !data.tren && kas && (
        <p className="mt-4 text-sm text-slate-500">
          Arah proyeksi dan laju uang masuk tampil setelah ada laporan posisi kas sesudah tanggal 1.
        </p>
      )}

      {/* ---- Proyek ---- */}
      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <DaftarProyek
          judul="Sedang berjalan"
          hint="Proyek In Progress: sudah Approved dan tanggal mulainya sudah tiba."
          kosong="Tidak ada proyek yang sedang berjalan."
          proyek={proyek.berjalan}
        />
        <DaftarProyek
          judul="Akan berjalan"
          hint="Proyek Approved yang belum mulai, paling dekat lebih dulu. Pengajuan yang belum disetujui dananya tidak ikut."
          kosong="Tidak ada proyek Approved yang menunggu tanggal mulai."
          proyek={proyek.akanBerjalan}
        />
      </div>

      <Card className="card-pad mt-6 min-w-0">
        <SectionTitle hint="Proyek dan pengajuan tambahan yang statusnya Rejected, beserta alasan penolakan terakhirnya. Terbaru di atas.">
          Proyek ditolak
        </SectionTitle>
        {penolakan.length === 0 ? (
          <p className="py-2 text-sm text-slate-500">Tidak ada proyek yang ditolak.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px]">
              <thead className="border-b border-slate-200">
                <tr>
                  <th className="th">Proyek</th>
                  <th className="th">Alasan</th>
                  <th className="th">Ditolak</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {penolakan.map((t) => (
                  <tr key={`${t.proyekId}-${t.tambahan ?? 0}`}>
                    <td className="td min-w-[160px]">
                      <Link href={`/proyek/${t.proyekId}`} className="font-medium text-slate-900 hover:text-brand-700 hover:underline">
                        {t.nama}
                      </Link>
                      {t.tambahan !== null && (
                        <span className="mt-0.5 block text-xs text-slate-500">Tambahan #{t.tambahan}</span>
                      )}
                    </td>
                    <td className="td text-sm text-slate-700">
                      {t.alasan ?? <span className="text-slate-400">tidak dicatat</span>}
                    </td>
                    <td className="td whitespace-nowrap text-sm">
                      {formatDate(t.tanggal)}
                      <span className="block text-xs text-slate-500">{t.oleh}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}

/** Berapa hari sejak laporan posisi kas terakhir. */
function umurLaporan(tanggal: Date, hariIni: Date): number {
  const hari = (d: Date) => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  return Math.round((hari(hariIni) - hari(tanggal)) / 86_400_000);
}

const NADA_SKENARIO: Record<Skenario, string> = { PESIMIS: 'red', NORMAL: 'slate', OPTIMIS: 'green' };

/**
 * Tiga skenario dan perkiraan akhir bulan pada satu garis. Jaraknya dibaca
 * dari nol, jadi selisih yang terlihat sebanding dengan selisih rupiahnya.
 */
function ArahProyeksi({
  proyeksi, perkiraan, terdekat, posisi, hari, hariSebulan, selisihNormal,
}: {
  proyeksi: Record<Skenario, number>;
  perkiraan: number;
  terdekat: Skenario;
  posisi: 'DI_ATAS' | 'DI_DALAM' | 'DI_BAWAH';
  hari: number;
  hariSebulan: number;
  selisihNormal: number;
}) {
  const skala = skalaCondong(proyeksi, perkiraan);
  const baris = barisLabel(skala.skenario);
  const jumlahBaris = Math.max(...SKENARIO.map((s) => baris[s])) + 1;
  const judul = posisi === 'DI_ATAS'
    ? 'Di atas skenario optimis'
    : posisi === 'DI_BAWAH'
      ? 'Di bawah skenario pesimis'
      : `Condong ke ${NAMA_SKENARIO[terdekat].toLowerCase()}`;
  const warna = posisi === 'DI_BAWAH' || (posisi === 'DI_DALAM' && terdekat === 'PESIMIS')
    ? 'text-red-700'
    : posisi === 'DI_ATAS' || terdekat === 'OPTIMIS' ? 'text-emerald-700' : 'text-slate-900';

  return (
    <div>
      <p className={`text-xl font-semibold ${warna}`}>{judul}</p>
      <p className="mt-1 text-sm text-slate-600">
        Bila laju sampai tanggal {hari} bertahan, sebulan penuh menjadi{' '}
        <strong className="tabular-nums">{formatRupiah(perkiraan)}</strong>.{' '}
        {selisihNormal >= 0 ? 'Lebih cepat' : 'Lebih lambat'}{' '}
        <strong className="tabular-nums">{formatRupiah(Math.abs(selisihNormal))}</strong> dari target normal
        sampai tanggal itu ({hari} dari {hariSebulan} hari).
      </p>

      <div className="relative mt-10 h-2 rounded-full bg-slate-100" style={{ marginBottom: `${16 + jumlahBaris * 30}px` }} role="img"
        aria-label={`Perkiraan ${formatRupiah(perkiraan)}; pesimis ${formatRupiah(proyeksi.PESIMIS)}, normal ${formatRupiah(proyeksi.NORMAL)}, optimis ${formatRupiah(proyeksi.OPTIMIS)}`}>
        {/* Rentang pesimis sampai optimis. */}
        <div
          className="absolute inset-y-0 rounded-full bg-slate-300"
          style={{
            left: `${Math.min(skala.skenario.PESIMIS, skala.skenario.OPTIMIS)}%`,
            width: `${Math.abs(skala.skenario.OPTIMIS - skala.skenario.PESIMIS)}%`,
          }}
        />
        {SKENARIO.map((s) => (
          <div key={s} className="absolute -top-1 h-4 w-0.5 -translate-x-1/2 bg-slate-500" style={{ left: `${skala.skenario[s]}%` }} />
        ))}
        {SKENARIO.map((s) => (
          <div
            key={s}
            className="absolute top-full -translate-x-1/2 text-center"
            style={{ left: `${skala.skenario[s]}%`, paddingTop: `${6 + baris[s] * 30}px` }}
          >
            <p className={`whitespace-nowrap text-[11px] leading-tight ${s === terdekat ? 'font-semibold text-slate-900' : 'text-slate-500'}`}>
              {NAMA_SKENARIO[s]}
            </p>
            <p className="whitespace-nowrap text-[10px] leading-tight tabular-nums text-slate-400">{formatRupiahRingkas(proyeksi[s])}</p>
          </div>
        ))}
        {/* Penanda perkiraan akhir bulan. */}
        <div className="absolute bottom-full -translate-x-1/2 pb-1 text-center" style={{ left: `${skala.perkiraan}%` }}>
          <p className="whitespace-nowrap text-[11px] font-semibold text-brand-700">Perkiraan</p>
          <div className="mx-auto mt-0.5 h-3 w-3 rotate-45 rounded-sm border-2 border-white bg-brand-600 shadow" />
        </div>
      </div>
    </div>
  );
}

/**
 * Label skenario yang letaknya berdekatan (mis. pesimis dan normal hanya
 * berselisih sedikit) diturunkan ke baris berikutnya supaya tidak bertumpuk.
 */
function barisLabel(letak: Record<Skenario, number>): Record<Skenario, number> {
  const JARAK = 16; // persen lebar minimum antarlabel dalam satu baris
  const ujung: number[] = [];
  const hasil = {} as Record<Skenario, number>;
  for (const s of [...SKENARIO].sort((a, b) => letak[a] - letak[b])) {
    let b = ujung.findIndex((u) => letak[s] - u >= JARAK);
    if (b === -1) b = ujung.length;
    ujung[b] = letak[s];
    hasil[s] = b;
  }
  return hasil;
}

function formatRupiahRingkas(n: number): string {
  if (Math.abs(n) >= 1e9) return `Rp ${(n / 1e9).toFixed(1).replace('.', ',')} M`;
  if (Math.abs(n) >= 1e6) return `Rp ${Math.round(n / 1e6)} jt`;
  return formatRupiah(n);
}

function DaftarProyek({
  judul, hint, kosong, proyek,
}: {
  judul: string;
  hint: string;
  kosong: string;
  proyek: (RingkasProyek & { asal: { pembagian: string | null; unit: { code: string } } })[];
}) {
  const total = proyek.reduce((t, p) => t + p.total, 0);
  return (
    <Card className="card-pad min-w-0">
      <SectionTitle hint={hint}>{judul}</SectionTitle>
      {proyek.length === 0 ? (
        <p className="py-2 text-sm text-slate-500">{kosong}</p>
      ) : (
        <>
          <ul className="divide-y divide-slate-100">
            {proyek.map((p) => {
              const persen = p.total > 0 ? Math.min(100, (p.terbayar / p.total) * 100) : 0;
              const bagi = bacaPembagian(p.asal.pembagian);
              return (
                <li key={p.id} className="py-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <Link href={`/proyek/${p.id}`} className="font-medium text-slate-900 hover:text-brand-700 hover:underline">
                        {p.nama}
                      </Link>
                      <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                        {bagi ? <Badge tone="blue">Bersama · {teksPembagian(bagi)}</Badge> : <Badge tone="brand">{p.asal.unit.code}</Badge>}
                        <span>{keteranganMulai(p)}</span>
                      </p>
                    </div>
                    <p className="shrink-0 text-right text-sm font-semibold tabular-nums text-slate-900">{formatRupiah(p.total)}</p>
                  </div>
                  {p.status === 'ONGOING' && (
                    <div className="mt-2">
                      <div className="h-1.5 overflow-hidden rounded-full bg-slate-100">
                        <div className="h-full rounded-full bg-brand-600" style={{ width: `${persen}%` }} />
                      </div>
                      <p className="mt-1 text-[11px] text-slate-500">
                        Terbayar {formatRupiah(p.terbayar)} · sisa {formatRupiah(Math.max(0, p.total - p.terbayar))}
                      </p>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          <p className="mt-2 border-t border-slate-200 pt-2 text-right text-xs text-slate-500">
            {proyek.length} proyek · total <strong className="tabular-nums text-slate-900">{formatRupiah(total)}</strong>
          </p>
        </>
      )}
    </Card>
  );
}

function keteranganMulai(p: RingkasProyek): string {
  if (p.status === 'ONGOING') {
    return p.selesai ? `Mulai ${formatDate(p.mulai)} · target selesai ${formatDate(p.selesai)}` : `Mulai ${formatDate(p.mulai)}`;
  }
  const n = p.mulaiDalamHari;
  const kapan = n <= 1 ? 'besok' : n <= 31 ? `${n} hari lagi` : formatDate(p.mulai);
  return n <= 31 ? `Mulai ${formatDate(p.mulai)} · ${kapan}` : `Mulai ${kapan}`;
}
