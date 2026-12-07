'use client';

import { useEffect, useRef, useState } from 'react';

/**
 * Pilihan yang boleh lebih dari satu, berbentuk seperti select biasa: tombol
 * yang menyebut pilihannya, membuka daftar kotak centang. Kosong berarti
 * semua — sama seperti "Semua jenis" pada select tunggal.
 */
export function PilihBanyak({
  id, pilihan, nilai, onChange, semuaLabel,
}: {
  id: string;
  pilihan: string[];
  nilai: string[];
  onChange: (nilai: string[]) => void;
  /** Teks saat tidak ada yang dipilih, mis. "Semua jenis". */
  semuaLabel: string;
}) {
  const [buka, setBuka] = useState(false);
  const wadah = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!buka) return;
    const tutup = (e: MouseEvent) => {
      if (wadah.current && !wadah.current.contains(e.target as Node)) setBuka(false);
    };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setBuka(false); };
    document.addEventListener('mousedown', tutup);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', tutup);
      document.removeEventListener('keydown', esc);
    };
  }, [buka]);

  const teks = nilai.length === 0 ? semuaLabel
    : nilai.length <= 2 ? nilai.join(', ')
      : `${nilai.length} dipilih`;
  const ganti = (p: string, centang: boolean) =>
    onChange(centang ? pilihan.filter((x) => x === p || nilai.includes(x)) : nilai.filter((x) => x !== p));

  return (
    <div ref={wadah} className="relative">
      <button
        id={id}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={buka}
        onClick={() => setBuka((b) => !b)}
        className="input flex w-full items-center justify-between gap-2 text-left"
      >
        <span className={`truncate ${nilai.length === 0 ? 'text-slate-700' : 'text-slate-900'}`}>{teks}</span>
        <svg viewBox="0 0 20 20" className="h-4 w-4 shrink-0 text-slate-500" fill="currentColor" aria-hidden="true">
          <path d="M5.3 7.3a1 1 0 0 1 1.4 0L10 10.6l3.3-3.3a1 1 0 1 1 1.4 1.4l-4 4a1 1 0 0 1-1.4 0l-4-4a1 1 0 0 1 0-1.4z" />
        </svg>
      </button>
      {buka && (
        <div role="listbox" aria-multiselectable="true"
          className="absolute z-20 mt-1 max-h-72 w-full min-w-[12rem] overflow-y-auto rounded-lg border border-slate-200 bg-white py-1 shadow-lg">
          <label className="flex cursor-pointer items-center gap-2 border-b border-slate-100 px-3 py-2 text-sm hover:bg-slate-50">
            <input type="checkbox" className="h-4 w-4 rounded border-slate-300" checked={nilai.length === 0}
              onChange={() => onChange([])} />
            <span className="font-medium">{semuaLabel}</span>
          </label>
          {pilihan.map((p) => (
            <label key={p} className="flex cursor-pointer items-center gap-2 px-3 py-2 text-sm hover:bg-slate-50">
              <input type="checkbox" className="h-4 w-4 rounded border-slate-300" checked={nilai.includes(p)}
                onChange={(e) => ganti(p, e.target.checked)} />
              <span>{p}</span>
            </label>
          ))}
        </div>
      )}
    </div>
  );
}
