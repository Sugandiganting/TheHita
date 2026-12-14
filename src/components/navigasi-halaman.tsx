'use client';

import { useEffect, useState } from 'react';
import { PER_HALAMAN_BAWAAN, PILIHAN_PER_HALAMAN, bacaPerHalaman } from '@/lib/halaman';

/**
 * Jumlah baris per halaman yang diingat per browser. Mulai dari bawaan supaya
 * hasil server dan browser sama, lalu diganti pilihan tersimpan sesudah dimuat.
 */
export function usePerHalaman(kunci: string): [number, (n: number) => void] {
  const [perHalaman, setPerHalaman] = useState(PER_HALAMAN_BAWAAN);
  useEffect(() => {
    try {
      const simpanan = localStorage.getItem(kunci);
      if (simpanan) setPerHalaman(bacaPerHalaman(simpanan));
    } catch {
      // Penyimpanan diblokir (mode privat): pakai bawaan saja.
    }
  }, [kunci]);
  const ubah = (n: number) => {
    setPerHalaman(n);
    try {
      localStorage.setItem(kunci, String(n));
    } catch {
      // abaikan
    }
  };
  return [perHalaman, ubah];
}

export function NavigasiHalaman({
  id, halaman, jumlahHalaman, dari, sampai, total, perHalaman, onHalaman, onPerHalaman,
}: {
  id: string;
  halaman: number;
  jumlahHalaman: number;
  dari: number;
  sampai: number;
  total: number;
  perHalaman: number;
  onHalaman: (h: number) => void;
  onPerHalaman: (n: number) => void;
}) {
  return (
    <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
      <div className="flex items-center gap-2">
        <label htmlFor={id}>Tampilkan</label>
        <select id={id} className="input w-auto py-1 pr-8 text-xs" value={perHalaman}
          onChange={(e) => onPerHalaman(Number(e.target.value))}>
          {PILIHAN_PER_HALAMAN.map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
        <span>per halaman</span>
        <span className="text-slate-500">· baris {dari}–{sampai} dari {total}</span>
      </div>
      {jumlahHalaman > 1 && (
        <nav className="flex items-center gap-1" aria-label="Halaman">
          <TombolHalaman label="«" judul="Halaman pertama" mati={halaman <= 1} onClick={() => onHalaman(1)} />
          <TombolHalaman label="‹ Sebelumnya" judul="Halaman sebelumnya" mati={halaman <= 1} onClick={() => onHalaman(halaman - 1)} />
          <span className="px-2 tabular-nums">Halaman {halaman} dari {jumlahHalaman}</span>
          <TombolHalaman label="Berikutnya ›" judul="Halaman berikutnya" mati={halaman >= jumlahHalaman} onClick={() => onHalaman(halaman + 1)} />
          <TombolHalaman label="»" judul="Halaman terakhir" mati={halaman >= jumlahHalaman} onClick={() => onHalaman(jumlahHalaman)} />
        </nav>
      )}
    </div>
  );
}

function TombolHalaman({ label, judul, mati, onClick }: { label: string; judul: string; mati: boolean; onClick: () => void }) {
  return (
    <button type="button" title={judul} aria-label={judul} disabled={mati} onClick={onClick}
      className="rounded-md border border-slate-200 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40">
      {label}
    </button>
  );
}
