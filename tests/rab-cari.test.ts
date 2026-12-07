import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SARINGAN_RAB_KOSONG, saringRab, type BarisRabCari, type RabCari } from '../src/lib/rab-cari.ts';

const tgl = (s: string) => new Date(`${s}T00:00:00.000Z`);
const rab = (id: string, scope: string, period: string, jenis: string, status = 'DRAFT'): RabCari => ({
  id, scope, period, kind: jenis.toUpperCase(), jenis, status, totalAnggaran: 0, realisasiDilaporkan: 0, jumlahBaris: 0,
});
const baris = (budgetId: string, label: string, anggaran: number, o: Partial<BarisRabCari> = {}): BarisRabCari => ({
  budgetId, lineId: `${budgetId}-${label}`, label, akun: '6120.05 Biaya Software dan Langganan', catatan: null,
  tanggal: tgl('2026-12-07'), anggaran, realisasi: 0, status: 'BELUM', tanggalRealisasi: null, ...o,
});

const daftar = [
  { ...rab('a', 'THU', '2026-12', 'HR', 'ACTIVE'), totalAnggaran: 26_106_721, realisasiDilaporkan: 1_332_413, jumlahBaris: 3 },
  { ...rab('b', 'THL+SKR', '2026-12', 'HR'), totalAnggaran: 21_325_983, jumlahBaris: 2 },
  { ...rab('c', 'THU', '2026-11', 'Purchasing'), totalAnggaran: 5_000, jumlahBaris: 1 },
];
const semua = [
  baris('a', '6130.01 Biaya Gaji Karyawan', 23_437_308, { akun: '6130.01 Biaya Gaji Karyawan', tanggal: tgl('2026-12-01') }),
  baris('a', '6120.05 Biaya Software dan Langganan', 1_337_000, { catatan: 'Neuviz apart' }),
  baris('a', '6120.05 Biaya Software dan Langganan', 1_332_413, { catatan: 'STAAH', realisasi: 1_332_413, status: 'SELESAI', tanggalRealisasi: tgl('2026-12-03') }),
  baris('b', '6120.05 Biaya Software dan Langganan', 1_004_637, { catatan: 'STAAH' }),
  baris('b', '6130.01 Biaya Gaji Karyawan', 17_783_846, { akun: '6130.01 Biaya Gaji Karyawan' }),
  baris('c', 'HK-001 Box Dental Kit', 5_000, { akun: '6150.02 Biaya Amenities' }),
];
const saring = (f: Partial<typeof SARINGAN_RAB_KOSONG>) => saringRab(daftar, semua, { ...SARINGAN_RAB_KOSONG, ...f });

test('tanpa penyaring baris: semua RAB dengan total penuh', () => {
  const h = saring({});
  assert.equal(h.perBaris, false);
  assert.equal(h.total.jumlahRab, 3);
  assert.equal(h.total.anggaran, 26_106_721 + 21_325_983 + 5_000);
});

test('kata kunci di rincian: total hanya dari baris yang cocok, di semua RAB', () => {
  const h = saring({ cari: 'staah' });
  assert.equal(h.perBaris, true);
  assert.deepEqual(h.rab.map((x) => [x.rab.id, x.anggaran]), [['a', 1_332_413], ['b', 1_004_637]]);
  assert.equal(h.total.anggaran, 2_337_050);
  assert.equal(h.total.realisasi, 1_332_413);
  assert.equal(h.baris.length, 2);
});

test('kata kunci yang cocok dengan pemilik berlaku untuk seluruh barisnya', () => {
  const h = saring({ cari: 'thl+skr' });
  assert.deepEqual(h.rab.map((x) => [x.rab.id, x.baris]), [['b', 2]]);
});

test('penyaring RAB: jenis, pemilik, status, rentang bulan', () => {
  assert.deepEqual(saring({ jenis: ['HR'] }).rab.map((x) => x.rab.id), ['a', 'b']);
  assert.deepEqual(saring({ jenis: ['HR', 'Purchasing'] }).rab.map((x) => x.rab.id), ['a', 'b', 'c']);
  assert.deepEqual(saring({ jenis: ['Purchasing'] }).rab.map((x) => x.rab.id), ['c']);
  assert.deepEqual(saring({ pemilik: 'THU' }).rab.map((x) => x.rab.id), ['a', 'c']);
  assert.deepEqual(saring({ statusRab: 'ACTIVE' }).rab.map((x) => x.rab.id), ['a']);
  assert.deepEqual(saring({ bulanDari: '2026-12', bulanSampai: '2026-12' }).rab.map((x) => x.rab.id), ['a', 'b']);
});

test('status dan tanggal realisasi di tingkat baris', () => {
  assert.deepEqual(saring({ statusRealisasi: 'SUDAH' }).baris.map((b) => b.catatan), ['STAAH']);
  const h = saring({ dasarTanggal: 'RENCANA', tanggalDari: '2026-12-01', tanggalSampai: '2026-12-01' });
  assert.deepEqual(h.baris.map((b) => b.label), ['6130.01 Biaya Gaji Karyawan']);
  assert.equal(saring({ dasarTanggal: 'REALISASI', tanggalDari: '2026-12-01' }).total.jumlahBaris, 1);
});
