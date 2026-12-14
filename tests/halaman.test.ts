import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bacaPerHalaman, potongHalaman } from '../src/lib/halaman.ts';

const angka = Array.from({ length: 23 }, (_, i) => i + 1);

test('potongHalaman: halaman pertama, tengah, dan terakhir', () => {
  assert.deepEqual(potongHalaman(angka, 1, 10), { isi: angka.slice(0, 10), halaman: 1, jumlahHalaman: 3, dari: 1, sampai: 10 });
  assert.deepEqual(potongHalaman(angka, 2, 10).isi, angka.slice(10, 20));
  const akhir = potongHalaman(angka, 3, 10);
  assert.deepEqual(akhir.isi, [21, 22, 23]);
  assert.equal(akhir.dari, 21);
  assert.equal(akhir.sampai, 23);
});

test('potongHalaman: halaman lewat batas dijepit', () => {
  // Mis. sedang di halaman 3, lalu penyaring menyisakan 5 item.
  assert.equal(potongHalaman(angka.slice(0, 5), 3, 10).halaman, 1);
  assert.equal(potongHalaman(angka, 99, 10).halaman, 3);
  assert.equal(potongHalaman(angka, 0, 10).halaman, 1);
  assert.equal(potongHalaman(angka, Number.NaN, 10).halaman, 1);
});

test('potongHalaman: daftar kosong tetap satu halaman', () => {
  assert.deepEqual(potongHalaman([], 2, 10), { isi: [], halaman: 1, jumlahHalaman: 1, dari: 0, sampai: 0 });
});

test('potongHalaman: semua muat di satu halaman', () => {
  const p = potongHalaman(angka, 1, 50);
  assert.equal(p.jumlahHalaman, 1);
  assert.equal(p.isi.length, 23);
});

test('bacaPerHalaman: hanya pilihan yang tersedia', () => {
  assert.equal(bacaPerHalaman('50'), 50);
  assert.equal(bacaPerHalaman(25), 25);
  assert.equal(bacaPerHalaman('7'), 10);
  assert.equal(bacaPerHalaman(null), 10);
  assert.equal(bacaPerHalaman('abc'), 10);
});
