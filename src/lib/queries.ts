/**
 * Lapisan query pelaporan: mengubah baris jurnal menjadi angka laporan.
 * Semua fungsi menerima filter unit opsional — inilah yang membuat satu sistem
 * bisa menampilkan angka per cabang maupun gabungan seluruh grup.
 */

import { prisma } from './db';
import { isProfitLoss, round, signedBalance } from './accounting';
import {
  anggaranAkunDariBaris, anggaranPerAkun, barisMasukScope, cabangDalamScope, nilaiBarisBarang, REKAP_KOSONG, rekapRab,
  gabungJenisRab, jenisPerBarang, kodePerBarang, pemilikSisa, ringkasRab, scopeBersamaKah, sisaAkanKeluar,
  entriRealisasi, lamaAkun, lamaBarang, namaJenis, realisasiSesudahPosisi, susunRealisasi,
  type BarisBarangRab, type BarisRab, type JenisRab, type RealisasiBaris, type RekapRab,
  type RingkasanRab,
} from './rab';
import { barisBulan, type BarisBulan } from './bulanan';
import { arusKasBulanan, type ArusBulan, type LaporanBulan } from './arus-kas';
import { terpakaiDariTransfer, transferPerCabang, type BarisTransfer } from './transfer-departemen';
import { rekapPenampung, type RekapPenampung } from './penampung';
import { addMonths, currentPeriod, monthOf, periodEndExclusive, periodStart, periodsBetween, toPeriod, type Period } from './period';
import type { MonthlyActual } from './forecast';
import {
  HORIZON_BULAN, SKENARIO, akunGajiKah, gajiAwalBulan, gajiRabBulanIni, hitungRencana, hitungRunway,
  lajuOperasionalBerjalan, lipatBelanja, usulkanProyeksi,
  type LajuOperasional, type ModeBelanja, type Rencana, type Runway, type Skenario,
} from './rencana-kas';
import {
  dasarAcuan, polaBervariasi, proyeksiBulan, proyeksiDariBulanLain,
  type Musim, type PolaMusim,
} from './musim';
import {
  cicilanPada, cicilanSetelah, jadwalCicilan, konteksPembelian, type Cicilan,
} from './rencana-belanja';
import {
  berikutnya, kejadian, kewajibanPada, kewajibanSetelah,
  type Kejadian, type Kewajiban, type Pengulangan,
} from './kewajiban';
import { hitungTren, type Tren } from './tren-masuk';
import type { BarisRabCari, StatusBarisRab } from './rab-cari';
import {
  itemJatuhTempo, itemKomitmen, itemProyek, itemRab, rekapBelanja, urutkanBelanja,
  type ItemBelanja, type RekapBelanja,
} from './belanja-bulan';
import { STATUS_MEMOTONG_KAS, keluarProyekPada, keluarProyekUntukKas, type KeluarProyek } from './proyek';
import type { PurchaseCadence, PurchaseContext } from './forecast';
import { CABANG_SAJA } from '@/lib/penampung-master';
import {
  AKUN_RENOVASI, batasBelanjaDariMargin, golonganMargin, marginTercapai,
  targetBerurut, targetLengkap, targetMasukDariMargin,
  targetBulan,
  type PolaTargetMargin, type SkenarioMargin, type TargetMargin,
} from './target-margin';
import {
  rantaiTarget, tingkatTercapai,
  type BarisTargetCash, type Tingkat,
} from './target-cash';

export type UnitFilter = string[] | null; // null = seluruh unit

function unitWhere(unitIds: UnitFilter) {
  return unitIds && unitIds.length > 0 ? { unitId: { in: unitIds } } : {};
}

/**
 * Bukti penyesuaian saldo, mis. saat saldo kas pembukuan disamakan dengan saldo
 * kas yang sebenarnya. Nilainya besar tetapi BUKAN arus kas yang benar-benar
 * terjadi pada bulan itu — hanya koreksi posisi. Kalau ikut dihitung sebagai
 * uang masuk atau keluar, rata-rata bulanan di peramalan jadi melenceng jauh.
 */
const SOURCE_PENYESUAIAN = 'ADJUSTMENT';

/** Baris jurnal mentah dalam rentang periode, sudah termasuk data akun. */
async function linesInRange(from: Period, to: Period, unitIds: UnitFilter) {
  return prisma.journalLine.findMany({
    where: {
      ...unitWhere(unitIds),
      entry: { date: { gte: periodStart(from), lt: periodEndExclusive(to) } },
    },
    select: {
      debit: true,
      credit: true,
      unitId: true,
      sharedGroup: true,
      entry: { select: { date: true, source: true } },
      account: { select: { id: true, code: true, name: true, type: true, subtype: true, isCash: true, cashflowCategory: true } },
    },
  });
}

/**
 * Ringkasan aktual bulanan — sumber data utama mesin peramalan.
 * Bulan tanpa transaksi tetap dikembalikan dengan nilai nol agar deret waktunya rapat.
 */
export async function getMonthlyActuals(
  from: Period,
  to: Period,
  unitIds: UnitFilter = null,
): Promise<MonthlyActual[]> {
  const lines = await linesInRange(from, to, unitIds);

  const buckets = new Map<Period, MonthlyActual>();
  for (const period of periodsBetween(from, to)) {
    buckets.set(period, { period, revenue: 0, expense: 0, cashIn: 0, cashOut: 0 });
  }

  for (const line of lines) {
    const period = toPeriod(line.entry.date);
    const bucket = buckets.get(period);
    if (!bucket) continue;

    const { type, isCash } = line.account;
    if (type === 'REVENUE') bucket.revenue += line.credit - line.debit;
    if (type === 'COGS' || type === 'EXPENSE') bucket.expense += line.debit - line.credit;
    // Penyesuaian saldo tetap mengubah saldo kas, tetapi tidak dihitung sebagai
    // uang masuk atau keluar bulan itu.
    if (isCash && line.entry.source !== SOURCE_PENYESUAIAN) {
      bucket.cashIn += line.debit;
      bucket.cashOut += line.credit;
    }
  }

  return [...buckets.values()].sort((a, b) => a.period.localeCompare(b.period));
}

export type AccountBalance = {
  accountId: string;
  code: string;
  name: string;
  type: string;
  subtype: string | null;
  debit: number;
  credit: number;
  /** Saldo mengikuti saldo normal akun (pendapatan & beban tampil positif). */
  balance: number;
};

/** Saldo per akun dalam satu rentang periode. */
export async function getAccountBalances(
  from: Period,
  to: Period,
  unitIds: UnitFilter = null,
): Promise<AccountBalance[]> {
  const lines = await linesInRange(from, to, unitIds);
  const map = new Map<string, AccountBalance>();

  for (const line of lines) {
    const a = line.account;
    const existing =
      map.get(a.id) ??
      { accountId: a.id, code: a.code, name: a.name, type: a.type, subtype: a.subtype, debit: 0, credit: 0, balance: 0 };
    existing.debit += line.debit;
    existing.credit += line.credit;
    map.set(a.id, existing);
  }

  return [...map.values()]
    .map((a) => ({ ...a, balance: signedBalance(a.type, a.debit, a.credit) }))
    .sort((a, b) => a.code.localeCompare(b.code));
}

export type ProfitLoss = {
  from: Period;
  to: Period;
  revenue: AccountBalance[];
  cogs: AccountBalance[];
  expense: AccountBalance[];
  totalRevenue: number;
  totalCogs: number;
  grossProfit: number;
  totalExpense: number;
  netProfit: number;
  /** Margin laba bersih dalam persen. */
  netMarginPct: number;
};

export async function getProfitLoss(from: Period, to: Period, unitIds: UnitFilter = null): Promise<ProfitLoss> {
  const balances = (await getAccountBalances(from, to, unitIds)).filter((b) => isProfitLoss(b.type));

  const revenue = balances.filter((b) => b.type === 'REVENUE');
  const cogs = balances.filter((b) => b.type === 'COGS');
  const expense = balances.filter((b) => b.type === 'EXPENSE');

  const sum = (rows: AccountBalance[]) => rows.reduce((s, r) => s + r.balance, 0);
  const totalRevenue = sum(revenue);
  const totalCogs = sum(cogs);
  const totalExpense = sum(expense);
  const netProfit = totalRevenue - totalCogs - totalExpense;

  return {
    from,
    to,
    revenue,
    cogs,
    expense,
    totalRevenue,
    totalCogs,
    grossProfit: totalRevenue - totalCogs,
    totalExpense,
    netProfit,
    netMarginPct: totalRevenue > 0 ? (netProfit / totalRevenue) * 100 : 0,
  };
}

/**
 * Saldo kas & bank per tanggal tertentu (kumulatif sejak awal),
 * ditambah saldo kas awal yang tercatat di master unit.
 */
export async function getCashBalance(asOf: Period, unitIds: UnitFilter = null): Promise<number> {
  const [agg, units] = await Promise.all([
    prisma.journalLine.aggregate({
      where: {
        ...unitWhere(unitIds),
        account: { isCash: true },
        entry: { date: { lt: periodEndExclusive(asOf) } },
      },
      _sum: { debit: true, credit: true },
    }),
    prisma.businessUnit.findMany({
      where: unitIds && unitIds.length > 0 ? { id: { in: unitIds } } : {},
      select: { openingCash: true },
    }),
  ]);

  const movement = (agg._sum.debit ?? 0) - (agg._sum.credit ?? 0);
  const opening = units.reduce((s, u) => s + u.openingCash, 0);
  return opening + movement;
}

/** Rincian saldo tiap akun kas/bank. */
export async function getCashAccountBreakdown(asOf: Period, unitIds: UnitFilter = null) {
  const lines = await prisma.journalLine.findMany({
    where: {
      ...unitWhere(unitIds),
      account: { isCash: true },
      entry: { date: { lt: periodEndExclusive(asOf) } },
    },
    select: {
      debit: true,
      credit: true,
      account: { select: { id: true, code: true, name: true } },
    },
  });

  const map = new Map<string, { code: string; name: string; balance: number }>();
  for (const l of lines) {
    const cur = map.get(l.account.id) ?? { code: l.account.code, name: l.account.name, balance: 0 };
    cur.balance += l.debit - l.credit;
    map.set(l.account.id, cur);
  }
  return [...map.values()].sort((a, b) => a.code.localeCompare(b.code));
}

export type UnitPerformance = {
  unitId: string;
  code: string;
  name: string;
  type: string;
  revenue: number;
  /** Seluruh beban, termasuk porsi beban bersama. */
  expense: number;
  /**
   * Porsi beban yang ditanggung bersama cabang lain — gaji staf yang bekerja di
   * dua lokasi, listrik satu meteran, dan sejenisnya. Cabang tidak bisa
   * mengendalikannya sendiri, jadi dipisahkan dari biayanya sendiri.
   */
  sharedExpense: number;
  /** Laba setelah seluruh beban, termasuk porsi bersama. */
  profit: number;
  /** Laba sebelum porsi beban bersama — ini yang benar-benar dikendalikan cabang. */
  profitBeforeShared: number;
  marginPct: number;
  cash: number;
};

/** Perbandingan kinerja antar cabang untuk satu rentang periode. */
export async function getUnitPerformance(
  from: Period,
  to: Period,
): Promise<UnitPerformance[]> {
  const [units, lines] = await Promise.all([
    prisma.businessUnit.findMany({ where: CABANG_SAJA, orderBy: { code: 'asc' } }),
    linesInRange(from, to, null),
  ]);

  const stats = new Map<string, { revenue: number; expense: number; shared: number }>();
  for (const line of lines) {
    const cur = stats.get(line.unitId) ?? { revenue: 0, expense: 0, shared: 0 };
    const t = line.account.type;
    if (t === 'REVENUE') cur.revenue += line.credit - line.debit;
    if (t === 'COGS' || t === 'EXPENSE') {
      cur.expense += line.debit - line.credit;
      if (line.sharedGroup) cur.shared += line.debit - line.credit;
    }
    stats.set(line.unitId, cur);
  }

  const cashRows = await prisma.journalLine.groupBy({
    by: ['unitId'],
    where: { account: { isCash: true }, entry: { date: { lt: periodEndExclusive(to) } } },
    _sum: { debit: true, credit: true },
  });
  const cashMap = new Map(cashRows.map((r) => [r.unitId, (r._sum.debit ?? 0) - (r._sum.credit ?? 0)]));

  return units.map((u) => {
    const s = stats.get(u.id) ?? { revenue: 0, expense: 0, shared: 0 };
    const profit = s.revenue - s.expense;
    return {
      unitId: u.id,
      code: u.code,
      name: u.name,
      type: u.type,
      revenue: s.revenue,
      expense: s.expense,
      sharedExpense: s.shared,
      profit,
      profitBeforeShared: s.revenue - (s.expense - s.shared),
      marginPct: s.revenue > 0 ? (profit / s.revenue) * 100 : 0,
      cash: u.openingCash + (cashMap.get(u.id) ?? 0),
    };
  });
}

/** Periode transaksi paling awal yang tercatat; dipakai menentukan jendela histori. */
export async function getEarliestPeriod(unitIds: UnitFilter = null): Promise<Period | null> {
  const first = await prisma.journalEntry.findFirst({
    where: unitIds && unitIds.length > 0 ? { unitId: { in: unitIds } } : {},
    orderBy: { date: 'asc' },
    select: { date: true },
  });
  return first ? toPeriod(first.date) : null;
}

/**
 * Jendela histori yang tersedia untuk peramalan: dari transaksi pertama
 * sampai bulan lalu (bulan berjalan belum lengkap sehingga dikecualikan).
 */
export async function getHistoryWindow(unitIds: UnitFilter = null): Promise<{ from: Period; to: Period } | null> {
  const earliest = await getEarliestPeriod(unitIds);
  if (!earliest) return null;
  const to = addMonths(currentPeriod(), -1);
  if (earliest > to) return { from: earliest, to: earliest };
  return { from: earliest, to };
}

export type CashAccountBalance = {
  accountId: string;
  code: string;
  name: string;
  unitId: string;
  unitCode: string;
  unitName: string;
  balance: number;
  /** Kas penampung: satu pot untuk semua cabang, bukan satu per cabang. */
  penampung: boolean;
};

/**
 * Saldo tiap pasangan rekening + cabang.
 *
 * Inilah yang membuat "Bank BCA milik IGYT" dan "Bank BCA milik The Hita Legian"
 * terbaca sebagai dua kantong uang berbeda, meski memakai satu nomor akun.
 * Rekening yang belum pernah dipakai tetap ditampilkan dengan saldo nol supaya
 * bisa dipilih sebagai tujuan transfer.
 */
/**
 * Rekonsiliasi sebuah kas penampung untuk satu bulan.
 *
 * Seluruh bukti yang pernah menyentuh akun itu diambil, bukan hanya bulan yang
 * diminta: saldo awal bulan ini adalah hasil seluruh mutasi sebelumnya, dan
 * menghitungnya dari bulan berjalan saja akan menghasilkan saldo yang seolah
 * mulai dari nol tiap bulan.
 */
export async function getRekapPenampung(accountId: string, period: Period): Promise<RekapPenampung> {
  const entries = await prisma.journalEntry.findMany({
    where: {
      date: { lt: periodEndExclusive(period) },
      lines: { some: { accountId } },
    },
    select: {
      date: true,
      lines: {
        select: {
          accountId: true,
          debit: true,
          credit: true,
          unit: { select: { code: true } },
          account: { select: { subtype: true } },
        },
      },
    },
  });

  return rekapPenampung(
    entries.map((e) => ({
      tanggal: e.date,
      baris: e.lines.map((l) => ({
        accountId: l.accountId,
        unit: l.unit.code,
        debit: l.debit,
        credit: l.credit,
        antarUnit: l.account.subtype === 'INTERUNIT',
      })),
    })),
    accountId,
    { mulai: periodStart(period), selesaiEksklusif: periodEndExclusive(period) },
  );
}

/** Daftar akun kas aktif, untuk menautkan kategori belanja ke kas departemennya. */
export async function getCashAccounts(
  opsi: { hanyaPenampung?: boolean } = {},
): Promise<{ id: string; label: string }[]> {
  const akun = await prisma.account.findMany({
    where: {
      isCash: true, active: true, isHeader: false,
      ...(opsi.hanyaPenampung ? { isPool: true } : {}),
    },
    orderBy: { code: 'asc' },
    select: { id: true, code: true, name: true },
  });
  return akun.map((a) => ({ id: a.id, label: `${a.code} ${a.name}` }));
}

export async function getCashAccountsByUnit(unitIds: UnitFilter = null): Promise<CashAccountBalance[]> {
  const [accounts, units, lines] = await Promise.all([
    prisma.account.findMany({
      where: { isCash: true, active: true, isHeader: false },
      orderBy: { code: 'asc' },
      select: { id: true, code: true, name: true, isPool: true },
    }),
    prisma.businessUnit.findMany({
      where: { active: true, ...(unitIds && unitIds.length > 0 ? { id: { in: unitIds } } : {}) },
      orderBy: { code: 'asc' },
      select: { id: true, code: true, name: true, openingCash: true, isPool: true },
    }),
    prisma.journalLine.groupBy({
      by: ['accountId', 'unitId'],
      where: { account: { isCash: true } },
      _sum: { debit: true, credit: true },
    }),
  ]);

  const moved = new Map(
    lines.map((l) => [`${l.accountId}|${l.unitId}`, (l._sum.debit ?? 0) - (l._sum.credit ?? 0)]),
  );

  const cabang = units.filter((u) => !u.isPool);
  const pemegang = units.find((u) => u.isPool) ?? null;

  const out: CashAccountBalance[] = [];

  /*
   * Rekening biasa digandakan per cabang: satu nomor akun memang menjadi
   * beberapa kantong uang yang berbeda, "Bank BCA milik IGYT" dan "Bank BCA
   * milik Legian" bukan satu rekening.
   *
   * Penampung tidak. Ia satu pot yang dananya disetor beberapa cabang lalu
   * dibelanjakan untuk cabang mana pun, jadi menggandakannya per cabang
   * melahirkan lima baris untuk satu kantong yang sama — dan siapa pun yang
   * memilih salah satunya sedang mengarang amplop yang tidak ada. Cabang yang
   * memikul belanjanya ditentukan di baris bebannya, bukan di sini.
   */
  for (const unit of cabang) {
    for (const account of accounts) {
      if (account.isPool) continue;
      out.push({
        accountId: account.id,
        code: account.code,
        name: account.name,
        unitId: unit.id,
        unitCode: unit.code,
        unitName: unit.name,
        balance: moved.get(`${account.id}|${unit.id}`) ?? 0,
        penampung: false,
      });
    }
  }

  if (pemegang) {
    for (const account of accounts) {
      if (!account.isPool) continue;
      out.push({
        accountId: account.id,
        code: account.code,
        name: account.name,
        unitId: pemegang.id,
        unitCode: pemegang.code,
        unitName: pemegang.name,
        balance: moved.get(`${account.id}|${pemegang.id}`) ?? 0,
        penampung: true,
      });
    }
  }

  return out;
}

/**
 * Posisi antar unit: siapa menalangi siapa, dan berapa.
 * Pada laporan konsolidasi seluruhnya harus saling meniadakan; bila tidak,
 * ada jurnal lintas unit yang belum dijembatani.
 */
export async function getInterUnitPositions(): Promise<{
  rows: { unitId: string; unitCode: string; unitName: string; net: number }[];
  total: number;
}> {
  const lines = await prisma.journalLine.findMany({
    where: { account: { subtype: 'INTERUNIT' } },
    select: { debit: true, credit: true, unit: { select: { id: true, code: true, name: true } } },
  });

  const map = new Map<string, { unitId: string; unitCode: string; unitName: string; net: number }>();
  for (const l of lines) {
    const cur = map.get(l.unit.id) ?? { unitId: l.unit.id, unitCode: l.unit.code, unitName: l.unit.name, net: 0 };
    // Positif = unit ini menalangi (punya piutang); negatif = unit ini berhutang.
    cur.net += l.debit - l.credit;
    map.set(l.unit.id, cur);
  }

  const rows = [...map.values()].filter((r) => Math.abs(r.net) >= 1).sort((a, b) => b.net - a.net);
  return { rows, total: rows.reduce((s, r) => s + r.net, 0) };
}

/** Transaksi kas terakhir untuk ditampilkan di bawah formulir. */
export async function getRecentCashEntries(sources: string[], take = 12) {
  return prisma.journalEntry.findMany({
    where: { source: { in: sources } },
    orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
    take,
    include: {
      unit: { select: { code: true } },
      lines: {
        include: {
          account: { select: { code: true, name: true, isCash: true, subtype: true } },
          unit: { select: { code: true } },
        },
      },
    },
  });
}

/* ------------------------------------------------------------------ */
/* Statistik hunian                                                    */
/* ------------------------------------------------------------------ */

export type OccupancyRow = {
  period: Period;
  unitCode: string;
  unitName: string;
  roomsSold: number;
  /** Nol berarti jumlah kamar belum diketahui, jadi hunian tidak dihitung. */
  roomsAvailable: number;
  guests: number;
  occupancy: number | null;
  /** Pendapatan kamar bulan itu, dari jurnal — bukan dari laporan Sales Summary. */
  roomRevenue: number;
  /** Average Room Rate: pendapatan kamar dibagi kamar terjual. */
  arr: number | null;
};

/**
 * Statistik hunian per unit per bulan.
 *
 * Kamar terjual dan jumlah tamu berasal dari Sales Summary GuestPro. ARR
 * sengaja dihitung ulang di sini dari pendapatan kamar yang sudah tercatat di
 * jurnal, bukan diambil dari ARR yang tercetak di Sales Summary: pada beberapa
 * bulan, ARR cetak GuestPro tidak sepadan dengan Total Room Net-nya sendiri.
 */
export async function getOccupancy(from: Period, to: Period, unitIds: UnitFilter): Promise<OccupancyRow[]> {
  const periods = periodsBetween(from, to);
  const awal = periods[0];
  const akhir = periods[periods.length - 1];

  const [stats, lines] = await Promise.all([
    prisma.monthlyStat.findMany({
      where: {
        ...(unitIds && unitIds.length > 0 ? { unitId: { in: unitIds } } : {}),
        period: { gte: awal, lte: akhir },
      },
      include: { unit: { select: { code: true, name: true } } },
    }),
    prisma.journalLine.findMany({
      where: {
        ...unitWhere(unitIds),
        entry: { date: { gte: periodStart(from), lt: periodEndExclusive(to) } },
        account: { code: { startsWith: '4110.' } },
      },
      select: {
        debit: true, credit: true,
        unit: { select: { code: true } },
        entry: { select: { date: true } },
      },
    }),
  ]);

  const revenue = new Map<string, number>();
  for (const l of lines) {
    const key = `${l.unit.code}|${toPeriod(l.entry.date)}`;
    revenue.set(key, (revenue.get(key) ?? 0) + l.credit - l.debit);
  }

  return stats
    .map((s) => {
      const roomRevenue = revenue.get(`${s.unit.code}|${s.period}`) ?? 0;
      return {
        period: s.period as Period,
        unitCode: s.unit.code,
        unitName: s.unit.name,
        roomsSold: s.roomsSold,
        roomsAvailable: s.roomsAvailable,
        guests: s.guests,
        occupancy: s.roomsAvailable > 0 ? s.roomsSold / s.roomsAvailable : null,
        roomRevenue,
        arr: s.roomsSold > 0 ? roomRevenue / s.roomsSold : null,
      };
    })
    .sort((a, b) => a.unitCode.localeCompare(b.unitCode) || a.period.localeCompare(b.period));
}

/* ------------------------------------------------------------------ */
/* Rencana Anggaran Biaya                                              */
/* ------------------------------------------------------------------ */


export type RabRingkas = {
  id: string;
  scope: string;
  period: Period;
  status: string;
  kind: JenisRab;
  bersama: boolean;
  jumlahBaris: number;
  totalAnggaran: number;
  /** Realisasi menurut jurnal, per akun yang dianggarkan RAB ini. */
  totalRealisasi: number;
  /**
   * Realisasi yang dilaporkan per baris RAB (tombol Realisasi atau impor
   * Excel). Inilah angka realisasi RAB-nya sendiri; yang menurut jurnal
   * menjadi pembanding.
   */
  realisasiDilaporkan: number;
  /** Akun yang juga dianggarkan RAB lain di cabang dan bulan yang sama. */
  akunTumpang: string[];
};

/**
 * Seluruh jenis RAB: Purchasing dan Umum selalu ada, ditambah yang dibuat
 * sendiri di Master Data.
 */
export async function getJenisRab() {
  return gabungJenisRab(await prisma.budgetKind.findMany({ select: { code: true, name: true, perBarang: true } }));
}

/** Kode jenis RAB yang disusun per barang. */
async function perBarangSekarang(): Promise<Set<string>> {
  return kodePerBarang(await getJenisRab());
}

/** Daftar RAB beserta total anggaran dan realisasinya. */
export async function getBudgetList(period?: Period): Promise<RabRingkas[]> {
  const budgets = await prisma.budget.findMany({
    where: period ? { period } : {},
    include: {
      lines: { include: { pembayaran: { select: { date: true, amount: true, quantity: true, note: true } } } },
      itemLines: {
        include: {
          item: { select: { accountId: true } },
          pembayaran: { select: { date: true, amount: true, quantity: true, note: true } },
        },
      },
    },
    orderBy: [{ period: 'desc' }, { scope: 'asc' }, { kind: 'asc' }],
  });
  if (budgets.length === 0) return [];

  const periods = [...new Set(budgets.map((b) => b.period))].sort();
  const realisasi = await realisasiPerScope(periods[0] as Period, periods[periods.length - 1] as Period);

  const perBarang = await perBarangSekarang();
  return budgets.map((b) => {
    const kunciRealisasi = realisasi.get(`${b.scope}|${b.period}`) ?? new Map<string, number>();
    const sendiri = akunDianggarkan(b);
    const sekelompok = budgets.filter((x) => x.scope === b.scope && x.period === b.period);
    const lainnya = new Set(
      sekelompok.filter((x) => x.id !== b.id).flatMap((x) => [...akunDianggarkan(x)]),
    );
    const ambilSisa = pemilikSisa(sekelompok.map((x) => x.kind), perBarang) === b.kind;

    return {
      id: b.id,
      scope: b.scope,
      period: b.period as Period,
      status: b.status,
      kind: b.kind,
      bersama: scopeBersamaKah(b.scope),
      // Sebuah RAB berisi baris barang atau baris akun, tidak keduanya; jadi
      // keduanya dijumlahkan tanpa perlu tahu jenisnya disusun bagaimana.
      jumlahBaris: b.itemLines.length + b.lines.length,
      totalAnggaran: b.itemLines.reduce((s, l) => s + nilaiBarisBarang(l, round), 0)
        + b.lines.reduce((s, l) => s + l.amount, 0),
      realisasiDilaporkan: round(
        b.itemLines.reduce((s, l) => s + (susunRealisasi(lamaBarang(l), l.pembayaran, l.realDone).nilai ?? 0), 0)
        + b.lines.reduce((s, l) => s + (susunRealisasi(lamaAkun(l), l.pembayaran, l.realDone).nilai ?? 0), 0),
      ),
      ...rekapRealisasi(kunciRealisasi, sendiri, lainnya, ambilSisa),
    };
  });
}

/**
 * Seluruh baris rincian RAB dalam bentuk datar, untuk penyaring di menu Input
 * RAB: barang atau akun, catatan, tanggal rencana, anggaran, dan realisasi
 * yang dilaporkan.
 */
export async function getBarisRabCari(): Promise<BarisRabCari[]> {
  const [akun, barang] = await Promise.all([
    prisma.budgetLine.findMany({
      select: {
        id: true, budgetId: true, amount: true, notes: true, planDate: true,
        realAmount: true, realDate: true, realDone: true, realNotes: true,
        account: { select: { code: true, name: true } },
        pembayaran: { select: { date: true, amount: true, quantity: true, note: true } },
      },
    }),
    prisma.budgetItemLine.findMany({
      select: {
        id: true, budgetId: true, quantity: true, unitPrice: true, notes: true, planDate: true,
        realQuantity: true, realUnitPrice: true, realDate: true, realDone: true, realNotes: true,
        item: { select: { code: true, name: true, unit: { select: { code: true } }, account: { select: { code: true, name: true } } } },
        pembayaran: { select: { date: true, amount: true, quantity: true, note: true } },
      },
    }),
  ]);
  const status = (r: RealisasiBaris): StatusBarisRab =>
    (r.selesai ? 'SELESAI' : r.nilai !== null && r.nilai > 0 ? 'SEBAGIAN' : 'BELUM');
  return [
    ...akun.map((l) => {
      const r = susunRealisasi(lamaAkun(l), l.pembayaran, l.realDone);
      return {
        budgetId: l.budgetId, lineId: l.id,
        label: `${l.account.code} ${l.account.name}`,
        akun: `${l.account.code} ${l.account.name}`,
        catatan: l.notes, tanggal: l.planDate, anggaran: l.amount,
        realisasi: r.nilai ?? 0, status: status(r), tanggalRealisasi: r.tanggal,
      };
    }),
    ...barang.map((l) => {
      const r = susunRealisasi(lamaBarang(l), l.pembayaran, l.realDone);
      return {
        budgetId: l.budgetId, lineId: l.id,
        label: `${l.item.code} ${l.item.name} · ${l.quantity.toLocaleString('id-ID')} ${l.item.unit.code}`,
        akun: `${l.item.account.code} ${l.item.account.name}`,
        catatan: l.notes, tanggal: l.planDate, anggaran: nilaiBarisBarang(l, round),
        realisasi: r.nilai ?? 0, status: status(r), tanggalRealisasi: r.tanggal,
      };
    }),
  ];
}

/** Akun-akun yang dianggarkan sebuah RAB, dari baris akun maupun baris barang. */
function akunDianggarkan(budget: {
  lines: { accountId: string }[];
  itemLines: { item: { accountId: string } }[];
}): Set<string> {
  return new Set([
    ...budget.itemLines.map((l) => l.item.accountId),
    ...budget.lines.map((l) => l.accountId),
  ]);
}

/**
 * Akun mana saja yang realisasinya dihitung sebuah RAB, dan jumlahnya.
 *
 * Sebuah cabang boleh punya beberapa RAB sebulan — Purchasing, Umum, HR — dan
 * jurnal tidak mencatat RAB mana yang dimaksud sebuah beban. Dua aturan
 * dipakai supaya totalnya tetap bisa dipercaya:
 *
 * 1. Akun yang dianggarkan sebuah RAB selalu menampilkan realisasinya penuh.
 *    Membaginya menurut porsi anggaran akan melahirkan angka yang tidak
 *    pernah terjadi, dan menolkannya di salah satu RAB membuat belanja yang
 *    sungguh terjadi terbaca sebagai nol.
 * 2. Akun yang terpakai tanpa pernah dianggarkan di RAB mana pun hanya
 *    ditampilkan satu kali, di RAB yang dipilih pemilikSisa(). Tanpa satu
 *    pemilik yang pasti, akun semacam itu terhitung berkali-kali.
 *
 * Akun yang kena aturan pertama di lebih dari satu RAB dikembalikan sebagai
 * `akunTumpang`, supaya halamannya bisa mengatakannya terus terang.
 *
 * `lainnya` adalah akun yang dianggarkan RAB-RAB lain milik pemilik dan bulan
 * yang sama; `ambilSisa` benar bila RAB ini yang menampung akun tanpa anggaran.
 */
function rekapRealisasi(
  realisasi: Map<string, number>,
  sendiri: Set<string>,
  lainnya: Set<string>,
  ambilSisa: boolean,
): { totalRealisasi: number; akunTumpang: string[] } {
  const akun = [...realisasi.keys()].filter(
    (id) => sendiri.has(id) || (ambilSisa && !lainnya.has(id)),
  );
  return {
    totalRealisasi: round(akun.reduce((s, id) => s + (realisasi.get(id) ?? 0), 0)),
    akunTumpang: [...sendiri].filter((id) => lainnya.has(id)),
  };
}

/**
 * Realisasi beban per scope per periode, dikelompokkan per akun.
 *
 * Kuncinya `"<scope>|<period>"`, isinya peta accountId -> nominal. Biaya
 * bersama dihitung ke kelompok penanggungnya, bukan ke cabang — lihat
 * src/lib/rab.ts.
 */
async function realisasiPerScope(from: Period, to: Period) {
  const lines = await prisma.journalLine.findMany({
    where: {
      account: { type: { in: ['EXPENSE', 'COGS'] } },
      entry: { date: { gte: periodStart(from), lt: periodEndExclusive(to) } },
    },
    select: {
      accountId: true, debit: true, credit: true, sharedGroup: true,
      unit: { select: { code: true } },
      entry: { select: { date: true } },
    },
  });

  const hasil = new Map<string, Map<string, number>>();
  for (const l of lines) {
    const scope = l.sharedGroup ?? l.unit.code;
    const kunci = `${scope}|${toPeriod(l.entry.date)}`;
    const per = hasil.get(kunci) ?? new Map<string, number>();
    per.set(l.accountId, (per.get(l.accountId) ?? 0) + l.debit - l.credit);
    hasil.set(kunci, per);
  }
  return hasil;
}

export type RabRinci = {
  id: string;
  scope: string;
  period: Period;
  status: string;
  kind: JenisRab;
  notes: string | null;
  bersama: boolean;
  /** Cabang yang tercakup scope ini. */
  cabang: string[];
  ringkasan: RingkasanRab;
  /** Rincian per barang; hanya terisi untuk RAB Purchasing. */
  barang: BarisBarangRab[];
  /** Akun yang juga dianggarkan RAB lain di cabang dan bulan yang sama. */
  akunTumpang: { code: string; name: string }[];
};

/** Satu RAB lengkap dengan realisasinya, siap ditampilkan. */
export async function getBudgetDetail(id: string): Promise<RabRinci | null> {
  const budget = await prisma.budget.findUnique({
    where: { id },
    include: {
      lines: { include: { account: true } },
      itemLines: {
        include: {
          pembayaran: { orderBy: [{ date: 'asc' }, { createdAt: 'asc' }] },
          item: {
            include: {
              account: { select: { id: true, code: true, name: true } },
              unit: { select: { code: true } },
              category: { select: { name: true } },
              subCategory: { select: { name: true } },
            },
          },
        },
        orderBy: { item: { code: 'asc' } },
      },
    },
  });
  if (!budget) return null;

  const perBarang = await perBarangSekarang();
  const purchasing = jenisPerBarang(budget.kind, perBarang);
  // RAB-RAB lain milik pemilik dan bulan yang sama: Purchasing, Umum, HR, …
  const lainnya = await prisma.budget.findMany({
    where: { scope: budget.scope, period: budget.period, id: { not: budget.id } },
    include: {
      lines: { select: { accountId: true } },
      itemLines: { select: { item: { select: { accountId: true } } } },
    },
  });

  const lines = await prisma.journalLine.findMany({
    where: {
      account: { type: { in: ['EXPENSE', 'COGS'] } },
      entry: {
        date: {
          gte: periodStart(budget.period as Period),
          lt: periodEndExclusive(budget.period as Period),
        },
      },
    },
    select: {
      accountId: true, debit: true, credit: true, sharedGroup: true,
      account: { select: { code: true, name: true } },
      unit: { select: { code: true } },
    },
  });

  const realisasi = new Map<string, { nilai: number; code: string; name: string }>();
  for (const l of lines) {
    if (!barisMasukScope(
      { accountId: l.accountId, unitCode: l.unit.code, sharedGroup: l.sharedGroup, debit: l.debit, credit: l.credit },
      budget.scope,
    )) continue;
    const cur = realisasi.get(l.accountId) ?? { nilai: 0, code: l.account.code, name: l.account.name };
    cur.nilai += l.debit - l.credit;
    realisasi.set(l.accountId, cur);
  }

  const barang: BarisBarangRab[] = budget.itemLines.map((l) => ({
    lineId: l.id,
    itemId: l.itemId,
    itemCode: l.item.code,
    itemName: l.item.name,
    satuan: l.item.unit.code,
    kategori: l.item.category.name,
    subKategori: l.item.subCategory.name,
    accountId: l.item.accountId,
    accountCode: l.item.account.code,
    accountName: l.item.account.name,
    quantity: l.quantity,
    unitPrice: l.unitPrice,
    anggaran: nilaiBarisBarang(l, round),
    rencanaTanggal: l.planDate,
    catatan: l.notes,
    realisasi: susunRealisasi(lamaBarang(l), l.pembayaran, l.realDone),
    entri: entriRealisasi(lamaBarang(l), l.pembayaran),
  }));

  // Baris anggaran RAB ini, selalu di tingkat akun supaya bisa dibandingkan
  // dengan jurnal — jurnal tidak mencatat barangnya, hanya akunnya.
  const perAkun = purchasing
    ? anggaranPerAkun(barang, round)
    : anggaranAkunDariBaris(budget.lines, (l) => ({ code: l.account.code, name: l.account.name }), round);

  const baris: BarisRab[] = [...perAkun].map(([accountId, a]) => ({
    accountId,
    accountCode: a.code,
    accountName: a.name,
    anggaran: a.anggaran,
    realisasi: realisasi.get(accountId)?.nilai ?? 0,
  }));

  // Akun yang terpakai tetapi tidak pernah dianggarkan tetap ditampilkan —
  // tetapi hanya di satu RAB, lihat rekapRealisasi() di atas.
  const akunLain = new Set(lainnya.flatMap((x) => [...akunDianggarkan(x)]));
  const ambilSisa = pemilikSisa([budget.kind, ...lainnya.map((x) => x.kind)], perBarang) === budget.kind;
  if (ambilSisa) {
    for (const [accountId, r] of realisasi) {
      if (perAkun.has(accountId) || r.nilai === 0) continue;
      if (akunLain.has(accountId)) continue;
      baris.push({ accountId, accountCode: r.code, accountName: r.name, anggaran: 0, realisasi: r.nilai });
    }
  }
  baris.sort((a, b) => a.accountCode.localeCompare(b.accountCode));

  return {
    id: budget.id,
    scope: budget.scope,
    period: budget.period as Period,
    status: budget.status,
    kind: budget.kind,
    notes: budget.notes,
    bersama: scopeBersamaKah(budget.scope),
    cabang: cabangDalamScope(budget.scope),
    ringkasan: ringkasRab(baris, round),
    barang,
    akunTumpang: [...perAkun]
      .filter(([accountId]) => akunLain.has(accountId))
      .map(([, a]) => ({ code: a.code, name: a.name })),
  };
}

export type RencanaKasDetail = {
  id: string;
  period: Period;
  notes: string | null;
  /** Proyeksi yang tersimpan; null berarti memakai usulan. */
  tersimpan: Record<Skenario, number | null>;
  usulan: Record<Skenario, number> | null;
  /**
   * Target dari rumus: target yang tercapai bulan terakhir yang realisasinya
   * lengkap, ditambah separuh kelebihan uang masuknya, dirantai ke depan lewat
   * musim. null bila titik tumpunya belum ada — bulan yang laporannya lengkap
   * dan targetnya pernah ditetapkan.
   */
  usulanRumus: {
    /** Bulan yang jadi titik tumpu. */
    anchor: Period;
    masukNyata: number;
    /** Tingkat yang tercapai di bulan itu; null bila di bawah pesimis. */
    tingkat: Skenario | null;
    /** Nilai target tingkat itu. */
    t: number;
    nilai: Record<Skenario, number>;
    /** Bulan ini dihitung langsung dari realisasi, bukan dari bulan hitungan. */
    dariRealisasi: boolean;
    /** Pengali musim terhadap bulan sebelumnya. */
    c: number;
  } | null;
  /**
   * Usulan yang diturunkan dari bulan terakhir yang pernah diketik, lewat pola
   * musim. null bila polanya belum disiapkan atau belum ada bulan yang diisi.
   */
  usulanMusim: {
    /** Bulan yang jadi pangkalnya. */
    dari: Period;
    nilai: Record<Skenario, number | null>;
  } | null;
  /** Yang benar-benar dipakai menghitung: tersimpan bila ada, selain itu usulan. */
  dipakai: Record<Skenario, number>;
  /** Yang dipakai untuk bulan tepat sesudah bulan berjalan. */
  dipakaiBerikutnya: Record<Skenario, number>;
  musim: {
    /** Polanya sudah disiapkan dan ada bulan yang berbeda musim. */
    aktif: boolean;
    bulanIni: Musim | null;
    bulanDepan: Musim | null;
  };
  riwayatMasuk: { period: Period; cashIn: number }[];
  /**
   * Laporan posisi kas bulan-bulan sebelumnya: uang masuk kumulatif pada
   * laporan terakhir bulan itu, beserta jumlah hari yang dicakupnya. Dipakai
   * sebagai pembanding laju harian — setara dengan bulan berjalan karena
   * asalnya dari kolom yang sama, tidak seperti angka jurnal.
   */
  riwayatLaporan: { period: Period; masuk: number; hari: number }[];
  /**
   * Proyeksi dan kenyataan bulan demi bulan, dari beberapa bulan lalu sampai
   * beberapa bulan ke depan. Dipakai grafik di kartu "Sedang mengarah ke mana".
   */
  bulanan: BarisBulan[];
  komitmen: { id: string; label: string; amount: number; dueDay: number | null; paid: boolean; recurring: boolean }[];
  kategori: {
    id: string; label: string; weight: number;
    /** Jatah sebulan yang diketik sendiri; null berarti ikut porsi. */
    budget: number | null;
    /**
     * Akun kas departemen ini. Bila ada, uang yang ditransfer ke sana
     * dihitung sebagai terpakai tanpa perlu diketik lagi.
     */
    cashAccountId: string | null;
    cashAccountLabel: string | null;
    /** Jenis RAB yang jadi sumber angkanya: PURCHASING, UMUM, atau null. */
    rabKind: string | null;
    /**
     * Rekap seluruh RAB jenis itu pada bulan ini, seluruh cabang: dianggarkan
     * berapa, sudah direalisasi berapa, belum tersentuh berapa.
     *
     * null bila kategorinya belum ditautkan ke RAB. Kategori yang sudah
     * ditautkan tetapi bulan itu belum punya RAB-nya mendapat rekap bernilai
     * nol, bukan null — "belum ada RAB" dan "belum ditautkan" dua hal berbeda,
     * dan yang pertama tetap harus terbaca sebagai nol di layar.
     */
    rab: RekapRab | null;
    /** Bagian yang dicatat manual lewat Catat belanja. */
    manual: number;
    /** Bagian yang berasal dari transfer ke kas departemen, sebulan penuh. */
    transfer: number;
    /** Transfer bulan ini dipecah per cabang pengirim. */
    transferPerCabang: { unit: string; amount: number }[];
    /** Terpakai setelah tanggal posisi kas — yang mengurangi plafon. */
    terpakai: number;
    /** Terpakai sejak awal bulan, termasuk yang sudah tercermin di saldo. */
    terpakaiBulanIni: number;
  }[];
  belanja: {
    id: string; categoryId: string; categoryLabel: string; date: Date;
    amount: number; mode: ModeBelanja; notes: string | null;
    /** Sudah tercermin pada saldo kas yang dilaporkan, jadi tidak mengurangi plafon. */
    sebelumPosisi: boolean;
    /**
     * Ada "setel ulang" bertanggal lebih baru di kategori yang sama, jadi
     * laporan ini tidak lagi ikut menentukan totalnya.
     */
    terabaikan: boolean;
  }[];
  asumsi: {
    monthlyOutflow: number | null;
    salaryNeed: number | null;
    usulanOutflow: number | null;
    usulanGaji: number | null;
    /** Asal usulan gaji: RAB bulan depan, RAB bulan ini, atau komitmen bernama gaji. */
    sumberUsulanGaji: { jenis: 'RAB'; period: Period } | { jenis: 'KOMITMEN' } | null;
    /**
     * Gaji bulan berjalan menurut RAB (akun 6130), dipisah menurut posisi kas
     * terakhir. null bila belum ada posisi kas atau RAB gajinya.
     */
    gajiRab: { sudahKeluar: number; akanKeluar: number; tanpaTanggal: number } | null;
    /**
     * Gaji awal bulan (tanggal 1-7) dari RAB yang jadi kebutuhan gaji, dan
     * berapa di antaranya yang tanggalnya belum diketahui sama sekali.
     */
    gajiAwal: { total: number; tanpaTanggal: number; seluruhRab: number } | null;
    /**
     * Asal sisa uang keluar bulan berjalan di ramalan: kategori yang belum
     * direalisasi, atau laju belanja harian bila belum ada kategori.
     */
    sisaBulanDari: 'KATEGORI' | 'LAJU';
    /** Jumlah yang belum direalisasi seluruh kategori; null tanpa kategori. */
    keluarKategori: number | null;
    /**
     * Laju belanja operasional harian yang terukur dari bulan berjalan, dipakai
     * meramalkan sisa bulan ini. null bila belum layak diukur — bulan masih
     * terlalu muda, atau bulan sebelumnya belum pernah dilaporkan.
     */
    lajuBerjalan: LajuOperasional | null;
  };
  runway: Record<Skenario, Runway> | null;
  /**
   * Arah uang masuk bulan ini terhadap ketiga proyeksinya. null bila belum ada
   * satu pun posisi kas yang dilaporkan.
   */
  tren: Tren | null;
  rencanaBelanja: RencanaBelanja[];
  kewajiban: {
    /** Jatuh tempo di bulan ini, termasuk yang tanggalnya sudah lewat. */
    bulanIni: KejadianKewajiban[];
    /** Jatuh tempo dua belas bulan ke depan, di luar bulan ini. */
    mendatang: KejadianKewajiban[];
    /** Yang masih akan keluar bulan ini: jatuh tempo sesudah posisi kas. */
    belumKeluar: number;
  };
  /**
   * Uang proyek Approved yang masih akan mengurangi kas, sesudah posisi kas
   * terakhir: sisa item yang belum selesai pada tanggal rencananya dan
   * pembayaran yang belum tercermin di saldo.
   */
  proyek: {
    rincian: KeluarProyek[];
    /** Yang dihitung di bulan berjalan. */
    bulanIni: number;
  };
  /** Seluruh uang yang harus keluar bulan ini, dari sumbernya masing-masing. */
  belanjaBulan: {
    items: ItemBelanja[];
    rekap: RekapBelanja;
    /** RAB bulan ini yang masih draf: belum dihitung. */
    rabDraf: { id: string; nama: string; total: number }[];
    /** Cabang yang belum punya RAB disahkan bulan ini. */
    cabangTanpaRab: string[];
  };
  /**
   * Konteks penilaian pembelian baru, satu untuk tiap skenario. Yang dipakai
   * dipilih di layar; pesimis adalah pilihan bawaannya.
   */
  konteksBeli: Record<Skenario, PurchaseContext> | null;
  checkpoint: { id: string; date: Date; cashOnHand: number; incomeToDate: number; notes: string | null }[];
  terakhir: { date: Date; cashOnHand: number; incomeToDate: number } | null;
  /**
   * Target margin dan tiga hal yang diturunkan darinya. null bila ketiga
   * skenario belum ditetapkan di master Target Margin — dan selama null,
   * halaman ini berjalan persis seperti sebelum menu itu ada.
   *
   * Semuanya berpangkal pada MARGIN OPERASI: renovasi, pembelian aset tetap
   * dan cicilan pokok utang dikeluarkan lebih dulu.
   */
  margin: {
    /** Target margin tiap skenario, dalam persen. */
    target: Record<Skenario, number>;
    /** Ketiganya berurut naik. Salah urut hampir selalu salah ketik. */
    berurut: boolean;
    /** Uang masuk yang diperlukan agar margin tiap skenario tercapai. */
    targetMasuk: Record<Skenario, number | null>;
    /** Batas belanja operasi menurut ramalan uang masuk tiap skenario. */
    batasBelanja: Record<Skenario, number | null>;
    /** Golongan bulan ini menurut margin operasi yang dicapainya. */
    golongan: SkenarioMargin | 'DI_BAWAH_PESIMIS' | null;
    /** Ramalan belanja operasi sebulan penuh. */
    belanjaOperasiSebulan: number | null;
    /** Uang keluar bukan operasi yang dipakai: diketik bila ada, selain itu usulan. */
    nonOperasi: number | null;
    usulanNonOperasi: number | null;
    nonOperasiDiketik: number | null;
    masukSampaiKini: number | null;
    /** Seluruh uang keluar sampai kini, diukur dari pergerakan saldo. */
    keluarSampaiKini: number | null;
    /** Uang keluar sampai kini setelah yang bukan operasi dikeluarkan. */
    operasiSampaiKini: number | null;
    bulanPenuh: boolean;
    hariTerlapor: number | null;
    /** Margin operasi yang tercapai — dasar target dan penggolongan. */
    tercapaiOperasi: number | null;
    /** Margin kas apa adanya, termasuk renovasi dan pokok utang. */
    tercapaiKas: number | null;
  } | null;
  /** Angka menurut jurnal sistem, sebagai pembanding atas input manual. */
  menurutJurnal: { saldoKas: number; masukBulanIni: number };
  rencana: Rencana | null;
};

export type MusimDetail = Musim & { id: string; sort: number; bulan: number[] };

/** Daftar musim beserta bulan-bulan yang memakainya. */
export async function getSeasons(): Promise<MusimDetail[]> {
  const rows = await prisma.season.findMany({
    orderBy: [{ sort: 'asc' }, { delta: 'asc' }],
    include: { months: { select: { month: true }, orderBy: { month: 'asc' } } },
  });
  return rows.map((r) => ({
    id: r.id, code: r.code, name: r.name, delta: r.delta, sort: r.sort,
    bulan: r.months.map((m) => m.month),
  }));
}

/** Musim yang berlaku untuk tiap bulan kalender. */
export async function polaMusim(): Promise<PolaMusim> {
  const rows = await prisma.seasonMonth.findMany({ include: { season: true } });
  return new Map(rows.map((r) => [
    r.month,
    { code: r.season.code, name: r.season.name, delta: r.season.delta },
  ]));
}

/**
 * Uang keluar sebulan yang bukan biaya operasi, dihitung dari jurnal.
 *
 * Tiga hal: pembelian aset tetap dan aset dalam pengerjaan (debit pada akun
 * bersubtipe FIXED_ASSET), beban renovasi, dan cicilan POKOK utang (debit pada
 * kewajiban bersubtipe LOAN — debit mengurangi utang, jadi itu pengembalian
 * pinjaman).
 *
 * Bunga pinjaman sengaja tidak ikut: bunga memang ongkos menjalankan usaha,
 * dan mengeluarkannya akan membuat margin terbaca lebih baik daripada
 * sesungguhnya justru pada bulan yang bebannya paling berat.
 *
 * Mengembalikan null bila bulan itu tidak punya satu baris jurnal pun — itu
 * bukan nol, melainkan belum terukur, dan pemanggilnya yang memutuskan.
 */
async function usulanBukanOperasi(period: Period): Promise<number | null> {
  const lines = await prisma.journalLine.findMany({
    where: {
      entry: { date: { gte: periodStart(period), lt: periodEndExclusive(period) } },
      OR: [
        { account: { subtype: 'FIXED_ASSET', isHeader: false } },
        { account: { code: { in: [...AKUN_RENOVASI] } } },
        { account: { subtype: 'LOAN', type: 'LIABILITY' } },
      ],
    },
    select: { debit: true, credit: true },
  });
  if (lines.length === 0) return null;
  return round(Math.max(0, lines.reduce((t, l) => t + l.debit - l.credit, 0)));
}

export type BarisRiwayatMargin = {
  period: Period;
  masuk: number;
  keluar: number;
  nonOperasi: number | null;
  /** Margin kas apa adanya, termasuk renovasi dan pokok utang. */
  marginKas: number | null;
  /** Margin setelah yang bukan operasi dikeluarkan. null bila belum diketahui. */
  marginOperasi: number | null;
};

/**
 * Margin yang benar-benar tercapai bulan demi bulan, dari laporan posisi kas.
 *
 * Dipakai memilih angka target: pita yang dikarang tanpa melihat riwayat
 * hampir pasti meleset, dan melesetnya baru ketahuan setahun kemudian.
 *
 * Uang keluar diukur dari pergerakan saldo — saldo awal ditambah uang masuk
 * dikurangi saldo akhir — bukan dari jurnal, karena jurnalnya belum tentu
 * memuat seluruh belanja. Hanya bulan yang laporannya mencakup seluruh bulan
 * dan yang bulan sebelumnya juga terlapor yang bisa dihitung; bulan yang
 * melompat menghasilkan uang keluar dua bulan yang terbaca sebagai sebulan.
 */
export async function riwayatMargin(sampai: Period, bulan = 12): Promise<BarisRiwayatMargin[]> {
  const plans = await prisma.cashPlan.findMany({
    where: { period: { lte: sampai, gte: addMonths(sampai, -bulan) } },
    orderBy: { period: 'asc' },
    select: {
      period: true,
      nonOperatingOutflow: true,
      checkpoints: { orderBy: { date: 'desc' }, take: 1 },
    },
  });

  const saldoAkhir = new Map<string, { saldo: number; masuk: number; hari: number }>();
  for (const p of plans) {
    const c = p.checkpoints[0];
    if (c) saldoAkhir.set(p.period, { saldo: c.cashOnHand, masuk: c.incomeToDate, hari: c.date.getUTCDate() });
  }

  const hasil: BarisRiwayatMargin[] = [];
  for (const p of plans) {
    const kini = saldoAkhir.get(p.period);
    const lalu = saldoAkhir.get(addMonths(p.period as Period, -1));
    if (!kini || !lalu) continue;

    const hariTerakhir = new Date(Date.UTC(
      Number(p.period.slice(0, 4)), Number(p.period.slice(5, 7)), 0,
    )).getUTCDate();
    if (kini.hari < hariTerakhir) continue;

    const keluar = round(lalu.saldo + kini.masuk - kini.saldo);
    const nonOperasi = p.nonOperatingOutflow;
    hasil.push({
      period: p.period as Period,
      masuk: kini.masuk,
      keluar,
      nonOperasi,
      marginKas: marginTercapai(kini.masuk, keluar),
      marginOperasi: nonOperasi === null
        ? null
        : marginTercapai(kini.masuk, round(Math.max(0, keluar - nonOperasi))),
    });
  }
  return hasil;
}

export type RamalanTargetCash = {
  /** Bulan terakhir yang realisasinya lengkap dan targetnya pernah ditetapkan. */
  anchor: Period;
  masukNyata: number;
  tingkat: Tingkat;
  baris: BarisTargetCash[];
};

/**
 * Target uang masuk dua belas bulan ke depan, bertumpu pada bulan terakhir
 * yang realisasinya lengkap.
 *
 * Titik tumpunya harus memenuhi dua syarat sekaligus: laporan posisi kasnya
 * mencakup seluruh bulan, dan ketiga targetnya pernah ditetapkan seseorang.
 * Tanpa syarat kedua, "tingkat yang tercapai" tidak punya pembanding — dan
 * tingkat itulah yang menentukan berapa kelebihan yang dibawa ke bulan
 * berikutnya.
 *
 * Yang diambil target TERSIMPAN, bukan usulan. Kalau usulan ikut dipakai,
 * rumus ini akan membandingkan kenyataan dengan angka yang ia sendiri usulkan
 * bulan lalu, dan hasilnya hanya memantulkan dirinya sendiri.
 */
export async function ramalanTargetCash(sebelum: Period, bulan = 12): Promise<RamalanTargetCash | null> {
  const kandidat = await prisma.cashPlan.findMany({
    where: {
      period: { lt: sebelum },
      incomePessimistic: { not: null },
      incomeNormal: { not: null },
      incomeOptimistic: { not: null },
    },
    orderBy: { period: 'desc' },
    take: 6,
    select: {
      period: true,
      incomePessimistic: true, incomeNormal: true, incomeOptimistic: true,
      checkpoints: { orderBy: { date: 'desc' }, take: 1 },
    },
  });

  const anchor = kandidat.find((k) => {
    const c = k.checkpoints[0];
    if (!c) return false;
    const hariTerakhir = new Date(Date.UTC(
      Number(k.period.slice(0, 4)), Number(k.period.slice(5, 7)), 0,
    )).getUTCDate();
    return c.date.getUTCDate() >= hariTerakhir;
  });
  if (!anchor) return null;

  const masukNyata = anchor.checkpoints[0].incomeToDate;
  const tingkat = tingkatTercapai(masukNyata, {
    PESIMIS: anchor.incomePessimistic!,
    NORMAL: anchor.incomeNormal!,
    OPTIMIS: anchor.incomeOptimistic!,
  });
  if (!tingkat) return null;

  const [pola, margin] = await Promise.all([polaMusim(), targetMarginPola()]);
  const periode: Period[] = [];
  for (let i = 1; i <= bulan; i++) periode.push(addMonths(anchor.period as Period, i));

  const baris = rantaiTarget({
    anchor: anchor.period as Period,
    masukNyata,
    tingkat,
    pola,
    margin,
    bulan,
    periode,
    pembulatan: round,
  });
  if (baris.length === 0) return null;

  return { anchor: anchor.period as Period, masukNyata, tingkat, baris };
}

/** Target margin tiap bulan kalender. Bulan yang belum ditetapkan tidak ada isinya. */
export async function targetMarginPola(): Promise<PolaTargetMargin> {
  const rows = await prisma.monthMarginTarget.findMany();
  return new Map(rows.map((r) => [
    r.month,
    new Map([
      ['PESIMIS', r.pesimis],
      ['NORMAL', r.normal],
      ['OPTIMIS', r.optimis],
    ]) as TargetMargin,
  ]));
}

export type RencanaBelanja = {
  id: string;
  label: string;
  amount: number;
  cadence: PurchaseCadence;
  instalments: number;
  startDate: Date;
  status: string;
  notes: string | null;
  jadwal: Cicilan[];
  /** Cicilan yang jatuh tempo bulan ini, termasuk yang sudah lewat. */
  cicilanBulanIni: number;
};

/* ------------------------------------------------------------------ */
/* Kewajiban terjadwal & kendaraan                                     */
/* ------------------------------------------------------------------ */

export type KejadianKewajiban = {
  /** Id kewajibannya, bukan id kejadian — kejadian tidak disimpan. */
  id: string;
  label: string;
  jatuhTempo: Date;
  amount: number;
  period: Period;
  /** Sudah tercermin pada saldo kas yang dilaporkan. */
  sebelumPosisi: boolean;
};

export type KewajibanDetail = Kewajiban & {
  id: string;
  notes: string | null;
  vehicleId: string | null;
  kendaraan: { plate: string; name: string } | null;
  /** Jatuh tempo berikutnya yang belum dilunasi, dihitung dari hari ini. */
  berikutnya: Kejadian | null;
  riwayat: { id: string; dueDate: Date; paidDate: Date; amount: number }[];
};

export type KendaraanDetail = {
  id: string;
  plate: string;
  name: string;
  kind: string;
  unitId: string | null;
  unitName: string | null;
  active: boolean;
  notes: string | null;
  kewajiban: KewajibanDetail[];
};

/** Bentuk baris database menjadi bentuk yang dimengerti mesin kewajiban. */
function bentukKewajiban(r: {
  id: string; label: string; amount: number; dueDate: Date; repeat: string;
  repeatEvery: number; active: boolean; paidUntil: Date | null; notes: string | null;
  vehicleId: string | null;
  vehicle?: { plate: string; name: string } | null;
  payments?: { id: string; dueDate: Date; paidDate: Date; amount: number }[];
}): KewajibanDetail {
  const k: Kewajiban = {
    label: r.label,
    amount: r.amount,
    dueDate: r.dueDate,
    repeat: r.repeat as Pengulangan,
    repeatEvery: r.repeatEvery,
    active: r.active,
    paidUntil: r.paidUntil,
  };
  return {
    ...k,
    id: r.id,
    notes: r.notes,
    vehicleId: r.vehicleId,
    kendaraan: r.vehicle ? { plate: r.vehicle.plate, name: r.vehicle.name } : null,
    berikutnya: berikutnya(k, new Date()),
    riwayat: r.payments ?? [],
  };
}

/** Seluruh kewajiban terjadwal, yang menempel pada kendaraan maupun yang berdiri sendiri. */
export async function getKewajiban(): Promise<KewajibanDetail[]> {
  const rows = await prisma.scheduledObligation.findMany({
    orderBy: [{ active: 'desc' }, { dueDate: 'asc' }],
    include: {
      vehicle: { select: { plate: true, name: true } },
      payments: {
        orderBy: { dueDate: 'desc' },
        select: { id: true, dueDate: true, paidDate: true, amount: true },
      },
    },
  });
  return rows.map(bentukKewajiban);
}

export async function getKendaraan(): Promise<KendaraanDetail[]> {
  const rows = await prisma.vehicle.findMany({
    orderBy: [{ active: 'desc' }, { plate: 'asc' }],
    include: {
      unit: { select: { name: true } },
      obligations: {
        orderBy: [{ active: 'desc' }, { dueDate: 'asc' }],
        include: {
          payments: {
            orderBy: { dueDate: 'desc' },
            select: { id: true, dueDate: true, paidDate: true, amount: true },
          },
        },
      },
    },
  });
  return rows.map((v) => ({
    id: v.id,
    plate: v.plate,
    name: v.name,
    kind: v.kind,
    unitId: v.unitId,
    unitName: v.unit?.name ?? null,
    active: v.active,
    notes: v.notes,
    kewajiban: v.obligations.map((o) => bentukKewajiban({ ...o, vehicle: null })),
  }));
}

/** Unit usaha untuk pemilih pada formulir kendaraan. */
export async function getUnitPilihan(): Promise<{ id: string; code: string; name: string }[]> {
  return prisma.businessUnit.findMany({
    where: CABANG_SAJA,
    orderBy: { code: 'asc' },
    select: { id: true, code: true, name: true },
  });
}

/**
 * Arus kas tiap bulan menurut laporan posisi kas.
 *
 * Diambil laporan terakhir tiap bulan, karena itulah yang mencakup paling
 * banyak hari. Jurnal sengaja tidak dilibatkan: selama belum tuntas dirapikan,
 * angka yang diketik sendiri justru yang bisa dipercaya.
 */
export async function getArusKas(dari: Period, sampai: Period): Promise<ArusBulan[]> {
  // Satu bulan sebelum rentangnya ikut diambil: net bulan pertama adalah
  // selisih terhadap saldo bulan sebelumnya, jadi tanpa itu baris teratas
  // selalu kosong — dan terbaca seperti data yang hilang, bukan seperti batas
  // saringan. Barisnya sendiri dibuang lagi sesudah dihitung.
  const awal = addMonths(dari, -1);
  const plans = await prisma.cashPlan.findMany({
    where: { period: { gte: awal, lte: sampai } },
    orderBy: { period: 'asc' },
    select: { period: true, checkpoints: { orderBy: { date: 'desc' }, take: 1 } },
  });

  const laporan: LaporanBulan[] = plans.flatMap((p) => {
    const c = p.checkpoints[0];
    return c
      ? [{ period: p.period, tanggal: c.date, saldo: c.cashOnHand, masuk: c.incomeToDate }]
      : [];
  });
  return arusKasBulanan(laporan).filter((a) => a.period >= dari);
}

export async function getRencanaKasPeriods(): Promise<Period[]> {
  const rows = await prisma.cashPlan.findMany({ select: { period: true }, orderBy: { period: 'desc' } });
  return rows.map((r) => r.period);
}

/** Sebanyak apa riwayat yang dipakai menghitung rata-rata laju harian. */
const RIWAYAT_LAJU_BULAN = 6;

/**
 * Uang masuk bulanan, dipakai sebagai dasar usulan tiga skenario dan
 * ditampilkan sebagai riwayat di panel proyeksi.
 *
 * Diambil dari laporan posisi kas, bukan dari jurnal — alasan yang sama dengan
 * getArusKas di atas: selama jurnalnya belum tuntas dirapikan, angka yang
 * diketik sendiri justru yang bisa dipercaya. Dulu fungsi ini membaca jurnal
 * sementara rumus target membaca laporan posisi kas, sehingga satu layar bisa
 * menyebut uang masuk bulan yang sama dua kali dengan angka yang berbeda: pada
 * kartu "Asal target" angka laporan, pada daftar riwayat di bawahnya nol,
 * karena bulan itu memang belum sempat dijurnal.
 *
 * Bulan yang tidak punya laporan posisi kas tidak muncul sama sekali, bukan
 * muncul sebagai nol. Nol berarti "tidak ada uang masuk", dan itu pernyataan
 * yang berbeda dari "belum dilaporkan".
 */
async function riwayatUangMasuk(sebelum: Period, bulan = 6): Promise<{ period: Period; cashIn: number }[]> {
  const mulai = addMonths(sebelum, -bulan);
  const selesai = addMonths(sebelum, -1);
  const arus = await getArusKas(mulai, selesai);
  return arus.map((a) => ({ period: a.period, cashIn: round(a.masuk) }));
}

/** Uang keluar bulanan, dipakai mengusulkan pengeluaran rutin sebulan. */
async function riwayatUangKeluar(sebelum: Period, bulan = 3): Promise<number[]> {
  const actuals = await getMonthlyActuals(addMonths(sebelum, -bulan), addMonths(sebelum, -1));
  return actuals.map((a) => round(a.cashOut)).filter((v) => v > 0);
}

export async function getRencanaKas(period: Period): Promise<RencanaKasDetail | null> {
  const plan = await prisma.cashPlan.findUnique({
    where: { period },
    include: {
      commitments: { orderBy: [{ sort: 'asc' }, { label: 'asc' }] },
      categories: {
        orderBy: [{ sort: 'asc' }, { label: 'asc' }],
        include: { cashAccount: { select: { code: true, name: true } } },
      },
      checkpoints: { orderBy: { date: 'desc' } },
      spends: { orderBy: [{ date: 'asc' }, { createdAt: 'asc' }], include: { category: true } },
    },
  });
  if (!plan) return null;

  const riwayat = await riwayatUangMasuk(period);
  const usulan = usulkanProyeksi(riwayat.map((r) => r.cashIn));

  const tersimpan: Record<Skenario, number | null> = {
    PESIMIS: plan.incomePessimistic,
    NORMAL: plan.incomeNormal,
    OPTIMIS: plan.incomeOptimistic,
  };

  const pola = await polaMusim();
  const musimAktif = polaBervariasi(pola);

  /*
   * Bulan yang belum pernah diisi diturunkan dari bulan terakhir yang memang
   * pernah ditetapkan seseorang, lewat pola musim di Master Data.
   *
   * Tanpa ini, bulan baru lahir dengan proyeksi nol: angka yang diketik tidak
   * ikut tersalin — itu memang disengaja, proyeksi harus keputusan sadar —
   * sedangkan usulan dari riwayat diambil dari jurnal, yang selama belum
   * dipakai berarti kosong. Akibatnya seluruh halaman bulan baru mati sampai
   * ada yang mengetik, padahal sistem sudah punya segala yang diperlukan
   * untuk menebaknya dengan masuk akal.
   *
   * Yang diambil bulan terakhir yang DIKETIK, bukan bulan sebelumnya begitu
   * saja. Kalau yang diambil bulan sebelumnya, usulan akan bertumpu pada
   * usulan, dan kekeliruan satu bulan menular ke seluruh bulan sesudahnya
   * tanpa ada yang pernah memutuskannya.
   */
  const acuanDiketik = await prisma.cashPlan.findFirst({
    where: { period: { lt: period }, incomeNormal: { not: null } },
    orderBy: { period: 'desc' },
    select: {
      period: true, incomePessimistic: true, incomeNormal: true, incomeOptimistic: true,
    },
  });

  const usulanMusim = musimAktif && acuanDiketik
    ? (Object.fromEntries(
        SKENARIO.map((sk) => {
          const nilai = {
            PESIMIS: acuanDiketik.incomePessimistic,
            NORMAL: acuanDiketik.incomeNormal,
            OPTIMIS: acuanDiketik.incomeOptimistic,
          }[sk];
          if (nilai === null) return [sk, null];
          return [sk, proyeksiDariBulanLain({ period: acuanDiketik.period, nilai }, period, pola)];
        }),
      ) as Record<Skenario, number | null>)
    : null;

  /*
   * Target dari rumus: bertumpu pada bulan terakhir yang realisasinya lengkap,
   * lalu dirantai ke depan lewat musim. Diletakkan di atas turunan musim
   * karena ia berpangkal pada kenyataan, bukan pada angka yang pernah diketik
   * seseorang beberapa bulan lalu.
   */
  const ramalanRumus = await ramalanTargetCash(period);
  const barisRumus = ramalanRumus?.baris.find((b) => b.period === period) ?? null;
  const usulanRumus = barisRumus?.target ?? null;

  /*
   * Ramalan tetap ramalan; target margin tidak menggantikannya.
   *
   * Target uang masuk dihitung mundur dari belanja, dan batas belanja dihitung
   * maju dari uang masuk. Kalau ramalannya sendiri diisi dari target, kedua
   * arah itu bertemu di angka yang sama dan batas belanjanya berhenti
   * mengatakan apa pun — ia cuma mengembalikan belanja yang tadi dipakai
   * menghitungnya. Jadi keduanya berdiri sendiri, dan selisih di antaranya
   * justru itulah yang ingin dibaca.
   */
  const dipakai = Object.fromEntries(
    SKENARIO.map((s) => [s, tersimpan[s] ?? usulanRumus?.[s] ?? usulanMusim?.[s] ?? usulan?.[s] ?? 0]),
  ) as Record<Skenario, number>;

  const musimBulanIni = pola.get(monthOf(period)) ?? null;
  const dasar = Object.fromEntries(
    SKENARIO.map((s) => [s, musimAktif ? dasarAcuan(dipakai[s], musimBulanIni ?? undefined) : null]),
  ) as Record<Skenario, number | null>;

  /**
   * Proyeksi sebuah bulan menurut pola musim.
   *
   * Bulan yang belum diberi musim diramalkan sebagai musim acuan — bukan
   * disamakan dengan bulan berjalan. Keduanya kebetulan sama persis selama
   * bulan berjalan memang bulan acuan, tetapi berbeda jauh begitu bulan
   * berjalan ternyata high atau low: menyamakannya dengan bulan berjalan akan
   * menularkan musim bulan ini ke seluruh bulan yang belum diisi.
   *
   * Pola yang belum terpakai sama sekali (dasarnya null) tetap memakai angka
   * bulan berjalan, karena memang tidak ada pola yang bisa diikuti.
   */
  const proyeksiUntuk = (s: Skenario) => (p: Period) => {
    const acuan = dasar[s];
    return acuan === null ? dipakai[s] : proyeksiBulan(p, acuan, pola);
  };

  const bulanDepan = addMonths(period, 1);
  const dipakaiBerikutnya = Object.fromEntries(
    SKENARIO.map((s) => [s, proyeksiUntuk(s)(bulanDepan)]),
  ) as Record<Skenario, number>;

  const terakhir = plan.checkpoints[0] ?? null;
  const [saldoKas, bulanIni, planSebelumnya] = await Promise.all([
    getCashBalance(period),
    getMonthlyActuals(period, period),
    // Laporan terakhir tiap bulan sebelumnya. Hanya satu per bulan: yang
    // dicari laju sebulan itu, dan laporan terakhirlah yang mencakup paling
    // banyak hari.
    prisma.cashPlan.findMany({
      where: { period: { lt: period } },
      orderBy: { period: 'desc' },
      take: RIWAYAT_LAJU_BULAN,
      select: { period: true, checkpoints: { orderBy: { date: 'desc' }, take: 1 } },
    }),
  ]);

  const riwayatLaporan = planSebelumnya.flatMap((p) => {
    const c = p.checkpoints[0];
    return c ? [{ period: p.period, masuk: c.incomeToDate, hari: c.date.getUTCDate() }] : [];
  });

  // Saldo akhir bulan tepat sebelum ini — pembanding untuk mengukur berapa
  // yang sudah keluar bulan ini. Hanya bulan yang bersebelahan yang dipakai:
  // melompati bulan yang tidak pernah dilaporkan menghasilkan uang keluar dua
  // bulan yang terbaca sebagai sebulan.
  const bulanLalu = addMonths(period, -1);
  const saldoAkhirBulanLalu = planSebelumnya
    .find((p) => p.period === bulanLalu)?.checkpoints[0]?.cashOnHand ?? null;

  // Belanja yang sudah tercermin pada saldo yang dilaporkan tidak boleh
  // mengurangi plafon lagi — kalau ikut dikurangi, uang yang sama dihitung dua
  // kali dan anggarannya mengecil tanpa sebab.
  const batas = terakhir?.date ?? null;
  const belanja = plan.spends.map((e, i) => ({
    id: e.id,
    categoryId: e.categoryId,
    categoryLabel: e.category.label,
    date: e.date,
    amount: e.amount,
    mode: e.mode as ModeBelanja,
    notes: e.notes,
    sebelumPosisi: batas !== null && e.date <= batas,
    /** Diisi di bawah, setelah letak SETEL terakhir tiap kategori diketahui. */
    terabaikan: false,
    urut: i,
  }));

  // Laporan yang berada sebelum "setel ulang" terakhir di kategorinya tidak
  // lagi menentukan apa pun — SETEL mengganti seluruh total pada titik itu.
  // Ditandai supaya laporan lama yang tertinggal tidak terbaca seolah masih
  // ikut dihitung.
  const setelTerakhir = new Map<string, number>();
  belanja.forEach((e, i) => {
    if (e.mode === 'SETEL') setelTerakhir.set(e.categoryId, i);
  });
  for (const e of belanja) {
    const batasSetel = setelTerakhir.get(e.categoryId);
    e.terabaikan = batasSetel !== undefined && e.urut < batasSetel;
  }

  const terpakaiKategori = (id: string, hanyaSetelahPosisi: boolean) =>
    lipatBelanja(
      belanja
        .filter((e) => e.categoryId === id && (!hanyaSetelahPosisi || !e.sebelumPosisi))
        .map((e) => ({ urut: e.urut, date: e.date, amount: e.amount, mode: e.mode })),
    );

  // Uang yang ditransfer ke kas sebuah departemen dihitung sebagai terpakai.
  // Anggapannya: begitu diserahkan, uang itu habis — dan memang begitu cara
  // pembukuan ini berjalan, karena saldo kas yang dilaporkan tiap minggu sudah
  // tidak memuat kas departemen lagi. Tanpa ini, uang yang sama akan terbaca
  // dua kali: masih tersedia di plafon, sekaligus sudah dibelanjakan.
  //
  // Hanya kategori yang ditautkan ke sebuah akun kas yang diturunkan begini.
  // Pembayaran langsung dari rekening bank bukan perpindahan ke kas
  // departemen, jadi angkanya tetap diketik.
  const akunDepartemen = plan.categories.flatMap((k) => (k.cashAccountId ? [k.cashAccountId] : []));
  const transferMasuk = akunDepartemen.length > 0
    ? await prisma.journalLine.findMany({
        where: {
          accountId: { in: akunDepartemen },
          entry: {
            source: 'TRANSFER',
            date: { gte: periodStart(period), lt: periodEndExclusive(period) },
          },
        },
        select: {
          accountId: true,
          debit: true,
          credit: true,
          entry: { select: { date: true, description: true } },
          unit: { select: { code: true, name: true } },
        },
      })
    : [];

  const barisTransfer: BarisTransfer[] = transferMasuk.map((l) => ({
    accountId: l.accountId,
    debit: l.debit,
    credit: l.credit,
    tanggal: l.entry.date,
    unit: l.unit.code,
  }));

  const transferKategori = (accountId: string | null, hanyaSetelahPosisi: boolean) =>
    round(terpakaiDariTransfer(barisTransfer, accountId, { batasPosisi: batas, hanyaSetelahPosisi }));

  /*
   * Jumlah RAB tiap jenis pada bulan ini, seluruh cabang sekaligus.
   *
   * Dijumlahkan lintas cabang karena rencana kas ini satu untuk segrup, dan
   * kantong uang yang membiayainya pun satu — Petty Cash Purchasing bukan
   * milik satu cabang. Status draf maupun yang sudah disahkan sama-sama ikut:
   * yang menentukan berapa uang harus disiapkan adalah rencananya, bukan
   * sudah atau belum ditandatangani.
   */
  const rabBulanIni = await prisma.budget.findMany({
    where: { period },
    select: {
      kind: true,
      id: true, scope: true, status: true,
      lines: {
        select: {
          id: true, amount: true, planDate: true, notes: true,
          account: { select: { code: true, name: true } },
          realAmount: true, realDate: true, realDone: true, realNotes: true,
          pembayaran: { select: { date: true, amount: true, quantity: true, note: true } },
        },
      },
      itemLines: {
        select: {
          id: true, quantity: true, unitPrice: true, planDate: true,
          item: { select: { code: true, name: true, unit: { select: { code: true } } } },
          realQuantity: true, realUnitPrice: true, realDate: true, realDone: true, realNotes: true,
          pembayaran: { select: { date: true, amount: true, quantity: true, note: true } },
        },
      },
    },
  });
  // Seluruh baris RAB bulan ini dikumpulkan menurut jenisnya, lalu direkap
  // sekali. Yang dibutuhkan rancangan kas bukan hanya totalnya: ia perlu tahu
  // berapa yang sudah direalisasi dan berapa yang belum tersentuh sama sekali,
  // karena hanya yang kedua itulah uang yang pasti masih harus disiapkan.
  //
  // RAB yang masih draf pun ikut: yang menentukan berapa uang harus disiapkan
  // adalah rencananya, bukan sudah atau belum ditandatangani. Baris draf selalu
  // berstatus BELUM, karena realisasi baru bisa diinput setelah RAB disahkan.
  const barisPerJenis = new Map<string, { anggaran: number; realisasi: RealisasiBaris; sesudahPosisi: number }[]>();
  for (const b of rabBulanIni) {
    // Baris barang dan baris akun digabung: sebuah RAB hanya berisi salah satunya.
    const baris = [
      ...b.itemLines.map((l) => ({
          anggaran: nilaiBarisBarang(l, round),
          realisasi: susunRealisasi(lamaBarang(l), l.pembayaran, l.realDone),
          sesudahPosisi: realisasiSesudahPosisi(lamaBarang(l), l.pembayaran, batas),
        })),
      ...b.lines.map((l) => ({
          anggaran: l.amount,
          realisasi: susunRealisasi(lamaAkun(l), l.pembayaran, l.realDone),
          sesudahPosisi: realisasiSesudahPosisi(lamaAkun(l), l.pembayaran, batas),
        })),
    ];
    const kumpulan = barisPerJenis.get(b.kind) ?? [];
    kumpulan.push(...baris);
    barisPerJenis.set(b.kind, kumpulan);
  }
  // Realisasi RAB yang belum tercermin di saldo posisi kas — sama seperti
  // pembayaran proyek. Yang dibayar sebelum atau pada tanggal posisi kas
  // sudah ada di saldo; mengurangkannya lagi berarti menghitungnya dua kali.
  const sesudahPosisiPerJenis = new Map<string, number>(
    [...barisPerJenis].map(([kind, baris]) => [kind, round(baris.reduce((t, b) => t + b.sesudahPosisi, 0))]),
  );
  // Yang masih akan keluar dari tiap jenis RAB: sisa baris yang belum
  // selesai, termasuk yang baru sebagian dibayar. Dipakai ramalan kas sebagai
  // sisa uang keluar kategori yang ditautkan ke RAB.
  const sisaKeluarPerJenis = new Map<string, number>(
    [...barisPerJenis].map(([kind, baris]) => [
      kind, round(baris.reduce((t, b) => t + sisaAkanKeluar(b, round), 0)),
    ]),
  );
  const rekapPerJenis = new Map<string, RekapRab>(
    [...barisPerJenis].map(([kind, baris]) => [kind, rekapRab(baris, round)]),
  );

  // Rencana belanja RAB untuk tabel mingguan: tiap baris dengan perkiraan
  // tanggalnya dan sisa uang yang masih akan keluar darinya.
  //
  // Yang dipakai di sini sisaAkanKeluar, bukan "belum tersentuh" seperti pada
  // tabel kategori. Keduanya menjawab pertanyaan berbeda: tabel kategori
  // bertanya berapa rencana yang belum dimulai, tabel mingguan bertanya berapa
  // uang yang masih harus disiapkan — dan baris yang baru dibeli separuh masih
  // menuntut sisanya.
  const rencanaRab: { tanggal: Date | null; nilai: number }[] = [];
  for (const b of rabBulanIni) {
    // Baris barang dan baris akun digabung: sebuah RAB hanya berisi salah satunya.
    const baris = [
      ...b.itemLines.map((l) => ({
          planDate: l.planDate,
          anggaran: nilaiBarisBarang(l, round),
          nilai: susunRealisasi(lamaBarang(l), l.pembayaran, l.realDone).nilai,
          selesai: l.realDone,
        })),
      ...b.lines.map((l) => ({
          planDate: l.planDate,
          anggaran: l.amount,
          nilai: susunRealisasi(lamaAkun(l), l.pembayaran, l.realDone).nilai,
          selesai: l.realDone,
        })),
    ];
    for (const l of baris) {
      const sisa = l.selesai ? 0 : Math.max(0, round(l.anggaran - (l.nilai ?? 0)));
      if (sisa > 0) rencanaRab.push({ tanggal: l.planDate, nilai: sisa });
    }
  }

  const kategori = plan.categories.map((k) => ({
    id: k.id,
    label: k.label,
    weight: k.weight,
    budget: k.budget,
    rabKind: k.rabKind,
    rab: k.rabKind ? (rekapPerJenis.get(k.rabKind) ?? REKAP_KOSONG) : null,
    akanKeluarRab: k.rabKind ? (sisaKeluarPerJenis.get(k.rabKind) ?? 0) : null,
    rabSesudahPosisi: k.rabKind ? (sesudahPosisiPerJenis.get(k.rabKind) ?? 0) : null,
    cashAccountId: k.cashAccountId,
    cashAccountLabel: k.cashAccount ? `${k.cashAccount.code} ${k.cashAccount.name}` : null,
    manual: terpakaiKategori(k.id, false),
    transfer: transferKategori(k.cashAccountId, false),
    transferPerCabang: transferPerCabang(barisTransfer, k.cashAccountId)
      .map((x) => ({ unit: x.unit, amount: round(x.amount) })),
    terpakai: terpakaiKategori(k.id, true) + transferKategori(k.cashAccountId, true),
    terpakaiBulanIni: terpakaiKategori(k.id, false) + transferKategori(k.cashAccountId, false),
  }));
  // Hanya rencana yang sudah disetujui yang memotong anggaran; yang masih draf
  // adalah hitung-hitungan, belum keputusan.
  const belanjaRows = await prisma.purchase.findMany({ orderBy: { createdAt: 'desc' } });
  const rencanaBelanja: RencanaBelanja[] = belanjaRows.map((b) => {
    const jadwal = jadwalCicilan(b.amount, b.instalments, b.cadence as PurchaseCadence, b.startDate);
    return {
      id: b.id, label: b.label, amount: b.amount, cadence: b.cadence as PurchaseCadence,
      instalments: b.instalments, startDate: b.startDate, status: b.status, notes: b.notes,
      jadwal, cicilanBulanIni: cicilanPada(jadwal, period),
    };
  });
  const disetujui = rencanaBelanja.filter((b) => b.status === 'APPROVED');

  // Cicilan yang jatuh tempo sebelum posisi kas dilaporkan sudah tercermin pada
  // saldonya, sama seperti belanja biasa.
  const cicilanBulanIni = terakhir
    ? disetujui.reduce((t, b) => t + cicilanSetelah(b.jadwal, period, terakhir.date), 0)
    : 0;
  // Bulan berjalan memakai angka yang sudah dibersihkan dari cicilan sebelum
  // posisi kas; bulan-bulan berikutnya dihitung penuh.
  const cicilanBulan = (p: Period) =>
    p === period ? cicilanBulanIni : disetujui.reduce((t, b) => t + cicilanPada(b.jadwal, p), 0);

  // Kewajiban terjadwal datang dari master data, bukan dari rencana bulan ini,
  // sehingga satu pajak yang jatuh tempo tahun depan sudah terlihat sekarang.
  const kewajibanRows = await prisma.scheduledObligation.findMany({
    where: { active: true },
    include: { vehicle: { select: { plate: true, name: true } } },
  });
  const daftarKewajiban = kewajibanRows.map((r) => bentukKewajiban(r));

  const kejadianKewajiban = (dari: Period, sampai: Period): KejadianKewajiban[] =>
    daftarKewajiban
      .flatMap((k) =>
        kejadian(k, periodStart(dari), periodEndExclusive(sampai)).map((e) => ({
          id: k.id,
          label: k.kendaraan ? `${k.label} — ${k.kendaraan.plate}` : k.label,
          jatuhTempo: e.jatuhTempo,
          amount: e.amount,
          period: toPeriod(e.jatuhTempo),
          sebelumPosisi: batas !== null && e.jatuhTempo <= batas,
        })),
      )
      .sort((a, b) => a.jatuhTempo.getTime() - b.jatuhTempo.getTime());

  // Yang jatuh tempo sebelum posisi kas dilaporkan sudah tercermin pada
  // saldonya — sama seperti belanja dan cicilan rencana belanja.
  const kewajibanBulanIni = terakhir
    ? kewajibanSetelah(daftarKewajiban, period, terakhir.date)
    : kewajibanPada(daftarKewajiban, period);
  const kewajibanBulan = (p: Period) =>
    p === period ? kewajibanBulanIni : kewajibanPada(daftarKewajiban, p);

  // Proyek yang dananya sudah disetujui ikut memotong kas menurut tanggal
  // rencana dibayar tiap item. Seluruh cabang, sama seperti rencana kas ini.
  // Termasuk yang sudah berhenti (On Hold, Completed, Cancelled): sisanya
  // tidak dihitung lagi, tetapi pembayaran sesudah posisi kas belum di saldo.
  const proyekDisetujui = await prisma.project.findMany({
    where: { status: { in: [...STATUS_MEMOTONG_KAS, 'ON_HOLD', 'DONE', 'CANCELLED'] } },
    select: {
      id: true, name: true, status: true, startDate: true,
      items: {
        select: {
          id: true, name: true, amount: true, paid: true, done: true, plannedDate: true,
          pembayaran: { select: { date: true, amount: true } },
          addendum: { select: { status: true } },
        },
      },
    },
  });
  const keluarProyek = keluarProyekUntukKas(proyekDisetujui, batas, period);
  const proyekBulanIni = keluarProyekPada(keluarProyek, period);
  const proyekBulan = (p: Period) => keluarProyekPada(keluarProyek, p);

  /*
   * Belanja bulan ini: satu daftar seluruh uang yang harus keluar, langsung
   * dari sumbernya — baris RAB yang sudah disahkan, item proyek Approved,
   * komitmen, kewajiban terjadwal, dan cicilan rencana belanja. Menggantikan
   * kategori dengan jatah yang diketik sendiri. RAB draf belum dihitung:
   * rencananya belum diputuskan.
   */
  const jenisRab = await getJenisRab();
  const itemBelanja: ItemBelanja[] = [
    ...rabBulanIni.filter((b) => b.status === 'ACTIVE').flatMap((b) => {
      const jenis = namaJenis(jenisRab, b.kind);
      const asal = `RAB ${jenis} · ${b.scope}`;
      const href = `/rab/${b.id}`;
      return [
        ...b.itemLines.map((l) => itemRab({
          id: l.id,
          label: `${l.item.name} · ${l.quantity.toLocaleString('id-ID')} ${l.item.unit.code}`,
          asal, href, jenis,
          anggaran: nilaiBarisBarang(l, round),
          tanggal: l.planDate,
          lama: lamaBarang(l),
          pembayaran: l.pembayaran,
          selesai: l.realDone,
        }, batas)),
        ...b.lines.map((l) => itemRab({
          id: l.id,
          label: `${l.account.code} ${l.account.name}${l.notes ? ` — ${l.notes}` : ''}`,
          asal, href, jenis,
          anggaran: l.amount,
          tanggal: l.planDate,
          lama: lamaAkun(l),
          pembayaran: l.pembayaran,
          selesai: l.realDone,
        }, batas)),
      ];
    }),
    ...itemProyek(proyekDisetujui, batas, period),
    ...plan.commitments.map((k) => itemKomitmen(k, period, batas)),
    ...kejadianKewajiban(period, period).map((e) => itemJatuhTempo({
      kunci: `kewajiban-${e.id}-${e.jatuhTempo.toISOString()}`, sumber: 'KEWAJIBAN', label: e.label,
      asal: 'Kewajiban terjadwal', href: '/kewajiban', jatuhTempo: e.jatuhTempo, amount: e.amount,
    }, batas)),
    ...disetujui.flatMap((b) => b.jadwal
      .filter((c) => toPeriod(c.jatuhTempo) === period)
      .map((c) => itemJatuhTempo({
        kunci: `cicilan-${b.id}-${c.ke}`, sumber: 'CICILAN', label: `${b.label} — cicilan ${c.ke}/${b.instalments}`,
        asal: 'Rencana belanja', href: null, jatuhTempo: c.jatuhTempo, amount: c.amount,
      }, batas))),
  ];
  const rekapBelanjaBulan = rekapBelanja(itemBelanja);
  // RAB yang belum disahkan tidak dihitung; disebut supaya tidak terlupa.
  const rabDraf = rabBulanIni
    .filter((b) => b.status !== 'ACTIVE')
    .map((b) => ({
      id: b.id,
      nama: `${namaJenis(jenisRab, b.kind)} · ${b.scope}`,
      total: round(b.lines.reduce((t, l) => t + l.amount, 0)
        + b.itemLines.reduce((t, l) => t + nilaiBarisBarang(l, round), 0)),
    }));
  // Cabang yang pernah punya RAB tiga bulan terakhir tetapi belum punya RAB
  // yang disahkan bulan ini: belanjanya bulan ini belum terhitung sama sekali.
  const cabangBerRab = new Set((await prisma.budget.findMany({
    where: { period: { gte: addMonths(period, -3), lte: period } }, select: { scope: true },
  })).flatMap((b) => cabangDalamScope(b.scope)));
  const cabangDisahkan = new Set(rabBulanIni.filter((b) => b.status === 'ACTIVE').flatMap((b) => cabangDalamScope(b.scope)));
  const cabangTanpaRab = [...cabangBerRab].filter((c) => !cabangDisahkan.has(c)).sort();

  // Sembilan bulan: tiga ke belakang sebagai pembanding nyata, bulan berjalan,
  // dan lima ke depan dari pola musim. Bulan lalu pun memakai proyeksi pola
  // yang berlaku sekarang, jadi mendampingkannya dengan kenyataan sekaligus
  // menguji polanya sendiri.
  const bulanan = barisBulan({
    period,
    mundur: 3,
    maju: 5,
    proyeksi: (p) => Object.fromEntries(
      SKENARIO.map((s) => [s, p === period ? dipakai[s] : proyeksiUntuk(s)(p)]),
    ) as Record<Skenario, number>,
    laporan: riwayatLaporan,
    // Sengaja kosong selama jurnalnya belum tuntas dirapikan: satu bulan yang
    // angkanya melenceng jauh akan menarik seluruh sumbu grafik dan membuat
    // bulan-bulan lain gepeng. Bulan tanpa laporan lebih baik tidak berbatang
    // sama sekali daripada berbatang yang salah. Kalau jurnalnya nanti sudah
    // bisa dipercaya, kembalikan `riwayat` ke sini.
    jurnal: [],
    masukBulanIni: terakhir?.incomeToDate ?? null,
    hariBulanIni: terakhir ? terakhir.date.getUTCDate() : null,
  });

  // Gaji menurut RAB, bulan ini dan bulan depan, dikenali dari akunnya
  // (kelompok 6130) di RAB jenis apa pun. Draf ikut: RAB gaji bulan depan
  // hampir selalu masih draf saat cadangannya perlu disisihkan.
  const barisGaji = (await prisma.budgetLine.findMany({
    where: {
      budget: { period: { in: [period, bulanDepan] } },
      account: { subtype: 'PAYROLL', code: { startsWith: '6130.' } },
    },
    select: {
      amount: true, planDate: true, realAmount: true, realDate: true, realDone: true, accountId: true, notes: true,
      pembayaran: { select: { date: true, amount: true } },
      budget: { select: { period: true, scope: true } },
      account: { select: { code: true, subtype: true } },
    },
  })).filter((l) => akunGajiKah(l.account));
  const totalGaji = (p: Period) => round(
    barisGaji.filter((l) => l.budget.period === p).reduce((t, l) => t + l.amount, 0),
  );
  const gajiRab = terakhir && barisGaji.some((l) => l.budget.period === period)
    ? gajiRabBulanIni(barisGaji.filter((l) => l.budget.period === period), terakhir.date)
    : null;

  // Kebutuhan gaji dipakai dua kali — menyisihkan cadangan di plafon belanja
  // dan menilai saldo akhir di ramalan — jadi dihitung sebelum keduanya.
  // Yang dijaga adalah gaji BULAN DEPAN, karena saldo akhir bulan inilah yang
  // harus menutupinya; tanpa RAB bulan depan, RAB bulan ini sebagai gantinya.
  // Komitmen bernama gaji tinggal sebagai pilihan terakhir untuk bulan-bulan
  // yang belum punya RAB gaji sama sekali.
  //
  // Hanya gaji AWAL BULAN (tanggal 1-7) yang dijaga: dibayar sebelum uang
  // masuk bulan itu sempat terkumpul. Service dan bonus pertengahan bulan
  // ditutup uang masuk bulan itu sendiri. Baris bulan depan yang belum
  // bertanggal — Salin RAB memang tidak menyalin tanggal — memakai tanggal
  // baris yang sama di bulan ini.
  const kunciGaji = (l: { accountId: string; notes: string | null; budget: { scope: string } }) =>
    `${l.budget.scope}|${l.accountId}|${(l.notes ?? '').trim().toLowerCase()}`;
  const tanggalBulanIni = new Map(
    barisGaji.filter((l) => l.budget.period === period && l.planDate).map((l) => [kunciGaji(l), l.planDate!]),
  );
  const awalBulan = (p: Period) => gajiAwalBulan(
    barisGaji.filter((l) => l.budget.period === p).map((l) => ({
      amount: l.amount,
      tanggal: l.planDate ?? (p === bulanDepan ? tanggalBulanIni.get(kunciGaji(l)) ?? null : null),
    })),
  );
  const gajiKomitmen = plan.commitments
    .filter((k) => k.recurring && /gaji/i.test(k.label))
    .reduce((s, k) => s + k.amount, 0);
  const sumberUsulanGaji: { jenis: 'RAB'; period: Period } | { jenis: 'KOMITMEN' } | null =
    totalGaji(bulanDepan) > 0 ? { jenis: 'RAB', period: bulanDepan }
      : totalGaji(period) > 0 ? { jenis: 'RAB', period }
        : gajiKomitmen > 0 ? { jenis: 'KOMITMEN' }
          : null;
  const gajiAwal = sumberUsulanGaji?.jenis === 'RAB' ? awalBulan(sumberUsulanGaji.period) : null;
  const usulanGaji = sumberUsulanGaji === null ? null
    : gajiAwal ? round(gajiAwal.total)
      : gajiKomitmen;

  // Sisa uang keluar bulan berjalan diambil dari kategori begitu kategorinya
  // ada: jumlah yang belum direalisasi. Gaji bulan ini pun ikut di sana —
  // lewat kategori HR — jadi tidak dikurangkan sendiri lagi. Tanpa kategori,
  // sisa bulan diramal dari laju harian seperti sebelumnya.
  const gaji = plan.salaryNeed ?? usulanGaji ?? 0;

  const rencana = terakhir
    ? hitungRencana({
        period,
        tanggal: terakhir.date,
        saldoKas: terakhir.cashOnHand,
        masukSampaiKini: terakhir.incomeToDate,
        proyeksi: dipakai,
        // Gaji bulan depan disisihkan dari plafon: gaji dibayar di awal bulan,
        // jadi yang menutupinya adalah saldo akhir bulan ini.
        kebutuhanGaji: gaji,
        // Seluruh uang keluar terjadwal bulan ini datang dari satu daftar —
        // RAB disahkan, proyek, komitmen, kewajiban, cicilan — sehingga
        // komitmen dan kategori tidak lagi dikurangkan sendiri-sendiri.
        komitmen: [],
        kategori: [],
        keluarTerjadwal: rekapBelanjaBulan.keluar,
        // Untuk tabel mingguan: kapan uang tiap item keluar.
        rencanaRab: itemBelanja.flatMap((i) => i.jadwal),
      })
    : null;

  // Usulan pengeluaran bulanan dari riwayat; kebutuhan gaji dari komitmen yang
  // berulang, karena gaji memang didaftarkan di sana.
  const keluarRiwayat = riwayat.map((r) => r.cashIn).length > 0 ? await riwayatUangKeluar(period) : [];
  const usulanOutflow = keluarRiwayat.length > 0
    ? round(keluarRiwayat.reduce((s, v) => s + v, 0) / keluarRiwayat.length)
    : null;
  const outflow = plan.monthlyOutflow ?? usulanOutflow;

  // Sisa bulan berjalan diramalkan dari laju yang terukur bulan ini, bukan
  // dari angka bulanan yang dibagi rata. Komitmen yang sudah dibayar — gaji,
  // cicilan bank — dikeluarkan dari hitungan karena jatuh pada satu tanggal,
  // bukan mengalir tiap hari.
  const komitmenTerbayar = plan.commitments
    .filter((k) => k.paid)
    .reduce((t, k) => t + k.amount, 0)
    // Gaji RAB yang sudah jatuh tempo juga dibayar sekaligus, bukan mengalir.
    + (gajiRab?.sudahKeluar ?? 0);
  const laju = terakhir
    ? lajuOperasionalBerjalan({
        saldoAwal: saldoAkhirBulanLalu,
        saldoKini: terakhir.cashOnHand,
        masukSampaiKini: terakhir.incomeToDate,
        hari: terakhir.date.getUTCDate(),
        komitmenTerbayar,
      })
    : null;

  const runway = rencana && outflow !== null
    ? (Object.fromEntries(
        SKENARIO.map((sk) => [
          sk,
          hitungRunway({
            period,
            saldoKas: terakhir!.cashOnHand,
            sisaMasuk: rencana.skenario[sk].sisaMasuk,
            proyeksiBulanan: dipakai[sk],
            proyeksiBerikutnya: proyeksiUntuk(sk),
            pengeluaranBulanan: outflow,
            // Sudah termasuk di daftar belanja bulan ini.
            komitmenBelumBayar: 0,
            komitmenRutinSebulan: plan.commitments
              .filter((k) => k.recurring)
              .reduce((t, k) => t + k.amount, 0),
            kebutuhanGaji: gaji,
            // Bulan berjalan sudah ada di daftar belanja; bulan-bulan
            // sesudahnya tetap dari sumbernya masing-masing.
            cicilanPada: (p) => (p === period ? 0 : cicilanBulan(p)),
            kewajibanPada: (p) => (p === period ? 0 : kewajibanBulan(p)),
            proyekPada: (p) => (p === period ? 0 : proyekBulan(p)),
            lajuOperasionalHarian: laju?.perHari ?? null,
            // Sisa rencana kategori, ditambah yang sudah dibelanjakan sesudah
            // posisi kas: uang itu sudah keluar tetapi belum tercermin di
            // saldo yang menjadi titik awal ramalan ini.
            sisaKeluarRencana: rekapBelanjaBulan.keluar,
            hariTersisa: rencana.hari,
            hariSebulan: new Date(Date.UTC(
              Number(period.slice(0, 4)), Number(period.slice(5, 7)), 0,
            )).getUTCDate(),
          }),
        ]),
      ) as Record<Skenario, Runway>)
    : null;

  /*
   * Posisi terhadap target margin kas bulan ini.
   *
   * Uang keluar tidak diambil dari jurnal maupun dari belanja yang diketik di
   * menu ini, melainkan dari pergerakan saldo: saldo awal ditambah uang masuk
   * dikurangi saldo sekarang. Itu satu-satunya ukuran yang lengkap — belanja
   * yang tidak sempat dicatat di kategori mana pun tetap terhitung, dan
   * justru belanja semacam itulah yang paling sering membuat marginnya
   * meleset tanpa ada yang menyadari.
   *
   * Butuh saldo akhir bulan lalu. Tanpa itu, yang terukur bukan uang keluar
   * bulan ini melainkan selisih yang tidak bermakna, jadi angkanya tidak
   * ditampilkan sama sekali.
   */
  /*
   * Target margin: satu hubungan dipakai dari tiga arah sekaligus.
   *
   * Ketiganya berpangkal pada MARGIN OPERASI, bukan margin kas apa adanya.
   * Renovasi, pembelian aset tetap dan cicilan pokok utang dikeluarkan lebih
   * dulu — tanpa itu, bulan yang kebetulan berproyek besar tergolong pesimis
   * padahal usahanya berjalan baik, dan golongan itulah yang nanti menentukan
   * target bulan berikutnya. Satu bulan renovasi akan menarik turun seluruh
   * tahun sesudahnya.
   */
  const [polaTarget, usulanNonOperasi] = await Promise.all([
    targetMarginPola(), usulanBukanOperasi(period),
  ]);
  const tm = targetBulan(polaTarget, monthOf(period)) ?? new Map();
  const adaTarget = targetLengkap(tm);

  const nonOperasi = plan.nonOperatingOutflow ?? usulanNonOperasi;
  const keluarSampaiKini = terakhir && saldoAkhirBulanLalu !== null
    ? round(saldoAkhirBulanLalu + terakhir.incomeToDate - terakhir.cashOnHand)
    : null;
  /*
   * Dua perlakuan berbeda untuk "belum diisi", dan bedanya disengaja.
   *
   * Ke belakang — mengukur apa yang sudah terjadi — belum diisi berarti BELUM
   * DIKETAHUI, bukan nol. Menganggapnya nol sama dengan menyatakan bahwa bulan
   * itu tidak ada renovasi sama sekali, dan justru itulah pernyataan yang
   * paling sering keliru: pada usaha yang sedang banyak merenovasi, selisih
   * antara margin kas apa adanya dan margin operasi bisa belasan persen, dan
   * seluruh selisih itu berasal dari renovasi. Bulan renovasi yang terbaca
   * sebagai bulan biasa akan tergolong buruk, dan golongan itu menular ke
   * target bulan berikutnya.
   *
   * Ke depan — menghitung target — belum diisi berarti NOL, karena yang
   * direncanakan memang belanja operasi. Renovasi yang sudah direncanakan
   * diketik sendiri, dan selama belum diketik memang belum ada rencananya.
   */
  const operasiSampaiKini = keluarSampaiKini === null || nonOperasi === null
    ? null
    : round(Math.max(0, keluarSampaiKini - nonOperasi));

  /*
   * Margin yang tercapai hanya dilaporkan untuk bulan yang sudah penuh.
   *
   * Uang keluar menumpuk di awal bulan — gaji dibayar hari pertama atau kedua
   * — sedangkan uang masuk mengalir tiap hari. Membagi keduanya pada tanggal
   * 2 menghasilkan angka seperti minus tiga ribu persen: benar secara
   * aritmetika, dan sama sekali tidak bisa dipakai menilai apa pun. Yang tetap
   * bermakna sepanjang bulan adalah perbandingan "sudah keluar" dengan "batas
   * belanja" di sebelahnya, dan itulah yang ditampilkan tiap hari.
   */
  const hariTerakhirBulan = new Date(Date.UTC(
    Number(period.slice(0, 4)), Number(period.slice(5, 7)), 0,
  )).getUTCDate();
  const bulanPenuh = terakhir ? terakhir.date.getUTCDate() >= hariTerakhirBulan : false;

  const tercapaiOperasi = bulanPenuh && terakhir && operasiSampaiKini !== null
    ? marginTercapai(terakhir.incomeToDate, operasiSampaiKini)
    : null;
  const tercapaiKas = bulanPenuh && terakhir && keluarSampaiKini !== null
    ? marginTercapai(terakhir.incomeToDate, keluarSampaiKini)
    : null;

  // Belanja operasi sebulan penuh, dasar menghitung target uang masuk.
  const belanjaOperasiSebulan = outflow === null
    ? null
    : round(Math.max(0, outflow - (nonOperasi ?? 0)));

  const margin = !adaTarget ? null : {
    target: Object.fromEntries(
      SKENARIO.map((sk) => [sk, tm.get(sk as SkenarioMargin) ?? 0]),
    ) as Record<Skenario, number>,
    berurut: targetBerurut(tm),
    /** [C] Uang masuk yang diperlukan agar margin tiap skenario tercapai. */
    targetMasuk: Object.fromEntries(
      SKENARIO.map((sk) => [
        sk, targetMasukDariMargin(belanjaOperasiSebulan, tm.get(sk as SkenarioMargin) ?? null),
      ]),
    ) as Record<Skenario, number | null>,
    /** [A] Batas belanja operasi menurut ramalan uang masuk tiap skenario. */
    batasBelanja: Object.fromEntries(
      SKENARIO.map((sk) => [
        sk, batasBelanjaDariMargin(dipakai[sk as Skenario], tm.get(sk as SkenarioMargin) ?? null),
      ]),
    ) as Record<Skenario, number | null>,
    /** [B] Golongan bulan ini menurut margin operasi yang dicapainya. */
    golongan: golonganMargin(tercapaiOperasi, tm),
    belanjaOperasiSebulan,
    nonOperasi,
    usulanNonOperasi,
    nonOperasiDiketik: plan.nonOperatingOutflow,
    masukSampaiKini: terakhir?.incomeToDate ?? null,
    keluarSampaiKini,
    operasiSampaiKini,
    bulanPenuh,
    hariTerlapor: terakhir?.date.getUTCDate() ?? null,
    tercapaiOperasi,
    tercapaiKas,
  };

  return {
    id: plan.id,
    period: plan.period,
    notes: plan.notes,
    tersimpan,
    usulan,
    usulanRumus: ramalanRumus && barisRumus
      ? {
          anchor: ramalanRumus.anchor,
          masukNyata: ramalanRumus.masukNyata,
          tingkat: ramalanRumus.tingkat.skenario,
          t: ramalanRumus.tingkat.t,
          nilai: barisRumus.target,
          dariRealisasi: barisRumus.dariRealisasi,
          c: barisRumus.c,
        }
      : null,
    usulanMusim: usulanMusim && acuanDiketik
      ? { dari: acuanDiketik.period, nilai: usulanMusim }
      : null,
    dipakai,
    dipakaiBerikutnya,
    musim: {
      aktif: musimAktif,
      bulanIni: musimBulanIni,
      bulanDepan: pola.get(monthOf(bulanDepan)) ?? null,
    },
    riwayatMasuk: riwayat,
    riwayatLaporan,
    bulanan,
    komitmen: plan.commitments.map((k) => ({
      id: k.id, label: k.label, amount: k.amount, dueDay: k.dueDay, paid: k.paid, recurring: k.recurring,
    })),
    kategori,
    belanja: belanja.map(({ urut: _urut, ...b }) => b),
    asumsi: {
      monthlyOutflow: plan.monthlyOutflow,
      salaryNeed: plan.salaryNeed,
      usulanOutflow,
      usulanGaji,
      sumberUsulanGaji,
      gajiRab,
      gajiAwal: gajiAwal && sumberUsulanGaji?.jenis === 'RAB'
        ? { total: round(gajiAwal.total), tanpaTanggal: round(gajiAwal.tanpaTanggal), seluruhRab: totalGaji(sumberUsulanGaji.period) }
        : null,
      sisaBulanDari: 'KATEGORI',
      keluarKategori: round(rekapBelanjaBulan.keluar),
      lajuBerjalan: laju,
    },
    runway,
    // Tiap posisi kas membawa uang masuk kumulatif pada tanggalnya; itu sudah
    // cukup untuk melihat ke skenario mana bulan ini sedang mengarah.
    tren: hitungTren(
      period,
      plan.checkpoints.map((c) => ({ hari: c.date.getUTCDate(), masuk: c.incomeToDate })),
      dipakai,
    ),
    rencanaBelanja,
    kewajiban: {
      bulanIni: kejadianKewajiban(period, period),
      mendatang: kejadianKewajiban(addMonths(period, 1), addMonths(period, HORIZON_BULAN)),
      belumKeluar: kewajibanBulanIni,
    },
    proyek: { rincian: keluarProyek, bulanIni: proyekBulanIni },
    belanjaBulan: {
      items: urutkanBelanja(itemBelanja),
      rekap: rekapBelanjaBulan,
      rabDraf,
      cabangTanpaRab,
    },
    konteksBeli: runway && terakhir
      ? (Object.fromEntries(
          SKENARIO.map((sk) => [
            sk,
            // Optimis menilai batas aman di akhir bulan saja; dua skenario
            // lainnya tetap di setiap hari pembayaran.
            konteksPembelian(runway[sk], terakhir!.cashOnHand, gaji, rencana!.hari, sk === 'OPTIMIS'),
          ]),
        ) as Record<Skenario, PurchaseContext>)
      : null,
    checkpoint: plan.checkpoints.map((c) => ({
      id: c.id, date: c.date, cashOnHand: c.cashOnHand, incomeToDate: c.incomeToDate, notes: c.notes,
    })),
    terakhir: terakhir && { date: terakhir.date, cashOnHand: terakhir.cashOnHand, incomeToDate: terakhir.incomeToDate },
    margin,
    menurutJurnal: { saldoKas: round(saldoKas), masukBulanIni: round(bulanIni[0]?.cashIn ?? 0) },
    rencana,
  };
}
