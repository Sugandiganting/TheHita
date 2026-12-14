import type { Prisma } from '@prisma/client';
import { prisma } from './db';
import { CABANG_SAJA } from './penampung-master';
import { buatTemplateProyek, type ContohProyek, type DataTemplate } from './impor-proyek';
import { PEMBAGIAN_MANAGEMENT, teksPembagian, urutCabang } from './proyek-bersama';

/** Akun yang boleh menanggung biaya proyek — sama dengan pilihan di formulir item. */
export const SYARAT_AKUN_PROYEK: Prisma.AccountWhereInput = {
  isHeader: false, active: true,
  OR: [{ type: 'EXPENSE' }, { subtype: 'FIXED_ASSET' }],
};

/** Template impor proyek dengan cabang dan COA yang ada di sistem saat ini. */
export async function templateProyek(lembar?: { nama: string; isi: ContohProyek }[]) {
  const [cabang, akun] = await Promise.all([
    prisma.businessUnit.findMany({ where: CABANG_SAJA, orderBy: { code: 'asc' }, select: { code: true, name: true } }),
    prisma.account.findMany({ where: SYARAT_AKUN_PROYEK, orderBy: { code: 'asc' }, select: { code: true, name: true } }),
  ]);
  const urut = urutCabang(cabang.map((c) => c.code));
  cabang.sort((a, b) => urut.indexOf(a.code) - urut.indexOf(b.code));
  const kode = new Set(urut);
  const adaManagement = PEMBAGIAN_MANAGEMENT.every((b) => b.scope.split('+').every((c) => kode.has(c)));
  const teksManagement = PEMBAGIAN_MANAGEMENT.map((b) => `${b.scope} ${b.persen}%`).join('; ');
  const data: DataTemplate = {
    cabang,
    bersama: adaManagement
      ? [{ teks: teksManagement, keterangan: `Ditanggung bersama (seperti Management): ${teksPembagian(PEMBAGIAN_MANAGEMENT)}` }]
      : [],
    akun: akun.filter((a) => !/^akumulasi/i.test(a.name)).map((a) => `${a.code} ${a.name}`),
  };

  const akunKantor = data.akun.find((a) => /peralatan & perlengkapan kantor/i.test(a)) ?? data.akun[0] ?? '';
  const tgl = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d));
  const contoh: ContohProyek = {
    nama: 'Laptop & Printer Management',
    cabang: adaManagement ? teksManagement : (cabang[0]?.code ?? ''),
    mulai: tgl(2027, 1, 5), selesai: tgl(2027, 1, 31), markup: 0.1,
    catatan: 'Perlengkapan kerja tim Management, ditanggung semua cabang',
    item: [
      { nama: 'Laptop 14 inch', qty: 1, satuan: 'Unit', harga: 8_000_000, tanggal: tgl(2027, 1, 10), akun: akunKantor },
      { nama: 'Printer', qty: 1, satuan: 'Unit', harga: 2_500_000, tanggal: tgl(2027, 1, 10), akun: akunKantor },
      { nama: 'Ongkos kirim', qty: 1, satuan: 'Kali', harga: 100_000, markup: 0, akun: akunKantor, catatan: 'Harga sudah pasti, tanpa mark up' },
    ],
  };
  return buatTemplateProyek(data, contoh, lembar);
}
