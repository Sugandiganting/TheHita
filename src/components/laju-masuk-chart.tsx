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

/**
 * Garis bantu sumbu kiri tiap Rp 50 juta, supaya selisih antarskenario dan
 * capaiannya terbaca. Bila nilainya sangat besar dan garisnya jadi lebih dari
 * 24, jaraknya dilipatgandakan (100 jt, 200 jt, …) supaya tetap terbaca.
 */
const JARAK_SUMBU = 50_000_000;
const MAKS_GARIS = 24;
const PIKSEL_PER_GARIS = 28;

function sumbuKiri(maks: number): { atas: number; ticks: number[] } {
  let jarak = JARAK_SUMBU;
  while (Math.ceil(maks / jarak) > MAKS_GARIS) jarak *= 2;
  const atas = Math.max(jarak, Math.ceil(maks / jarak) * jarak);
  const ticks: number[] = [];
  for (let t = 0; t <= atas; t += jarak) ticks.push(t);
  return { atas, ticks };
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

export function LajuMasukChart({ data }: { data: TitikLaju[] }) {
  const akhir = data.length - 1;
  const ujung = data[akhir] ?? { PESIMIS: 0, NORMAL: 0, OPTIMIS: 0, hari: 0 };
  const { atas, ticks } = sumbuKiri(
    Math.max(ujung.PESIMIS, ujung.NORMAL, ujung.OPTIMIS, ...data.map((d) => d.masuk ?? 0)),
  );
  // Tinggi grafik mengikuti banyaknya garis bantu; area gambarnya adalah
  // tingginya dikurangi margin atas, sumbu X, dan legenda.
  const tinggiPlot = Math.max(200, (ticks.length - 1) * PIKSEL_PER_GARIS);
  const height = tinggiPlot + 8 + 30 + 32;
  const geser = geserLabel(
    { PESIMIS: ujung.PESIMIS, NORMAL: ujung.NORMAL, OPTIMIS: ujung.OPTIMIS }, atas, tinggiPlot,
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
        <YAxis tickFormatter={formatRupiahShort} width={80} domain={[0, atas]} ticks={ticks} interval={0} {...AXIS} />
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
