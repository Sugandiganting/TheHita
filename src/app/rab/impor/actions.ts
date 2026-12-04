'use server';

import ExcelJS from 'exceljs';
import { revalidatePath } from 'next/cache';
import { prisma } from '@/lib/db';
import { tolakTanpaHak } from '@/lib/hak-akses-server';
import { nilaiBaris, siapkanRab, type BarisRab, type BarisSiap } from '@/lib/impor-rab';
import {
  BUKAN_CABANG, bacaLembar, cariBarang, cocokkanCabang, type ItemRingkas,
} from '@/lib/impor-rab-lembar';

export type RingkasanImporRab = {
  sheet: string;
  scope: string;
  period: string;
  baris: number;
  total: number;
  realisasi: number;
  /** Baris yang membawa tanggal rencana (EXECUTION DATE). */
  bertanggal: number;
  /** BARU: RAB dibuat. TIMPA: RAB draf yang ada diganti isinya. DITOLAK: tidak disentuh. */
  keadaan: 'BARU' | 'TIMPA' | 'DITOLAK';
  /** Banyaknya baris RAB lama yang akan diganti. */
  barisLama: number;
};

export type HasilImporRab = {
  ok: boolean;
  pesan: string;
  /** true bila data sudah benar-benar ditulis. */
  ditulis: boolean;
  rab: RingkasanImporRab[];
  /** Hal yang menghentikan impor. */
  galat: string[];
  /** Hal yang perlu diketahui, tetapi tidak menghentikan impor. */
  peringatan: string[];
};

const kosong = (pesan: string): HasilImporRab => ({ ok: false, pesan, ditulis: false, rab: [], galat: [], peringatan: [] });

const rp = (n: number) => `Rp ${Math.round(n).toLocaleString('id-ID')}`;

/**
 * Mengimpor RAB Purchasing dari template Excel: satu sheet per cabang, satu
 * baris per barang, kolom bulan ("Des 2026"), dan bila ada TOTAL REALISASI
 * serta EXECUTION DATE.
 *
 * Semua RAB masuk sebagai DRAF. RAB draf yang sudah ada untuk cabang dan bulan
 * yang sama hanya diganti isinya bila "timpa" dicentang; RAB yang sudah
 * disahkan tidak pernah disentuh. Mode "periksa" tidak menulis apa pun.
 * Penulisan dilakukan dalam satu transaksi: berhasil semua atau tidak sama
 * sekali.
 */
export async function imporRab(_prev: HasilImporRab | null, formData: FormData): Promise<HasilImporRab> {
  const tanpaHak = await tolakTanpaHak('rab.impor');
  if (tanpaHak) return kosong(tanpaHak);

  const file = formData.get('file');
  const mode = String(formData.get('mode') ?? 'periksa') === 'impor' ? 'impor' : 'periksa';
  const timpa = String(formData.get('timpa') ?? '') === 'ya';
  if (!(file instanceof File) || file.size === 0) return kosong('Pilih berkas Excel RAB-nya dulu.');
  if (!/\.xlsx$/i.test(file.name)) return kosong('Berkasnya harus .xlsx (Excel).');

  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(await file.arrayBuffer());
  } catch {
    return kosong('Berkas Excel tidak bisa dibaca. Pastikan bukan berkas yang rusak atau terkunci kata sandi.');
  }

  const galat: string[] = [];
  const peringatan: string[] = [];

  /* ------------------------------ lembar & cabang ------------------------------ */
  const unit = await prisma.businessUnit.findMany({
    where: { active: true, isPool: false }, select: { code: true, name: true },
  });
  const cabang = new Map<string, string>();
  const mentah: BarisRab[] = [];
  for (const ws of wb.worksheets) {
    if (BUKAN_CABANG.test(ws.name)) continue;
    const kode = cocokkanCabang(ws.name, unit);
    if (!kode) {
      galat.push(`Sheet "${ws.name}" tidak ketemu cabangnya. Cabang terdaftar: ${unit.map((u) => `${u.code} (${u.name})`).join(', ')}.`);
      continue;
    }
    try {
      mentah.push(...bacaLembar(ws));
      cabang.set(ws.name, kode);
    } catch (e) {
      galat.push(e instanceof Error ? e.message : String(e));
    }
  }
  if (cabang.size === 0 && galat.length === 0) return kosong('Tidak ada satu pun sheet cabang di berkas ini.');

  const { siap, terpakai, kosong: barisKosong, rupiah, masalah } = siapkanRab(mentah);
  galat.push(...masalah);

  /* ---------------------------------- barang ---------------------------------- */
  const [item, akun] = await Promise.all([
    prisma.item.findMany({
      select: {
        id: true, code: true, name: true,
        category: { select: { code: true } },
        subCategory: { select: { name: true } },
        account: { select: { id: true, code: true, name: true } },
      },
    }),
    prisma.account.findMany({
      where: {
        isHeader: false, active: true,
        OR: [{ type: { in: ['EXPENSE', 'COGS'] } }, { type: 'ASSET', subtype: { in: ['INVENTORY', 'FIXED_ASSET'] } }],
      },
      select: { id: true, code: true, name: true },
    }),
  ]);
  const ringkas: ItemRingkas[] = item.map((i) => ({
    id: i.id, code: i.code, name: i.name, kategori: i.category.code, departemen: i.subCategory.name,
    accountId: i.account.id, accountCode: i.account.code, accountName: i.account.name,
  }));
  const perKunci = new Map(ringkas.map((i) => [`${i.kategori}|${i.departemen.toLowerCase()}|${i.code}`, i]));
  const perKode = new Map<string, ItemRingkas[]>();
  for (const i of ringkas) perKode.set(i.code, [...(perKode.get(i.code) ?? []), i]);

  const terpasang = new Map<BarisSiap, ItemRingkas>();
  const lainDepartemen = new Set<string>();
  for (const b of siap) {
    const h = cariBarang(b, perKunci, perKode, akun);
    if (h.ok) {
      terpasang.set(b, h.item);
      if (h.lewatAkun) {
        lainDepartemen.add(`${b.code} ${b.name} — di ${b.sheet} tertulis ${b.department}, terdaftar di ${h.item.departemen} (akun ${h.item.accountCode})`);
      }
    } else {
      galat.push(`${b.sheet} baris ${b.baris}: ${h.sebab}`);
    }
  }

  /* ------------------------------ kelompok per RAB ------------------------------ */
  type Kelompok = { sheet: string; scope: string; period: string; baris: BarisSiap[] };
  const kelompok = new Map<string, Kelompok>();
  for (const b of siap) {
    const scope = cabang.get(b.sheet);
    if (!scope) continue;
    const k = `${scope}|${b.periode}`;
    const g = kelompok.get(k) ?? { sheet: b.sheet, scope, period: b.periode, baris: [] };
    g.baris.push(b);
    kelompok.set(k, g);
  }
  // Satu barang hanya boleh punya satu baris di satu RAB.
  for (const g of kelompok.values()) {
    const dipakai = new Map<string, BarisSiap>();
    for (const b of g.baris) {
      const it = terpasang.get(b);
      if (!it) continue;
      const lain = dipakai.get(it.id);
      if (lain) {
        galat.push(`${g.sheet}: baris ${lain.baris} (${lain.code}) dan ${b.baris} (${b.code}) menunjuk barang yang sama `
          + `"${it.name}" — satu barang hanya boleh satu baris dalam satu RAB.`);
      } else {
        dipakai.set(it.id, b);
      }
    }
  }

  const ada = await prisma.budget.findMany({
    where: {
      kind: 'PURCHASING',
      OR: [...kelompok.values()].map((g) => ({ scope: g.scope, period: g.period })),
    },
    select: { id: true, scope: true, period: true, status: true, _count: { select: { itemLines: true } } },
  });
  const adaPer = new Map(ada.map((b) => [`${b.scope}|${b.period}`, b]));

  const rab: RingkasanImporRab[] = [...kelompok.entries()].map(([k, g]) => {
    const lama = adaPer.get(k);
    let keadaan: RingkasanImporRab['keadaan'] = 'BARU';
    if (lama?.status === 'ACTIVE') {
      keadaan = 'DITOLAK';
      galat.push(`RAB Purchasing ${g.scope} ${g.period} sudah disahkan. Kembalikan ke draf dulu bila memang mau diganti.`);
    } else if (lama && !timpa) {
      keadaan = 'DITOLAK';
      galat.push(`RAB Purchasing ${g.scope} ${g.period} sudah ada (draf, ${lama._count.itemLines} baris). `
        + 'Centang "Timpa RAB draf yang sudah ada" untuk menggantinya.');
    } else if (lama) {
      keadaan = 'TIMPA';
    }
    return {
      sheet: g.sheet, scope: g.scope, period: g.period,
      baris: g.baris.length,
      total: g.baris.reduce((t, b) => t + nilaiBaris(b), 0),
      realisasi: g.baris.reduce((t, b) => t + b.realisasi, 0),
      bertanggal: g.baris.filter((b) => b.tanggal).length,
      keadaan,
      barisLama: lama?._count.itemLines ?? 0,
    };
  });

  /* -------------------------------- peringatan -------------------------------- */
  for (const t of new Set(terpakai)) peringatan.push(`Kode ${t.kode} "${t.nama}" dibaca sebagai ${t.jadi}: ${t.alasan}`);
  for (const x of lainDepartemen) peringatan.push(`Dipakai departemen lain: ${x}.`);
  for (const b of rupiah) {
    peringatan.push(`${b.sheet} baris ${b.baris} ${b.code} ${b.name}: HARGA kosong, nilainya dianggap langsung rupiah (1 × ${rp(b.bulanan.reduce((s, x) => s + x.jumlah, 0))}).`);
  }
  const tanpaTanggal = siap.filter((b) => !b.tanggal).length;
  if (tanpaTanggal > 0) peringatan.push(`${tanpaTanggal} baris tanpa tanggal rencana; di Rencana Kas belanjanya disebar rata sepanjang bulan.`);
  if (barisKosong.length > 0) peringatan.push(`${barisKosong.length} baris berjumlah 0 dilewati.`);

  if (galat.length > 0) {
    return {
      ok: false, ditulis: false, rab, galat, peringatan,
      pesan: `${galat.length} hal harus dibereskan dulu. Tidak ada yang ditulis.`,
    };
  }
  if (mode === 'periksa') {
    return {
      ok: true, ditulis: false, rab, galat, peringatan,
      pesan: `Siap diimpor: ${rab.length} RAB, ${siap.length} baris, total ${rp(rab.reduce((t, r) => t + r.total, 0))}. `
        + 'Tekan Impor untuk menyimpan.',
    };
  }

  /* ---------------------------------- menulis ---------------------------------- */
  await prisma.$transaction(async (tx) => {
    for (const [k, g] of kelompok) {
      const lama = adaPer.get(k);
      const budgetId = lama
        ? lama.id
        : (await tx.budget.create({
            data: { scope: g.scope, period: g.period, kind: 'PURCHASING', status: 'DRAFT' },
            select: { id: true },
          })).id;
      // Isinya diganti seluruhnya; realisasi baris lama ikut terhapus.
      if (lama) await tx.budgetItemLine.deleteMany({ where: { budgetId } });
      const [y, m] = g.period.split('-').map(Number);
      for (const b of g.baris) {
        const catatan = [b.catatan, b.urgensi ? `Urgensi: ${b.urgensi}` : null].filter(Boolean).join(' · ') || null;
        const baris = await tx.budgetItemLine.create({
          data: {
            budgetId, itemId: terpasang.get(b)!.id,
            quantity: b.quantity, unitPrice: b.unitPrice, planDate: b.tanggal, notes: catatan,
          },
          select: { id: true },
        });
        if (b.realisasi > 0) {
          await tx.budgetPayment.create({
            data: {
              itemLineId: baris.id,
              date: b.tanggal ?? new Date(Date.UTC(y, m - 1, 1)),
              amount: b.realisasi,
              note: 'Realisasi dari impor Excel',
            },
          });
        }
      }
    }
  }, { timeout: 120_000 });

  revalidatePath('/rab');
  revalidatePath('/rab/laporan');
  revalidatePath('/rencana-kas');
  const baru = rab.filter((r) => r.keadaan === 'BARU').length;
  const ganti = rab.filter((r) => r.keadaan === 'TIMPA').length;
  return {
    ok: true, ditulis: true, rab, galat, peringatan,
    pesan: `Selesai: ${baru} RAB baru, ${ganti} RAB draf diganti isinya — ${siap.length} baris, `
      + `realisasi ${rp(rab.reduce((t, r) => t + r.realisasi, 0))}. Semuanya berstatus draf.`,
  };
}
