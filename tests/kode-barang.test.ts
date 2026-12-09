import assert from 'node:assert/strict';
import { test } from 'node:test';
import { awalanDepartemen, kodeBerikutnya, pecahKode, usulKodeBarang } from '../src/lib/kode-barang.ts';

/**
 * Nomor otomatis kode barang. Polanya dibaca dari master yang sudah ada:
 * awalan dari barang di departemen yang sama, nomor dari seluruh master.
 */

const sub = [
  { id: 'opex-hk', code: 'HK', name: 'House Keeping' },
  { id: 'capex-hk', code: 'HK', name: 'House Keeping' },
  { id: 'opx-hk', code: 'HS', name: 'House Keeping' },
  { id: 'igyt', code: 'IGYT', name: 'IGYT' },
  { id: 'opex-fo', code: 'FO', name: 'Front Office' },
  { id: 'opx-fo', code: 'FO', name: 'Front Office' },
  { id: 'gudang', code: 'GDG', name: 'Gudang' },
];
const barang = [
  { code: 'HK-001', subCategoryId: 'opex-hk' },
  { code: 'HK-035', subCategoryId: 'opex-hk' },
  { code: 'HK-027', subCategoryId: 'capex-hk' },
  { code: 'HK-001', subCategoryId: 'opx-hk' },
  { code: 'FNB-001', subCategoryId: 'igyt' },
  { code: 'FNB-019', subCategoryId: 'igyt' },
  { code: 'HK-012', subCategoryId: 'igyt' },
  { code: 'FO-010', subCategoryId: 'opex-fo' },
];

test('pecahKode memisahkan awalan dan nomor, awalan boleh bertanda hubung', () => {
  assert.deepEqual(pecahKode('hk-012'), { awalan: 'HK', nomor: 12, lebar: 3 });
  assert.deepEqual(pecahKode('GUDANG-PUSAT-7'), { awalan: 'GUDANG-PUSAT', nomor: 7, lebar: 1 });
  assert.equal(pecahKode('CHEM'), null);
});

test('nomor berikutnya dihitung dari seluruh master, bukan hanya departemennya', () => {
  assert.equal(kodeBerikutnya('HK', barang.map((b) => b.code)), 'HK-036');
  assert.equal(kodeBerikutnya('ENG', barang.map((b) => b.code)), 'ENG-001');
  assert.equal(kodeBerikutnya('X', ['X-0099']), 'X-0100');
});

test('awalan mengikuti barang yang sudah ada di departemen itu', () => {
  // Sub kategori IGYT berisi barang FNB — awalannya FNB, bukan IGYT.
  assert.equal(awalanDepartemen(sub[3], sub, barang), 'FNB');
  // Kode sub kategorinya HS, tetapi barangnya memakai HK.
  assert.equal(awalanDepartemen(sub[2], sub, barang), 'HK');
});

test('departemen kosong meminjam awalan departemen bernama sama, lalu kodenya sendiri', () => {
  assert.equal(awalanDepartemen(sub[5], sub, barang), 'FO');
  assert.equal(awalanDepartemen(sub[6], sub, barang), 'GDG');
});

test('usulan lengkap per departemen', () => {
  assert.equal(usulKodeBarang('capex-hk', sub, barang), 'HK-036');
  assert.equal(usulKodeBarang('igyt', sub, barang), 'FNB-020');
  assert.equal(usulKodeBarang('opx-fo', sub, barang), 'FO-011');
  assert.equal(usulKodeBarang('gudang', sub, barang), 'GDG-001');
  assert.equal(usulKodeBarang('tidak-ada', sub, barang), '');
});
