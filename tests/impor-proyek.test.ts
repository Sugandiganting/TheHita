import assert from 'node:assert/strict';
import { test } from 'node:test';
import ExcelJS from 'exceljs';
import {
  angkaSel, bacaBukuProyek, buatTemplateProyek, cariAkunProyek, persenSel, tanggalSel, type ContohProyek,
} from '../src/lib/impor-proyek.ts';

/**
 * Impor proyek dari Excel: template yang diunduh dari sistem, diisi, lalu
 * dibaca kembali harus menghasilkan proyek yang sama.
 */

const tgl = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d));
const DATA = {
  cabang: [{ code: 'THL', name: 'The Hita Legian' }, { code: 'THU', name: 'The Hita Uluwatu' }],
  bersama: [{ teks: 'THU+IGYT 50%; THL+SKR 50%', keterangan: 'Bersama, pembagian Management' }],
  akun: ['6120.06 Biaya Peralatan & Perlengkapan Kantor', '6180.05 Biaya Pemeliharaan Public Area'],
};

async function bolakBalik(isi: ContohProyek[]): Promise<ExcelJS.Workbook> {
  const wb = buatTemplateProyek(DATA, isi[0]);
  // Lembar contoh dilewati pembaca; ganti namanya supaya terbaca sebagai proyek.
  wb.getWorksheet('Contoh')!.name = 'Pipa Garden';
  const buf = await wb.xlsx.writeBuffer();
  const baru = new ExcelJS.Workbook();
  await baru.xlsx.load(buf as ArrayBuffer);
  return baru;
}

const PIPA: ContohProyek = {
  nama: 'Pipa Garden Legian', cabang: 'THL', mulai: tgl(2026, 12, 10), selesai: tgl(2027, 1, 31),
  markup: 0.1, catatan: 'Perbaikan pipa taman',
  item: [
    { nama: 'Pipa 1 Inch', qty: 4, satuan: 'Pcs', harga: 60000, tanggal: tgl(2026, 12, 12), akun: DATA.akun[1] },
    { nama: 'Upah tukang', qty: 2, satuan: 'Hari', harga: 200000, markup: 0, akun: DATA.akun[1] },
  ],
};

test('template diisi lalu dibaca kembali', async () => {
  const h = bacaBukuProyek(await bolakBalik([PIPA]));
  assert.deepEqual(h.masalah, []);
  // "Proyek 1" yang masih kosong dilewati.
  assert.deepEqual(h.kosong, ['Proyek 1']);
  assert.equal(h.proyek.length, 1);
  const p = h.proyek[0];
  assert.equal(p.nama, 'Pipa Garden Legian');
  assert.equal(p.cabang, 'THL');
  assert.equal(p.pembagian, null);
  assert.equal(p.mulai?.toISOString().slice(0, 10), '2026-12-10');
  assert.equal(p.selesai?.toISOString().slice(0, 10), '2027-01-31');
  assert.equal(p.markupPct, 10);
  assert.equal(p.item.length, 2);
  const [pipa, upah] = p.item;
  assert.deepEqual([pipa.qty, pipa.satuan, pipa.harga, pipa.markupPct], [4, 'Pcs', 60000, 10]);
  assert.equal(pipa.tanggal?.toISOString().slice(0, 10), '2026-12-12');
  // Mark up yang diketik 0% menimpa bawaan; tanggal kosong ditentukan saat impor.
  assert.equal(upah.markupPct, 0);
  assert.equal(upah.tanggal, null);
});

test('proyek ditanggung bersama dibaca dari isian Cabang', async () => {
  const h = bacaBukuProyek(await bolakBalik([{ ...PIPA, nama: 'Laptop Management', cabang: 'THU+IGYT 50%; THL+SKR 50%' }]));
  assert.deepEqual(h.masalah, []);
  assert.deepEqual(h.proyek[0].pembagian, [{ scope: 'THU+IGYT', persen: 50 }, { scope: 'THL+SKR', persen: 50 }]);
});

test('isian yang kurang dilaporkan per baris', async () => {
  const h = bacaBukuProyek(await bolakBalik([{
    ...PIPA, nama: '', mulai: null as unknown as Date,
    item: [{ nama: 'Kabel', qty: 0, satuan: 'Roll', harga: 50000, akun: '' }],
  }]));
  assert.ok(h.masalah.some((m) => /Nama Proyek belum diisi/.test(m)));
  assert.ok(h.masalah.some((m) => /Tanggal Mulai/.test(m)));
  assert.ok(h.masalah.some((m) => /Kabel.*Qty harus/.test(m)));
  assert.ok(h.masalah.some((m) => /Kabel.*Akun COA belum dipilih/.test(m)));
});

test('angka, persen, dan tanggal dari sel', () => {
  assert.equal(angkaSel('60.000'), 60000);
  assert.equal(angkaSel('Rp 1.250.000'), 1250000);
  assert.equal(angkaSel('1,5'), 1.5);
  assert.equal(angkaSel({ formula: 'A1*2', result: 8 }), 8);
  assert.equal(persenSel(0.1), 10);
  assert.equal(persenSel(10), 10);
  assert.equal(persenSel('7,5%'), 7.5);
  assert.equal(persenSel({ formula: '$B$8', result: 0.1 }), 10);
  assert.equal(tanggalSel('12/12/2026')?.toISOString().slice(0, 10), '2026-12-12');
  assert.equal(tanggalSel(46368)?.toISOString().slice(0, 10), '2026-12-12');
});

test('akun dicari lewat kode, lalu nama', () => {
  const daftar = [
    { id: 'a', code: '6140.01', name: 'Biaya Linen' },
    { id: 'b', code: '6180.05', name: 'Biaya Pemeliharaan Public Area' },
  ];
  assert.equal((cariAkunProyek('6180.05 Biaya Pemeliharaan Public Area', daftar) as { akun: { id: string } }).akun.id, 'b');
  assert.equal((cariAkunProyek('Biaya Linen', daftar) as { akun: { id: string } }).akun.id, 'a');
  assert.equal(cariAkunProyek('9999 Tidak Ada', daftar).ok, false);
});
