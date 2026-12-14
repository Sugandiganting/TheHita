import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  daftarPenolakan, kasBulanIni, kelompokkanProyek, lajuPerLaporan, skalaCondong, titikGrafikLaju,
} from '../src/lib/dashboard.ts';

const tgl = (s: string) => new Date(`${s}T00:00:00Z`);
const PROYEKSI = { PESIMIS: 300, NORMAL: 600, OPTIMIS: 900 }; // Juni: 30 hari

test('kas bulan ini: dipakai diukur dari pergerakan saldo', () => {
  const k = kasBulanIni(1000, { date: tgl('2026-06-10'), cashOnHand: 1100, incomeToDate: 400 })!;
  assert.equal(k.masuk, 400);
  assert.equal(k.dipakai, 300); // 1000 + 400 − 1100
  assert.equal(k.sisa, 100);
  assert.equal(k.saldoKini, 1100);
});

test('kas bulan ini: tanpa saldo akhir bulan lalu, dipakai tidak bisa diukur', () => {
  const k = kasBulanIni(null, { date: tgl('2026-06-10'), cashOnHand: 1100, incomeToDate: 400 })!;
  assert.equal(k.dipakai, null);
  assert.equal(k.sisa, null);
  assert.equal(kasBulanIni(1000, null), null);
});

test('laju per laporan: tambahan dan rata-rata per hari tiap rentang', () => {
  const b = lajuPerLaporan('2026-06', [
    { date: tgl('2026-06-20'), incomeToDate: 500 },
    { date: tgl('2026-06-10'), incomeToDate: 100 },
  ], PROYEKSI);
  assert.equal(b.length, 2);
  assert.deepEqual([b[0].hari, b[0].tambahan, b[0].rentangHari, b[0].perHari], [10, 100, 10, 10]);
  assert.deepEqual([b[1].hari, b[1].tambahan, b[1].rentangHari, b[1].perHari], [20, 400, 10, 40]);
  // Normal 600 sebulan: sampai tanggal 10 seharusnya 200.
  assert.equal(b[0].seharusnyaNormal, 200);
  assert.equal(b[0].selisihNormal, -100);
  // 100 dalam 10 hari = 300 sebulan → pesimis; 500 dalam 20 hari = 750 → di antara normal dan optimis.
  assert.equal(b[0].condong, 'PESIMIS');
  assert.equal(b[1].condong, 'NORMAL');
});

test('laju per laporan: laporan bulan lain dan tanggal ganda diabaikan', () => {
  const b = lajuPerLaporan('2026-06', [
    { date: tgl('2026-05-31'), incomeToDate: 999 },
    { date: tgl('2026-06-05'), incomeToDate: 50 },
    { date: tgl('2026-06-05'), incomeToDate: 70 },
  ], PROYEKSI);
  assert.equal(b.length, 1);
  assert.equal(b[0].hari, 5);
});

test('titik grafik: garis skenario lurus, kenyataan hanya di hari laporan', () => {
  const baris = lajuPerLaporan('2026-06', [{ date: tgl('2026-06-15'), incomeToDate: 280 }], PROYEKSI);
  const t = titikGrafikLaju('2026-06', baris, PROYEKSI);
  assert.equal(t.length, 31);
  assert.equal(t[0].masuk, 0);
  assert.equal(t[15].masuk, 280);
  assert.equal(t[15].NORMAL, 300);
  assert.equal(t[30].OPTIMIS, 900);
  assert.equal(t[10].masuk, undefined);
});

test('skala condong: nol di kiri, puncak sedikit di atas yang terbesar', () => {
  const s = skalaCondong(PROYEKSI, 450);
  assert.ok(s.skenario.OPTIMIS < 100 && s.skenario.OPTIMIS > 90);
  assert.ok(s.perkiraan > s.skenario.PESIMIS && s.perkiraan < s.skenario.NORMAL);
  assert.equal(skalaCondong({ PESIMIS: 0, NORMAL: 0, OPTIMIS: 0 }, 0).perkiraan, 0);
});

test('proyek: berjalan dan akan berjalan, total hanya item berlaku', () => {
  const item = (amount: number, bayar: number[], addendum?: string) => ({
    amount, paid: false, done: false, pembayaran: bayar.map((a) => ({ amount: a })),
    addendum: addendum ? { status: addendum } : null,
  });
  const hariIni = tgl('2026-06-10');
  const g = kelompokkanProyek([
    { id: 'a', name: 'A', status: 'ONGOING', startDate: tgl('2026-05-01'), endDate: null, items: [item(100, [40])] },
    // Approved yang tanggal mulainya sudah lewat terbaca In Progress.
    { id: 'b', name: 'B', status: 'APPROVED', startDate: tgl('2026-06-01'), endDate: null, items: [] },
    { id: 'c', name: 'C', status: 'APPROVED', startDate: tgl('2026-07-01'), endDate: null,
      items: [item(200, []), item(50, [], 'PROPOSED'), item(30, [], 'APPROVED')] },
    { id: 'd', name: 'D', status: 'APPROVED', startDate: tgl('2026-06-15'), endDate: null, items: [] },
    { id: 'e', name: 'E', status: 'PROPOSED', startDate: tgl('2026-06-20'), endDate: null, items: [] },
  ], hariIni);
  assert.deepEqual(g.berjalan.map((p) => p.id), ['a', 'b']);
  assert.deepEqual(g.akanBerjalan.map((p) => p.id), ['d', 'c']);
  assert.equal(g.berjalan[0].terbayar, 40);
  assert.equal(g.akanBerjalan[1].total, 230); // tambahan yang masih diajukan belum dihitung
  assert.equal(g.akanBerjalan[0].mulaiDalamHari, 5);
});

test('penolakan: alasan terakhir, hanya yang masih Rejected, terbaru lebih dulu', () => {
  const log = (projectId: string, toStatus: string, note: string | null, waktu: string, addendumId: string | null = null) => ({
    projectId, toStatus, note, userName: 'Budi', createdAt: new Date(waktu), addendumId,
  });
  const hasil = daftarPenolakan(
    [
      log('p1', 'REJECTED', 'Dana belum ada', '2026-06-01T01:00:00Z'),
      log('p1', 'REJECTED', 'Harga terlalu mahal', '2026-06-05T01:00:00Z'),
      log('p2', 'REJECTED', 'Ditolak dulu', '2026-06-02T01:00:00Z'), // p2 kini Approved
      log('p3', 'REJECTED', 'Tambahan tidak perlu', '2026-06-07T01:00:00Z', 't1'),
    ],
    [
      { id: 'p1', name: 'Kolam', status: 'REJECTED', updatedAt: tgl('2026-06-05') },
      { id: 'p2', name: 'Atap', status: 'APPROVED', updatedAt: tgl('2026-06-06') },
      { id: 'p3', name: 'Dapur', status: 'ONGOING', updatedAt: tgl('2026-06-07') },
      { id: 'p4', name: 'Lama', status: 'REJECTED', updatedAt: tgl('2026-01-01') },
    ],
    [{ id: 't1', projectId: 'p3', number: 2, status: 'REJECTED' }],
  );
  assert.deepEqual(hasil.map((h) => [h.nama, h.tambahan, h.alasan]), [
    ['Dapur', 2, 'Tambahan tidak perlu'],
    ['Kolam', null, 'Harga terlalu mahal'],
    ['Lama', null, null],
  ]);
});
