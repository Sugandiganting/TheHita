'use client';

import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatPeriodShort, formatRupiah, formatRupiahShort } from '@/lib/format';

/**
 * Palet kategorikal tervalidasi (slot 1-3). Urutan slot tetap — warna
 * mengikuti entitas, bukan peringkat, sehingga filter tidak mengubah warna seri.
 */
export const SERIES = {
  in: '#2a78d6', // biru  — pemasukan
  out: '#eb6834', // oranye — pengeluaran
  net: '#1baf7a', // aqua  — saldo / laba
  danger: '#e34948',
  grid: '#e7e5e4',
  axis: '#78716c',
} as const;

const AXIS_PROPS = {
  stroke: SERIES.axis,
  tick: { fill: SERIES.axis, fontSize: 11 },
  tickLine: false,
  axisLine: false,
} as const;

function TooltipBox({
  active,
  payload,
  label,
}: {
  active?: boolean;
  payload?: { name?: string; value?: number; color?: string; dataKey?: string }[];
  label?: string;
}) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 shadow-lg">
      <p className="mb-1 text-xs font-semibold text-slate-900">{formatPeriodShort(String(label))}</p>
      <ul className="space-y-0.5">
        {payload.map((p) => (
          <li key={p.dataKey} className="flex items-center gap-2 text-xs">
            <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: p.color }} />
            <span className="text-slate-600">{p.name}</span>
            <span className="ml-auto font-medium tabular-nums text-slate-900">
              {formatRupiah(Number(p.value ?? 0))}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

const legendStyle = { fontSize: 12, color: '#52525b', paddingTop: 8 };

export type CashflowPoint = { period: string; masuk: number; keluar: number };

/** Perbandingan pemasukan vs pengeluaran per bulan. */
export function CashflowBarChart({ data, height = 300 }: { data: CashflowPoint[]; height?: number }) {
  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart data={data} margin={{ top: 8, right: 8, left: 8, bottom: 0 }} barGap={2}>
        <CartesianGrid stroke={SERIES.grid} vertical={false} />
        <XAxis dataKey="period" tickFormatter={formatPeriodShort} {...AXIS_PROPS} />
        <YAxis tickFormatter={formatRupiahShort} width={88} {...AXIS_PROPS} />
        <Tooltip content={<TooltipBox />} cursor={{ fill: 'rgba(0,0,0,0.04)' }} />
        <Legend wrapperStyle={legendStyle} />
        <Bar dataKey="masuk" name="Pemasukan" fill={SERIES.in} radius={[4, 4, 0, 0]} maxBarSize={28} />
        <Bar dataKey="keluar" name="Pengeluaran" fill={SERIES.out} radius={[4, 4, 0, 0]} maxBarSize={28} />
      </BarChart>
    </ResponsiveContainer>
  );
}

