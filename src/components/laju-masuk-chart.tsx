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
 * Garis skenario lurus dari nol ke proyeksi sebulannya, memakai tiga tingkat
 * abu yang sama dengan grafik "Proyeksi dan kenyataan" di Rencana Kas (makin
 * gelap makin baik). Garis biru adalah kenyataannya, hanya di tanggal yang
 * dilaporkan. Di antara garis mana titik biru berada, itulah arah bulan ini.
 */
const WARNA = { PESIMIS: '#c9c2bb', NORMAL: '#9a8f85', OPTIMIS: '#6b6159' } as const;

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
  return (
    <ResponsiveContainer width="100%" height={height}>
      <ComposedChart data={data} margin={{ top: 8, right: 12, left: 4, bottom: 0 }}>
        <CartesianGrid stroke={SERIES.grid} vertical={false} />
        <XAxis
          dataKey="hari" type="number" domain={[0, akhir]} allowDecimals={false}
          ticks={[1, 5, 10, 15, 20, 25, akhir].filter((t, i, a) => t <= akhir && a.indexOf(t) === i)}
          {...AXIS}
        />
        <YAxis tickFormatter={formatRupiahShort} width={80} {...AXIS} />
        <Tooltip content={<Tip />} />
        <Legend wrapperStyle={{ fontSize: 12, color: '#52525b', paddingTop: 8 }} />
        <Line dataKey="OPTIMIS" name="Optimis" stroke={WARNA.OPTIMIS} strokeWidth={2} strokeDasharray="5 4" dot={false} activeDot={false} isAnimationActive={false} />
        <Line dataKey="NORMAL" name="Normal" stroke={WARNA.NORMAL} strokeWidth={2} strokeDasharray="5 4" dot={false} activeDot={false} isAnimationActive={false} />
        <Line dataKey="PESIMIS" name="Pesimis" stroke={WARNA.PESIMIS} strokeWidth={2} strokeDasharray="5 4" dot={false} activeDot={false} isAnimationActive={false} />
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
