import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  PEMBAGIAN_MANAGEMENT, bacaPembagian, bacaTeksPembagian, cabangPencatat, periksaPembagian, porsiCabang,
  porsiProyek, teksPembagian, tulisPembagian,
} from '../src/lib/proyek-bersama.ts';

/**
 * Proyek yang ditanggung beberapa cabang bersama — mis. laptop Management,
 * separuh THU+IGYT dan separuh THL+SKR, sama seperti gaji Management.
 */

const CABANG = ['IGYT', 'PLD', 'SKR', 'THL', 'THU'];

test('pembagian Management: tiap cabang seperempat', () => {
  const porsi = porsiCabang(PEMBAGIAN_MANAGEMENT);
  assert.deepEqual(Object.fromEntries(porsi), { THU: 0.25, IGYT: 0.25, THL: 0.25, SKR: 0.25 });
  assert.equal(cabangPencatat(PEMBAGIAN_MANAGEMENT), 'THU');
  assert.equal(teksPembagian(PEMBAGIAN_MANAGEMENT), 'THU+IGYT 50% · THL+SKR 50%');
});

test('tersimpan dan terbaca kembali sama persis', () => {
  assert.deepEqual(bacaPembagian(tulisPembagian(PEMBAGIAN_MANAGEMENT)), PEMBAGIAN_MANAGEMENT);
  assert.equal(bacaPembagian(null), null);
  assert.equal(bacaPembagian('rusak'), null);
});

test('pemeriksaan pembagian', () => {
  assert.equal(periksaPembagian(PEMBAGIAN_MANAGEMENT, CABANG), null);
  assert.match(periksaPembagian([{ scope: 'THU+IGYT', persen: 60 }, { scope: 'THL+SKR', persen: 50 }], CABANG)!, /110%/);
  assert.match(periksaPembagian([{ scope: 'THU+XYZ', persen: 100 }], CABANG)!, /XYZ tidak terdaftar/);
  assert.match(periksaPembagian([{ scope: 'THU+IGYT', persen: 50 }, { scope: 'THU', persen: 50 }], CABANG)!, /dua kelompok/);
  assert.match(periksaPembagian([{ scope: 'THU', persen: 100 }], CABANG)!, /cuma satu cabang/);
  assert.equal(periksaPembagian([{ scope: 'THL+SKR', persen: 100 }], CABANG), null);
});

test('teks pembagian dari Excel', () => {
  assert.deepEqual(bacaTeksPembagian('THU+IGYT 50%; THL+SKR 50%'), PEMBAGIAN_MANAGEMENT);
  assert.deepEqual(bacaTeksPembagian('thu + igyt = 50, thl+skr=50'), PEMBAGIAN_MANAGEMENT);
  assert.deepEqual(bacaTeksPembagian('THL+SKR'), [{ scope: 'THL+SKR', persen: 100 }]);
  assert.deepEqual(bacaTeksPembagian('THU+IGYT 70%; THL+SKR'), [
    { scope: 'THU+IGYT', persen: 70 }, { scope: 'THL+SKR', persen: 30 },
  ]);
  assert.ok('salah' in bacaTeksPembagian('THU (50 persen)'));
});

test('porsi proyek untuk cabang yang dilihat', () => {
  const bersama = { unitCode: 'THU', pembagian: PEMBAGIAN_MANAGEMENT };
  const sendiri = { unitCode: 'THL', pembagian: null };
  assert.equal(porsiProyek(bersama, null), 1);
  assert.equal(porsiProyek(bersama, ['THL']), 0.25);
  assert.equal(porsiProyek(bersama, ['PLD']), 0);
  assert.equal(porsiProyek(sendiri, ['THL']), 1);
  assert.equal(porsiProyek(sendiri, ['THU']), 0);
});

test('urutan cabang di nama kelompok selalu sama dengan RAB', () => {
  assert.deepEqual(bacaTeksPembagian('IGYT+THU 50; SKR+THL 50'), PEMBAGIAN_MANAGEMENT);
});
