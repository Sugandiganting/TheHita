/**
 * Mesin peramalan arus kas.
 *
 * Alur kerja:
 *  1. Ambil histori pemasukan & pengeluaran bulanan dari jurnal yang sudah diinput.
 *  2. Hitung pola dasar (baseline) memakai rata-rata, rata-rata tertimbang, atau tren.
 *  3. Koreksi dengan indeks musiman bila histori sudah >= 12 bulan
 *     (penting untuk hotel: low season vs high season).
 *  4. Terapkan asumsi pertumbuhan tahunan.
 *  5. Suntikkan rencana proyek: belanja modal, pencairan pinjaman, cicilan,
 *     serta tambahan pendapatan/biaya setelah proyek beroperasi.
 *  6. Gulung saldo kas bulan demi bulan untuk menemukan kapan kas menipis/habis.
 *
 * Seluruh fungsi di file ini murni (tanpa akses database) supaya mudah diuji.
 */

import { addMonths, daysInPeriod, diffMonths, monthOf, periodRange, type Period } from './period';
import { HARI_GAJI_AWAL } from './rencana-kas';
import { itemBerlaku, rekapRealisasiItem } from './proyek';

export type ForecastMethod = 'AVERAGE' | 'WEIGHTED' | 'TREND';

/** Ringkasan aktual satu bulan, hasil agregasi jurnal. */
export type MonthlyActual = {
  period: Period;
  /** Total pendapatan (akun REVENUE). */
  revenue: number;
  /** Total HPP + beban operasional (akun COGS & EXPENSE). */
  expense: number;
  /** Arus kas masuk aktual (debit ke akun kas/bank). */
  cashIn: number;
  /** Arus kas keluar aktual (kredit dari akun kas/bank). */
  cashOut: number;
};

/** Rencana proyek yang sudah diratakan menjadi jadwal arus kas. */
export type ProjectPlan = {
  id: string;
  name: string;
  unitId: string;
  /** Belanja modal terjadwal yang belum dibayar. */
  costs: { period: Period; amount: number }[];
  /** Pencairan dana (pinjaman / setoran modal). */
  funding: { period: Period; amount: number } | null;
  /** Cicilan pinjaman per bulan beserta bulan mulainya. */
  loan: { monthlyPayment: number; startPeriod: Period; months: number } | null;
  /** Tambahan pendapatan & biaya bulanan setelah proyek beroperasi. */
  uplift: { startPeriod: Period; revenue: number; expense: number } | null;
};

export type ForecastParams = {
  /** Bulan pertama yang diproyeksikan. */
  startPeriod: Period;
  horizonMonths: number;
  method: ForecastMethod;
  lookbackMonths: number;
  useSeasonality: boolean;
  /** Pertumbuhan pendapatan per tahun dalam persen (mis. 8 = +8%/tahun). */
  revenueGrowthPct: number;
  /** Pertumbuhan biaya per tahun dalam persen (inflasi, kenaikan gaji, dsb). */
  expenseGrowthPct: number;
  /** Saldo kas minimum yang ingin dijaga. */
  minCashBuffer: number;
  /** Saldo kas pada awal periode proyeksi. */
  openingCash: number;
};

export type ForecastRow = {
  period: Period;
  /** Pemasukan operasional rutin hasil ramalan. */
  baselineIn: number;
  /** Pengeluaran operasional rutin hasil ramalan. */
  baselineOut: number;
  /** Tambahan pendapatan dari proyek yang sudah beroperasi. */
  projectIn: number;
  /** Tambahan biaya operasional dari proyek yang sudah beroperasi. */
  projectOpex: number;
  /** Belanja modal proyek yang jatuh tempo bulan ini. */
  projectCapex: number;
  /** Pencairan pinjaman / setoran modal. */
  fundingIn: number;
  /** Cicilan pinjaman. */
  loanPayment: number;
  totalIn: number;
  totalOut: number;
  netCash: number;
  /** Saldo kas akhir bulan. */
  cashBalance: number;
  belowBuffer: boolean;
  negative: boolean;
};

export type ForecastResult = {
  rows: ForecastRow[];
  openingCash: number;
  minCashBuffer: number;
  /** Rata-rata ramalan pemasukan operasional per bulan. */
  avgMonthlyIn: number;
  /** Rata-rata ramalan pengeluaran operasional per bulan. */
  avgMonthlyOut: number;
  avgMonthlyNet: number;
  /** Bulan pertama saldo kas turun di bawah buffer aman. */
  firstBufferBreach: Period | null;
  /** Bulan pertama saldo kas minus — "kapan uang kita habis". */
  firstNegative: Period | null;
  /** Berapa bulan lagi dari awal proyeksi sampai kas habis. */
  runwayMonths: number | null;
  lowestBalance: { period: Period; amount: number } | null;
  endingCash: number;
  /**
   * Dana maksimum yang masih bisa dibelanjakan sekarang tanpa menembus
   * buffer aman sepanjang horizon (tanpa memperhitungkan proyek).
   */
  maxAffordableNow: number;
  historyMonths: number;
  seasonalityApplied: boolean;
  warnings: string[];
};

const EPS = 1e-9;

/* ------------------------------------------------------------------ */
/* Estimator dasar                                                     */
/* ------------------------------------------------------------------ */

/** Rata-rata sederhana. */
export function average(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((s, v) => s + v, 0) / values.length;
}

/**
 * Rata-rata tertimbang linear: bulan terbaru diberi bobot terbesar.
 * Cocok ketika kondisi usaha berubah (mis. habis renovasi).
 */
export function weightedAverage(values: number[]): number {
  if (values.length === 0) return 0;
  let weightSum = 0;
  let total = 0;
  values.forEach((v, i) => {
    const w = i + 1;
    total += v * w;
    weightSum += w;
  });
  return total / weightSum;
}

/** Regresi linear sederhana terhadap indeks bulan; mengembalikan fungsi prediksi. */
export function linearTrend(values: number[]): (index: number) => number {
  const n = values.length;
  if (n === 0) return () => 0;
  if (n === 1) return () => values[0];

  const meanX = (n - 1) / 2;
  const meanY = average(values);
  let num = 0;
  let den = 0;
  values.forEach((y, x) => {
    num += (x - meanX) * (y - meanY);
    den += (x - meanX) ** 2;
  });
  const slope = den < EPS ? 0 : num / den;
  const intercept = meanY - slope * meanX;
  return (index: number) => intercept + slope * index;
}

/**
 * Indeks musiman per bulan (1-12). Nilai 1 berarti rata-rata,
 * 1,2 berarti bulan itu biasanya 20% di atas rata-rata.
 * Bulan tanpa data diberi indeks 1.
 */
export function seasonalIndices(history: { period: Period; value: number }[]): number[] {
  const overall = average(history.map((h) => h.value));
  const factors = new Array(13).fill(1);
  if (overall < EPS) return factors;

  for (let m = 1; m <= 12; m++) {
    const monthValues = history.filter((h) => monthOf(h.period) === m).map((h) => h.value);
    if (monthValues.length === 0) continue;
    const factor = average(monthValues) / overall;
    // Batasi agar satu bulan ekstrem tidak merusak proyeksi.
    factors[m] = clamp(factor, 0.5, 1.8);
  }
  return factors;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Membuat deret ramalan untuk `horizon` bulan ke depan.
 * Histori harus urut dari bulan terlama ke terbaru.
 */
export function projectSeries(
  history: { period: Period; value: number }[],
  options: {
    startPeriod: Period;
    horizon: number;
    method: ForecastMethod;
    useSeasonality: boolean;
    /** Pertumbuhan per tahun dalam persen. */
    growthPct: number;
  },
): number[] {
  const { startPeriod, horizon, method, growthPct } = options;
  if (horizon <= 0) return [];
  if (history.length === 0) return new Array(horizon).fill(0);

  const useSeasonality = options.useSeasonality && history.length >= 12;
  const factors = useSeasonality ? seasonalIndices(history) : new Array(13).fill(1);

  // Hilangkan pengaruh musim sebelum mencari pola dasar,
  // supaya tren tidak tertipu oleh high/low season.
  const deseasonalized = history.map((h) => {
    const f = factors[monthOf(h.period)] || 1;
    return f < EPS ? h.value : h.value / f;
  });

  const trend = method === 'TREND' ? linearTrend(deseasonalized) : null;
  const flat =
    method === 'AVERAGE' ? average(deseasonalized) : method === 'WEIGHTED' ? weightedAverage(deseasonalized) : 0;

  // Pertumbuhan tahunan diubah menjadi faktor bulanan yang berbunga majemuk.
  const monthlyGrowth = Math.pow(1 + growthPct / 100, 1 / 12);

  return periodRange(startPeriod, horizon).map((period, i) => {
    const base = trend ? trend(history.length + i) : flat;
    const seasonal = factors[monthOf(period)] || 1;
    const value = base * seasonal * Math.pow(monthlyGrowth, i + 1);
    return Math.max(0, value);
  });
}

/* ------------------------------------------------------------------ */
/* Proyeksi arus kas                                                   */
/* ------------------------------------------------------------------ */

/** Cicilan anuitas bulanan. Bunga 0 berarti pokok dibagi rata. */
export function monthlyInstallment(principal: number, annualRatePct: number, months: number): number {
  if (months <= 0 || principal <= 0) return 0;
  const r = annualRatePct / 100 / 12;
  if (r < EPS) return principal / months;
  return (principal * r) / (1 - Math.pow(1 + r, -months));
}

export function buildForecast(
  history: MonthlyActual[],
  projects: ProjectPlan[],
  params: ForecastParams,
): ForecastResult {
  const warnings: string[] = [];
  const horizon = Math.max(1, params.horizonMonths);

  const sorted = [...history].sort((a, b) => a.period.localeCompare(b.period));
  const lookback = Math.max(1, params.lookbackMonths);
  const window = sorted.slice(-lookback);

  if (window.length === 0) {
    warnings.push('Belum ada data transaksi. Ramalan dimulai dari nol — input transaksi terlebih dahulu.');
  } else if (window.length < 3) {
    warnings.push(
      `Histori baru ${window.length} bulan. Ramalan masih kasar; akurasi meningkat setelah 6-12 bulan data.`,
    );
  }

  const seasonalityApplied = params.useSeasonality && window.length >= 12;
  if (params.useSeasonality && !seasonalityApplied && window.length > 0) {
    warnings.push('Pola musiman belum dipakai karena histori kurang dari 12 bulan.');
  }

  // Pakai arus kas aktual bila tersedia; bila belum, pakai pendapatan/beban
  // sebagai perkiraan (untuk usaha hotel mayoritas transaksi memang tunai).
  const cashHistory = window.map((h) => ({
    period: h.period,
    inValue: h.cashIn > 0 ? h.cashIn : h.revenue,
    outValue: h.cashOut > 0 ? h.cashOut : h.expense,
  }));

  const baselineIn = projectSeries(
    cashHistory.map((h) => ({ period: h.period, value: h.inValue })),
    {
      startPeriod: params.startPeriod,
      horizon,
      method: params.method,
      useSeasonality: params.useSeasonality,
      growthPct: params.revenueGrowthPct,
    },
  );

  const baselineOut = projectSeries(
    cashHistory.map((h) => ({ period: h.period, value: h.outValue })),
    {
      startPeriod: params.startPeriod,
      horizon,
      method: params.method,
      useSeasonality: params.useSeasonality,
      growthPct: params.expenseGrowthPct,
    },
  );

  const periods = periodRange(params.startPeriod, horizon);
  const rows: ForecastRow[] = [];

  let balance = params.openingCash;
  let lowest: { period: Period; amount: number } | null = null;
  let firstBufferBreach: Period | null = null;
  let firstNegative: Period | null = null;

  periods.forEach((period, i) => {
    let projectIn = 0;
    let projectOpex = 0;
    let projectCapex = 0;
    let fundingIn = 0;
    let loanPayment = 0;

    for (const p of projects) {
      for (const cost of p.costs) {
        if (cost.period === period) projectCapex += cost.amount;
      }
      if (p.funding && p.funding.period === period) fundingIn += p.funding.amount;
      if (p.loan && p.loan.monthlyPayment > 0) {
        const offset = diffMonths(p.loan.startPeriod, period);
        if (offset >= 0 && offset < p.loan.months) loanPayment += p.loan.monthlyPayment;
      }
      if (p.uplift && period >= p.uplift.startPeriod) {
        projectIn += p.uplift.revenue;
        projectOpex += p.uplift.expense;
      }
    }

    const totalIn = baselineIn[i] + projectIn + fundingIn;
    const totalOut = baselineOut[i] + projectOpex + projectCapex + loanPayment;
    const netCash = totalIn - totalOut;
    balance += netCash;

    const negative = balance < 0;
    const belowBuffer = balance < params.minCashBuffer;

    if (belowBuffer && !firstBufferBreach) firstBufferBreach = period;
    if (negative && !firstNegative) firstNegative = period;
    if (!lowest || balance < lowest.amount) lowest = { period, amount: balance };

    rows.push({
      period,
      baselineIn: baselineIn[i],
      baselineOut: baselineOut[i],
      projectIn,
      projectOpex,
      projectCapex,
      fundingIn,
      loanPayment,
      totalIn,
      totalOut,
      netCash,
      cashBalance: balance,
      belowBuffer,
      negative,
    });
  });

  // Kapasitas belanja: saldo terendah sepanjang horizon bila proyek diabaikan,
  // dikurangi buffer aman.
  let baselineBalance = params.openingCash;
  let baselineLowest = params.openingCash;
  for (let i = 0; i < horizon; i++) {
    baselineBalance += baselineIn[i] - baselineOut[i];
    baselineLowest = Math.min(baselineLowest, baselineBalance);
  }
  const maxAffordableNow = Math.max(0, baselineLowest - params.minCashBuffer);

  const avgMonthlyIn = average(baselineIn);
  const avgMonthlyOut = average(baselineOut);

  if (firstNegative) {
    warnings.push(
      `Dengan asumsi saat ini, saldo kas diperkirakan minus mulai ${firstNegative}. Tinjau ulang jadwal proyek atau tambahkan pendanaan.`,
    );
  } else if (firstBufferBreach) {
    warnings.push(
      `Saldo kas diperkirakan menembus batas aman pada ${firstBufferBreach}, meski tidak sampai minus.`,
    );
  }

  return {
    rows,
    openingCash: params.openingCash,
    minCashBuffer: params.minCashBuffer,
    avgMonthlyIn,
    avgMonthlyOut,
    avgMonthlyNet: avgMonthlyIn - avgMonthlyOut,
    firstBufferBreach,
    firstNegative,
    runwayMonths: firstNegative ? diffMonths(params.startPeriod, firstNegative) : null,
    lowestBalance: lowest,
    endingCash: rows.length > 0 ? rows[rows.length - 1].cashBalance : params.openingCash,
    maxAffordableNow,
    historyMonths: window.length,
    seasonalityApplied,
    warnings,
  };
}

/**
 * Mengubah data proyek dari database menjadi jadwal arus kas siap hitung.
 */
export function toProjectPlan(project: {
  id: string;
  name: string;
  unitId: string;
  items: {
    amount: number;
    plannedDate: Date;
    paid: boolean;
    done?: boolean;
    pembayaran?: { amount: number }[];
    /** Pengajuan tambahannya; item tambahan baru dihitung setelah Approved. */
    addendum?: { status: string } | null;
  }[];
  fundingAmount: number;
  fundingDate: Date | null;
  fundingType: string;
  loanRatePct: number;
  loanTenorMonths: number;
  upliftRevenueMonthly: number;
  upliftExpenseMonthly: number;
  upliftStartDate: Date | null;
}): ProjectPlan {
  const toP = (d: Date): Period =>
    `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;

  // Yang masih akan keluar saja: item selesai tidak lagi dihitung, item yang
  // baru dibayar sebagian tinggal sisanya. Pembayaran yang sudah terjadi
  // tercermin di saldo kas, bukan di rencana.
  const costs = project.items
    .filter(itemBerlaku)
    .map((i) => ({
      period: toP(i.plannedDate),
      amount: rekapRealisasiItem({ amount: i.amount, paid: i.paid, done: i.done ?? false }, i.pembayaran ?? [])
        .sisaAkanKeluar,
    }))
    .filter((c) => c.amount > 0);

  const funding =
    project.fundingAmount > 0 && project.fundingDate
      ? { period: toP(project.fundingDate), amount: project.fundingAmount }
      : null;

  const loan =
    project.fundingType === 'LOAN' && project.fundingAmount > 0 && project.loanTenorMonths > 0 && funding
      ? {
          monthlyPayment: monthlyInstallment(
            project.fundingAmount,
            project.loanRatePct,
            project.loanTenorMonths,
          ),
          // Cicilan mulai satu bulan setelah dana cair.
          startPeriod: addMonths(funding.period, 1),
          months: project.loanTenorMonths,
        }
      : null;

  const uplift =
    project.upliftStartDate && (project.upliftRevenueMonthly > 0 || project.upliftExpenseMonthly > 0)
      ? {
          startPeriod: toP(project.upliftStartDate),
          revenue: project.upliftRevenueMonthly,
          expense: project.upliftExpenseMonthly,
        }
      : null;

  return { id: project.id, name: project.name, unitId: project.unitId, costs, funding, loan, uplift };
}

/* ------------------------------------------------------------------ */
/* Rencana pembelian                                                   */
/* ------------------------------------------------------------------ */

/** Jarak antar cicilan pembelian. */
export type PurchaseCadence = 'WEEKLY' | 'MONTHLY';

export type PurchaseInstalment = {
  /** Cicilan ke berapa, mulai dari 1. */
  index: number;
  /** Berapa hari dari sekarang cicilan ini dibayar. */
  dayOffset: number;
  /** Bulan tempat cicilan ini jatuh. */
  period: Period;
  amount: number;
  /** Saldo kas tepat setelah cicilan ini dibayar. */
  balanceAfter: number;
  /** Saldo masih di atas batas aman. */
  safe: boolean;
};

export type PurchasePlan = {
  amount: number;
  instalments: number;
  cadence: PurchaseCadence;
  schedule: PurchaseInstalment[];
  /** Seluruh jadwal aman: saldo tidak pernah menembus batas aman. */
  affordable: boolean;
  /**
   * Titik terendah saldo kas setelah pembelian diperhitungkan — atau, bila
   * batas aman hanya diperiksa di akhir bulan, titik yang paling jauh dari
   * batasnya. `batas` adalah batas yang berlaku di titik itu: batas aman, atau
   * nol pada hari pembayaran.
   */
  lowest: { period: Period; dayOffset: number | null; amount: number; batas?: number } | null;
  /** Kekurangan terhadap batas aman di titik terburuk. Nol bila aman. */
  shortfall: number;
};

/**
 * Saran menunda: paling cepat kapan pembelian ini aman bila awalnya digeser.
 *
 * Memecah pembayaran hanya menolong bila kasnya memang akan pulih; bila kas
 * sudah di bawah batas aman bahkan tanpa pembelian apa pun, berapa kali pun
 * dipecah tetap tidak cukup, dan pertanyaannya berpindah dari "berapa kali"
 * menjadi "kapan".
 */
export type SaranTunda = {
  /** Jarak hari dari awal proyeksi ke cicilan pertama yang disarankan. */
  mulaiPada: number;
  /** Bulan tempat cicilan pertama itu jatuh. */
  period: Period;
  instalments: number;
  plan: PurchasePlan;
};

export type PurchaseAdvice = {
  /** Rencana yang diminta pengguna. */
  requested: PurchasePlan;
  /** Jumlah cicilan terkecil yang membuat pembelian aman. Null bila tidak ada. */
  minimumInstalments: number | null;
  /** Rencana dengan jumlah cicilan terkecil itu. */
  recommended: PurchasePlan | null;
  /** Harga tertinggi yang masih aman bila dibayar sekaligus sekarang. */
  maxLumpSum: number;
  /**
   * Paling cepat bisa bila awalnya digeser, boleh dicicil. Null bila rencana
   * yang diminta memang sudah aman, atau tidak pernah aman sepanjang ramalan.
   */
  tercepat: SaranTunda | null;
  /** Paling cepat bisa bila dibayar sekaligus. Null dengan alasan yang sama. */
  sekaligus: SaranTunda | null;
};

/**
 * Bagian ramalan yang dibutuhkan perencana pembelian.
 *
 * Sengaja dipersempit dari ForecastResult supaya layar bisa mengirimkan
 * datanya ke sisi pengguna tanpa membawa seluruh isi ramalan.
 */
export type PurchaseContext = {
  rows: Pick<ForecastRow, 'period' | 'netCash' | 'cashBalance'>[];
  openingCash: number;
  minCashBuffer: number;
  maxAffordableNow: number;
  /**
   * Berapa hari yang benar-benar dicakup baris pertama.
   *
   * Ramalan bulanan biasa berangkat dari awal bulan, sehingga baris pertamanya
   * sepanjang bulan itu. Rencana kas tidak: ia berangkat dari tanggal posisi
   * kas, jadi baris pertamanya hanya sisa bulan berjalan. Tanpa angka ini,
   * seluruh hitungan hari melesat sepanjang hari yang sudah lewat — cicilan
   * minggu keempat dari tanggal 13 akan dikira masih di bulan yang sama.
   *
   * Kosong berarti sebulan penuh.
   */
  hariBarisPertama?: number;
  /**
   * Batas aman hanya diperiksa di akhir bulan, bukan pada hari pembayaran.
   *
   * Batas aman adalah gaji awal bulan depan, dan yang harus menutupinya adalah
   * saldo AKHIR bulan ini — saat sisa uang masuk bulan ini sudah terkumpul.
   * Dengan aturan ini, pada hari pembayaran cukup kas tidak minus; saldo boleh
   * sementara di bawah gaji bulan depan, asalkan uang masuk yang diramalkan
   * benar-benar datang sebelum akhir bulan. Lebih longgar, jadi hanya dipakai
   * skenario Optimis — yang memang bertaruh pada uang masuk terbaik.
   */
  batasAmanAkhirBulan?: boolean;
};

/** Batas wajar percobaan saat mencari jumlah cicilan terkecil. */
const MAX_INSTALMENTS = 24;

/**
 * Jarak antar tanggal yang dicoba saat mencari kapan paling cepat bisa.
 *
 * Sepekan, bukan sehari. Di dalam satu bulan arus kas dianggap mengalir rata,
 * jadi beda satu-dua hari tidak membawa keterangan apa pun — hanya ketelitian
 * palsu. Sepekan juga satuan yang sama dengan rencana kas mingguan, sehingga
 * tanggal yang disarankan jatuh pada hari yang sama dengan tanggal mulai
 * sekarang.
 */
const LANGKAH_TUNDA = 7;

/**
 * Saldo kas yang diperkirakan pada hari ke-`dayOffset` dari awal proyeksi.
 *
 * Ramalan dihitung per bulan, sedangkan cicilan bisa mingguan. Di dalam satu
 * bulan, arus kas dianggap mengalir rata tiap hari — anggapan yang sederhana
 * tetapi harus diingat: hotel menerima uang hampir tiap hari, tetapi gaji dan
 * tagihan besar biasanya menumpuk di tanggal tertentu. Untuk pembelian yang
 * mepet dengan batas aman, jangan bersandar pada selisih beberapa hari.
 */
/** Panjang baris ke-`i` dalam hari; baris pertama bisa lebih pendek. */
function hariBaris(rows: PurchaseContext['rows'], i: number, hariBarisPertama?: number): number {
  if (i === 0 && hariBarisPertama != null) return Math.max(1, hariBarisPertama);
  return daysInPeriod(rows[i].period);
}

function balanceAtDay(
  rows: PurchaseContext['rows'],
  openingCash: number,
  dayOffset: number,
  hariBarisPertama?: number,
): number {
  let saldo = openingCash;
  let hariTerlewat = 0;
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const hariBulanIni = hariBaris(rows, i, hariBarisPertama);
    if (dayOffset >= hariTerlewat + hariBulanIni) {
      saldo = row.cashBalance;
      hariTerlewat += hariBulanIni;
      continue;
    }
    const sisa = Math.max(0, dayOffset - hariTerlewat);
    return saldo + (row.netCash * sisa) / hariBulanIni;
  }
  return saldo;
}

/**
 * Hari ke berapa dari awal proyeksi, untuk cicilan ke-`index` (mulai 1).
 *
 * `mulaiPada` menggeser seluruh jadwal: cicilan pertama tidak selalu hari ini,
 * karena tanggalnya bisa dipilih sendiri saat rencananya disimpan.
 */
function dayOffsetFor(
  rows: PurchaseContext['rows'],
  index: number,
  cadence: PurchaseCadence,
  mulaiPada: number,
  hariBarisPertama?: number,
): number {
  if (index <= 1) return mulaiPada;
  if (cadence === 'WEEKLY') return mulaiPada + (index - 1) * 7;
  let hari = 0;
  for (let i = 0; i < index - 1; i++) {
    hari += hariBaris(rows, Math.min(i, rows.length - 1), hariBarisPertama);
  }
  return mulaiPada + hari;
}

function periodAtDay(
  rows: PurchaseContext['rows'],
  dayOffset: number,
  hariBarisPertama?: number,
): Period {
  let hari = 0;
  for (let i = 0; i < rows.length; i += 1) {
    hari += hariBaris(rows, i, hariBarisPertama);
    if (dayOffset < hari) return rows[i].period;
  }
  return rows[rows.length - 1]?.period ?? '';
}

/**
 * Menyusun satu rencana pembelian dan memeriksa apakah kasnya cukup.
 *
 * Yang diperiksa bukan hanya saat cicilan dibayar, tetapi juga seluruh bulan
 * sesudahnya: pembelian menurunkan garis kas secara permanen, jadi bisa saja
 * tiap cicilan terlihat aman tetapi kasnya jebol beberapa bulan kemudian.
 */
export function planPurchase(
  result: PurchaseContext,
  amount: number,
  instalments: number,
  cadence: PurchaseCadence,
  /** Jarak hari dari awal proyeksi ke cicilan pertama. */
  mulaiPada = 0,
): PurchasePlan {
  const jumlah = Math.max(1, Math.min(MAX_INSTALMENTS, Math.round(instalments)));
  const rows = result.rows;
  const buffer = result.minCashBuffer;
  const hariPertama = result.hariBarisPertama;
  const mulai = Math.max(0, Math.round(mulaiPada));

  // Dibagi rata, sisa pembulatan ditaruh pada cicilan pertama supaya jumlahnya
  // tetap persis sama dengan harga barangnya.
  const dasar = Math.round((amount / jumlah) * 100) / 100;
  const cicilan = Array.from({ length: jumlah }, () => dasar);
  cicilan[0] = Math.round((amount - dasar * (jumlah - 1)) * 100) / 100;

  const schedule: PurchaseInstalment[] = [];
  let dibayar = 0;
  let terendah: PurchasePlan['lowest'] = null;

  // Batas yang berlaku pada hari pembayaran. Biasanya batas aman. Bila batas
  // aman hanya diperiksa di akhir bulan, cukup tidak minus — kecuali di
  // tanggal 1-7 bulan berikutnya, saat gaji awal bulan sedang dibayar dari
  // saldo yang sama: di sana batas aman tetap berlaku.
  const akhirBulanSaja = result.batasAmanAkhirBulan === true;
  const lantaiPada = (dayOffset: number): number => {
    if (!akhirBulanSaja) return buffer;
    let awal = 0;
    for (let i = 0; i < rows.length; i += 1) {
      const panjang = hariBaris(rows, i, hariPertama);
      if (dayOffset < awal + panjang) return i >= 1 && dayOffset - awal < HARI_GAJI_AWAL ? buffer : 0;
      awal += panjang;
    }
    return 0;
  };

  for (let i = 0; i < jumlah; i++) {
    const dayOffset = dayOffsetFor(rows, i + 1, cadence, mulai, hariPertama);
    dibayar += cicilan[i];
    const saldo = balanceAtDay(rows, result.openingCash, dayOffset, hariPertama) - dibayar;
    const period = periodAtDay(rows, dayOffset, hariPertama);
    schedule.push({
      index: i + 1,
      dayOffset,
      period,
      amount: cicilan[i],
      balanceAfter: saldo,
      safe: saldo >= lantaiPada(dayOffset) - EPS,
    });
    if (!terendah || saldo < terendah.amount) terendah = { period, dayOffset, amount: saldo };
  }

  if (akhirBulanSaja) {
    // Setiap akhir bulan sejak cicilan pertama: saldo akhir dikurangi seluruh
    // cicilan yang sudah dibayar sampai hari itu harus menutup batas aman —
    // termasuk akhir bulan di antara dua cicilan, dan cicilan yang jatuh tepat
    // di hari terakhir bulan. Yang dicari titik dengan kekurangan terbesar,
    // karena dua titik ini diukur terhadap batas yang berbeda.
    let kritis: NonNullable<PurchasePlan['lowest']> | null = null;
    let kurang = -Infinity;
    for (const c of schedule) {
      const lantai = lantaiPada(c.dayOffset);
      const k = lantai - c.balanceAfter;
      if (k > kurang) { kurang = k; kritis = { period: c.period, dayOffset: c.dayOffset, amount: c.balanceAfter, batas: lantai }; }
    }
    const hariPertamaBayar = schedule[0]?.dayOffset ?? 0;
    let hari = 0;
    for (let i = 0; i < rows.length; i += 1) {
      hari += hariBaris(rows, i, hariPertama);
      if (hari < hariPertamaBayar) continue;
      // Pembayaran di hari `hari` sudah milik bulan berikutnya (lihat periodAtDay).
      const sudahDibayar = schedule.filter((c) => c.dayOffset < hari).reduce((t, c) => t + c.amount, 0);
      if (sudahDibayar === 0) continue;
      const saldo = rows[i].cashBalance - sudahDibayar;
      const k = buffer - saldo;
      if (k > kurang) { kurang = k; kritis = { period: rows[i].period, dayOffset: null, amount: saldo, batas: buffer }; }
    }
    const aman = kurang <= EPS;
    return {
      amount,
      instalments: jumlah,
      cadence,
      schedule,
      affordable: aman,
      lowest: kritis,
      shortfall: aman ? 0 : Math.max(0, kurang),
    };
  }

  // Sesudah cicilan terakhir, seluruh harga sudah keluar dari kas. Periksa
  // sisa horizon dengan garis kas yang sudah turun sebesar harga barang.
  const hariTerakhir = schedule[schedule.length - 1]?.dayOffset ?? 0;
  let hari = 0;
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    hari += hariBaris(rows, i, hariPertama);
    if (hari <= hariTerakhir) continue;
    const saldo = row.cashBalance - amount;
    if (!terendah || saldo < terendah.amount) {
      terendah = { period: row.period, dayOffset: null, amount: saldo };
    }
  }

  const affordable = terendah ? terendah.amount >= buffer - EPS : true;
  return {
    amount,
    instalments: jumlah,
    cadence,
    schedule,
    affordable,
    lowest: terendah,
    shortfall: affordable ? 0 : Math.max(0, buffer - (terendah?.amount ?? 0)),
  };
}

/** Panjang seluruh ramalan dalam hari. */
function totalHari(rows: PurchaseContext['rows'], hariBarisPertama?: number): number {
  let hari = 0;
  for (let i = 0; i < rows.length; i += 1) hari += hariBaris(rows, i, hariBarisPertama);
  return hari;
}

/**
 * Tanggal paling awal — dicoba per pekan — yang membuat pembelian ini aman.
 *
 * Dicari dua arah sekaligus: tanggalnya digeser maju, dan pada tiap tanggal
 * dicoba dari satu kali bayar ke atas. Yang dikembalikan tanggal paling awal,
 * dengan pecahan paling sedikit pada tanggal itu — bukan pecahan paling
 * sedikit secara keseluruhan, karena menunggu lebih lama demi satu cicilan
 * lebih sedikit bukan pertukaran yang pantas diputuskan sendiri oleh program.
 *
 * `maksCicilan` membatasi berapa kali boleh dipecah; dipanggil dengan 1 untuk
 * menjawab "kalau mau dibayar sekaligus, kapan".
 */
function cariTunda(
  result: PurchaseContext,
  amount: number,
  cadence: PurchaseCadence,
  maksCicilan: number,
  mulaiDari: number,
): SaranTunda | null {
  const rows = result.rows;
  if (rows.length === 0 || amount <= 0) return null;

  const hariPertama = result.hariBarisPertama;
  const batas = totalHari(rows, hariPertama);

  for (let mulai = mulaiDari; mulai < batas; mulai += LANGKAH_TUNDA) {
    for (let n = 1; n <= maksCicilan; n += 1) {
      const plan = planPurchase(result, amount, n, cadence, mulai);
      // Jadwal yang ujungnya melewati ramalan tidak bisa dinilai: di luar
      // horizon, saldo yang dipakai hanyalah saldo akhir yang diulang, jadi
      // "aman" di sana tidak berarti apa-apa. Makin banyak cicilan makin
      // panjang jadwalnya, maka sisanya pun pasti lewat.
      const ujung = plan.schedule[plan.schedule.length - 1]?.dayOffset ?? mulai;
      if (ujung > batas) break;
      if (plan.affordable) {
        return {
          mulaiPada: mulai,
          period: periodAtDay(rows, mulai, hariPertama),
          instalments: n,
          plan,
        };
      }
    }
  }
  return null;
}

/**
 * Menjawab "uangnya cukup atau tidak", dan bila tidak, berapa kali pembelian
 * itu perlu dipecah supaya aman — atau, kalau memecah pun tidak menolong,
 * kapan paling cepat pembelian itu bisa dilakukan.
 */
export function advisePurchase(
  result: PurchaseContext,
  amount: number,
  instalments: number,
  cadence: PurchaseCadence,
  /** Jarak hari dari awal proyeksi ke cicilan pertama. */
  mulaiPada = 0,
): PurchaseAdvice {
  const requested = planPurchase(result, amount, instalments, cadence, mulaiPada);

  let minimumInstalments: number | null = null;
  let recommended: PurchasePlan | null = null;
  for (let n = 1; n <= MAX_INSTALMENTS; n++) {
    const rencana = n === requested.instalments
      ? requested
      : planPurchase(result, amount, n, cadence, mulaiPada);
    if (rencana.affordable) {
      minimumInstalments = n;
      recommended = rencana;
      break;
    }
  }

  // Pertanyaan "kapan" hanya muncul ketika rencana yang diminta belum aman.
  // Dicari dari sepekan sesudah tanggal yang sedang dipilih, bukan dari nol:
  // tanggal yang lebih awal daripada pilihan sekarang bukan saran menunda.
  const mulaiCari = Math.max(0, Math.round(mulaiPada)) + LANGKAH_TUNDA;
  const tercepat = requested.affordable
    ? null
    : cariTunda(result, amount, cadence, MAX_INSTALMENTS, mulaiCari);
  const sekaligus = requested.affordable
    ? null
    : cariTunda(result, amount, cadence, 1, mulaiCari);

  return {
    requested,
    minimumInstalments,
    recommended,
    maxLumpSum: result.maxAffordableNow,
    tercepat,
    sekaligus,
  };
}

/**
 * Bagian sebuah rencana proyek untuk cabang yang sedang dilihat: semua angka
 * dikalikan porsinya. Dipakai proyek yang ditanggung beberapa cabang bersama
 * (src/lib/proyek-bersama.ts); porsi 1 mengembalikan rencananya apa adanya.
 */
export function skalaRencana(plan: ProjectPlan, porsi: number): ProjectPlan {
  if (porsi === 1) return plan;
  const kali = (n: number) => Math.round(n * porsi * 100) / 100;
  return {
    ...plan,
    costs: plan.costs.map((c) => ({ ...c, amount: kali(c.amount) })),
    funding: plan.funding ? { ...plan.funding, amount: kali(plan.funding.amount) } : null,
    loan: plan.loan ? { ...plan.loan, monthlyPayment: kali(plan.loan.monthlyPayment) } : null,
    uplift: plan.uplift
      ? { ...plan.uplift, revenue: kali(plan.uplift.revenue), expense: kali(plan.uplift.expense) }
      : null,
  };
}
