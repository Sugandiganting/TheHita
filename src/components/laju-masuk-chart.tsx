'use client';

import {
  CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import { formatRupiah, formatRupiahShort } from '@/lib/format';
import type { TitikLaju } from '@/lib/dashboard';
import { SERIES } from './charts';

/**
 * Uang masuk kumulatif bulan berjalan terhadap tiga garis skenario.
 *
 * Garis skenario lurus dari nol ke proyeksi sebulannya: pesimis merah,
 * normal abu, optimis hijau. Garis biru adalah kenyataannya, hanya di tanggal
 * yang dilaporkan. Di antara garis mana titik biru berada, itulah arah bulan ini.
 *
 * Merah dan hijau sulit dibedakan pembaca buta warna, jadi warnanya tidak
 * bekerja sendirian: tiap garis skenario punya pola putus-putus sendiri dan
 * namanya tertulis di ujung kanan garis.
 */
const WARNA = { PESIMIS: '#d6453d', NORMAL: '#8a8580', OPTIMIS: '#16a34a' } as const;
const POLA = { PESIMIS: '2 4', NORMAL: '6 4', OPTIMIS: '12 4' } as const;
const NAMA = { PESIMIS: 'Pesimis', NORMAL: 'Normal', OPTIMIS: 'Optimis' } as const;
type Skenario = keyof typeof WARNA;

/** Nama skenario di ujung kanan garisnya; titik lain tidak diberi label. */
function labelUjung(s: Skenario, indeksAkhir: number, geser: number) {
  function Label(props: { x?: number | string; y?: number | string; index?: number }) {
    if (props.index !== indeksAkhir) return null;
    return (
      <text x={Number(props.x) + 6} y={Number(props.y) + geser} dy={4} fontSize={11} fill="#52525b">
        {NAMA[s]}
      </text>
    );
  }
  return Label;
}

/** Batas atas sumbu yang bulat, tidak jauh di atas nilai terbesar. */
function atasBulat(n: number): number {
  if (n <= 0) return 1;
  const pangkat = 10 ** Math.floor(Math.log10(n));
  const kali = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((k) => k * pangkat >= n) ?? 10;
  return kali * pangkat;
}

const JARAK_LABEL = 13; // piksel minimum antarlabel ujung

/**
 * Geseran vertikal label ujung supaya tidak bertumpuk bila dua skenario
 * nilainya berdekatan. Dihitung dari nilai akhir dan tinggi area gambar.
 */
function geserLabel(akhir: Record<Skenario, number>, atas: number, tinggiPlot: number): Record<Skenario, number> {
  const urut = (Object.keys(akhir) as Skenario[]).sort((a, b) => akhir[b] - akhir[a]);
  const asal = urut.map((s) => (1 - akhir[s] / atas) * tinggiPlot);
  const jadi = [...asal];
  for (let i = 1; i < jadi.length; i++) jadi[i] = Math.max(jadi[i], jadi[i - 1] + JARAK_LABEL);
  return Object.fromEntries(urut.map((s, i) => [s, jadi[i] - asal[i]])) as Record<Skenario, number>;
}

const AXIS = {
  stroke: SERIES.axis,
  tick: { fill: SERIES.axis, fontSize: 11 },
  tickLine: false,
  axisLine: false,
} as const;

function Tip({ active, payload, label }: {
  active?: boolean;
  payload?: { name?: string; value?: number; color?: string; dataKey?: string }[];
  label?: number;
}) {
  if (!active || !payload?.length) return null;
  // Kenyataan di atas, lalu skenario dari yang tertinggi.
  const urut = [...payload].sort((a, b) => (a.dataKey === 'masuk' ? -1 : b.dataKey === 'masuk' ? 1 : Number(b.value) - Number(a.value)));
  return (
    <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 shadow-lg">
      <p className="mb-1 text-xs font-semibold text-slate-900">Tanggal {label}</p>
      <ul className="space-y-0.5">
        {urut.map((p) => (
          <li key={p.dataKey} className="flex items-center gap-2 text-xs">
            <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: p.color }} />
            <span className="text-slate-600">{p.name}</span>
            <span className="ml-auto pl-3 font-medium tabular-nums text-slate-900">{formatRupiah(Number(p.value ?? 0))}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function LajuMasukChart({ data, height = 260 }: { data: TitikLaju[]; height?: number }) {
  const akhir = data.length - 1;
  const ujung = data[akhir] ?? { PESIMIS: 0, NORMAL: 0, OPTIMIS: 0, hari: 0 };
  const atas = atasBulat(Math.max(ujung.PESIMIS, ujung.NORMAL, ujung.OPTIMIS, ...data.map((d) => d.masuk ?? 0)));
  // Tinggi area gambar: tinggi grafik dikurangi margin atas, sumbu X, dan legenda.
  const geser = geserLabel(
    { PESIMIS: ujung.PESIMIS, NORMAL: ujung.NORMAL, OPTIMIS: ujung.OPTIMIS }, atas, height - 8 - 30 - 32,
  );
  return (
    <ResponsiveContainer width="100%" height={height}>
      <ComposedChart data={data} margin={{ top: 8, right: 56, left: 4, bottom: 0 }}>
        <CartesianGrid stroke={SERIES.grid} vertical={false} />
        <XAxis
          dataKey="hari" type="number" domain={[0, akhir]} allowDecimals={false}
          ticks={[1, 5, 10, 15, 20, 25, akhir].filter((t, i, a) => t <= akhir && a.indexOf(t) === i)}
          {...AXIS}
        />
        <YAxis tickFormatter={formatRupiahShort} width={80} domain={[0, atas]} {...AXIS} />
        <Tooltip content={<Tip />} />
        <Legend
          wrapperStyle={{ fontSize: 12, paddingTop: 8 }}
          formatter={(nilai: string) => <span style={{ color: '#52525b' }}>{nilai}</span>}
        />
        {(['OPTIMIS', 'NORMAL', 'PESIMIS'] as const).map((s) => {
          const Label = labelUjung(s, akhir, geser[s]);
          return (
            <Line
              key={s} dataKey={s} name={NAMA[s]} stroke={WARNA[s]} strokeWidth={2} strokeDasharray={POLA[s]}
              dot={false} activeDot={false} isAnimationActive={false} label={<Label />}
            />
          );
        })}
        <Line
          dataKey="masuk" name="Uang masuk" stroke={SERIES.in} strokeWidth={2} connectNulls
          dot={{ r: 4, fill: SERIES.in, stroke: '#ffffff', strokeWidth: 2 }}
          activeDot={{ r: 5, stroke: '#ffffff', strokeWidth: 2 }}
          isAnimationActive={false}
        />
      </ComposedChart>
    </ResponsiveContainer>
  );
}
