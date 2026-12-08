import test from 'node:test';
import assert from 'node:assert/strict';
import { planPause, debitDates, parseWindow } from '../src/engine.js';

const gym = { amount: 1499, day: 5, rail: 'upi' };
const today = '2026-12-08';

test('skips only the debits inside the window and resumes the day after', () => {
  const p = planPause(gym, { from: '2027-01-01', to: '2027-02-28' }, today);
  assert.equal(p.skipped, 2);
  assert.equal(p.saved, 2998);
  assert.equal(p.resumesOn, '2027-03-01');
  assert.equal(p.nextCharge, '2027-03-05');
});

test('a debit already inside the lead time is locked, not skipped', () => {
  const p = planPause({ ...gym, day: 9 }, { from: today, to: '2026-12-31' }, today);
  assert.equal(p.debits[0].status, 'locked');
  assert.equal(p.saved, 0);
});

test('eNACH needs more notice than UPI', () => {
  const w = { from: today, to: '2026-12-31' };
  assert.equal(planPause({ ...gym, day: 10 }, w, today).debits[0].status, 'skip');
  assert.equal(planPause({ ...gym, day: 10, rail: 'enach' }, w, today).debits[0].status, 'locked');
});

test('day 31 clamps to the end of short months', () => {
  assert.deepEqual(debitDates(31, '2027-01-01', '2027-03-31'), ['2027-01-31', '2027-02-28', '2027-03-31']);
});

test('rejects windows it cannot honour', () => {
  const code = (w, m = gym) => planPause(m, w, today).code;
  assert.equal(code({ from: '2027-02-01', to: '2027-01-01' }), 'reversed');
  assert.equal(code({ from: '2026-12-01', to: '2027-01-01' }), 'past');
  assert.equal(code({ from: '2027-01-01', to: '2027-06-01' }), 'too_long');
  assert.equal(code({ from: '', to: '2027-01-01' }), 'bad_date');
  assert.equal(code({ from: '2027-02-30', to: '2027-03-01' }), 'bad_date');
  assert.equal(code({ from: '2027-01-01', to: '2027-02-01' }, { ...gym, rail: 'si' }), 'unsupported');
});

test('reads plain-language windows', () => {
  assert.deepEqual(parseWindow('10 jan to 9 mar', today), { from: '2027-01-10', to: '2027-03-09' });
  assert.deepEqual(parseWindow('skip January', today), { from: '2027-01-01', to: '2027-01-31' });
  assert.deepEqual(parseWindow('skip december', today), { from: today, to: '2026-12-31' });
  assert.deepEqual(parseWindow('away 2 weeks from 20 dec', today), { from: '2026-12-20', to: '2027-01-02' });
  assert.equal(parseWindow('31 feb to 3 mar', today), null);
  assert.equal(parseWindow('sometime soon', today), null);
});
