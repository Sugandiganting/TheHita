'use server';

import ExcelJS from 'exceljs';
import { revalidatePath } from 'next/cache';
import { prisma } from '@/lib/db';
import { tolakTanpaHak } from '@/lib/hak-akses-server';
import { bacaBukuProyek, cariAkunProyek, type ProyekImpor } from '@/lib/impor-proyek';
import { CABANG_SAJA } from '@/lib/penampung-master';
import { totalItemProyek } from '@/lib/proyek';
import { cabangPencatat, labelPemilik, periksaPembagian, tulisPembagian } from '@/lib/proyek-bersama';
import { SYARAT_AKUN_PROYEK } from '@/lib/template-proyek-server';

export type RingkasanImporProyek = {
  sheet: string;
  nama: string;
  pemilik: string;
  mulai: string | null;
  item: number;
  total: number;
  /** BARU: proyek dibuat. TIMPA: proyek Draft bernama sama diganti isinya. DITOLAK: tidak disentuh. */
  keadaan: 'BARU' | 'TIMPA' | 'DITOLAK';
};

export type HasilImporProyek = {
  ok: boolean;
  pesan: string;
  ditulis: boolean;
  proyek: RingkasanImporProyek[];
  galat: string[];
  peringatan: string[];
};

const kosong = (pesan: string): HasilImporProyek => ({ ok: false, pesan, ditulis: false, proyek: [], galat: [], peringatan: [] });
const rp = (n: number) => `Rp ${Math.round(n).toLocaleString('id-ID')}`;
const kunciNama = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

/**
 * Mengimpor proyek dari template Excel: satu sheet satu proyek, semuanya
 * masuk sebagai Draft lalu melewati alur persetujuan seperti biasa.
 *
 * Proyek bernama sama yang masih Draft hanya diganti isinya bila "timpa"
 * dicentang; proyek yang sudah diajukan tidak pernah disentuh. "Periksa" tidak
 * menulis apa pun, dan penulisannya satu transaksi: berhasil semua atau tidak
 * sama sekali.
 */
export async function imporProyek(_prev: HasilImporProyek | null, formData: FormData): Promise<HasilImporProyek> {
  const tanpaHak = await tolakTanpaHak('proyek.impor');
  if (tanpaHak) return kosong(tanpaHak);

  const file = formData.get('file');
  const mode = String(formData.get('mode') ?? 'periksa') === 'impor' ? 'impor' : 'periksa';
  const timpa = String(formData.get('timpa') ?? '') === 'ya';
  if (!(file instanceof File) || file.size === 0) return kosong('Pilih berkas Excel proyeknya dulu.');
  if (!/\.xlsx$/i.test(file.name)) return kosong('Berkasnya harus .xlsx (Excel).');

  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(await file.arrayBuffer());
  } catch {
    return kosong('Berkas Excel tidak bisa dibaca. Pastikan bukan berkas yang rusak atau terkunci kata sandi.');
  }

  const baca = bacaBukuProyek(wb);
  const galat = [...baca.masalah];
  const peringatan: string[] = [];
  if (baca.proyek.length === 0 && galat.length === 0) {
    return kosong('Tidak ada sheet proyek yang terisi. Isi sheet "Proyek 1" (atau salinannya), bukan sheet Contoh.');
  }

  const [cabang, akun] = await Promise.all([
    prisma.businessUnit.findMany({ where: CABANG_SAJA, select: { id: true, code: true } }),
    prisma.account.findMany({ where: SYARAT_AKUN_PROYEK, select: { id: true, code: true, name: true } }),
  ]);
  const idCabang = new Map(cabang.map((c) => [c.code, c.id]));
  const kodeCabang = cabang.map((c) => c.code);

  /* --------------------------------- per proyek -------------------------------- */
  type Siap = { p: ProyekImpor; unitId: string; akun: string[] };
  const siap: Siap[] = [];
  for (const p of baca.proyek) {
    let unitId = '';
    if (p.pembagian) {
      const salah = periksaPembagian(p.pembagian, kodeCabang);
      if (salah) galat.push(`Sheet "${p.sheet}": Cabang — ${salah}`);
      else unitId = idCabang.get(cabangPencatat(p.pembagian))!;
    } else if (p.cabang) {
      unitId = idCabang.get(p.cabang) ?? '';
      if (!unitId) galat.push(`Sheet "${p.sheet}": cabang "${p.cabang}" tidak terdaftar. Yang ada: ${kodeCabang.join(', ')}.`);
    }
    const akunItem = p.item.map((it) => {
      if (!it.akun) return '';
      const h = cariAkunProyek(it.akun, akun);
      if (!h.ok) {
        galat.push(`Sheet "${p.sheet}" baris ${it.baris} (${it.nama}): ${h.sebab}`);
        return '';
      }
      return h.akun.id;
    });
    if (p.item.some((it) => !it.tanggal)) {
      peringatan.push(`${p.nama || p.sheet}: ${p.item.filter((it) => !it.tanggal).length} item tanpa Rencana Dibayar memakai Tanggal Mulai.`);
    }
    siap.push({ p, unitId, akun: akunItem });
  }

  // Dua sheet bernama proyek sama akan menimpa satu sama lain.
  const perNama = new Map<string, string>();
  for (const { p } of siap) {
    if (!p.nama) continue;
    const lain = perNama.get(kunciNama(p.nama));
    if (lain) galat.push(`Sheet "${lain}" dan "${p.sheet}" sama-sama bernama proyek "${p.nama}". Bedakan namanya.`);
    else perNama.set(kunciNama(p.nama), p.sheet);
  }

  const semuaProyek = await prisma.project.findMany({
    select: { id: true, name: true, status: true, _count: { select: { items: true } } },
  });
  const ada = new Map(semuaProyek.map((x) => [kunciNama(x.name), x]));

  const ringkasan: RingkasanImporProyek[] = siap.map(({ p }) => {
    const lama = p.nama ? ada.get(kunciNama(p.nama)) : undefined;
    let keadaan: RingkasanImporProyek['keadaan'] = 'BARU';
    if (lama && lama.status !== 'DRAFT') {
      keadaan = 'DITOLAK';
      galat.push(`Proyek "${p.nama}" sudah ada dan sudah diajukan. Ganti nama proyeknya di sheet "${p.sheet}" bila ini proyek lain.`);
    } else if (lama && !timpa) {
      keadaan = 'DITOLAK';
      galat.push(`Proyek "${p.nama}" sudah ada (Draft, ${lama._count.items} item). Centang "Timpa proyek Draft" untuk menggantinya.`);
    } else if (lama) {
      keadaan = 'TIMPA';
    }
    return {
      sheet: p.sheet, nama: p.nama || '(tanpa nama)',
      pemilik: p.pembagian ? labelPemilik('', p.pembagian) : p.cabang,
      mulai: p.mulai ? p.mulai.toISOString().slice(0, 10) : null,
      item: p.item.length,
      total: p.item.reduce((t, it) => t + totalItemProyek(it.qty, it.harga, it.markupPct), 0),
      keadaan,
    };
  });
  if (baca.kosong.length > 0) peringatan.push(`Sheet kosong dilewati: ${baca.kosong.join(', ')}.`);

  if (galat.length > 0) {
    return {
      ok: false, ditulis: false, proyek: ringkasan, galat, peringatan,
      pesan: `${galat.length} hal harus dibereskan dulu. Tidak ada yang ditulis.`,
    };
  }
  const totalSemua = ringkasan.reduce((t, r) => t + r.total, 0);
  const jumlahItem = ringkasan.reduce((t, r) => t + r.item, 0);
  if (mode === 'periksa') {
    return {
      ok: true, ditulis: false, proyek: ringkasan, galat, peringatan,
      pesan: `Siap diimpor: ${ringkasan.length} proyek, ${jumlahItem} item, anggaran ${rp(totalSemua)}. Tekan Impor untuk menyimpan.`,
    };
  }

  /* ---------------------------------- menulis ---------------------------------- */
  await prisma.$transaction(async (tx) => {
    for (const { p, unitId, akun: akunItem } of siap) {
      const data = {
        name: p.nama, unitId, startDate: p.mulai!, endDate: p.selesai,
        description: p.catatan, markupPct: p.markupPct,
        pembagian: p.pembagian ? tulisPembagian(p.pembagian) : null,
      };
      const lama = ada.get(kunciNama(p.nama));
      const projectId = lama
        ? (await tx.project.update({ where: { id: lama.id }, data, select: { id: true } })).id
        : (await tx.project.create({ data: { ...data, status: 'DRAFT' }, select: { id: true } })).id;
      if (lama) await tx.projectCostItem.deleteMany({ where: { projectId } });
      await tx.projectCostItem.createMany({
        data: p.item.map((it, i) => ({
          projectId,
          name: it.catatan ? `${it.nama} — ${it.catatan}` : it.nama,
          quantity: it.qty, satuan: it.satuan, unitPrice: it.harga, markupPct: it.markupPct,
          amount: totalItemProyek(it.qty, it.harga, it.markupPct),
          plannedDate: it.tanggal ?? p.mulai!,
          accountId: akunItem[i],
        })),
      });
    }
  }, { timeout: 120_000 });

  revalidatePath('/proyek');
  revalidatePath('/peramalan');
  const baru = ringkasan.filter((r) => r.keadaan === 'BARU').length;
  const ganti = ringkasan.filter((r) => r.keadaan === 'TIMPA').length;
  return {
    ok: true, ditulis: true, proyek: ringkasan, galat, peringatan,
    pesan: `Selesai: ${baru} proyek baru${ganti ? `, ${ganti} proyek Draft diganti isinya` : ''} — ${jumlahItem} item, `
      + `anggaran ${rp(totalSemua)}. Semuanya berstatus Draft.`,
  };
}
