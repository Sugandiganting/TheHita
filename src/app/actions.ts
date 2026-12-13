'use server';

import { revalidatePath } from 'next/cache';
import { HAK_AKSI_PROYEK, HAK_AKSI_TAMBAHAN, hakMaster, masihAdaPengelola, tulisHak } from '@/lib/hak-akses';
import { tolakTanpaHak } from '@/lib/hak-akses-server';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { prisma } from '@/lib/db';
import { COA_TEMPLATE } from '@/lib/coa-template';
import { PMS_SOURCES, type PmsSource } from '@/lib/coa-legacy';
import { namaPenanggung, penanggungBeban } from '@/lib/beban-bersama';
import {
  JENIS_PURCHASING, JENIS_UMUM, MAKS_BULAN_SALIN, cekCatatanAkunGanda, deretBulanSesudah, gabungJenisRab,
  geserTanggalKeBulan, jenisPerBarang, kodeJenisDariNama, kodePerBarang, namaJenis, nasibBulanSalin, periodeBerikutnya,
  type NasibSalin,
} from '@/lib/rab';
import { formatPeriod, formatRupiahShort } from '@/lib/format';
import {
  AKSI_PROYEK, AKSI_TAMBAHAN, LABEL_STATUS_PROYEK, bacaJumlah, itemBaruLewatTambahan, itemBerlaku, realisasiDibuka,
  statusEfektif, statusTambahan, totalItemProyek, bacaMarkup, type AksiProyek, type AksiTambahan,
} from '@/lib/proyek';
import { toPeriod } from '@/lib/period';
import { MUSIM_BAWAAN, NAMA_BULAN } from '@/lib/musim';
import { SKENARIO_URUT } from '@/lib/target-margin';
import { NAMA_SKENARIO } from '@/lib/rencana-kas';
import { MAKS_CICILAN } from '@/lib/rencana-belanja';
import { buatRencanaLanjutan } from '@/lib/rencana-berjalan';
import { PENGULANGAN, setelahDilunasi, type Pengulangan } from '@/lib/kewajiban';
import { randomBytes } from 'node:crypto';
import { normalKode, normalNama, periksaItem, pesanKembar } from '@/lib/barang';
import { usulKodeBarang } from '@/lib/kode-barang';
import {
  UNIT_BERSAMA, bacaPembagian, cabangPencatat, periksaPembagian, tulisPembagian,
} from '@/lib/proyek-bersama';
import { CABANG_SAJA } from '@/lib/penampung-master';
import { cocokKataSandi, sidikKataSandi } from '@/lib/auth';
import { NAMA_KUKI, UMUR_SESI_HARI, buatToken } from '@/lib/sesi';
import { sesiSekarang } from '@/lib/sesi-server';
import { catatGagal, lupakan, sisaKunci } from '@/lib/gembok';
import {
  INTERUNIT_PAYABLE,
  INTERUNIT_RECEIVABLE,
  buildPayLines,
  buildQuickEntryLines,
  buildReceiveLines,
  buildTransferLines,
  checkBalance,
  checkPerUnitBalance,
  round,
  type DraftLine,
  type InterUnitAccounts,
  type MoneyLine,
} from '@/lib/accounting';

export type ActionState = {
  ok: boolean;
  message: string;
  /** Berhasil, tetapi ada yang perlu diperhatikan — ditampilkan berbeda. */
  warn?: boolean;
  /** Id yang baru dibuat, bila formulirnya perlu menautkan ke sana. */
  id?: string;
};

const empty: ActionState = { ok: false, message: '' };

/** Tanggal dari <input type="date"> diperlakukan sebagai tanggal UTC murni. */
function parseDate(value: string): Date {
  const [y, m, d] = value.split('-').map(Number);
  return new Date(Date.UTC(y, (m ?? 1) - 1, d ?? 1));
}

function parseAmount(value: FormDataEntryValue | null): number {
  if (value == null) return 0;
  // Terima format "1.500.000" maupun "1500000".
  const cleaned = String(value).replace(/[^\d,-]/g, '').replace(',', '.');
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : 0;
}

/** "14 Mar 2027" — untuk pesan yang dibaca manusia, bukan untuk disimpan. */
function formatTanggal(d: Date): string {
  return new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', year: 'numeric' }).format(d);
}

function fail(message: string): ActionState {
  return { ok: false, message };
}

function ok(message: string): ActionState {
  return { ok: true, message };
}

/* ------------------------------------------------------------------ */
/* Transaksi                                                           */
/* ------------------------------------------------------------------ */

const quickSchema = z.object({
  kind: z.enum(['INCOME', 'EXPENSE']),
  date: z.string().min(8),
  unitId: z.string().min(1, 'Unit usaha wajib dipilih'),
  categoryAccountId: z.string().min(1, 'Akun kategori wajib dipilih'),
  counterAccountId: z.string().min(1, 'Akun kas/bank wajib dipilih'),
  description: z.string().min(1, 'Keterangan wajib diisi'),
  reference: z.string().optional(),
});

/** Entri cepat: cukup pilih kategori & kas, jurnal double-entry dibuat otomatis. */
export async function createQuickEntry(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = quickSchema.safeParse({
    kind: formData.get('kind'),
    date: formData.get('date'),
    unitId: formData.get('unitId'),
    categoryAccountId: formData.get('categoryAccountId'),
    counterAccountId: formData.get('counterAccountId'),
    description: formData.get('description'),
    reference: formData.get('reference') ?? '',
  });

  if (!parsed.success) return fail(parsed.error.issues[0].message);

  const amount = parseAmount(formData.get('amount'));
  if (amount <= 0) return fail('Nominal harus lebih besar dari nol.');

  const data = parsed.data;
  const lines = buildQuickEntryLines({
    kind: data.kind,
    amount,
    unitId: data.unitId,
    categoryAccountId: data.categoryAccountId,
    counterAccountId: data.counterAccountId,
    memo: data.description,
  });

  const guard = await validateLines(lines);
  if (guard) return fail(guard);

  await prisma.journalEntry.create({
    data: {
      date: parseDate(data.date),
      unitId: data.unitId,
      description: data.description,
      reference: data.reference || null,
      source: 'QUICK',
      lines: { create: lines },
    },
  });

  revalidatePath('/transaksi');
  revalidatePath('/');
  revalidatePath('/laporan');
  revalidatePath('/peramalan');

  return ok(
    `${data.kind === 'INCOME' ? 'Pemasukan' : 'Pengeluaran'} sebesar Rp ${amount.toLocaleString('id-ID')} berhasil dicatat.`,
  );
}

/** Jurnal manual multi-baris untuk transaksi yang lebih rumit. */
export async function createJournalEntry(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const date = String(formData.get('date') ?? '');
  const unitId = String(formData.get('unitId') ?? '');
  const description = String(formData.get('description') ?? '').trim();
  const reference = String(formData.get('reference') ?? '').trim();

  if (!date) return fail('Tanggal wajib diisi.');
  if (!unitId) return fail('Unit usaha wajib dipilih.');
  if (!description) return fail('Keterangan wajib diisi.');

  const accountIds = formData.getAll('lineAccountId').map(String);
  const lineUnitIds = formData.getAll('lineUnitId').map(String);
  const debits = formData.getAll('lineDebit');
  const credits = formData.getAll('lineCredit');
  const memos = formData.getAll('lineMemo').map(String);

  const lines: DraftLine[] = [];
  for (let i = 0; i < accountIds.length; i++) {
    const accountId = accountIds[i];
    const debit = round(parseAmount(debits[i] ?? null));
    const credit = round(parseAmount(credits[i] ?? null));
    if (!accountId || (debit === 0 && credit === 0)) continue;
    if (debit > 0 && credit > 0) return fail(`Baris ${i + 1}: isi debit atau kredit saja, tidak keduanya.`);
    lines.push({ accountId, unitId: lineUnitIds[i] || unitId, debit, credit, memo: memos[i] || null });
  }

  if (lines.length < 2) return fail('Jurnal minimal terdiri dari 2 baris.');

  const balance = checkBalance(lines);
  if (!balance.balanced) {
    return fail(
      `Jurnal belum balance. Total debit Rp ${balance.totalDebit.toLocaleString('id-ID')}, ` +
        `total kredit Rp ${balance.totalCredit.toLocaleString('id-ID')} (selisih Rp ${Math.abs(balance.difference).toLocaleString('id-ID')}).`,
    );
  }

  const guard = await validateLines(lines);
  if (guard) return fail(guard);

  await prisma.journalEntry.create({
    data: {
      date: parseDate(date),
      unitId,
      description,
      reference: reference || null,
      source: 'MANUAL',
      lines: { create: lines },
    },
  });

  revalidatePath('/transaksi');
  revalidatePath('/');
  revalidatePath('/laporan');
  revalidatePath('/peramalan');

  return ok(`Jurnal tersimpan, ${lines.length} baris, total Rp ${balance.totalDebit.toLocaleString('id-ID')}.`);
}

/** Akun header tidak boleh diposting — ini yang menjaga COA tetap rapi. */
async function validateLines(lines: DraftLine[]): Promise<string | null> {
  const ids = [...new Set(lines.map((l) => l.accountId))];
  const accounts = await prisma.account.findMany({
    where: { id: { in: ids } },
    select: { id: true, code: true, name: true, isHeader: true, active: true },
  });

  if (accounts.length !== ids.length) return 'Ada akun yang tidak ditemukan.';

  const header = accounts.find((a) => a.isHeader);
  if (header) return `Akun ${header.code} ${header.name} adalah akun induk dan tidak bisa dipakai posting.`;

  const inactive = accounts.find((a) => !a.active);
  if (inactive) return `Akun ${inactive.code} ${inactive.name} sudah non-aktif.`;

  return null;
}

export async function deleteEntry(formData: FormData): Promise<void> {
  const id = String(formData.get('id') ?? '');
  if (!id) return;
  await prisma.journalEntry.delete({ where: { id } });
  revalidatePath('/transaksi');
  revalidatePath('/');
  revalidatePath('/laporan');
  revalidatePath('/peramalan');
}

/* ------------------------------------------------------------------ */
/* Master data                                                         */
/* ------------------------------------------------------------------ */

/** Akun yang dibuat dan dipakai sistem — tidak boleh dihapus lewat antarmuka. */
const SYSTEM_ACCOUNT_CODES = [INTERUNIT_RECEIVABLE, INTERUNIT_PAYABLE];

export async function saveAccount(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get('id') ?? '');
  const tanpaHak = await tolakTanpaHak(hakMaster('coa', id ? 'ubah' : 'tambah'));
  if (tanpaHak) return fail(tanpaHak);
  const code = String(formData.get('code') ?? '').trim();
  const name = String(formData.get('name') ?? '').trim();
  const type = String(formData.get('type') ?? '');
  const subtype = String(formData.get('subtype') ?? '').trim();
  const parentId = String(formData.get('parentId') ?? '').trim();
  const isCash = formData.get('isCash') === 'on';
  const isHeader = formData.get('isHeader') === 'on';
  const cashflowCategory = String(formData.get('cashflowCategory') ?? '').trim();

  if (!code) return fail('Nomor akun wajib diisi.');
  if (!name) return fail('Nama akun wajib diisi.');
  if (!['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'COGS', 'EXPENSE'].includes(type)) {
    return fail('Jenis akun tidak valid.');
  }
  if (isCash && type !== 'ASSET') return fail('Akun kas/bank harus berjenis Aset.');
  if (isCash && isHeader) return fail('Akun induk tidak bisa sekaligus menjadi akun kas/bank.');
  if (parentId && parentId === id) return fail('Akun tidak bisa menjadi induk bagi dirinya sendiri.');

  const duplicate = await prisma.account.findUnique({ where: { code }, select: { id: true } });
  if (duplicate && duplicate.id !== id) return fail(`Nomor akun ${code} sudah dipakai.`);

  if (parentId) {
    const parent = await prisma.account.findUnique({
      where: { id: parentId },
      select: { isHeader: true, code: true, name: true, parentId: true },
    });
    if (!parent) return fail('Akun induk tidak ditemukan.');
    if (!parent.isHeader) return fail(`${parent.code} ${parent.name} bukan akun induk.`);
    // Cegah lingkaran sederhana: induk tidak boleh anak dari akun ini.
    if (id && parent.parentId === id) return fail('Akun induk yang dipilih adalah anak dari akun ini.');
  }

  const payload = {
    code,
    name,
    type,
    subtype: subtype || null,
    parentId: parentId || null,
    isCash,
    isHeader,
    cashflowCategory: cashflowCategory || null,
  };

  if (!id) {
    await prisma.account.create({ data: payload });
    revalidatePath('/coa');
    return ok(`Akun ${code} — ${name} berhasil ditambahkan.`);
  }

  const existing = await prisma.account.findUnique({
    where: { id },
    select: { type: true, isCash: true, isHeader: true, code: true, _count: { select: { lines: true } } },
  });
  if (!existing) return fail('Akun tidak ditemukan.');

  // Akun yang sudah punya transaksi tidak boleh berubah sifat dasarnya.
  // Mengubah jenis akun membalik tanda saldo pada seluruh laporan lama,
  // dan mencabut tanda kas mengubah saldo kas serta hasil peramalan.
  if (existing._count.lines > 0) {
    if (existing.type !== type) {
      return fail(
        `Akun ${existing.code} sudah dipakai di ${existing._count.lines} baris jurnal, jenisnya tidak bisa diubah ` +
          'karena akan mengubah seluruh laporan yang sudah jadi. Non-aktifkan akun ini lalu buat akun baru.',
      );
    }
    if (existing.isCash !== isCash) {
      return fail(
        `Akun ${existing.code} sudah dipakai di ${existing._count.lines} baris jurnal, tanda kas/bank tidak bisa diubah ` +
          'karena akan mengubah saldo kas dan hasil peramalan.',
      );
    }
    if (!existing.isHeader && isHeader) {
      return fail(
        `Akun ${existing.code} sudah dipakai di ${existing._count.lines} baris jurnal, jadi tidak bisa dijadikan akun induk.`,
      );
    }
  }

  await prisma.account.update({ where: { id }, data: payload });
  revalidatePath('/coa');
  return ok(`Perubahan pada akun ${code} — ${name} tersimpan.`);
}

/**
 * Menghapus akun. Hanya boleh bila akun benar-benar bersih: belum pernah
 * dipakai di jurnal, tidak punya akun anak, dan tidak dirujuk item biaya proyek.
 * Akun yang sudah dipakai cukup dinonaktifkan supaya laporan lama tetap utuh.
 */
export async function deleteAccount(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const tanpaHak = await tolakTanpaHak(hakMaster('coa', 'hapus'));
  if (tanpaHak) return fail(tanpaHak);
  const id = String(formData.get('id') ?? '');
  if (!id) return fail('Akun tidak ditemukan.');

  const account = await prisma.account.findUnique({
    where: { id },
    select: {
      code: true,
      name: true,
      _count: { select: { lines: true, children: true, costItems: true } },
    },
  });
  if (!account) return fail('Akun tidak ditemukan.');

  if (SYSTEM_ACCOUNT_CODES.includes(account.code)) {
    return fail(
      `Akun ${account.code} ${account.name} dipakai sistem untuk menjembatani transaksi antar cabang dan tidak bisa dihapus.`,
    );
  }
  if (account._count.lines > 0) {
    return fail(
      `Akun ${account.code} tidak bisa dihapus karena sudah dipakai di ${account._count.lines} baris jurnal. ` +
        'Non-aktifkan saja agar laporan lama tetap utuh.',
    );
  }
  if (account._count.children > 0) {
    return fail(
      `Akun ${account.code} masih menaungi ${account._count.children} akun di bawahnya. Pindahkan atau hapus akun tersebut terlebih dahulu.`,
    );
  }
  if (account._count.costItems > 0) {
    return fail(
      `Akun ${account.code} masih dirujuk ${account._count.costItems} item biaya proyek. Ubah item tersebut terlebih dahulu.`,
    );
  }

  await prisma.account.delete({ where: { id } });
  revalidatePath('/coa');
  return ok(`Akun ${account.code} — ${account.name} berhasil dihapus.`);
}

export async function toggleAccountActive(formData: FormData): Promise<void> {
  if (await tolakTanpaHak(hakMaster('coa', 'ubah'))) return;
  const id = String(formData.get('id') ?? '');
  if (!id) return;
  const account = await prisma.account.findUnique({ where: { id }, select: { active: true } });
  if (!account) return;
  await prisma.account.update({ where: { id }, data: { active: !account.active } });
  revalidatePath('/coa');
}

export async function saveUnit(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get('id') ?? '');
  const tanpaHak = await tolakTanpaHak(hakMaster('unit', id ? 'ubah' : 'tambah'));
  if (tanpaHak) return fail(tanpaHak);
  const code = String(formData.get('code') ?? '').trim().toUpperCase();
  const name = String(formData.get('name') ?? '').trim();
  const type = String(formData.get('type') ?? 'HOTEL');
  const roomCount = Number(formData.get('roomCount') ?? 0) || 0;
  const openingCash = parseAmount(formData.get('openingCash'));
  const legacyPms = String(formData.get('legacyPms') ?? '').trim();
  const address = String(formData.get('address') ?? '').trim();

  if (!code) return fail('Kode unit wajib diisi.');
  if (!name) return fail('Nama unit wajib diisi.');

  const duplicate = await prisma.businessUnit.findUnique({ where: { code }, select: { id: true } });
  if (duplicate && duplicate.id !== id) return fail(`Kode unit ${code} sudah dipakai.`);

  const payload = {
    code,
    name,
    type,
    roomCount,
    openingCash,
    legacyPms: legacyPms || null,
    address: address || null,
  };

  if (id) {
    await prisma.businessUnit.update({ where: { id }, data: payload });
  } else {
    let group = await prisma.businessGroup.findFirst();
    if (!group) {
      group = await prisma.businessGroup.create({ data: { code: 'HITA', name: 'The Hita Hospitality Group' } });
    }
    await prisma.businessUnit.create({ data: { ...payload, groupId: group.id } });
  }

  revalidatePath('/unit');
  revalidatePath('/');
  return ok(`Unit ${name} tersimpan.`);
}

export async function toggleUnitActive(formData: FormData): Promise<void> {
  if (await tolakTanpaHak(hakMaster('unit', 'ubah'))) return;
  const id = String(formData.get('id') ?? '');
  if (!id) return;
  const unit = await prisma.businessUnit.findUnique({ where: { id }, select: { active: true } });
  if (!unit) return;
  await prisma.businessUnit.update({ where: { id }, data: { active: !unit.active } });
  revalidatePath('/unit');
}

/* ------------------------------------------------------------------ */
/* Proyek                                                              */
/* ------------------------------------------------------------------ */

export async function saveProject(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const tanpaHak = await tolakTanpaHak('proyek.kelola');
  if (tanpaHak) return fail(tanpaHak);
  const id = String(formData.get('id') ?? '');
  const name = String(formData.get('name') ?? '').trim();
  let unitId = String(formData.get('unitId') ?? '');
  const startDate = String(formData.get('startDate') ?? '');
  const endDate = String(formData.get('endDate') ?? '');
  const description = String(formData.get('description') ?? '').trim();
  const fundingType = String(formData.get('fundingType') ?? 'NONE');
  const fundingAmount = parseAmount(formData.get('fundingAmount'));
  const fundingDate = String(formData.get('fundingDate') ?? '');
  const loanRatePct = Number(formData.get('loanRatePct') ?? 0) || 0;
  const loanTenorMonths = Number(formData.get('loanTenorMonths') ?? 0) || 0;
  const upliftRevenueMonthly = parseAmount(formData.get('upliftRevenueMonthly'));
  const upliftExpenseMonthly = parseAmount(formData.get('upliftExpenseMonthly'));
  const upliftStartDate = String(formData.get('upliftStartDate') ?? '');
  const markupPct = bacaMarkup(String(formData.get('markupPct') ?? ''));

  if (!name) return fail('Nama proyek wajib diisi.');
  if (markupPct === null) return fail('Mark up bawaan diisi persen 0 sampai 1000, misalnya 10.');

  // Ditanggung bersama: unitId menjadi cabang pencatat, pembagiannya disimpan.
  let pembagian: string | null = null;
  if (unitId === UNIT_BERSAMA) {
    const bagian = bacaPembagian(String(formData.get('pembagian') ?? ''));
    if (!bagian) return fail('Isi pembagian penanggungnya: cabang dan persennya.');
    const cabang = await prisma.businessUnit.findMany({ where: CABANG_SAJA, select: { id: true, code: true } });
    const salah = periksaPembagian(bagian, cabang.map((c) => c.code));
    if (salah) return fail(salah);
    unitId = cabang.find((c) => c.code === cabangPencatat(bagian))!.id;
    pembagian = tulisPembagian(bagian);
  }
  if (!unitId) return fail('Unit usaha wajib dipilih.');
  if (!startDate) return fail('Tanggal mulai wajib diisi.');
  if (fundingAmount > 0 && !fundingDate) return fail('Isi tanggal pencairan dana.');
  if (fundingType === 'LOAN' && fundingAmount > 0 && loanTenorMonths <= 0) {
    return fail('Isi tenor pinjaman (bulan) agar cicilan bisa dihitung.');
  }

  // Status tidak ikut diubah di sini: ia hanya berpindah lewat alur
  // persetujuan (ubahStatusProyek), supaya setiap perpindahannya tercatat.
  // Proyek baru selalu mulai sebagai Draft.
  const payload = {
    name,
    unitId,
    startDate: parseDate(startDate),
    endDate: endDate ? parseDate(endDate) : null,
    description: description || null,
    fundingType,
    fundingAmount,
    fundingDate: fundingDate ? parseDate(fundingDate) : null,
    loanRatePct,
    loanTenorMonths,
    upliftRevenueMonthly,
    upliftExpenseMonthly,
    upliftStartDate: upliftStartDate ? parseDate(upliftStartDate) : null,
    markupPct,
    pembagian,
  };

  const project = id
    ? await prisma.project.update({ where: { id }, data: payload })
    : await prisma.project.create({ data: payload });

  revalidatePath('/proyek');
  revalidatePath(`/proyek/${project.id}`);
  revalidatePath('/peramalan');
  return id
    ? ok(`Proyek "${name}" tersimpan.`)
    : { ...ok(`Proyek "${name}" dibuat sebagai Draft.`), id: project.id };
}

/** Isian item biaya proyek yang sudah dibaca dan diperiksa. */
async function bacaItemProyek(formData: FormData): Promise<
  { salah: string } | { data: { name: string; quantity: number; satuan: string | null; unitPrice: number; markupPct: number; amount: number; plannedDate: Date; accountId: string } }
> {
  const name = String(formData.get('name') ?? '').trim();
  const satuan = String(formData.get('satuan') ?? '').trim() || null;
  const quantity = bacaJumlah(String(formData.get('quantity') ?? ''));
  const unitPrice = parseAmount(formData.get('unitPrice'));
  const markupPct = bacaMarkup(String(formData.get('markupPct') ?? ''));
  const plannedDate = String(formData.get('plannedDate') ?? '');
  const accountId = String(formData.get('accountId') ?? '');

  if (!name) return { salah: 'Nama item biaya wajib diisi.' };
  if (quantity <= 0) return { salah: 'Jumlah harus lebih besar dari nol.' };
  if (unitPrice <= 0) return { salah: 'Harga satuan harus lebih besar dari nol.' };
  if (markupPct === null) return { salah: 'Mark up diisi persen 0 sampai 1000, misalnya 10. Kosongkan bila tidak ada.' };
  if (!plannedDate) return { salah: 'Jadwal pembayaran wajib diisi.' };
  const salahAkun = await periksaAkunProyek(accountId);
  if (salahAkun) return { salah: salahAkun };

  return {
    data: {
      name, quantity, satuan, unitPrice, markupPct,
      amount: totalItemProyek(quantity, unitPrice, markupPct),
      plannedDate: parseDate(plannedDate),
      accountId,
    },
  };
}

/**
 * Memindahkan status proyek satu langkah di alur persetujuan: Submit
 * Proposal, Approve Plan, Approve Funding, Reject, Mark Completed, Cancel
 * Project, atau Return to Draft. Langkah yang tidak tersedia untuk status
 * proyek saat ini ditolak. Setiap perpindahan dicatat di riwayat beserta
 * pengguna yang menekannya dan catatannya — wajib untuk Reject dan Cancel.
 */
export async function ubahStatusProyek(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get('id') ?? '');
  const aksi = String(formData.get('aksi') ?? '') as AksiProyek;
  const catatan = String(formData.get('catatan') ?? '').trim();

  const aturan = AKSI_PROYEK[aksi];
  if (!aturan) return fail('Langkah tidak dikenal.');
  const tanpaHak = await tolakTanpaHak(HAK_AKSI_PROYEK[aksi]);
  if (tanpaHak) return fail(tanpaHak);
  const proyek = await prisma.project.findUnique({
    where: { id }, select: { name: true, status: true, startDate: true },
  });
  if (!proyek) return fail('Proyek tidak ditemukan.');

  const sekarang = statusEfektif(proyek.status, proyek.startDate, new Date());
  if (!aturan.dari.includes(sekarang)) {
    return fail(`"${aturan.label}" tidak bisa dilakukan saat status proyek ${LABEL_STATUS_PROYEK[sekarang]}.`);
  }
  if (aturan.butuhCatatan && !catatan) return fail(`Isi alasannya dulu untuk "${aturan.label}".`);

  const sesi = await sesiSekarang();
  await prisma.$transaction([
    prisma.project.update({ where: { id }, data: { status: aturan.ke } }),
    prisma.projectStatusLog.create({
      data: {
        projectId: id,
        fromStatus: sekarang,
        toStatus: aturan.ke,
        note: catatan || null,
        userId: sesi?.id ?? null,
        userName: sesi?.name ?? 'Tidak diketahui',
      },
    }),
  ]);

  revalidatePath('/proyek');
  revalidatePath(`/proyek/${id}`);
  revalidatePath('/peramalan');
  revalidatePath('/');
  return ok(`${proyek.name}: ${LABEL_STATUS_PROYEK[sekarang]} → ${LABEL_STATUS_PROYEK[aturan.ke]}.`);
}

export async function addCostItem(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const tanpaHak = await tolakTanpaHak('proyek.kelola');
  if (tanpaHak) return fail(tanpaHak);
  const projectId = String(formData.get('projectId') ?? '');
  if (!projectId) return fail('Proyek tidak ditemukan.');
  const proyek = await prisma.project.findUnique({
    where: { id: projectId }, select: { status: true, startDate: true },
  });
  if (!proyek) return fail('Proyek tidak ditemukan.');
  const status = statusEfektif(proyek.status, proyek.startDate, new Date());
  const jalur = itemBaruLewatTambahan(status);
  if (jalur === 'DITUTUP') {
    return fail(`Proyek ${LABEL_STATUS_PROYEK[status]} tidak menerima item baru.`
      + (status === 'ON_HOLD' ? ' Lanjutkan proyeknya dulu (Resume Project).' : ''));
  }
  const isian = await bacaItemProyek(formData);
  if ('salah' in isian) return fail(isian.salah);

  // Sesudah dana proyek disetujui, item baru masuk pengajuan tambahan yang
  // masih draf — dibuat bila belum ada — dan baru dihitung setelah pengajuan
  // itu disetujui.
  let addendum: { id: string; number: number } | null = null;
  if (jalur === 'TAMBAHAN') {
    addendum = await prisma.projectAddendum.findFirst({
      where: { projectId, status: 'DRAFT' }, orderBy: { number: 'desc' }, select: { id: true, number: true },
    });
    if (!addendum) {
      const terakhir = await prisma.projectAddendum.aggregate({ where: { projectId }, _max: { number: true } });
      addendum = await prisma.projectAddendum.create({
        data: { projectId, number: (terakhir._max.number ?? 0) + 1 },
        select: { id: true, number: true },
      });
    }
  }

  await prisma.projectCostItem.create({ data: { projectId, ...isian.data, addendumId: addendum?.id ?? null } });

  segarkanProyek(projectId);
  return ok(addendum
    ? `Item "${isian.data.name}" masuk Tambahan #${addendum.number}, total ${formatRupiahShort(isian.data.amount)}. `
      + 'Ajukan pengajuannya supaya ikut dihitung.'
    : `Item "${isian.data.name}" ditambahkan, total ${formatRupiahShort(isian.data.amount)}.`);
}

/**
 * Item tambahan hanya boleh diubah atau dihapus selama pengajuannya masih
 * Draft atau ditolak. Yang sedang ditinjau harus dikembalikan ke Draft dulu,
 * supaya yang disetujui sama dengan yang diajukan; yang sudah Approved sudah
 * diputuskan. Null bila boleh; selain itu alasannya.
 */
async function itemTambahanTerkunci(itemId: string): Promise<string | null> {
  const item = await prisma.projectCostItem.findUnique({
    where: { id: itemId }, select: { addendum: { select: { number: true, status: true } } },
  });
  if (!item?.addendum) return null;
  const st = statusTambahan(item.addendum.status);
  if (st === 'DRAFT' || st === 'REJECTED') return null;
  return st === 'APPROVED'
    ? `Tambahan #${item.addendum.number} sudah Approved; itemnya tidak bisa diubah lagi.`
    : `Tambahan #${item.addendum.number} sedang ditinjau. Kembalikan ke Draft dulu untuk mengubah itemnya.`;
}

/**
 * Mengubah item biaya proyek — nama, jumlah, harga, jadwal, atau akunnya.
 * Boleh selama proyek berjalan, juga untuk item yang sudah lunas: harga yang
 * akhirnya dibayar memang sering berbeda dari rencana.
 */
export async function updateCostItem(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const tanpaHak = await tolakTanpaHak('proyek.kelola');
  if (tanpaHak) return fail(tanpaHak);
  const id = String(formData.get('id') ?? '');
  const ada = await prisma.projectCostItem.findUnique({ where: { id }, select: { projectId: true } });
  if (!ada) return fail('Item biaya tidak ditemukan.');
  const terkunci = await itemTambahanTerkunci(id);
  if (terkunci) return fail(terkunci);
  const isian = await bacaItemProyek(formData);
  if ('salah' in isian) return fail(isian.salah);

  await prisma.projectCostItem.update({ where: { id }, data: isian.data });

  revalidatePath(`/proyek/${ada.projectId}`);
  revalidatePath('/peramalan');
  return ok(`Item "${isian.data.name}" diperbarui, total ${formatRupiahShort(isian.data.amount)}.`);
}

/**
 * Akun yang boleh menanggung biaya proyek: akun beban atau aset tetap, aktif,
 * dan bukan akun induk — pilihan yang sama dengan yang ditawarkan formulirnya.
 * Wajib, karena tanpa akun tidak diketahui biaya proyek dibebankan ke mana.
 * Null bila sah; selain itu alasannya.
 */
async function periksaAkunProyek(accountId: string): Promise<string | null> {
  if (!accountId) return 'Akun wajib dipilih: biaya ini dibebankan ke akun apa?';
  const akun = await prisma.account.findUnique({
    where: { id: accountId },
    select: { code: true, name: true, type: true, subtype: true, isHeader: true, active: true },
  });
  if (!akun) return 'Akun tidak ditemukan.';
  if (akun.isHeader) return `${akun.code} ${akun.name} adalah akun induk. Pilih akun rinciannya.`;
  if (!akun.active) return `${akun.code} ${akun.name} sudah tidak aktif.`;
  if (akun.type !== 'EXPENSE' && akun.subtype !== 'FIXED_ASSET') {
    return `${akun.code} ${akun.name} bukan akun beban atau aset tetap.`;
  }
  return null;
}

/** Mengisi akun item biaya yang dibuat sebelum akun diwajibkan. */
export async function setCostItemAccount(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const tanpaHak = await tolakTanpaHak('proyek.kelola');
  if (tanpaHak) return fail(tanpaHak);
  const id = String(formData.get('id') ?? '');
  const accountId = String(formData.get('accountId') ?? '');
  const item = await prisma.projectCostItem.findUnique({ where: { id }, select: { projectId: true, name: true } });
  if (!item) return fail('Item biaya tidak ditemukan.');
  const salahAkun = await periksaAkunProyek(accountId);
  if (salahAkun) return fail(salahAkun);
  await prisma.projectCostItem.update({ where: { id }, data: { accountId } });
  revalidatePath(`/proyek/${item.projectId}`);
  return ok(`Akun "${item.name}" disimpan.`);
}

/**
 * Item lama bertanda "Lunas" tanpa pembayaran dibaca selesai sebesar
 * totalnya. Begitu item seperti itu disentuh lagi, tanda itu diubah menjadi
 * satu pembayaran sungguhan sebesar totalnya pada jadwal bayarnya, supaya
 * pembayaran yang ditambahkan sesudahnya tidak menghapus realisasi lamanya.
 */
async function ubahLunasLama(itemId: string) {
  const item = await prisma.projectCostItem.findUnique({
    where: { id: itemId },
    select: { paid: true, amount: true, plannedDate: true, _count: { select: { pembayaran: true } } },
  });
  if (!item || !item.paid || item._count.pembayaran > 0) return;
  await prisma.$transaction([
    prisma.projectCostPayment.create({
      data: { itemId, date: item.plannedDate, amount: item.amount, note: 'Dari tanda Lunas sebelumnya' },
    }),
    prisma.projectCostItem.update({ where: { id: itemId }, data: { paid: false, done: true } }),
  ]);
}

/**
 * Alasan realisasi item belum boleh dicatat, atau null bila boleh: hanya
 * setelah dana proyeknya disetujui (Approved, In Progress, Completed).
 */
async function realisasiDitolak(itemId: string): Promise<string | null> {
  const item = await prisma.projectCostItem.findUnique({
    where: { id: itemId },
    select: {
      project: { select: { status: true, startDate: true } },
      addendum: { select: { number: true, status: true } },
    },
  });
  if (!item) return 'Item biaya tidak ditemukan.';
  const status = statusEfektif(item.project.status, item.project.startDate, new Date());
  if (!realisasiDibuka(status)) {
    return `Realisasi baru bisa dicatat setelah proyek Approved — sekarang ${LABEL_STATUS_PROYEK[status]}.`;
  }
  // Item tambahan menunggu pengajuannya disetujui, sama seperti proyeknya dulu.
  if (!itemBerlaku(item)) {
    return `Item ini bagian dari Tambahan #${item.addendum!.number} yang belum Approved; realisasinya dibuka setelah disetujui.`;
  }
  return null;
}

function segarkanProyek(projectId: string) {
  revalidatePath('/proyek');
  revalidatePath(`/proyek/${projectId}`);
  revalidatePath('/peramalan');
  revalidatePath('/');
}

/** Mencatat satu pembayaran realisasi item biaya — boleh sebagian. */
export async function tambahPembayaranItem(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const tanpaHak = await tolakTanpaHak('proyek.realisasi');
  if (tanpaHak) return fail(tanpaHak);
  const itemId = String(formData.get('itemId') ?? '');
  const tanggal = String(formData.get('date') ?? '');
  const amount = parseAmount(formData.get('amount'));
  const note = String(formData.get('note') ?? '').trim();
  // Qty boleh kosong: DP atau termin belum tentu menyangkut barang tertentu.
  const qtyTeks = String(formData.get('quantity') ?? '').trim();
  const quantity = qtyTeks === '' ? null : bacaJumlah(qtyTeks);

  const item = await prisma.projectCostItem.findUnique({ where: { id: itemId }, select: { projectId: true, name: true } });
  if (!item) return fail('Item biaya tidak ditemukan.');
  const ditolak = await realisasiDitolak(itemId);
  if (ditolak) return fail(ditolak);
  if (quantity !== null && quantity <= 0) return fail('Qty harus lebih besar dari nol, atau kosongkan untuk DP/termin.');
  if (amount <= 0) return fail('Nominal pembayaran harus lebih besar dari nol.');
  if (!tanggal) return fail('Tanggal pembayaran wajib diisi.');

  await ubahLunasLama(itemId);
  await prisma.projectCostPayment.create({
    data: { itemId, date: parseDate(tanggal), amount, quantity, note: note || null },
  });
  segarkanProyek(item.projectId);
  return ok(`Pembayaran ${formatRupiahShort(amount)} untuk "${item.name}" dicatat.`);
}

export async function hapusPembayaranItem(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const tanpaHak = await tolakTanpaHak('proyek.realisasi');
  if (tanpaHak) return fail(tanpaHak);
  const id = String(formData.get('id') ?? '');
  const bayar = await prisma.projectCostPayment.findUnique({
    where: { id }, select: { item: { select: { projectId: true } } },
  });
  if (!bayar) return fail('Pembayaran tidak ditemukan.');
  await prisma.projectCostPayment.delete({ where: { id } });
  segarkanProyek(bayar.item.projectId);
  return ok('Pembayaran dihapus.');
}

/**
 * Menandai pembelanjaan sebuah item selesai atau belum, berapa pun
 * realisasinya: selesai lebih murah adalah penghematan, lebih mahal adalah
 * kelebihan biaya — dan keduanya berhenti dihitung akan keluar.
 */
export async function setItemSelesai(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const tanpaHak = await tolakTanpaHak('proyek.realisasi');
  if (tanpaHak) return fail(tanpaHak);
  const itemId = String(formData.get('itemId') ?? '');
  const selesai = String(formData.get('selesai') ?? '') === 'ya';
  const item = await prisma.projectCostItem.findUnique({ where: { id: itemId }, select: { projectId: true, name: true } });
  if (!item) return fail('Item biaya tidak ditemukan.');
  const ditolak = await realisasiDitolak(itemId);
  if (ditolak) return fail(ditolak);

  await ubahLunasLama(itemId);
  await prisma.projectCostItem.update({ where: { id: itemId }, data: { done: selesai, paid: false } });
  segarkanProyek(item.projectId);
  return ok(selesai
    ? `"${item.name}" ditandai selesai — tidak lagi dihitung akan keluar.`
    : `"${item.name}" dibuka lagi — sisanya kembali dihitung akan keluar.`);
}

export async function deleteCostItem(formData: FormData): Promise<void> {
  if (await tolakTanpaHak('proyek.kelola')) return;
  const id = String(formData.get('id') ?? '');
  if (!id) return;
  const item = await prisma.projectCostItem.findUnique({ where: { id }, select: { projectId: true } });
  if (!item) return;
  if (await itemTambahanTerkunci(id)) return;
  await prisma.projectCostItem.delete({ where: { id } });
  segarkanProyek(item.projectId);
}

/** Memindahkan status sebuah pengajuan tambahan; dicatat di riwayat proyeknya. */
export async function ubahStatusTambahan(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get('id') ?? '');
  const aksi = String(formData.get('aksi') ?? '') as AksiTambahan;
  const catatan = String(formData.get('catatan') ?? '').trim();

  const aturan = AKSI_TAMBAHAN[aksi];
  if (!aturan) return fail('Langkah tidak dikenal.');
  const tanpaHak = await tolakTanpaHak(HAK_AKSI_TAMBAHAN[aksi]);
  if (tanpaHak) return fail(tanpaHak);
  const tambahan = await prisma.projectAddendum.findUnique({
    where: { id },
    select: {
      projectId: true, number: true, status: true, _count: { select: { items: true } },
      project: { select: { status: true, startDate: true } },
    },
  });
  if (!tambahan) return fail('Pengajuan tambahan tidak ditemukan.');
  const sekarang = statusTambahan(tambahan.status);
  if (!aturan.dari.includes(sekarang)) {
    return fail(`"${aturan.label}" tidak bisa dilakukan saat Tambahan #${tambahan.number} berstatus ${LABEL_STATUS_PROYEK[sekarang]}.`);
  }
  if (aturan.butuhCatatan && !catatan) return fail(`Isi alasannya dulu untuk "${aturan.label}".`);
  if (aksi === 'AJUKAN' && tambahan._count.items === 0) return fail('Tambahkan minimal satu item sebelum diajukan.');
  // Persetujuan dana hanya untuk proyek yang masih berjalan.
  const statusProyek = statusEfektif(tambahan.project.status, tambahan.project.startDate, new Date());
  if (aksi === 'SETUJUI_DANA' && itemBaruLewatTambahan(statusProyek) !== 'TAMBAHAN') {
    return fail(`Proyek sedang ${LABEL_STATUS_PROYEK[statusProyek]}; dana tambahan tidak bisa disetujui sekarang.`);
  }

  const sesi = await sesiSekarang();
  await prisma.$transaction([
    prisma.projectAddendum.update({ where: { id }, data: { status: aturan.ke } }),
    prisma.projectStatusLog.create({
      data: {
        projectId: tambahan.projectId,
        addendumId: id,
        fromStatus: sekarang,
        toStatus: aturan.ke,
        note: catatan || null,
        userId: sesi?.id ?? null,
        userName: sesi?.name ?? 'Tidak diketahui',
      },
    }),
  ]);
  segarkanProyek(tambahan.projectId);
  revalidatePath('/rencana-kas');
  return ok(`Tambahan #${tambahan.number}: ${LABEL_STATUS_PROYEK[sekarang]} → ${LABEL_STATUS_PROYEK[aturan.ke]}.`);
}

/** Menghapus pengajuan tambahan yang masih Draft atau ditolak, beserta itemnya. */
export async function hapusTambahan(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const tanpaHak = await tolakTanpaHak('proyek.kelola');
  if (tanpaHak) return fail(tanpaHak);
  const id = String(formData.get('id') ?? '');
  const tambahan = await prisma.projectAddendum.findUnique({
    where: { id }, select: { projectId: true, number: true, status: true },
  });
  if (!tambahan) return fail('Pengajuan tambahan tidak ditemukan.');
  const st = statusTambahan(tambahan.status);
  if (st !== 'DRAFT' && st !== 'REJECTED') {
    return fail(`Tambahan #${tambahan.number} ${st === 'APPROVED' ? 'sudah Approved' : 'sedang ditinjau'}; tidak bisa dihapus.`);
  }
  await prisma.projectAddendum.delete({ where: { id } });
  segarkanProyek(tambahan.projectId);
  return ok(`Tambahan #${tambahan.number} dihapus.`);
}

export async function deleteProject(formData: FormData): Promise<void> {
  if (await tolakTanpaHak('proyek.kelola')) return;
  const id = String(formData.get('id') ?? '');
  if (!id) return;
  await prisma.project.deleteMany({ where: { id } });
  revalidatePath('/proyek');
  revalidatePath('/peramalan');
  revalidatePath('/');
  // Dihapus dari halaman proyeknya sendiri, jadi halaman itu sudah tidak ada:
  // tetap di sana berarti 404. Kembali ke daftar proyek.
  redirect('/proyek');
}

/* ------------------------------------------------------------------ */
/* Kas & Bank                                                          */
/* ------------------------------------------------------------------ */

function revalidateCash(): void {
  revalidatePath('/kas');
  revalidatePath('/kas/transfer');
  revalidatePath('/kas/terima');
  revalidatePath('/kas/bayar');
  revalidatePath('/transaksi');
  revalidatePath('/');
  revalidatePath('/laporan');
  revalidatePath('/peramalan');
}

/**
 * Mengambil akun penghubung antar unit, membuatnya bila belum ada.
 * Database yang dibuat sebelum fitur Kas & Bank hadir tidak punya akun ini,
 * jadi dibuat otomatis daripada menggagalkan transaksi pengguna.
 */
async function getInterUnitAccounts(): Promise<InterUnitAccounts> {
  const [recv, pay] = await Promise.all([
    prisma.account.upsert({
      where: { code: INTERUNIT_RECEIVABLE },
      update: {},
      create: {
        code: INTERUNIT_RECEIVABLE,
        name: 'Piutang Antar Unit',
        type: 'ASSET',
        subtype: 'INTERUNIT',
        cashflowCategory: 'OPERATING',
        description: 'Dibuat otomatis saat satu cabang menalangi cabang lain. Saldonya harus selalu meniadakan 2190.01.',
      },
      select: { id: true },
    }),
    prisma.account.upsert({
      where: { code: INTERUNIT_PAYABLE },
      update: {},
      create: {
        code: INTERUNIT_PAYABLE,
        name: 'Hutang Antar Unit',
        type: 'LIABILITY',
        subtype: 'INTERUNIT',
        cashflowCategory: 'OPERATING',
        description: 'Pasangan dari 1190.01, dibuat otomatis saat uang berpindah antar cabang.',
      },
      select: { id: true },
    }),
  ]);

  return { receivableId: recv.id, payableId: pay.id };
}

/** Memastikan akun yang dipilih memang akun kas/bank yang aktif. */
async function assertCashAccount(id: string, label: string): Promise<string | null> {
  const account = await prisma.account.findUnique({
    where: { id },
    select: { code: true, name: true, isCash: true, active: true, isHeader: true },
  });
  if (!account) return `${label} tidak ditemukan.`;
  if (account.isHeader) return `${account.code} ${account.name} adalah akun induk dan tidak bisa dipakai.`;
  if (!account.isCash) return `${account.code} ${account.name} bukan akun kas/bank.`;
  if (!account.active) return `${account.code} ${account.name} sudah non-aktif.`;
  return null;
}

/** Pemeriksaan terakhir sebelum menyimpan: balance total dan balance tiap unit. */
async function guardCashEntry(lines: DraftLine[]): Promise<string | null> {
  const total = checkBalance(lines);
  if (!total.balanced) {
    return `Jurnal tidak seimbang (selisih Rp ${Math.abs(total.difference).toLocaleString('id-ID')}). Transaksi dibatalkan.`;
  }

  const timpang = checkPerUnitBalance(lines);
  if (timpang.length > 0) {
    return 'Jurnal tidak seimbang pada tingkat unit usaha. Transaksi dibatalkan agar laporan per cabang tetap benar.';
  }

  return validateLines(lines);
}

/** Transfer uang antar rekening milik grup. */
export async function createTransfer(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const date = String(formData.get('date') ?? '');
  const fromAccountId = String(formData.get('fromAccountId') ?? '');
  const fromUnitId = String(formData.get('fromUnitId') ?? '');
  const toAccountId = String(formData.get('toAccountId') ?? '');
  const toUnitId = String(formData.get('toUnitId') ?? '');
  const description = String(formData.get('description') ?? '').trim();
  const reference = String(formData.get('reference') ?? '').trim();
  const amount = parseAmount(formData.get('amount'));

  if (!date) return fail('Tanggal wajib diisi.');
  if (!fromAccountId || !fromUnitId) return fail('Rekening asal wajib dipilih.');
  if (!toAccountId || !toUnitId) return fail('Rekening tujuan wajib dipilih.');
  if (amount <= 0) return fail('Nominal harus lebih besar dari nol.');
  if (fromAccountId === toAccountId && fromUnitId === toUnitId) {
    return fail('Rekening asal dan tujuan tidak boleh sama.');
  }

  const bad = (await assertCashAccount(fromAccountId, 'Rekening asal')) ?? (await assertCashAccount(toAccountId, 'Rekening tujuan'));
  if (bad) return fail(bad);

  const interUnit = await getInterUnitAccounts();
  const memo = description || 'Transfer antar rekening';
  const lines = buildTransferLines({ amount, fromAccountId, fromUnitId, toAccountId, toUnitId, interUnit, memo });

  const guard = await guardCashEntry(lines);
  if (guard) return fail(guard);

  await prisma.journalEntry.create({
    data: {
      date: parseDate(date),
      unitId: fromUnitId,
      description: memo,
      reference: reference || null,
      source: 'TRANSFER',
      lines: { create: lines },
    },
  });

  revalidateCash();
  const lintas = fromUnitId !== toUnitId;
  return ok(
    `Transfer Rp ${amount.toLocaleString('id-ID')} tercatat.` +
      (lintas ? ' Karena berbeda cabang, sistem otomatis mencatat piutang dan hutang antar unit.' : ''),
  );
}

/** Baris rincian dari formulir uang masuk / uang keluar. */
/**
 * Cabang pada tiap baris rincian.
 *
 * `fallbackUnitId` null berarti tidak ada cabang yang masuk akal untuk
 * ditebak — rekeningnya kas penampung, yang justru tidak dimiliki cabang mana
 * pun. Barisnya keluar tanpa cabang, dan pemanggilnya yang menolak. Menebak
 * dengan cabang pemilik rekening di situ akan membebankan belanja ke pemegang
 * penampung, yang tidak menjalankan usaha apa pun.
 */
function readMoneyLines(formData: FormData, fallbackUnitId: string | null): MoneyLine[] {
  const accountIds = formData.getAll('lineAccountId').map(String);
  const unitIds = formData.getAll('lineUnitId').map(String);
  const amounts = formData.getAll('lineAmount');
  const memos = formData.getAll('lineMemo').map(String);

  const out: MoneyLine[] = [];
  for (let i = 0; i < accountIds.length; i++) {
    const amount = parseAmount(amounts[i] ?? null);
    if (!accountIds[i] || amount <= 0) continue;
    out.push({ accountId: accountIds[i], unitId: unitIds[i] || fallbackUnitId || '', amount, memo: memos[i] || null });
  }
  return out;
}

async function saveMoneyEntry(
  kind: 'RECEIVE' | 'PAY',
  formData: FormData,
): Promise<ActionState> {
  const date = String(formData.get('date') ?? '');
  const cashAccountId = String(formData.get('cashAccountId') ?? '');
  const cashUnitId = String(formData.get('cashUnitId') ?? '');
  const counterparty = String(formData.get('counterparty') ?? '').trim();
  const description = String(formData.get('description') ?? '').trim();
  const reference = String(formData.get('reference') ?? '').trim();

  const label = kind === 'RECEIVE' ? 'Rekening penerima' : 'Rekening pembayar';
  if (!date) return fail('Tanggal wajib diisi.');
  if (!cashAccountId || !cashUnitId) return fail(`${label} wajib dipilih.`);
  if (!description) return fail('Keterangan wajib diisi.');

  const bad = await assertCashAccount(cashAccountId, label);
  if (bad) return fail(bad);

  const kas = await prisma.account.findUnique({
    where: { id: cashAccountId },
    select: { isPool: true, name: true },
  });
  const penampung = kas?.isPool ?? false;

  const lines = readMoneyLines(formData, penampung ? null : cashUnitId);
  if (lines.length === 0) return fail('Isi minimal satu baris rincian dengan nominal di atas nol.');

  /*
   * Pada kas penampung, cabang tiap baris wajib disebut dan tidak boleh
   * pemegang penampungnya sendiri.
   *
   * Penampung memegang uang beberapa cabang sekaligus, jadi tidak ada cabang
   * yang bisa ditebak dari rekeningnya. Membiarkannya jatuh ke pemegang
   * penampung akan menumpuk beban di unit yang tidak menjalankan usaha apa
   * pun — dan laba rugi tiap cabang kehilangan justru biaya yang dibelanjakan
   * untuknya.
   */
  if (penampung) {
    if (lines.some((l) => !l.unitId)) {
      return fail(`${kas?.name ?? 'Rekening ini'} adalah kas penampung. Pilih cabang pada tiap baris rincian.`);
    }
    if (lines.some((l) => l.unitId === cashUnitId)) {
      return fail('Pemegang kas penampung bukan cabang usaha. Pilih cabang yang benar-benar memikul biayanya.');
    }
  }

  const interUnit = await getInterUnitAccounts();
  const built = kind === 'RECEIVE'
    ? buildReceiveLines({ cashAccountId, cashUnitId, lines, interUnit })
    : buildPayLines({ cashAccountId, cashUnitId, lines, interUnit });

  const guard = await guardCashEntry(built);
  if (guard) return fail(guard);

  const total = round(lines.reduce((s, l) => s + Math.abs(l.amount), 0));
  const fullDescription = counterparty
    ? `${description} — ${kind === 'RECEIVE' ? 'dari' : 'kepada'} ${counterparty}`
    : description;

  await prisma.journalEntry.create({
    data: {
      date: parseDate(date),
      unitId: cashUnitId,
      description: fullDescription,
      reference: reference || null,
      source: kind === 'RECEIVE' ? 'RECEIVE' : 'PAY',
      lines: { create: built },
    },
  });

  revalidateCash();
  const lintas = lines.some((l) => l.unitId !== cashUnitId);
  return ok(
    `${kind === 'RECEIVE' ? 'Uang masuk' : 'Uang keluar'} Rp ${total.toLocaleString('id-ID')} tercatat dalam ${lines.length} baris rincian.` +
      (lintas ? ' Baris milik cabang lain otomatis dijembatani akun antar unit.' : ''),
  );
}

export async function createReceiveMoney(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return saveMoneyEntry('RECEIVE', formData);
}

export async function createPayMoney(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return saveMoneyEntry('PAY', formData);
}

/* ------------------------------------------------------------------ */
/* Rencana Anggaran Biaya                                              */
/* ------------------------------------------------------------------ */

function segarkanRab() {
  revalidatePath('/rab');
  revalidatePath('/rab/laporan');
}

/** Seluruh jenis RAB: bawaan ditambah yang dibuat di Master Data. */
async function daftarJenisRab() {
  return gabungJenisRab(await prisma.budgetKind.findMany({ select: { code: true, name: true, perBarang: true } }));
}

/** Kode jenis RAB yang disusun per barang, menurut master. */
async function perBarangSekarang() {
  return kodePerBarang(await daftarJenisRab());
}

/** Scope yang boleh dipakai: kode cabang aktif, atau kelompok penanggung yang ada. */
async function scopeSah(): Promise<Set<string>> {
  const units = await prisma.businessUnit.findMany({ where: CABANG_SAJA, select: { code: true } });
  const sah = new Set(units.map((u) => u.code));
  for (const pms of Object.keys(PMS_SOURCES) as PmsSource[]) {
    for (const code of new Set(COA_TEMPLATE.filter((a) => !a.isHeader).map((a) => a.code))) {
      const nama = namaPenanggung(penanggungBeban(code, pms));
      if (nama) sah.add(nama);
    }
  }
  return sah;
}

export async function saveBudget(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get('id') ?? '');
  const scope = String(formData.get('scope') ?? '').trim().toUpperCase();
  const period = String(formData.get('period') ?? '').trim();
  const notes = String(formData.get('notes') ?? '').trim();
  const kind = String(formData.get('kind') ?? '').trim().toUpperCase();

  if (!/^\d{4}-\d{2}$/.test(period)) return fail('Bulan wajib diisi.');
  if (!scope) return fail('Pemilik RAB wajib dipilih.');
  if (!(await scopeSah()).has(scope)) return fail(`Pemilik RAB "${scope}" tidak dikenal.`);
  const jenis = await daftarJenisRab();
  if (!jenis.some((j) => j.code === kind)) return fail('Jenis RAB wajib dipilih.');

  const kembar = await prisma.budget.findUnique({
    where: { scope_period_kind: { scope, period, kind } },
    select: { id: true },
  });
  if (kembar && kembar.id !== id) {
    return fail(
      `RAB ${namaJenis(jenis, kind)} untuk ${scope} bulan ${period} sudah ada. Buka yang itu, jangan dibuat dua kali.`,
    );
  }

  if (id) {
    // Jenisnya tidak ikut diubah di sini; itu urusan gantiJenisRab, yang
    // memastikan bentuk isiannya tetap sama.
    await prisma.budget.update({ where: { id }, data: { scope, period, notes: notes || null } });
    segarkanRab();
    return ok('RAB diperbarui.');
  }

  const dibuat = await prisma.budget.create({ data: { scope, period, kind, notes: notes || null } });
  segarkanRab();
  // RAB yang baru dibuat masih kosong, dan satu-satunya hal yang masuk akal
  // berikutnya adalah mengisi anggarannya per akun. Daripada meninggalkan
  // pemakai di daftar sambil menebak di mana tempat mengisinya, antar langsung
  // ke halaman rinciannya.
  redirect(`/rab/${dibuat.id}`);
}

export async function setBudgetStatus(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get('id') ?? '');
  const status = String(formData.get('status') ?? '');
  if (!['DRAFT', 'ACTIVE'].includes(status)) return fail('Status tidak dikenal.');

  const budget = await prisma.budget.findUnique({
    where: { id },
    include: { lines: { select: { id: true } }, itemLines: { select: { id: true } } },
  });
  if (!budget) return fail('RAB tidak ditemukan.');
  if (status === 'ACTIVE' && budget.lines.length + budget.itemLines.length === 0) {
    return fail('RAB kosong tidak bisa disahkan. Isi rinciannya dulu.');
  }

  await prisma.budget.update({ where: { id }, data: { status } });
  segarkanRab();
  return ok(status === 'ACTIVE' ? 'RAB disahkan.' : 'RAB dikembalikan ke draf.');
}

export async function deleteBudget(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get('id') ?? '');
  const budget = await prisma.budget.findUnique({ where: { id }, select: { status: true, scope: true, period: true } });
  if (!budget) return fail('RAB tidak ditemukan.');
  if (budget.status === 'ACTIVE') {
    return fail('RAB yang sudah disahkan tidak bisa dihapus. Kembalikan ke draf dulu.');
  }
  await prisma.budget.delete({ where: { id } });
  segarkanRab();
  // Tombol hapus hanya ada di halaman RAB itu sendiri, jadi setelah terhapus
  // alamat yang sedang dibuka tidak menunjuk apa pun lagi dan Next.js
  // menjawabnya dengan 404. Antar kembali ke daftar, di mana hilangnya baris
  // tadi sudah menjadi bukti bahwa penghapusan berhasil.
  redirect('/rab');
}

/**
 * Membaca perkiraan tanggal belanja sebuah baris RAB.
 *
 * Kosong berarti belum ditentukan, dan itu keadaan yang sah: rancangan kas
 * menyebar baris tanpa tanggal merata sepanjang sisa bulan. Yang ditolak
 * adalah tanggal di luar bulan RAB-nya — RAB Desember yang barisnya
 * bertanggal Januari akan menghilang dari rencana kas bulan mana pun.
 */
function bacaTanggalRencana(
  formData: FormData,
  period: string,
): { nilai: Date | null } | { salah: string } {
  const mentah = String(formData.get('planDate') ?? '').trim();
  if (!mentah) return { nilai: null };
  const tanggal = new Date(`${mentah}T00:00:00.000Z`);
  if (Number.isNaN(tanggal.getTime())) return { salah: 'Tanggal rencana belanja tidak terbaca.' };
  if (!mentah.startsWith(period)) {
    return { salah: `Tanggal rencana belanja harus di dalam bulan RAB ini (${period}).` };
  }
  return { nilai: tanggal };
}

export async function saveBudgetLine(_prev: ActionState, formData: FormData): Promise<ActionState> {
  // Baris dikenali dari id-nya, bukan dari akunnya: satu akun boleh muncul di
  // beberapa baris. Tanpa id berarti baris baru.
  const lineId = String(formData.get('id') ?? '');
  const budgetId = String(formData.get('budgetId') ?? '');
  const accountId = String(formData.get('accountId') ?? '');
  const notes = String(formData.get('notes') ?? '').trim();
  const amount = round(Number(String(formData.get('amount') ?? '').replace(/[^\d.-]/g, '')));

  if (!accountId) return fail('Akun wajib dipilih.');
  if (!Number.isFinite(amount) || amount <= 0) return fail('Nominal anggaran harus lebih dari nol.');

  const [budget, account] = await Promise.all([
    prisma.budget.findUnique({
      where: { id: budgetId }, select: { id: true, status: true, kind: true, period: true },
    }),
    prisma.account.findUnique({ where: { id: accountId }, select: { type: true, isHeader: true, name: true } }),
  ]);
  if (!budget) return fail('RAB tidak ditemukan.');
  if (jenisPerBarang(budget.kind, await perBarangSekarang())) {
    return fail('RAB ini diisi per barang, bukan per akun. Pakai formulir barangnya.');
  }
  if (budget.status === 'ACTIVE') return fail('RAB sudah disahkan. Kembalikan ke draf untuk mengubahnya.');
  if (!account) return fail('Akun tidak ditemukan.');
  if (account.isHeader) return fail('Akun induk tidak bisa dianggarkan, pilih akun rinciannya.');
  if (!['EXPENSE', 'COGS'].includes(account.type)) {
    return fail(`${account.name} bukan akun beban. RAB hanya untuk biaya.`);
  }
  const rencana = bacaTanggalRencana(formData, budget.period);
  if ('salah' in rencana) return fail(rencana.salah);

  if (lineId) {
    const ada = await prisma.budgetLine.findUnique({ where: { id: lineId }, select: { budgetId: true } });
    if (!ada || ada.budgetId !== budgetId) return fail('Baris anggaran tidak ditemukan.');
  }

  // Pindah ke RAB lain milik pemilik dan bulan yang sama — misalnya baris gaji
  // dari RAB Umum ke RAB HR. Hanya antar RAB per akun yang masih draf: RAB
  // Purchasing berisi barang, dan RAB yang sudah disahkan terkunci.
  const pindahKe = String(formData.get('pindahKe') ?? '').trim();
  let tujuanId = budgetId;
  let namaTujuan: string | null = null;
  if (lineId && pindahKe && pindahKe !== budgetId) {
    const [asal, tujuan] = await Promise.all([
      prisma.budget.findUnique({ where: { id: budgetId }, select: { scope: true, period: true } }),
      prisma.budget.findUnique({
        where: { id: pindahKe }, select: { scope: true, period: true, kind: true, status: true },
      }),
    ]);
    if (!asal || !tujuan || tujuan.scope !== asal.scope || tujuan.period !== asal.period) {
      return fail('RAB tujuan tidak ditemukan di antara RAB pemilik dan bulan yang sama.');
    }
    if (jenisPerBarang(tujuan.kind, await perBarangSekarang())) {
      return fail('Baris akun tidak bisa dipindah ke RAB yang diisi per barang.');
    }
    if (tujuan.status === 'ACTIVE') return fail('RAB tujuan sudah disahkan. Kembalikan ke draf dulu.');
    tujuanId = pindahKe;
    namaTujuan = namaJenis(await daftarJenisRab(), tujuan.kind);
  }

  // Akun yang sama sudah dianggarkan di baris lain: catatannya yang membedakan.
  const sejenis = await prisma.budgetLine.findMany({
    where: { budgetId: tujuanId, accountId, ...(lineId ? { id: { not: lineId } } : {}) },
    select: { notes: true },
  });
  const ganda = cekCatatanAkunGanda(sejenis.map((l) => l.notes), notes, account.name);
  if (ganda) return fail(namaTujuan ? `Di RAB ${namaTujuan}: ${ganda}` : ganda);

  const data = { accountId, amount, notes: notes || null, planDate: rencana.nilai };
  if (lineId) {
    await prisma.budgetLine.update({ where: { id: lineId }, data: { ...data, budgetId: tujuanId } });
  } else {
    await prisma.budgetLine.create({ data: { ...data, budgetId } });
  }
  segarkanRab();
  if (namaTujuan) return ok(`Baris dipindahkan ke RAB ${namaTujuan}.`);
  return ok(lineId ? 'Anggaran diperbarui.' : 'Anggaran ditambahkan.');
}

/**
 * Mengganti jenis sebuah RAB, misalnya dari Umum menjadi HR.
 *
 * Hanya antar jenis per akun: isi RAB Purchasing tersimpan per barang, dan
 * berganti dari atau ke sana berarti meninggalkan baris-baris yang tidak lagi
 * terbaca di mana pun. Hanya selagi draf, sama seperti mengubah isinya.
 */
export async function gantiJenisRab(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get('id') ?? '');
  const kind = String(formData.get('kind') ?? '').trim();

  const budget = await prisma.budget.findUnique({
    where: { id }, select: { scope: true, period: true, kind: true, status: true },
  });
  if (!budget) return fail('RAB tidak ditemukan.');
  if (budget.status === 'ACTIVE') return fail('RAB sudah disahkan. Kembalikan ke draf untuk mengubahnya.');
  if (kind === budget.kind) return ok('Jenisnya tidak berubah.');

  const jenis = await daftarJenisRab();
  if (!jenis.some((j) => j.code === kind)) return fail('Jenis RAB tidak dikenal.');
  const perBarang = kodePerBarang(jenis);
  if (jenisPerBarang(kind, perBarang) !== jenisPerBarang(budget.kind, perBarang)) {
    return fail('Jenis per barang dan per akun tidak bisa saling diganti: isi RAB-nya tersimpan dalam bentuk yang berbeda.');
  }

  const kembar = await prisma.budget.findUnique({
    where: { scope_period_kind: { scope: budget.scope, period: budget.period, kind } },
    select: { id: true },
  });
  if (kembar) {
    return fail(`${budget.scope} sudah punya RAB ${namaJenis(jenis, kind)} bulan ${budget.period}. `
      + 'Pindahkan barisnya ke sana satu per satu lewat tombol Ubah, lalu hapus RAB yang kosong.');
  }

  await prisma.budget.update({ where: { id }, data: { kind } });
  segarkanRab();
  segarkanRencanaKas();
  return ok(`Jenisnya kini ${namaJenis(jenis, kind)}.`);
}

/* ------------------------------------------------------------------ */
/* Master jenis RAB                                                    */
/* ------------------------------------------------------------------ */

function segarkanJenisRab() {
  revalidatePath('/jenis-rab');
  segarkanRab();
  segarkanRencanaKas();
}

/**
 * Menambah jenis RAB, atau mengganti namanya.
 *
 * Kodenya dibentuk dari nama saat dibuat, lalu tidak pernah berubah: kode itu
 * yang tersimpan di RAB dan di kategori rencana kas, jadi mengganti nama tidak
 * memutus keduanya.
 */
export async function simpanJenisRab(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const code = String(formData.get('code') ?? '').trim();
  const tanpaHak = await tolakTanpaHak(hakMaster('jenis_rab', code ? 'ubah' : 'tambah'));
  if (tanpaHak) return fail(tanpaHak);
  const name = normalNama(String(formData.get('name') ?? ''));
  if (!name) return fail('Nama jenis wajib diisi, mis. HR atau Management.');

  const jenis = await daftarJenisRab();
  const namaSama = jenis.find((j) => j.name.toLocaleLowerCase('id-ID') === name.toLocaleLowerCase('id-ID'));

  if (code) {
    if (!jenis.some((j) => j.code === code)) return fail('Jenis RAB tidak ditemukan.');
    if (namaSama && namaSama.code !== code) return fail(`Nama "${name}" sudah dipakai jenis lain.`);
    await prisma.budgetKind.upsert({ where: { code }, update: { name }, create: { code, name } });
    segarkanJenisRab();
    return ok(`Nama jenis diganti menjadi ${name}.`);
  }

  if (namaSama) return fail(`Jenis "${namaSama.name}" sudah ada.`);
  const baru = kodeJenisDariNama(name);
  if (!baru) return fail('Nama jenis harus mengandung huruf atau angka.');
  if (jenis.some((j) => j.code === baru)) {
    return fail(`Kode ${baru} sudah dipakai jenis lain. Beri nama yang sedikit berbeda.`);
  }
  // Bentuknya dipilih sekali, saat dibuat: per barang seperti Purchasing, atau per akun.
  const perBarangBaru = String(formData.get('perBarang') ?? '') === 'ya';
  await prisma.budgetKind.create({ data: { code: baru, name, perBarang: perBarangBaru } });
  segarkanJenisRab();
  return ok(`Jenis ${name} ditambahkan, diisi ${perBarangBaru ? 'per barang' : 'per akun'}. Kini bisa dipilih saat membuat RAB baru.`);
}

/** Menghapus jenis tambahan yang belum dipakai RAB maupun kategori rencana kas. */
export async function hapusJenisRab(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const tanpaHak = await tolakTanpaHak(hakMaster('jenis_rab', 'hapus'));
  if (tanpaHak) return fail(tanpaHak);
  const code = String(formData.get('code') ?? '').trim();
  if (code === JENIS_PURCHASING || code === JENIS_UMUM) {
    return fail('Jenis bawaan tidak bisa dihapus, tetapi namanya boleh diganti.');
  }
  const [rab, kategori] = await Promise.all([
    prisma.budget.count({ where: { kind: code } }),
    prisma.spendCategory.count({ where: { rabKind: code } }),
  ]);
  if (rab > 0 || kategori > 0) {
    return fail(`Masih dipakai ${rab} RAB dan ${kategori} kategori rencana kas, jadi tidak bisa dihapus.`);
  }
  await prisma.budgetKind.deleteMany({ where: { code } });
  segarkanJenisRab();
  return ok('Jenis RAB dihapus.');
}

/**
 * Menyimpan satu baris barang di RAB Purchasing.
 *
 * Yang disimpan jumlah dan harga satuannya; nilai anggarannya dihitung dari
 * keduanya setiap kali dibaca. Akunnya tidak ikut disimpan juga — ia melekat
 * pada barangnya di master item, jadi satu kali perbaikan di sana langsung
 * berlaku untuk semua RAB yang memakai barang itu.
 */
export async function saveBudgetItemLine(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const budgetId = String(formData.get('budgetId') ?? '');
  const itemId = String(formData.get('itemId') ?? '');
  const notes = String(formData.get('notes') ?? '').trim();
  const quantity = Number(String(formData.get('quantity') ?? '').replace(/[^\d.-]/g, ''));
  const unitPrice = round(Number(String(formData.get('unitPrice') ?? '').replace(/[^\d.-]/g, '')));

  if (!itemId) return fail('Barang wajib dipilih.');
  if (!Number.isFinite(quantity) || quantity <= 0) return fail('Jumlah harus lebih dari nol.');
  if (!Number.isFinite(unitPrice) || unitPrice <= 0) return fail('Harga satuan harus lebih dari nol.');

  const [budget, item] = await Promise.all([
    prisma.budget.findUnique({
      where: { id: budgetId }, select: { id: true, status: true, kind: true, period: true },
    }),
    prisma.item.findUnique({
      where: { id: itemId },
      select: { active: true, name: true, account: { select: { name: true, isHeader: true } } },
    }),
  ]);
  if (!budget) return fail('RAB tidak ditemukan.');
  if (!jenisPerBarang(budget.kind, await perBarangSekarang())) {
    return fail('RAB ini diisi per akun, bukan per barang. Pakai formulir akunnya.');
  }
  if (budget.status === 'ACTIVE') return fail('RAB sudah disahkan. Kembalikan ke draf untuk mengubahnya.');
  if (!item) return fail('Barang tidak ditemukan.');
  if (!item.active) return fail(`${item.name} sudah tidak aktif. Aktifkan dulu di master barang.`);
  if (item.account.isHeader) {
    return fail(`Akun ${item.account.name} adalah akun induk. Perbaiki akun barang ini dulu di master barang.`);
  }

  const rencana = bacaTanggalRencana(formData, budget.period);
  if ('salah' in rencana) return fail(rencana.salah);

  await prisma.budgetItemLine.upsert({
    where: { budgetId_itemId: { budgetId, itemId } },
    update: { quantity, unitPrice, notes: notes || null, planDate: rencana.nilai },
    create: { budgetId, itemId, quantity, unitPrice, notes: notes || null, planDate: rencana.nilai },
  });
  segarkanRab();
  return ok(`Anggaran ${item.name} disimpan.`);
}

/* ------------------------------------------------------------------ */
/* Realisasi RAB per pembayaran — sama dengan realisasi item proyek    */
/* ------------------------------------------------------------------ */

type BentukBaris = 'akun' | 'barang';

/** Baris RAB beserta status RAB-nya, untuk kedua bentuk. */
async function bacaBarisRab(bentuk: BentukBaris, id: string) {
  if (bentuk === 'barang') {
    const l = await prisma.budgetItemLine.findUnique({
      where: { id }, select: { budget: { select: { status: true } }, item: { select: { name: true } } },
    });
    return l && { status: l.budget.status, nama: l.item.name };
  }
  const l = await prisma.budgetLine.findUnique({
    where: { id }, select: { budget: { select: { status: true } }, account: { select: { code: true, name: true } }, notes: true },
  });
  return l && { status: l.budget.status, nama: `${l.account.name}${l.notes ? ` — ${l.notes}` : ''}` };
}

const RAB_BELUM_DISAHKAN = 'RAB ini belum disahkan. Realisasi dicatat setelah rencananya berhenti bergerak, '
  + 'supaya ada yang bisa dibandingkan.';

const bentukDari = (formData: FormData): BentukBaris =>
  (String(formData.get('bentuk') ?? '') === 'barang' ? 'barang' : 'akun');

function segarkanRealisasiRab() {
  segarkanRab();
  revalidatePath('/rab/[id]', 'page');
  revalidatePath('/rencana-kas');
}

/** Mencatat satu pembayaran realisasi baris RAB — boleh sebagian-sebagian. */
export async function tambahPembayaranRab(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const bentuk = bentukDari(formData);
  const id = String(formData.get('lineId') ?? '');
  const tanggal = String(formData.get('date') ?? '').trim();
  const amount = parseAmount(formData.get('amount'));
  const note = String(formData.get('note') ?? '').trim();
  // Qty hanya untuk RAB per barang, dan boleh kosong untuk DP.
  const qtyTeks = bentuk === 'barang' ? String(formData.get('quantity') ?? '').trim() : '';
  const quantity = qtyTeks === '' ? null : bacaJumlah(qtyTeks);

  const baris = await bacaBarisRab(bentuk, id);
  if (!baris) return fail('Baris RAB tidak ditemukan.');
  if (baris.status !== 'ACTIVE') return fail(RAB_BELUM_DISAHKAN);
  if (quantity !== null && quantity <= 0) return fail('Qty harus lebih besar dari nol, atau kosongkan untuk DP/termin.');
  if (amount <= 0) return fail('Nominal pembayaran harus lebih besar dari nol.');
  if (!tanggal) return fail('Tanggal pembayaran wajib diisi.');

  await prisma.budgetPayment.create({
    data: {
      ...(bentuk === 'barang' ? { itemLineId: id } : { lineId: id }),
      date: parseDate(tanggal), amount, quantity, note: note || null,
    },
  });
  segarkanRealisasiRab();
  return ok(`Pembayaran ${formatRupiahShort(amount)} untuk "${baris.nama}" dicatat.`);
}

export async function hapusPembayaranRab(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get('id') ?? '');
  const bayar = await prisma.budgetPayment.findUnique({
    where: { id },
    select: {
      line: { select: { budget: { select: { status: true } } } },
      itemLine: { select: { budget: { select: { status: true } } } },
    },
  });
  if (!bayar) return fail('Pembayaran tidak ditemukan.');
  if ((bayar.line ?? bayar.itemLine)?.budget.status !== 'ACTIVE') return fail(RAB_BELUM_DISAHKAN);
  await prisma.budgetPayment.delete({ where: { id } });
  segarkanRealisasiRab();
  return ok('Pembayaran dihapus.');
}

/** Menghapus realisasi lama — isian sekali per baris dari sebelum ada pembayaran. */
export async function hapusRealisasiLamaRab(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const bentuk = bentukDari(formData);
  const id = String(formData.get('lineId') ?? '');
  const baris = await bacaBarisRab(bentuk, id);
  if (!baris) return fail('Baris RAB tidak ditemukan.');
  if (baris.status !== 'ACTIVE') return fail(RAB_BELUM_DISAHKAN);
  if (bentuk === 'barang') {
    await prisma.budgetItemLine.update({
      where: { id }, data: { realQuantity: null, realUnitPrice: null, realDate: null, realNotes: null },
    });
  } else {
    await prisma.budgetLine.update({ where: { id }, data: { realAmount: null, realDate: null, realNotes: null } });
  }
  segarkanRealisasiRab();
  return ok('Realisasi lama dihapus.');
}

/**
 * Menandai belanja sebuah baris RAB selesai atau belum, berapa pun
 * realisasinya. Selesai tanpa pembayaran berarti tidak jadi dibelanjakan.
 */
export async function setSelesaiRab(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const bentuk = bentukDari(formData);
  const id = String(formData.get('lineId') ?? '');
  const selesai = String(formData.get('selesai') ?? '') === 'ya';
  const baris = await bacaBarisRab(bentuk, id);
  if (!baris) return fail('Baris RAB tidak ditemukan.');
  if (baris.status !== 'ACTIVE') return fail(RAB_BELUM_DISAHKAN);
  if (bentuk === 'barang') await prisma.budgetItemLine.update({ where: { id }, data: { realDone: selesai } });
  else await prisma.budgetLine.update({ where: { id }, data: { realDone: selesai } });
  segarkanRealisasiRab();
  return ok(selesai
    ? `"${baris.nama}" ditandai selesai — sisa anggarannya tidak lagi dihitung akan keluar.`
    : `"${baris.nama}" dibuka lagi — sisa anggarannya kembali dihitung akan keluar.`);
}

export async function deleteBudgetItemLine(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get('id') ?? '');
  const line = await prisma.budgetItemLine.findUnique({
    where: { id },
    include: { budget: { select: { status: true } }, item: { select: { name: true } } },
  });
  if (!line) return fail('Baris barang tidak ditemukan.');
  if (line.budget.status === 'ACTIVE') return fail('RAB sudah disahkan. Kembalikan ke draf untuk mengubahnya.');

  await prisma.budgetItemLine.delete({ where: { id } });
  segarkanRab();
  return ok(`${line.item.name} dikeluarkan dari RAB.`);
}

export async function deleteBudgetLine(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get('id') ?? '');
  const line = await prisma.budgetLine.findUnique({ where: { id }, include: { budget: { select: { status: true } } } });
  if (!line) return fail('Baris anggaran tidak ditemukan.');
  if (line.budget.status === 'ACTIVE') return fail('RAB sudah disahkan. Kembalikan ke draf untuk mengubahnya.');

  await prisma.budgetLine.delete({ where: { id } });
  segarkanRab();
  return ok('Baris anggaran dihapus.');
}

/**
 * Menyalin RAB ke bulan-bulan berikutnya, sampai bulan yang dipilih.
 *
 * Nominalnya disalin apa adanya, bukan diambil dari realisasi bulan lalu —
 * yang menyusun anggaran tetap orangnya. Hasil salinan selalu berstatus draf.
 *
 * Bulan yang sudah punya RAB sejenis untuk pemilik yang sama dilewati, kecuali
 * diminta menimpa. Menimpa mengganti seluruh barisnya dengan isi RAB ini —
 * berguna saat anggaran bulan ini diperbarui dan bulan-bulan sesudahnya harus
 * ikut. Yang sudah disahkan atau sudah ada realisasinya tetap dilewati, lihat
 * nasibBulanSalin(). Semua bulan yang dilewati disebut di pesannya.
 */
export async function duplicateBudget(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get('id') ?? '');
  const timpa = String(formData.get('timpa') ?? '') === 'ya';
  const budget = await prisma.budget.findUnique({ where: { id }, include: { lines: true, itemLines: true } });
  if (!budget) return fail('RAB tidak ditemukan.');
  if (budget.lines.length + budget.itemLines.length === 0) {
    return fail('RAB kosong, tidak ada yang bisa disalin.');
  }

  // Tanpa pilihan berarti bulan berikutnya saja, seperti dulu.
  const sampai = String(formData.get('sampai') ?? '').trim() || periodeBerikutnya(budget.period);
  if (!/^\d{4}-\d{2}$/.test(sampai)) return fail('Bulan tujuan tidak terbaca.');
  const tujuan = deretBulanSesudah(budget.period, sampai);
  if (tujuan.length === 0) return fail(`Pilih bulan sesudah ${formatPeriod(budget.period)}.`);
  if (tujuan.length > MAKS_BULAN_SALIN) {
    return fail(`Paling jauh ${MAKS_BULAN_SALIN} bulan sekaligus. Periksa lagi tahunnya.`);
  }

  const yangAda = new Map(
    (await prisma.budget.findMany({
      where: { scope: budget.scope, kind: budget.kind, period: { in: tujuan } },
      select: {
        id: true, period: true, status: true,
        // Realisasi yang pernah dilaporkan, termasuk pada RAB yang sudah
        // dikembalikan ke draf: barisnya yang menyimpan kenyataan itu.
        _count: {
          select: {
            lines: { where: { OR: [{ realAmount: { not: null } }, { realDone: true }, { pembayaran: { some: {} } }] } },
            itemLines: { where: { OR: [{ realQuantity: { not: null } }, { realDone: true }, { pembayaran: { some: {} } }] } },
          },
        },
      },
    })).map((b) => [b.period, b]),
  );

  // Perkiraan tanggal belanja ikut disalin ke tanggal yang sama di bulan
  // tujuan — gaji tanggal 1 tetap tanggal 1, tagihan tanggal 15 tetap 15.
  // Tanggal yang tidak ada di bulan tujuan (31 ke Februari) jatuh ke hari
  // terakhir bulan itu. Realisasi tidak ikut: itu kenyataan bulan asalnya.
  const isiAkun = (period: string) => budget.lines.map((l) => ({
    accountId: l.accountId, amount: l.amount, notes: l.notes,
    planDate: geserTanggalKeBulan(l.planDate, period),
  }));
  // Jumlah dan harga satuan disalin apa adanya. Harga tahun depan memang belum
  // tentu sama, tetapi menaikkannya sendiri berarti menebak — dan tebakan yang
  // muncul tanpa diminta sulit dibedakan dari angka yang sudah disepakati.
  const isiBarang = (period: string) => budget.itemLines.map((l) => ({
    itemId: l.itemId, quantity: l.quantity, unitPrice: l.unitPrice, notes: l.notes,
    planDate: geserTanggalKeBulan(l.planDate, period),
  }));

  const hasil = new Map<NasibSalin, string[]>();
  let satuSatunya: string | null = null;
  for (const period of tujuan) {
    const ada = yangAda.get(period);
    const nasib = nasibBulanSalin(
      ada ? { status: ada.status, adaRealisasi: ada._count.lines + ada._count.itemLines > 0 } : null,
      timpa,
    );
    hasil.set(nasib, [...(hasil.get(nasib) ?? []), period]);

    if (nasib === 'buat') {
      const salinan = await prisma.budget.create({
        data: {
          scope: budget.scope, period, kind: budget.kind, status: 'DRAFT', notes: budget.notes,
          lines: { create: isiAkun(period) },
          itemLines: { create: isiBarang(period) },
        },
        select: { id: true },
      });
      satuSatunya = salinan.id;
    } else if (nasib === 'timpa' && ada) {
      // Sekaligus atau tidak sama sekali: RAB yang barisnya sudah terhapus
      // tetapi belum terisi lagi lebih buruk daripada yang tidak disentuh.
      await prisma.$transaction([
        prisma.budgetLine.deleteMany({ where: { budgetId: ada.id } }),
        prisma.budgetItemLine.deleteMany({ where: { budgetId: ada.id } }),
        prisma.budget.update({
          where: { id: ada.id },
          data: {
            notes: budget.notes,
            lines: { create: isiAkun(period) },
            itemLines: { create: isiBarang(period) },
          },
        }),
      ]);
    }
  }
  segarkanRab();
  segarkanRencanaKas();

  const bulan = (n: NasibSalin) => (hasil.get(n) ?? []).map(formatPeriod).join(', ');
  const jumlah = (n: NasibSalin) => (hasil.get(n) ?? []).length;
  const nama = `RAB ${namaJenis(await daftarJenisRab(), budget.kind)} ${budget.scope}`;
  const lewat = [
    jumlah('lewat-ada') > 0
      && `Dilewati karena sudah ada ${nama}: ${bulan('lewat-ada')} — centang "Timpa" untuk menggantinya.`,
    jumlah('lewat-disahkan') > 0
      && `Dilewati karena sudah disahkan: ${bulan('lewat-disahkan')} — kembalikan ke draf dulu bila memang hendak ditimpa.`,
    jumlah('lewat-realisasi') > 0
      && `Dilewati karena sudah ada realisasi yang dilaporkan: ${bulan('lewat-realisasi')}.`,
  ].filter(Boolean).join(' ');

  if (jumlah('buat') + jumlah('timpa') === 0) return fail(`Tidak ada yang disalin. ${lewat}`);
  // Satu salinan baru dibuat untuk disesuaikan, jadi langsung dibuka.
  if (jumlah('buat') === 1 && tujuan.length === 1 && satuSatunya) redirect(`/rab/${satuSatunya}`);
  return ok([
    jumlah('buat') > 0 && `Dibuat baru: ${bulan('buat')}.`,
    jumlah('timpa') > 0 && `Ditimpa dengan isi RAB ini: ${bulan('timpa')}.`,
    lewat,
    'Yang dibuat dan ditimpa berstatus draf.',
  ].filter(Boolean).join(' '));
}

/* ------------------------------------------------------------------ */
/* Rencana kas mingguan                                                */
/* ------------------------------------------------------------------ */

function segarkanRencanaKas() {
  revalidatePath('/rencana-kas');
}

function angka(formData: FormData, nama: string): number {
  return round(Number(String(formData.get(nama) ?? '').replace(/[^\d.-]/g, '')));
}

/** Kosong berarti "pakai usulan sistem", bukan nol. */
function angkaAtauNull(formData: FormData, nama: string): number | null {
  const mentah = String(formData.get(nama) ?? '').replace(/[^\d.-]/g, '');
  if (mentah === '') return null;
  const n = round(Number(mentah));
  return Number.isFinite(n) ? n : null;
}

export async function createCashPlan(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const period = String(formData.get('period') ?? '').trim();
  if (!/^\d{4}-\d{2}$/.test(period)) return fail('Bulan wajib diisi.');

  const kembar = await prisma.cashPlan.findUnique({ where: { period }, select: { id: true } });
  if (kembar) return fail(`Rencana kas ${period} sudah ada. Buka yang itu.`);

  // Isinya diwarisi dari bulan terakhir yang ada — aturan yang sama dipakai
  // saat bulan berjalan dibuat sendiri, jadi keduanya memanggil satu fungsi.
  const hasil = await buatRencanaLanjutan(period);
  segarkanRencanaKas();
  return ok(
    hasil.dari
      ? `Rencana ${period} dibuat, ${hasil.komitmen} komitmen disalin dari ${hasil.dari}.`
      : `Rencana ${period} dibuat. Isi proyeksi dan komitmennya.`,
  );
}

export async function saveCashProjection(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get('id') ?? '');
  const plan = await prisma.cashPlan.findUnique({ where: { id }, select: { id: true } });
  if (!plan) return fail('Rencana kas tidak ditemukan.');

  const nilai = {
    incomePessimistic: angkaAtauNull(formData, 'pesimis'),
    incomeNormal: angkaAtauNull(formData, 'normal'),
    incomeOptimistic: angkaAtauNull(formData, 'optimis'),
  };
  const terisi = Object.values(nilai).filter((v) => v !== null) as number[];
  if (terisi.some((v) => v < 0)) return fail('Proyeksi tidak boleh negatif.');

  // Pesimis di atas optimis itu janggal, tetapi bukan mustahil: sheet optimis
  // di workbook bisa tertinggal saat yang lain sudah diperbarui. Menolaknya
  // akan mengunci seluruh formulir atas angka yang datang dari sana, jadi
  // disimpan apa adanya dan cukup diingatkan.
  const janggal = nilai.incomePessimistic !== null && nilai.incomeOptimistic !== null
    && nilai.incomePessimistic > nilai.incomeOptimistic;

  await prisma.cashPlan.update({
    where: { id },
    data: { ...nilai, notes: String(formData.get('notes') ?? '').trim() || null },
  });
  segarkanRencanaKas();
  return janggal
    ? {
        ok: true,
        warn: true,
        message: 'Proyeksi disimpan. Perhatikan: pesimis lebih besar daripada optimis, '
          + 'jadi kedua skenario itu tertukar.',
      }
    : ok('Proyeksi disimpan.');
}

export async function saveCheckpoint(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const planId = String(formData.get('planId') ?? '');
  const tanggalTeks = String(formData.get('date') ?? '');
  const plan = await prisma.cashPlan.findUnique({ where: { id: planId }, select: { period: true } });
  if (!plan) return fail('Rencana kas tidak ditemukan.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(tanggalTeks)) return fail('Tanggal wajib diisi.');

  const date = parseDate(tanggalTeks);
  if (toPeriod(date) !== plan.period) return fail(`Tanggal harus berada di bulan ${plan.period}.`);

  const cashOnHand = angka(formData, 'cashOnHand');
  const incomeToDate = angka(formData, 'incomeToDate');
  if (!Number.isFinite(cashOnHand) || cashOnHand < 0) return fail('Saldo kas tidak boleh negatif.');
  if (!Number.isFinite(incomeToDate) || incomeToDate < 0) return fail('Uang masuk tidak boleh negatif.');

  const notes = String(formData.get('notes') ?? '').trim() || null;
  // Satu laporan per tanggal; mengirim ulang tanggal yang sama berarti koreksi.
  await prisma.cashCheckpoint.upsert({
    where: { planId_date: { planId, date } },
    update: { cashOnHand, incomeToDate, notes },
    create: { planId, date, cashOnHand, incomeToDate, notes },
  });
  segarkanRencanaKas();
  return ok('Posisi kas disimpan.');
}

export async function deleteCheckpoint(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get('id') ?? '');
  const ada = await prisma.cashCheckpoint.findUnique({ where: { id }, select: { id: true } });
  if (!ada) return fail('Laporan posisi kas tidak ditemukan.');
  await prisma.cashCheckpoint.delete({ where: { id } });
  segarkanRencanaKas();
  return ok('Laporan posisi kas dihapus.');
}

export async function saveCommitment(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const planId = String(formData.get('planId') ?? '');
  const id = String(formData.get('id') ?? '');
  const label = String(formData.get('label') ?? '').trim();
  const amount = angka(formData, 'amount');
  const dueDayMentah = String(formData.get('dueDay') ?? '').trim();
  const dueDay = dueDayMentah === '' ? null : Number(dueDayMentah);
  const recurring = formData.get('recurring') === 'on';

  if (!label) return fail('Nama komitmen wajib diisi.');
  if (!Number.isFinite(amount) || amount <= 0) return fail('Nominal harus lebih dari nol.');
  if (dueDay !== null && (!Number.isInteger(dueDay) || dueDay < 1 || dueDay > 31)) {
    return fail('Tanggal jatuh tempo harus antara 1 dan 31.');
  }

  if (id) {
    await prisma.cashCommitment.update({ where: { id }, data: { label, amount, dueDay, recurring } });
  } else {
    const plan = await prisma.cashPlan.findUnique({ where: { id: planId }, select: { id: true } });
    if (!plan) return fail('Rencana kas tidak ditemukan.');
    const jumlah = await prisma.cashCommitment.count({ where: { planId } });
    await prisma.cashCommitment.create({ data: { planId, label, amount, dueDay, recurring, sort: jumlah } });
  }
  segarkanRencanaKas();
  return ok(id ? 'Komitmen diperbarui.' : 'Komitmen ditambahkan.');
}

export async function toggleCommitmentPaid(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get('id') ?? '');
  const k = await prisma.cashCommitment.findUnique({ where: { id }, select: { paid: true, label: true } });
  if (!k) return fail('Komitmen tidak ditemukan.');
  await prisma.cashCommitment.update({ where: { id }, data: { paid: !k.paid } });
  segarkanRencanaKas();
  return ok(k.paid ? `${k.label} ditandai belum dibayar.` : `${k.label} ditandai sudah dibayar.`);
}

export async function deleteCommitment(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get('id') ?? '');
  const ada = await prisma.cashCommitment.findUnique({ where: { id }, select: { id: true } });
  if (!ada) return fail('Komitmen tidak ditemukan.');
  await prisma.cashCommitment.delete({ where: { id } });
  segarkanRencanaKas();
  return ok('Komitmen dihapus.');
}

export async function saveCategory(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const planId = String(formData.get('planId') ?? '');
  const label = String(formData.get('label') ?? '').trim();
  // Sumber jatah: jenis RAB dari Master Data, atau kosong untuk diketik sendiri.
  const rabKind = String(formData.get('rabKind') ?? '').trim() || null;
  // Jatah kategori yang ikut RAB tidak diketik: RAB-lah keputusannya.
  const budget = rabKind ? null : angkaAtauNull(formData, 'budget');

  if (!label) return fail('Nama kategori wajib diisi.');
  if (rabKind) {
    if (!(await daftarJenisRab()).some((j) => j.code === rabKind)) return fail('Jenis RAB tidak dikenal.');
  } else {
    if (budget === null) return fail('Jatah bulan ini wajib diisi, atau pilih RAB sebagai sumbernya.');
    if (budget < 0) return fail('Jatah tidak boleh negatif.');
  }

  const plan = await prisma.cashPlan.findUnique({ where: { id: planId }, select: { id: true } });
  if (!plan) return fail('Rencana kas tidak ditemukan.');
  const jumlah = await prisma.spendCategory.count({ where: { planId } });
  await prisma.spendCategory.create({ data: { planId, label, budget, rabKind, sort: jumlah } });
  segarkanRencanaKas();
  return ok(rabKind ? 'Kategori ditambahkan, jatahnya mengikuti RAB.' : 'Kategori ditambahkan.');
}

/**
 * Mengubah jatah sebuah kategori — atau mengosongkannya.
 *
 * Dikosongkan berarti "jangan pakai angka ketikan", dan apa yang menggantikan
 * tergantung kategorinya: jumlah RAB bulan itu bila ia ditautkan ke RAB, atau
 * pembagian menurut porsi bila tidak. Dulu kosong selalu ditolak, sehingga
 * kategori yang pernah sekali diketik tidak punya jalan kembali — dan tautan
 * ke RAB yang baru dipasang tidak akan pernah berlaku atasnya.
 */
export async function updateCategoryBudget(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get('id') ?? '');
  const budget = angkaAtauNull(formData, 'budget');

  if (budget !== null && budget < 0) return fail('Jatah tidak boleh negatif.');
  const ada = await prisma.spendCategory.findUnique({
    where: { id },
    select: { label: true, rabKind: true, plan: { select: { period: true } } },
  });
  if (!ada) return fail('Kategori tidak ditemukan.');

  await prisma.spendCategory.update({ where: { id }, data: { budget } });
  segarkanRencanaKas();

  if (budget !== null) return ok(`Jatah ${ada.label} diubah.`);
  if (!ada.rabKind) {
    return ok(`Jatah ${ada.label} dikosongkan, jadi kembali dibagi menurut porsinya.`);
  }
  const rab = await prisma.budget.findMany({
    where: { period: ada.plan.period, kind: ada.rabKind },
    select: { lines: { select: { amount: true } }, itemLines: { select: { quantity: true, unitPrice: true } } },
  });
  const jumlah = rab.reduce((t, b) => t
    + b.itemLines.reduce((n, l) => n + l.quantity * l.unitPrice, 0)
    + b.lines.reduce((n, l) => n + l.amount, 0), 0);
  const nama = namaJenis(await daftarJenisRab(), ada.rabKind);
  return ok(rab.length === 0
    ? `Jatah ${ada.label} dikosongkan. Begitu RAB ${nama} bulan ini dibuat, jatahnya mengikuti.`
    : `Jatah ${ada.label} kini mengikuti RAB ${nama}: ${formatRupiahShort(jumlah)} dari ${rab.length} RAB.`);
}

/**
 * Menautkan sebuah kategori ke akun kas departemennya.
 *
 * Setelah ditautkan, uang yang ditransfer ke akun itu dihitung sebagai
 * terpakai tanpa perlu diketik lagi — anggapannya uang yang sudah diserahkan
 * ke departemen pasti habis.
 */
export async function updateCategoryAccount(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get('id') ?? '');
  const cashAccountId = String(formData.get('cashAccountId') ?? '').trim() || null;

  const ada = await prisma.spendCategory.findUnique({ where: { id }, select: { label: true } });
  if (!ada) return fail('Kategori tidak ditemukan.');

  if (cashAccountId) {
    const akun = await prisma.account.findUnique({
      where: { id: cashAccountId },
      select: { code: true, name: true, isCash: true, isHeader: true, active: true },
    });
    if (!akun) return fail('Rekening tidak ditemukan.');
    // Akun non-kas tidak pernah menerima transfer, jadi menautkannya hanya
    // menghasilkan "terpakai nol" yang terbaca seperti departemen yang belum
    // belanja — kekeliruan yang tidak menampakkan dirinya sendiri.
    if (!akun.isCash || akun.isHeader || !akun.active) {
      return fail(`${akun.code} ${akun.name} bukan akun kas aktif, jadi tidak akan pernah menerima transfer.`);
    }
    await prisma.spendCategory.update({ where: { id }, data: { cashAccountId } });
    segarkanRencanaKas();
    return ok(`${ada.label} ditautkan ke ${akun.code} ${akun.name}. Transfer ke rekening itu kini dihitung sebagai terpakai.`);
  }

  await prisma.spendCategory.update({ where: { id }, data: { cashAccountId: null } });
  segarkanRencanaKas();
  return ok(`Tautan rekening ${ada.label} dilepas. Terpakai kembali diketik manual.`);
}

/**
 * Menautkan jatah sebuah kategori ke RAB bulan yang sama.
 *
 * Yang ditaut adalah JENIS RAB-nya, bukan satu RAB tertentu: rencana kas ini
 * satu untuk segrup, jadi yang dipakai jumlah seluruh cabang. Selama jatahnya
 * sudah pernah diketik, tautan ini belum mengubah apa pun — yang diketik
 * selalu menang, dan kosongkan jatahnya bila RAB yang hendak dipakai.
 */
export async function updateCategoryRab(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get('id') ?? '');
  const rabKind = String(formData.get('rabKind') ?? '').trim() || null;

  const ada = await prisma.spendCategory.findUnique({
    where: { id },
    select: { label: true, budget: true, plan: { select: { period: true } } },
  });
  if (!ada) return fail('Kategori tidak ditemukan.');

  if (rabKind === null) {
    await prisma.spendCategory.update({ where: { id }, data: { rabKind: null } });
    segarkanRencanaKas();
    // Jatah yang diketik tidak pernah dihapus saat ditautkan, jadi angka
    // sebelumnya langsung kembali.
    return ok(ada.budget !== null
      ? `Tautan RAB ${ada.label} dilepas. Jatahnya kembali ke angka yang diketik sebelumnya, ${formatRupiahShort(ada.budget)}.`
      : `Tautan RAB ${ada.label} dilepas. Jatahnya kembali dibagi menurut porsinya.`);
  }
  const jenis = await daftarJenisRab();
  if (!jenis.some((j) => j.code === rabKind)) return fail('Jenis RAB tidak dikenal.');

  const rab = await prisma.budget.findMany({
    where: { period: ada.plan.period, kind: rabKind },
    select: { lines: { select: { amount: true } }, itemLines: { select: { quantity: true, unitPrice: true } } },
  });
  const jumlah = rab.reduce((t, b) => t
    + b.itemLines.reduce((n, l) => n + l.quantity * l.unitPrice, 0)
    + b.lines.reduce((n, l) => n + l.amount, 0), 0);

  await prisma.spendCategory.update({ where: { id }, data: { rabKind } });
  segarkanRencanaKas();

  const nama = namaJenis(jenis, rabKind);
  if (rab.length === 0) {
    return ok(`${ada.label} ditautkan ke RAB ${nama}, tetapi bulan ${ada.plan.period} belum punya RAB jenis itu. `
      + 'Jatahnya ikut begitu RAB-nya dibuat.');
  }
  // Jatah yang pernah diketik disebut bila berbeda, karena angka di layar akan
  // berubah seketika dan penyebabnya harus jelas — bukan terbaca seperti data
  // yang hilang. Angkanya sendiri tidak dihapus: melepas tautannya mengembalikan
  // jatah itu apa adanya.
  if (ada.budget !== null && ada.budget !== jumlah) {
    return ok(`${ada.label} memakai jumlah RAB ${nama} bulan ini: ${formatRupiahShort(jumlah)} `
      + `dari ${rab.length} RAB. Jatah yang diketik sebelumnya (${formatRupiahShort(ada.budget)}) `
      + 'tidak lagi dipakai, tetapi tetap tersimpan bila tautannya dilepas.');
  }
  return ok(`${ada.label} memakai jumlah RAB ${nama} bulan ini: ${formatRupiahShort(jumlah)} dari ${rab.length} RAB.`);
}

export async function deleteCategory(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get('id') ?? '');
  const ada = await prisma.spendCategory.findUnique({ where: { id }, select: { id: true } });
  if (!ada) return fail('Kategori tidak ditemukan.');
  await prisma.spendCategory.delete({ where: { id } });
  segarkanRencanaKas();
  return ok('Kategori dihapus.');
}

export async function deleteCashPlan(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get('id') ?? '');
  const plan = await prisma.cashPlan.findUnique({ where: { id }, select: { period: true } });
  if (!plan) return fail('Rencana kas tidak ditemukan.');
  await prisma.cashPlan.delete({ where: { id } });
  segarkanRencanaKas();
  redirect('/rencana-kas');
}

export async function saveAssumptions(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get('id') ?? '');
  const plan = await prisma.cashPlan.findUnique({ where: { id }, select: { id: true } });
  if (!plan) return fail('Rencana kas tidak ditemukan.');

  const monthlyOutflow = angkaAtauNull(formData, 'monthlyOutflow');
  const salaryNeed = angkaAtauNull(formData, 'salaryNeed');
  if ((monthlyOutflow ?? 0) < 0 || (salaryNeed ?? 0) < 0) return fail('Angka tidak boleh negatif.');

  await prisma.cashPlan.update({ where: { id }, data: { monthlyOutflow, salaryNeed } });
  segarkanRencanaKas();
  return ok('Asumsi bulanan disimpan.');
}

export async function saveSpend(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const planId = String(formData.get('planId') ?? '');
  const categoryId = String(formData.get('categoryId') ?? '');
  const mode = String(formData.get('mode') ?? 'TAMBAH');
  const tanggalTeks = String(formData.get('date') ?? '');
  const amount = angka(formData, 'amount');

  if (!categoryId) return fail('Kategori wajib dipilih.');
  if (!['TAMBAH', 'SETEL'].includes(mode)) return fail('Cara pencatatan tidak dikenal.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(tanggalTeks)) return fail('Tanggal wajib diisi.');
  // SETEL boleh nol — itulah cara mengosongkan hitungan belanja sebuah kategori.
  if (!Number.isFinite(amount) || amount < 0) return fail('Nominal tidak boleh negatif.');
  if (mode === 'TAMBAH' && amount === 0) return fail('Nominal harus lebih dari nol.');

  const [plan, kategori, posisi] = await Promise.all([
    prisma.cashPlan.findUnique({ where: { id: planId }, select: { period: true } }),
    prisma.spendCategory.findUnique({ where: { id: categoryId }, select: { planId: true } }),
    prisma.cashCheckpoint.findFirst({
      where: { planId }, orderBy: { date: 'desc' }, select: { date: true },
    }),
  ]);
  if (!plan) return fail('Rencana kas tidak ditemukan.');
  if (!kategori || kategori.planId !== planId) return fail('Kategori bukan milik rencana ini.');

  const date = parseDate(tanggalTeks);
  if (toPeriod(date) !== plan.period) return fail(`Tanggal harus berada di bulan ${plan.period}.`);

  await prisma.spendEntry.create({
    data: { planId, categoryId, date, amount, mode, notes: String(formData.get('notes') ?? '').trim() || null },
  });
  segarkanRencanaKas();

  const pesan = mode === 'SETEL' ? 'Total belanja disetel ulang.' : 'Belanja ditambahkan.';
  const catatan: string[] = [];

  // Laporan dilipat menurut tanggal kejadiannya, bukan urutan pengetikan, dan
  // SETEL mengganti seluruh total pada titik itu. Jadi laporan yang diketik
  // belakangan tetapi bertanggal lebih lama akan tertimpa oleh SETEL yang
  // tanggalnya lebih baru — dan sama sekali tidak mengubah angkanya. Itu
  // keadaan yang paling sering terjadi saat membetulkan salah ketik, dan tanpa
  // diberitahu yang terlihat hanyalah pesan berhasil di samping angka yang
  // tidak bergerak.
  const penimpa = await prisma.spendEntry.findFirst({
    where: { categoryId, mode: 'SETEL', date: { gt: date } },
    orderBy: { date: 'asc' },
    select: { date: true },
  });
  if (penimpa) {
    catatan.push(
      `Tetapi di kategori ini ada laporan "setel ulang" bertanggal lebih baru `
      + `(${formatTanggal(penimpa.date)}), dan itulah yang menentukan totalnya — angka ini `
      + 'tidak mengubahnya. Hapus laporan yang lebih baru itu di tabel Laporan belanja bila '
      + 'yang ini yang benar.',
    );
  }

  // Belanja yang tanggalnya tidak melewati posisi kas dianggap sudah termasuk
  // dalam saldo yang dilaporkan, jadi ia tidak menggerakkan plafon kas.
  if (posisi && date.getTime() <= posisi.date.getTime()) {
    catatan.push(
      `Tanggalnya juga tidak melewati posisi kas terakhir (${formatTanggal(posisi.date)}), jadi `
      + 'belanja ini dianggap sudah termasuk dalam saldo yang dilaporkan dan tidak mengurangi '
      + 'angka boleh belanja lagi.',
    );
  }

  if (catatan.length === 0) return ok(pesan);
  return { ok: true, warn: true, message: `${pesan} ${catatan.join(' ')}` };
}

export async function deleteSpend(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get('id') ?? '');
  const ada = await prisma.spendEntry.findUnique({ where: { id }, select: { id: true } });
  if (!ada) return fail('Laporan belanja tidak ditemukan.');
  await prisma.spendEntry.delete({ where: { id } });
  segarkanRencanaKas();
  return ok('Laporan belanja dihapus.');
}

/* ------------------------------------------------------------------ */
/* Target margin tiap skenario                                         */
/* ------------------------------------------------------------------ */

function segarkanTarget() {
  revalidatePath('/target-margin');
  revalidatePath('/rencana-kas');
}

export async function simpanTargetMargin(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const tanpaHak = await tolakTanpaHak(hakMaster('target_margin', 'ubah'));
  if (tanpaHak) return fail(tanpaHak);
  const month = Number(String(formData.get('month') ?? ''));
  if (!Number.isInteger(month) || month < 1 || month > 12) return fail('Bulan tidak dikenal.');

  const angka: number[] = [];
  for (const sk of SKENARIO_URUT) {
    const mentah = String(formData.get(`margin-${sk}`) ?? '').trim().replace(',', '.');
    if (mentah === '') {
      return fail(`Target ${NAMA_SKENARIO[sk]} belum diisi. Ketiganya dipakai bersama — satu yang `
        + 'kosong membuat penggolongan bulan itu tidak bisa dihitung.');
    }
    const n = Number(mentah);
    if (!Number.isFinite(n)) return fail(`Target ${NAMA_SKENARIO[sk]} harus berupa angka.`);
    if (n >= 100) {
      return fail(`Target ${NAMA_SKENARIO[sk]} 100% berarti seluruh uang masuk tersisa tanpa ada `
        + 'yang dibelanjakan. Isi angka di bawah 100.');
    }
    angka.push(Math.round(n * 100) / 100);
  }

  // Urutan yang terbalik hampir selalu salah ketik. Menukarnya diam-diam akan
  // menyembunyikan salah ketik itu sampai angkanya dipakai mengambil keputusan.
  const [pesimis, normal, optimis] = angka;
  if (!(pesimis < normal && normal < optimis)) {
    return fail('Ketiganya harus berurut naik: pesimis paling rendah, optimis paling tinggi. '
      + `Yang terisi sekarang ${pesimis}% / ${normal}% / ${optimis}%.`);
  }

  const data = { pesimis, normal, optimis };
  await prisma.monthMarginTarget.upsert({ where: { month }, update: data, create: { month, ...data } });
  segarkanTarget();
  return ok(`Target ${NAMA_BULAN[month - 1]} disimpan: ${pesimis}% / ${normal}% / ${optimis}%.`);
}

/**
 * Menyalin target sebuah bulan ke seluruh bulan lain.
 *
 * Tiga puluh enam angka yang diketik satu per satu hampir pasti berakhir
 * dengan beberapa bulan yang terlewat, dan bulan yang terlewat berhenti
 * menghasilkan target sama sekali. Yang berbeda tinggal disesuaikan sesudahnya.
 */
export async function salinTargetMarginKeSemua(
  _prev: ActionState, formData: FormData,
): Promise<ActionState> {
  const tanpaHak = await tolakTanpaHak(hakMaster('target_margin', 'ubah'));
  if (tanpaHak) return fail(tanpaHak);
  const month = Number(String(formData.get('month') ?? ''));
  if (!Number.isInteger(month) || month < 1 || month > 12) return fail('Bulan tidak dikenal.');

  const sumber = await prisma.monthMarginTarget.findUnique({ where: { month } });
  if (!sumber) return fail(`${NAMA_BULAN[month - 1]} belum punya target untuk disalin.`);

  const data = { pesimis: sumber.pesimis, normal: sumber.normal, optimis: sumber.optimis };
  await prisma.$transaction(
    Array.from({ length: 12 }, (_, i) => i + 1).map((m) => prisma.monthMarginTarget.upsert({
      where: { month: m }, update: data, create: { month: m, ...data },
    })),
  );
  segarkanTarget();
  return ok(`Target ${NAMA_BULAN[month - 1]} disalin ke seluruh dua belas bulan. `
    + 'Sesuaikan bulan yang memang berbeda.');
}

export async function hapusTargetMargin(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const tanpaHak = await tolakTanpaHak(hakMaster('target_margin', 'hapus'));
  if (tanpaHak) return fail(tanpaHak);
  const month = Number(String(formData.get('month') ?? ''));
  if (!Number.isInteger(month) || month < 1 || month > 12) return fail('Bulan tidak dikenal.');
  await prisma.monthMarginTarget.deleteMany({ where: { month } });
  segarkanTarget();
  return ok(`Target ${NAMA_BULAN[month - 1]} dikosongkan — bulan itu kembali tanpa target.`);
}

export async function simpanNonOperasi(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get('id') ?? '');
  const mentah = String(formData.get('nonOperatingOutflow') ?? '').replace(/[^\d.-]/g, '');
  const nilai = mentah === '' ? null : round(Number(mentah));
  if (nilai !== null && (!Number.isFinite(nilai) || nilai < 0)) {
    return fail('Uang keluar bukan operasi tidak boleh negatif.');
  }
  const plan = await prisma.cashPlan.findUnique({ where: { id }, select: { id: true } });
  if (!plan) return fail('Rencana kas tidak ditemukan.');

  await prisma.cashPlan.update({ where: { id }, data: { nonOperatingOutflow: nilai } });
  revalidatePath('/rencana-kas');
  return ok(nilai === null
    ? 'Dikosongkan — kembali memakai usulan dari jurnal.'
    : 'Uang keluar bukan operasi disimpan.');
}

/* ------------------------------------------------------------------ */
/* Musim                                                               */
/* ------------------------------------------------------------------ */

function segarkanMusim() {
  revalidatePath('/musim');
  revalidatePath('/rencana-kas');
}

/** Mengisi daftar musim pertama kali, agar menunya tidak dibuka dalam keadaan kosong. */
export async function seedSeasons(_prev: ActionState, _formData: FormData): Promise<ActionState> {
  const tanpaHak = await tolakTanpaHak(hakMaster('musim', 'tambah'));
  if (tanpaHak) return fail(tanpaHak);
  const ada = await prisma.season.count();
  if (ada > 0) return fail('Daftar musim sudah terisi.');

  await prisma.season.createMany({
    data: MUSIM_BAWAAN.map((m) => ({ code: m.code, name: m.name, delta: m.delta, sort: m.sort })),
  });
  segarkanMusim();
  return ok(`${MUSIM_BAWAAN.length} musim bawaan ditambahkan. Sesuaikan persennya, lalu tentukan musim tiap bulan.`);
}

export async function saveSeason(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get('id') ?? '');
  const tanpaHak = await tolakTanpaHak(hakMaster('musim', id ? 'ubah' : 'tambah'));
  if (tanpaHak) return fail(tanpaHak);
  const code = String(formData.get('code') ?? '').trim().toUpperCase();
  const name = String(formData.get('name') ?? '').trim();
  const delta = Number(String(formData.get('delta') ?? '').replace(/[^\d.-]/g, ''));

  if (!code) return fail('Kode musim wajib diisi.');
  if (!/^[A-Z0-9_]+$/.test(code)) return fail('Kode hanya boleh huruf, angka, dan garis bawah.');
  if (!name) return fail('Nama musim wajib diisi.');
  if (!Number.isFinite(delta)) return fail('Persen harus berupa angka.');
  if (delta <= -100) return fail('Penurunan 100% atau lebih berarti pendapatan hilang sama sekali.');

  const kembar = await prisma.season.findUnique({ where: { code }, select: { id: true } });
  if (kembar && kembar.id !== id) return fail(`Kode ${code} sudah dipakai musim lain.`);

  if (id) {
    await prisma.season.update({ where: { id }, data: { code, name, delta } });
  } else {
    const jumlah = await prisma.season.count();
    await prisma.season.create({ data: { code, name, delta, sort: jumlah } });
  }
  segarkanMusim();
  return ok(id ? `Musim ${name} diperbarui.` : `Musim ${name} ditambahkan.`);
}

export async function deleteSeason(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const tanpaHak = await tolakTanpaHak(hakMaster('musim', 'hapus'));
  if (tanpaHak) return fail(tanpaHak);
  const id = String(formData.get('id') ?? '');
  const musim = await prisma.season.findUnique({
    where: { id },
    select: { name: true, _count: { select: { months: true } } },
  });
  if (!musim) return fail('Musim tidak ditemukan.');

  // Bulan yang memakainya ikut terhapus, dan bulan tanpa musim diperlakukan
  // sebagai acuan — diam-diam mengubah ramalan. Jadi disebutkan di depan.
  await prisma.season.delete({ where: { id } });
  segarkanMusim();
  return ok(
    musim._count.months > 0
      ? `Musim ${musim.name} dihapus; ${musim._count.months} bulan kini belum punya musim.`
      : `Musim ${musim.name} dihapus.`,
  );
}

/** Menetapkan musim sebuah bulan kalender. Kosong berarti bulan itu dilepas. */
export async function setSeasonMonth(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const tanpaHak = await tolakTanpaHak(hakMaster('musim', 'ubah'));
  if (tanpaHak) return fail(tanpaHak);
  const month = Number(formData.get('month'));
  const seasonId = String(formData.get('seasonId') ?? '');

  if (!Number.isInteger(month) || month < 1 || month > 12) return fail('Bulan tidak dikenal.');

  if (!seasonId) {
    await prisma.seasonMonth.deleteMany({ where: { month } });
    segarkanMusim();
    return ok(`${NAMA_BULAN[month - 1]} dilepas dari musim mana pun.`);
  }

  const musim = await prisma.season.findUnique({ where: { id: seasonId }, select: { name: true } });
  if (!musim) return fail('Musim tidak ditemukan.');

  await prisma.seasonMonth.upsert({
    where: { month },
    update: { seasonId },
    create: { month, seasonId },
  });
  segarkanMusim();
  return ok(`${NAMA_BULAN[month - 1]} ditetapkan sebagai ${musim.name}.`);
}

/* ------------------------------------------------------------------ */
/* Rencana belanja                                                     */
/* ------------------------------------------------------------------ */

export async function savePurchase(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get('id') ?? '');
  const label = String(formData.get('label') ?? '').trim();
  const amount = angka(formData, 'amount');
  const cadence = String(formData.get('cadence') ?? 'MONTHLY');
  const instalments = Number(String(formData.get('instalments') ?? '1').replace(/[^\d]/g, ''));
  const tanggalTeks = String(formData.get('startDate') ?? '');

  if (!label) return fail('Nama rencana belanja wajib diisi.');
  if (!Number.isFinite(amount) || amount <= 0) return fail('Harga harus lebih dari nol.');
  if (!['WEEKLY', 'MONTHLY'].includes(cadence)) return fail('Jarak cicilan tidak dikenal.');
  if (!Number.isInteger(instalments) || instalments < 1 || instalments > MAKS_CICILAN) {
    return fail(`Jumlah cicilan harus antara 1 dan ${MAKS_CICILAN}.`);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(tanggalTeks)) return fail('Tanggal cicilan pertama wajib diisi.');

  const data = {
    label, amount, cadence, instalments, startDate: parseDate(tanggalTeks),
    notes: String(formData.get('notes') ?? '').trim() || null,
  };

  if (id) {
    const ada = await prisma.purchase.findUnique({ where: { id }, select: { status: true } });
    if (!ada) return fail('Rencana belanja tidak ditemukan.');
    if (ada.status === 'APPROVED') {
      return fail('Rencana yang sudah disetujui tidak bisa diubah. Kembalikan ke draf dulu.');
    }
    await prisma.purchase.update({ where: { id }, data });
  } else {
    await prisma.purchase.create({ data });
  }
  segarkanRencanaKas();
  return ok(id ? 'Rencana belanja diperbarui.' : `${label} disimpan sebagai draf.`);
}

export async function setPurchaseStatus(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get('id') ?? '');
  const status = String(formData.get('status') ?? '');
  if (!['DRAFT', 'APPROVED'].includes(status)) return fail('Status tidak dikenal.');

  const ada = await prisma.purchase.findUnique({ where: { id }, select: { label: true } });
  if (!ada) return fail('Rencana belanja tidak ditemukan.');

  await prisma.purchase.update({ where: { id }, data: { status } });
  segarkanRencanaKas();
  return ok(status === 'APPROVED'
    ? `${ada.label} disetujui — cicilannya mulai memotong anggaran.`
    : `${ada.label} dikembalikan ke draf; cicilannya tidak lagi memotong anggaran.`);
}

export async function deletePurchase(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get('id') ?? '');
  const ada = await prisma.purchase.findUnique({ where: { id }, select: { label: true } });
  if (!ada) return fail('Rencana belanja tidak ditemukan.');
  await prisma.purchase.delete({ where: { id } });
  segarkanRencanaKas();
  return ok(`${ada.label} dihapus.`);
}

/* ------------------------------------------------------------------ */
/* Kendaraan & kewajiban terjadwal                                     */
/* ------------------------------------------------------------------ */

function segarkanKewajiban() {
  revalidatePath('/kewajiban');
  revalidatePath('/kendaraan');
  revalidatePath('/rencana-kas');
}

const JENIS_KENDARAAN = ['MOBIL', 'MOTOR', 'LAINNYA'];

export async function saveVehicle(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get('id') ?? '');
  const tanpaHak = await tolakTanpaHak(hakMaster('kendaraan', id ? 'ubah' : 'tambah'));
  if (tanpaHak) return fail(tanpaHak);
  const plate = String(formData.get('plate') ?? '').trim().toUpperCase();
  const name = String(formData.get('name') ?? '').trim();
  const kind = String(formData.get('kind') ?? 'MOBIL');
  const unitId = String(formData.get('unitId') ?? '').trim() || null;
  const active = formData.get('active') !== 'off';

  if (!plate) return fail('Plat nomor wajib diisi.');
  if (!name) return fail('Nama kendaraan wajib diisi.');
  if (!JENIS_KENDARAAN.includes(kind)) return fail('Jenis kendaraan tidak dikenal.');

  const kembar = await prisma.vehicle.findUnique({ where: { plate }, select: { id: true } });
  if (kembar && kembar.id !== id) return fail(`Plat ${plate} sudah terdaftar.`);

  const data = {
    plate, name, kind, unitId, active,
    notes: String(formData.get('notes') ?? '').trim() || null,
  };

  if (id) {
    await prisma.vehicle.update({ where: { id }, data });
  } else {
    await prisma.vehicle.create({ data });
  }
  segarkanKewajiban();
  return ok(id ? `${plate} diperbarui.` : `${plate} ditambahkan.`);
}

export async function deleteVehicle(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const tanpaHak = await tolakTanpaHak(hakMaster('kendaraan', 'hapus'));
  if (tanpaHak) return fail(tanpaHak);
  const id = String(formData.get('id') ?? '');
  const ada = await prisma.vehicle.findUnique({
    where: { id },
    select: { plate: true, _count: { select: { obligations: true } } },
  });
  if (!ada) return fail('Kendaraan tidak ditemukan.');

  // Jadwal pajaknya ikut terhapus bersama riwayat pelunasannya, jadi
  // jumlahnya disebutkan di layar sebelum tombol ini ditekan.
  await prisma.vehicle.delete({ where: { id } });
  segarkanKewajiban();
  return ok(
    ada._count.obligations > 0
      ? `${ada.plate} dihapus beserta ${ada._count.obligations} jadwalnya.`
      : `${ada.plate} dihapus.`,
  );
}

export async function saveObligation(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get('id') ?? '');
  const tanpaHak = await tolakTanpaHak(hakMaster('kewajiban', id ? 'ubah' : 'tambah'));
  if (tanpaHak) return fail(tanpaHak);
  const label = String(formData.get('label') ?? '').trim();
  const amount = angka(formData, 'amount');
  const tanggalTeks = String(formData.get('dueDate') ?? '');
  const repeat = String(formData.get('repeat') ?? 'TAHUNAN');
  const repeatEvery = Number(String(formData.get('repeatEvery') ?? '1').replace(/[^\d]/g, ''));
  const vehicleId = String(formData.get('vehicleId') ?? '').trim() || null;

  if (!label) return fail('Nama kewajiban wajib diisi.');
  if (!Number.isFinite(amount) || amount <= 0) return fail('Nominal harus lebih dari nol.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(tanggalTeks)) return fail('Tanggal jatuh tempo wajib diisi.');
  if (!PENGULANGAN.some((p) => p.nilai === repeat)) return fail('Pengulangan tidak dikenal.');
  if (repeat !== 'SEKALI' && (!Number.isInteger(repeatEvery) || repeatEvery < 1 || repeatEvery > 60)) {
    return fail('Langkah pengulangan harus antara 1 dan 60.');
  }

  const data = {
    label,
    amount,
    dueDate: parseDate(tanggalTeks),
    repeat,
    repeatEvery: repeat === 'SEKALI' ? 1 : repeatEvery,
    vehicleId,
    notes: String(formData.get('notes') ?? '').trim() || null,
  };

  if (id) {
    const ada = await prisma.scheduledObligation.findUnique({ where: { id }, select: { id: true } });
    if (!ada) return fail('Kewajiban tidak ditemukan.');
    await prisma.scheduledObligation.update({ where: { id }, data });
  } else {
    await prisma.scheduledObligation.create({ data });
  }
  segarkanKewajiban();
  return ok(id ? `${label} diperbarui.` : `${label} ditambahkan.`);
}

export async function setObligationActive(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const tanpaHak = await tolakTanpaHak(hakMaster('kewajiban', 'ubah'));
  if (tanpaHak) return fail(tanpaHak);
  const id = String(formData.get('id') ?? '');
  const active = String(formData.get('active') ?? '') === 'true';
  const ada = await prisma.scheduledObligation.findUnique({ where: { id }, select: { label: true } });
  if (!ada) return fail('Kewajiban tidak ditemukan.');

  await prisma.scheduledObligation.update({ where: { id }, data: { active } });
  segarkanKewajiban();
  return ok(active
    ? `${ada.label} diaktifkan kembali dan ikut lagi di ramalan.`
    : `${ada.label} dinonaktifkan; tidak lagi memukul ramalan.`);
}

export async function deleteObligation(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const tanpaHak = await tolakTanpaHak(hakMaster('kewajiban', 'hapus'));
  if (tanpaHak) return fail(tanpaHak);
  const id = String(formData.get('id') ?? '');
  const ada = await prisma.scheduledObligation.findUnique({
    where: { id },
    select: { label: true, _count: { select: { payments: true } } },
  });
  if (!ada) return fail('Kewajiban tidak ditemukan.');

  await prisma.scheduledObligation.delete({ where: { id } });
  segarkanKewajiban();
  return ok(
    ada._count.payments > 0
      ? `${ada.label} dihapus beserta ${ada._count.payments} riwayat pelunasannya.`
      : `${ada.label} dihapus.`,
  );
}

/**
 * Menandai satu jatuh tempo sudah dibayar.
 *
 * Nominal sebenarnya dicatat, bukan nominal perkiraan: pajak naik sedikit tiap
 * tahun, dan angka tahun lalu adalah tebakan terbaik untuk tahun depan.
 */
export async function payObligation(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const tanpaHak = await tolakTanpaHak(hakMaster('kewajiban', 'ubah'));
  if (tanpaHak) return fail(tanpaHak);
  const id = String(formData.get('id') ?? '');
  const dueTeks = String(formData.get('dueDate') ?? '');
  const paidTeks = String(formData.get('paidDate') ?? '');
  const amount = angka(formData, 'amount');

  const row = await prisma.scheduledObligation.findUnique({ where: { id } });
  if (!row) return fail('Kewajiban tidak ditemukan.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueTeks)) return fail('Jatuh tempo yang dibayar tidak dikenal.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(paidTeks)) return fail('Tanggal pembayaran wajib diisi.');
  if (!Number.isFinite(amount) || amount <= 0) return fail('Nominal pembayaran harus lebih dari nol.');

  const dueDate = parseDate(dueTeks);
  await prisma.$transaction([
    prisma.obligationPayment.create({
      data: { obligationId: id, dueDate, paidDate: parseDate(paidTeks), amount },
    }),
    prisma.scheduledObligation.update({ where: { id }, data: { paidUntil: dueDate } }),
  ]);

  const lanjutan = setelahDilunasi(
    {
      label: row.label, amount: row.amount, dueDate: row.dueDate,
      repeat: row.repeat as Pengulangan, repeatEvery: row.repeatEvery,
      active: row.active, paidUntil: dueDate,
    },
    dueDate,
  );
  segarkanKewajiban();
  return ok(lanjutan
    ? `${row.label} dicatat lunas. Jatuh tempo berikutnya ${formatTanggal(lanjutan)}.`
    : `${row.label} dicatat lunas dan sudah tidak berulang lagi.`);
}

/** Membatalkan pelunasan terakhir, mis. salah tanggal atau salah nominal. */
export async function unpayObligation(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const tanpaHak = await tolakTanpaHak(hakMaster('kewajiban', 'ubah'));
  if (tanpaHak) return fail(tanpaHak);
  const id = String(formData.get('id') ?? '');
  const row = await prisma.scheduledObligation.findUnique({
    where: { id },
    select: { label: true, payments: { orderBy: { dueDate: 'desc' }, take: 2 } },
  });
  if (!row) return fail('Kewajiban tidak ditemukan.');
  const [terakhir, sebelumnya] = row.payments;
  if (!terakhir) return fail('Belum ada pelunasan yang bisa dibatalkan.');

  await prisma.$transaction([
    prisma.obligationPayment.delete({ where: { id: terakhir.id } }),
    prisma.scheduledObligation.update({
      where: { id },
      data: { paidUntil: sebelumnya?.dueDate ?? null },
    }),
  ]);
  segarkanKewajiban();
  return ok(`Pelunasan ${row.label} ${formatTanggal(terakhir.dueDate)} dibatalkan.`);
}

/* ------------------------------------------------------------------ */
/* Masuk dan keluar                                                    */
/* ------------------------------------------------------------------ */

/**
 * Memeriksa kata sandi lalu memasang kuki sesi.
 *
 * Pesan gagalnya sengaja sama untuk "pengguna tidak ada" dan "kata sandi
 * salah": membedakan keduanya memberi tahu penebak bahwa sebuah nama pengguna
 * memang ada, dan itu separuh pekerjaannya.
 */
export async function masuk(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const username = String(formData.get('username') ?? '').trim().toLowerCase();
  const password = String(formData.get('password') ?? '');
  const lanjut = String(formData.get('lanjut') ?? '/');

  if (!username || !password) return fail('Nama pengguna dan kata sandi wajib diisi.');

  // Alamat asal dibaca dari header yang dipasang reverse proxy. Bila tidak ada
  // (mis. dijalankan langsung di komputer sendiri), seluruh percobaan dihitung
  // sebagai satu asal — lebih ketat, bukan lebih longgar.
  const alamat = (await headers()).get('x-forwarded-for')?.split(',')[0].trim() || 'lokal';
  const terkunci = sisaKunci(alamat);
  if (terkunci > 0) {
    return fail(`Terlalu banyak percobaan. Coba lagi ${terkunci} menit lagi.`);
  }

  const user = await prisma.user.findUnique({ where: { username } });
  const cocok = user && user.active && await cocokKataSandi(password, user.password);
  if (!user || !cocok) {
    catatGagal(alamat);
    return fail('Nama pengguna atau kata sandi salah.');
  }

  lupakan(alamat);
  await prisma.user.update({ where: { id: user.id }, data: { lastLogin: new Date() } });

  (await cookies()).set({
    name: NAMA_KUKI,
    value: await buatToken({ id: user.id, username: user.username, name: user.name }),
    httpOnly: true,
    sameSite: 'lax',
    // Di belakang HTTPS kuki ditandai secure; saat dikembangkan di localhost
    // tanda itu justru membuat kukinya tidak pernah tersimpan.
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: UMUR_SESI_HARI * 86_400,
  });

  // Hanya alamat di dalam aplikasi ini, supaya "?lanjut=" tidak bisa dipakai
  // mengarahkan orang ke situs lain sesudah masuk.
  redirect(lanjut.startsWith('/') && !lanjut.startsWith('//') ? lanjut : '/');
}

export async function keluar(): Promise<void> {
  (await cookies()).delete(NAMA_KUKI);
  redirect('/masuk');
}

/* ---------------------------------------------------------------------------
 * Pengguna
 *
 * Selama belum ada pembedaan hak akses, siapa pun yang sudah masuk bisa
 * membuat akun baru untuk siapa saja. Itu keputusan yang diambil sadar demi
 * kemudahan menambah orang, dan disebut di layar supaya tidak terlupa.
 *
 * Yang tetap dijaga: jangan sampai ada yang mengunci dirinya sendiri atau
 * mengunci semua orang. Memulihkannya hanya bisa lewat baris perintah di
 * server, dan itu justru saat orangnya paling tidak bisa masuk.
 * ------------------------------------------------------------------------ */

/** Kata sandi acak yang masih bisa dibacakan lewat telepon. */
function sandiAcak(): string {
  return randomBytes(9).toString('base64url').replace(/[-_]/g, 'x');
}

/** Huruf kecil, angka, titik, garis bawah dan strip. Tanpa spasi. */
const POLA_USERNAME = /^[a-z0-9][a-z0-9._-]{2,31}$/;

function periksaSandi(sandi: string, ulangi: string | null): string | null {
  if (sandi.length < 8) return 'Kata sandi minimal 8 karakter.';
  if (ulangi !== null && sandi !== ulangi) return 'Ketikan ulang kata sandinya tidak sama.';
  return null;
}

export async function tambahPengguna(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const tanpaHak = await tolakTanpaHak(hakMaster('pengguna', 'tambah'));
  if (tanpaHak) return fail(tanpaHak);
  const sesi = await sesiSekarang();
  if (!sesi) return fail('Sesi berakhir. Muat ulang halaman lalu masuk kembali.');

  const username = String(formData.get('username') ?? '').trim().toLowerCase();
  const name = String(formData.get('name') ?? '').trim();
  const diketik = String(formData.get('password') ?? '');

  if (!name) return fail('Nama lengkap wajib diisi.');
  if (!POLA_USERNAME.test(username)) {
    return fail('Nama pengguna: 3–32 karakter, huruf kecil/angka/titik/garis bawah/strip, '
      + 'diawali huruf atau angka, tanpa spasi.');
  }
  if (await prisma.user.findUnique({ where: { username }, select: { id: true } })) {
    return fail(`Nama pengguna "${username}" sudah dipakai.`);
  }

  // Dikosongkan berarti dibuatkan — lebih aman daripada kata sandi seadanya
  // yang diketik buru-buru, dan penggunanya tetap bisa menggantinya sendiri.
  const sandi = diketik || sandiAcak();
  const salah = periksaSandi(sandi, diketik ? String(formData.get('ulangi') ?? '') : null);
  if (salah) return fail(salah);

  const levelId = String(formData.get('levelId') ?? '') || null;
  if (levelId && !(await prisma.userLevel.findUnique({ where: { id: levelId }, select: { id: true } }))) {
    return fail('User level tidak ditemukan.');
  }
  await prisma.user.create({ data: { username, name, levelId, password: await sidikKataSandi(sandi) } });
  revalidatePath('/pengguna');

  return ok(
    diketik
      ? `Pengguna ${username} dibuat.`
      : `Pengguna ${username} dibuat. Kata sandinya: ${sandi} — catat sekarang, tidak akan ditampilkan lagi.`,
  );
}

export async function setelSandiPengguna(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const tanpaHak = await tolakTanpaHak(hakMaster('pengguna', 'ubah'));
  if (tanpaHak) return fail(tanpaHak);
  const sesi = await sesiSekarang();
  if (!sesi) return fail('Sesi berakhir. Muat ulang halaman lalu masuk kembali.');

  const id = String(formData.get('id') ?? '');
  const user = await prisma.user.findUnique({ where: { id }, select: { username: true } });
  if (!user) return fail('Pengguna tidak ditemukan.');

  const sandi = sandiAcak();
  await prisma.user.update({ where: { id }, data: { password: await sidikKataSandi(sandi) } });
  revalidatePath('/pengguna');
  return ok(`Kata sandi ${user.username} diganti menjadi: ${sandi} — catat sekarang, tidak akan ditampilkan lagi.`);
}

export async function setelAktifPengguna(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const sesi = await sesiSekarang();
  if (!sesi) return fail('Sesi berakhir. Muat ulang halaman lalu masuk kembali.');

  const id = String(formData.get('id') ?? '');
  const aktif = String(formData.get('aktif') ?? '') === 'true';
  // Menonaktifkan = "hapus" pengguna (akun tidak pernah dihapus); mengaktifkan lagi = ubah.
  const tanpaHak = await tolakTanpaHak(hakMaster('pengguna', aktif ? 'ubah' : 'hapus'));
  if (tanpaHak) return fail(tanpaHak);

  const user = await prisma.user.findUnique({ where: { id }, select: { username: true, active: true } });
  if (!user) return fail('Pengguna tidak ditemukan.');

  if (!aktif) {
    // Mematikan akun sendiri memutus sesi yang sedang berjalan, dan yang
    // melakukannya langsung kehilangan jalan untuk membatalkannya.
    if (id === sesi.id) return fail('Tidak bisa menonaktifkan akun Anda sendiri.');

    // Akun aktif terakhir: mematikannya mengunci semua orang, dan memulihkannya
    // hanya bisa lewat baris perintah di server.
    const aktifLain = await prisma.user.count({ where: { active: true, NOT: { id } } });
    if (aktifLain === 0) {
      return fail('Ini satu-satunya akun yang masih aktif. Mematikannya akan mengunci semua orang '
        + 'dari sistem, dan hanya bisa dipulihkan lewat baris perintah di server.');
    }
    const kunci = await cekPengelolaTersisa((u) => (u.id === id ? { ...u, active: false } : u));
    if (kunci) return fail(kunci);
  }

  await prisma.user.update({ where: { id }, data: { active: aktif } });
  revalidatePath('/pengguna');
  return ok(`${user.username} ${aktif ? 'diaktifkan' : 'dinonaktifkan'}.`);
}

/** Mengganti kata sandi sendiri. */
export async function gantiKataSandi(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const sesi = await sesiSekarang();
  if (!sesi) return fail('Sesi berakhir. Muat ulang halaman lalu masuk kembali.');

  const lama = String(formData.get('lama') ?? '');
  const baru = String(formData.get('baru') ?? '');
  const ulangi = String(formData.get('ulangi') ?? '');

  if (baru.length < 8) return fail('Kata sandi baru minimal 8 karakter.');
  if (baru !== ulangi) return fail('Ketikan ulang kata sandi barunya tidak sama.');

  const user = await prisma.user.findUnique({ where: { id: sesi.id } });
  if (!user || !(await cocokKataSandi(lama, user.password))) return fail('Kata sandi lama salah.');

  await prisma.user.update({ where: { id: user.id }, data: { password: await sidikKataSandi(baru) } });
  return ok('Kata sandi diperbarui.');
}

/* ---------------------------------------------------------------------------
 * Master barang: satuan, kategori, sub kategori, dan itemnya sendiri
 *
 * Kategori mengunci identitas item — kode dan nama boleh berulang asal
 * kategorinya berbeda. Itu disengaja: semen untuk operasional dan semen untuk
 * proyek dibebankan ke akun berbeda, jadi keduanya item tersendiri.
 *
 * Yang masih dipakai tidak dihapus melainkan dinonaktifkan. Menghapus master
 * yang sudah dirujuk akan membuat baris RAB kehilangan barangnya, dan
 * kehilangan itu tidak menampakkan diri sampai laporannya dibaca.
 * ------------------------------------------------------------------------ */

// Keempat halaman saling menampilkan hitungan yang lain — daftar barang
// menyebut jumlah kategorinya, kategori menyebut jumlah barangnya — jadi
// satu perubahan di mana pun membuat yang lain ikut usang.
const segarkanBarang = () => {
  revalidatePath('/logistik/barang');
  revalidatePath('/logistik/kategori');
  revalidatePath('/logistik/sub-kategori');
  revalidatePath('/logistik/satuan');
};

/** Nama kolom yang bentrok pada galat keunikan Prisma. */
function kolomKembar(e: unknown): string[] | null {
  const kode = (e as { code?: string })?.code;
  if (kode !== 'P2002') return null;
  const target = (e as { meta?: { target?: unknown } })?.meta?.target;
  return Array.isArray(target) ? target.map(String) : [];
}

export async function simpanSatuan(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get('id') ?? '');
  const code = normalKode(String(formData.get('code') ?? ''));
  const name = normalNama(String(formData.get('name') ?? ''));
  if (!code) return fail('Kode satuan wajib diisi, mis. KG atau PCS.');
  if (!name) return fail('Nama satuan wajib diisi.');

  try {
    if (id) await prisma.itemUnit.update({ where: { id }, data: { code, name } });
    else await prisma.itemUnit.create({ data: { code, name } });
  } catch (e) {
    if (kolomKembar(e)) return fail(`Satuan dengan kode "${code}" sudah ada.`);
    throw e;
  }
  segarkanBarang();
  return ok(`Satuan ${code} ${id ? 'diperbarui' : 'disimpan'}.`);
}

export async function hapusSatuan(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get('id') ?? '');
  const dipakai = await prisma.item.count({ where: { unitId: id } });
  if (dipakai > 0) {
    return fail(`Satuan ini dipakai ${dipakai} barang, jadi tidak bisa dihapus. `
      + 'Ubah satuan barang-barang itu lebih dulu bila memang hendak dibuang.');
  }
  await prisma.itemUnit.delete({ where: { id } });
  segarkanBarang();
  return ok('Satuan dihapus.');
}

export async function simpanKategoriBarang(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get('id') ?? '');
  const code = normalKode(String(formData.get('code') ?? ''));
  const name = normalNama(String(formData.get('name') ?? ''));
  if (!code) return fail('Kode kategori wajib diisi, mis. OPEX atau PROYEK.');
  if (!name) return fail('Nama kategori wajib diisi.');

  try {
    if (id) await prisma.itemCategory.update({ where: { id }, data: { code, name } });
    else await prisma.itemCategory.create({ data: { code, name } });
  } catch (e) {
    if (kolomKembar(e)) return fail(`Kategori dengan kode "${code}" sudah ada.`);
    throw e;
  }
  segarkanBarang();
  return ok(`Kategori ${code} ${id ? 'diperbarui' : 'disimpan'}.`);
}

export async function hapusKategoriBarang(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get('id') ?? '');
  const [barang, sub] = await Promise.all([
    prisma.item.count({ where: { categoryId: id } }),
    prisma.itemSubCategory.count({ where: { categoryId: id } }),
  ]);
  if (barang > 0) {
    return fail(`Kategori ini memuat ${barang} barang. Menghapusnya akan membuat barang-barang itu `
      + 'kehilangan kategori yang justru menentukan keunikan kodenya.');
  }
  if (sub > 0) return fail(`Kategori ini punya ${sub} sub kategori. Hapus sub kategorinya lebih dulu.`);
  await prisma.itemCategory.delete({ where: { id } });
  segarkanBarang();
  return ok('Kategori dihapus.');
}

export async function simpanSubKategori(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get('id') ?? '');
  const categoryId = String(formData.get('categoryId') ?? '');
  const code = normalKode(String(formData.get('code') ?? ''));
  const name = normalNama(String(formData.get('name') ?? ''));
  if (!categoryId) return fail('Sub kategori harus berada di dalam sebuah kategori.');
  if (!code) return fail('Kode sub kategori wajib diisi.');
  if (!name) return fail('Nama sub kategori wajib diisi.');

  try {
    if (id) await prisma.itemSubCategory.update({ where: { id }, data: { categoryId, code, name } });
    else await prisma.itemSubCategory.create({ data: { categoryId, code, name } });
  } catch (e) {
    if (kolomKembar(e)) return fail(`Kode "${code}" sudah dipakai di kategori yang sama.`);
    throw e;
  }
  segarkanBarang();
  return ok(`Sub kategori ${code} ${id ? 'diperbarui' : 'disimpan'}.`);
}

export async function hapusSubKategori(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get('id') ?? '');
  const dipakai = await prisma.item.count({ where: { subCategoryId: id } });
  if (dipakai > 0) {
    return fail(`Sub kategori ini dipakai ${dipakai} barang. Pindahkan barang-barang itu ke sub kategori lain dulu.`);
  }
  await prisma.itemSubCategory.delete({ where: { id } });
  segarkanBarang();
  return ok('Sub kategori dihapus.');
}

/* ---------------------------------------------------------------------------
 * Tambah cepat dari formulir barang.
 *
 * Kategori, sub kategori dan satuan kadang baru ketahuan belum ada justru saat
 * sebuah barang hendak didaftarkan. Menyuruh orang pindah halaman, membuatnya
 * di sana, lalu kembali dan mengisi ulang seluruh formulir adalah cara yang
 * paling pasti membuat isian yang sudah diketik hilang.
 *
 * Ketiganya memakai ulang aksi yang sama persis dengan menunya masing-masing —
 * pemeriksaan dan pesan galatnya tidak digandakan — lalu membaca kembali baris
 * yang baru dibuat supaya pemanggilnya bisa langsung memilihnya. Tanpa
 * pengembalian itu, yang baru dibuat harus dicari sendiri di daftar yang baru
 * saja bertambah.
 * ------------------------------------------------------------------------ */

export type PilihanBaru =
  | { ok: true; item: { id: string; code: string; name: string } }
  | { ok: false; message: string };

function formulir(isi: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(isi)) fd.set(k, v);
  return fd;
}

export async function buatSatuanCepat(code: string, name: string): Promise<PilihanBaru> {
  const hasil = await simpanSatuan(empty, formulir({ code, name }));
  if (!hasil.ok) return { ok: false, message: hasil.message };
  const item = await prisma.itemUnit.findUnique({
    where: { code: normalKode(code) },
    select: { id: true, code: true, name: true },
  });
  return item ? { ok: true, item } : { ok: false, message: 'Satuan tersimpan tetapi tidak terbaca kembali.' };
}

export async function buatKategoriCepat(code: string, name: string): Promise<PilihanBaru> {
  const hasil = await simpanKategoriBarang(empty, formulir({ code, name }));
  if (!hasil.ok) return { ok: false, message: hasil.message };
  const item = await prisma.itemCategory.findUnique({
    where: { code: normalKode(code) },
    select: { id: true, code: true, name: true },
  });
  return item ? { ok: true, item } : { ok: false, message: 'Kategori tersimpan tetapi tidak terbaca kembali.' };
}

export async function buatSubKategoriCepat(
  categoryId: string, code: string, name: string,
): Promise<PilihanBaru> {
  const hasil = await simpanSubKategori(empty, formulir({ categoryId, code, name }));
  if (!hasil.ok) return { ok: false, message: hasil.message };
  const item = await prisma.itemSubCategory.findUnique({
    where: { categoryId_code: { categoryId, code: normalKode(code) } },
    select: { id: true, code: true, name: true },
  });
  return item ? { ok: true, item } : { ok: false, message: 'Sub kategori tersimpan tetapi tidak terbaca kembali.' };
}

export async function simpanItem(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get('id') ?? '');
  const masukan = {
    code: String(formData.get('code') ?? ''),
    name: String(formData.get('name') ?? ''),
    categoryId: String(formData.get('categoryId') ?? ''),
    subCategoryId: String(formData.get('subCategoryId') ?? '').trim(),
    unitId: String(formData.get('unitId') ?? ''),
    accountId: String(formData.get('accountId') ?? ''),
  };
  // Kode yang dikosongkan pada barang baru diberi nomor otomatis mengikuti
  // pola departemennya — formulir sudah mengusulkannya, ini jaring bila
  // kolomnya sengaja dihapus.
  if (!id && !masukan.code.trim() && masukan.subCategoryId) {
    const [semuaSub, barang] = await Promise.all([
      prisma.itemSubCategory.findMany({ select: { id: true, code: true, name: true } }),
      prisma.item.findMany({ select: { code: true, subCategoryId: true } }),
    ]);
    masukan.code = usulKodeBarang(masukan.subCategoryId, semuaSub, barang);
  }
  const salah = periksaItem(masukan);
  if (salah) return fail(salah);

  // Sub kategori milik kategori lain akan lolos pemeriksaan bentuk tetapi
  // menghasilkan barang yang terbaca di dua tempat sekaligus.
  const sub = await prisma.itemSubCategory.findUnique({
    where: { id: masukan.subCategoryId },
    select: { categoryId: true, name: true },
  });
  if (!sub) return fail('Sub kategori tidak ditemukan.');
  if (sub.categoryId !== masukan.categoryId) {
    return fail(`Sub kategori "${sub.name}" milik kategori lain. Pilih sub kategori dari kategori yang sama.`);
  }

  const code = normalKode(masukan.code);
  const name = normalNama(masukan.name);
  const data = { ...masukan, code, name };

  try {
    if (id) await prisma.item.update({ where: { id }, data });
    else await prisma.item.create({ data });
  } catch (e) {
    const kolom = kolomKembar(e);
    if (kolom) {
      const kat = await prisma.itemCategory.findUnique({
        where: { id: masukan.categoryId }, select: { name: true },
      });
      return fail(pesanKembar(kolom, { kategori: kat?.name ?? 'kategori ini', sub: sub.name }, { code, name }));
    }
    throw e;
  }
  segarkanBarang();
  return ok(`Barang ${code} — ${name} ${id ? 'diperbarui' : 'disimpan'}.`);
}

/**
 * Menghapus barang yang belum pernah dipakai.
 *
 * Begitu sebuah barang pernah masuk RAB, menghapusnya akan membuat baris RAB
 * itu kehilangan barangnya — dan kehilangan itu tidak menampakkan diri sampai
 * laporan bulan bersangkutan dibaca kembali. Barang semacam itu dinonaktifkan
 * saja: ia berhenti muncul di pilihan, tetapi RAB lama tetap terbaca utuh.
 */
export async function hapusItem(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get('id') ?? '');
  const barang = await prisma.item.findUnique({ where: { id }, select: { code: true } });
  if (!barang) return fail('Barang tidak ditemukan.');

  const dipakai = await prisma.budgetItemLine.count({ where: { itemId: id } });
  if (dipakai > 0) {
    return fail(`${barang.code} dipakai ${dipakai} baris RAB, jadi tidak bisa dihapus. `
      + 'Nonaktifkan saja bila sudah tidak dibeli lagi — RAB lama tetap terbaca utuh.');
  }

  await prisma.item.delete({ where: { id } });
  segarkanBarang();
  return ok(`${barang.code} dihapus.`);
}

export async function setelAktifItem(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get('id') ?? '');
  const aktif = String(formData.get('aktif') ?? '') === 'true';
  const ada = await prisma.item.findUnique({ where: { id }, select: { code: true } });
  if (!ada) return fail('Barang tidak ditemukan.');
  await prisma.item.update({ where: { id }, data: { active: aktif } });
  segarkanBarang();
  return ok(`${ada.code} ${aktif ? 'diaktifkan' : 'dinonaktifkan'}.`);
}

/* ------------------------------------------------------------------ */
/* User level dan hak akses                                            */
/* ------------------------------------------------------------------ */

type PenggunaUntukCek = { id: string; active: boolean; levelId: string | null; level: { permissions: string } | null };

/**
 * Menolak perubahan yang membuat tidak ada lagi pengguna aktif yang bisa
 * mengelola pengguna — tanpa satu pun, hak akses hanya bisa dibetulkan lewat
 * baris perintah di server. `ubah` menerapkan perubahan yang direncanakan
 * pada salinan daftar pengguna. Null bila aman; selain itu alasannya.
 */
async function cekPengelolaTersisa(ubah: (u: PenggunaUntukCek) => PenggunaUntukCek): Promise<string | null> {
  const semua = await prisma.user.findMany({
    select: { id: true, active: true, levelId: true, level: { select: { permissions: true } } },
  });
  return masihAdaPengelola(semua.map(ubah))
    ? null
    : 'Perubahan ini membuat tidak ada lagi pengguna aktif yang bisa mengelola hak akses. '
      + 'Sisakan minimal satu pengguna dengan hak Lihat dan Ubah untuk Pengguna dan User Level.';
}

function segarkanHakAkses() {
  revalidatePath('/user-level');
  revalidatePath('/pengguna');
  revalidatePath('/proyek', 'layout');
}

/** Membuat atau mengubah user level beserta hak aksesnya. */
export async function simpanUserLevel(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = String(formData.get('id') ?? '');
  const tanpaHak = await tolakTanpaHak(hakMaster('user_level', id ? 'ubah' : 'tambah'));
  if (tanpaHak) return fail(tanpaHak);
  const name = String(formData.get('name') ?? '').trim();
  const description = String(formData.get('description') ?? '').trim();
  const permissions = tulisHak(formData.getAll('hak').map(String));
  if (!name) return fail('Nama user level wajib diisi.');
  const kembar = await prisma.userLevel.findUnique({ where: { name }, select: { id: true } });
  if (kembar && kembar.id !== id) return fail(`User level "${name}" sudah ada.`);

  if (id) {
    const kunci = await cekPengelolaTersisa((u) => (u.levelId === id ? { ...u, level: { permissions } } : u));
    if (kunci) return fail(kunci);
    await prisma.userLevel.update({ where: { id }, data: { name, description: description || null, permissions } });
  } else {
    await prisma.userLevel.create({ data: { name, description: description || null, permissions } });
  }
  segarkanHakAkses();
  return ok(`User level "${name}" ${id ? 'diperbarui' : 'dibuat'}.`);
}

export async function hapusUserLevel(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const tanpaHak = await tolakTanpaHak(hakMaster('user_level', 'hapus'));
  if (tanpaHak) return fail(tanpaHak);
  const id = String(formData.get('id') ?? '');
  const level = await prisma.userLevel.findUnique({
    where: { id }, select: { name: true, _count: { select: { users: true } } },
  });
  if (!level) return fail('User level tidak ditemukan.');
  if (level._count.users > 0) {
    return fail(`"${level.name}" masih dipakai ${level._count.users} pengguna. Pindahkan penggunanya ke level lain dulu.`);
  }
  await prisma.userLevel.delete({ where: { id } });
  segarkanHakAkses();
  return ok(`User level "${level.name}" dihapus.`);
}

/** Memasang user level pada seorang pengguna; kosong berarti tanpa level (akses penuh). */
export async function setelLevelPengguna(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const tanpaHak = await tolakTanpaHak(hakMaster('pengguna', 'ubah'));
  if (tanpaHak) return fail(tanpaHak);
  const id = String(formData.get('id') ?? '');
  const levelId = String(formData.get('levelId') ?? '') || null;
  const user = await prisma.user.findUnique({ where: { id }, select: { username: true } });
  if (!user) return fail('Pengguna tidak ditemukan.');
  const level = levelId
    ? await prisma.userLevel.findUnique({ where: { id: levelId }, select: { name: true, permissions: true } })
    : null;
  if (levelId && !level) return fail('User level tidak ditemukan.');
  const kunci = await cekPengelolaTersisa((u) => (u.id === id ? { ...u, levelId, level } : u));
  if (kunci) return fail(kunci);
  await prisma.user.update({ where: { id }, data: { levelId } });
  segarkanHakAkses();
  return ok(level ? `${user.username} sekarang ${level.name}.` : `${user.username} tanpa level — akses penuh.`);
}
