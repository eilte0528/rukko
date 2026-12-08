// Owner tools: CSV in and out, ending a pause early, and Razorpay webhooks.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { addDays, debitDates } from '../src/engine.js';
import { OPEN_STATES } from './states.js';
import { cleanEmail, cleanPhone } from './signin.js';
import { recordPayment } from './payments.js';

const OPEN_SQL = OPEN_STATES.map((s) => `'${s}'`).join(',');

export const openPause = (db, memberId) =>
  db.get(`SELECT * FROM pauses WHERE member_id = ? AND state IN (${OPEN_SQL})`, memberId);

/** Validate one member's fields. Returns clean values or null. */
export function memberFields(f) {
  const int = (v, max) => (/^\d+$/.test(v ?? '') && +v >= 1 && +v <= max ? +v : null);
  const name = (f.name ?? '').trim().slice(0, 80);
  const amount = int(f.amount?.trim(), 100_000), day = int(f.day?.trim(), 31);
  const rail = (f.rail ?? '').trim().toLowerCase();
  const subscription_id = (f.subscription_id ?? '').trim() || null;
  if (!name || !amount || !day || !['upi', 'card', 'enach'].includes(rail)) return null;
  if (subscription_id && !/^sub_[A-Za-z0-9]+$/.test(subscription_id)) return null;
  const given = (v) => String(v ?? '').trim();
  const email = cleanEmail(f.email), phone = cleanPhone(f.phone);
  if ((given(f.email) && !email) || (given(f.phone) && !phone)) return null;
  return { name, amount, day, rail, subscription_id, email, phone };
}

/** Lines of "name,amount,day,rail,subscription_id,email,phone". All or nothing. */
export function parseImport(text) {
  const lines = String(text ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (/^name\s*,/i.test(lines[0] ?? '')) lines.shift();
  if (!lines.length) return { error: 'Paste at least one member.' };
  if (lines.length > 500) return { error: 'Import up to 500 members at a time.' };
  const members = [];
  for (const [i, line] of lines.entries()) {
    const [name, amount, day, rail, subscription_id, email, phone, extra] = line.split(',');
    const m = extra === undefined && memberFields({ name, amount, day, rail, subscription_id, email, phone });
    if (!m) return { error: `Row ${i + 1} is not valid. Nothing was imported.` };
    members.push(m);
  }
  return { members };
}

// A leading = + - @ would run as a formula when opened in a spreadsheet.
const cell = (v) => {
  const s = String(v ?? '');
  return `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
};
const csv = (rows) => rows.map((row) => row.map(cell).join(',')).join('\r\n');
export const toCsv = (pauses) => csv([
  ['member', 'from', 'to', 'debits_skipped', 'amount_skipped', 'status', 'note'],
  ...pauses.map((p) => [p.name, p.from_date, p.to_date, p.skipped, p.saved, p.state, p.note]),
]);
export const membersCsv = (members) => csv([
  ['name', 'amount', 'billing_day', 'method', 'subscription_id', 'email', 'mobile'],
  ...members.map((m) => [m.name, m.amount, m.day, m.rail, m.subscription_id, m.email, m.phone]),
]);
export const paymentsCsv = (payments) => csv([
  ['receipt', 'member', 'month', 'amount', 'method', 'reference', 'recorded', 'voided'],
  ...payments.map((p) => [p.id, p.name, p.month, p.amount, p.method, p.reference, new Date(Number(p.at)).toISOString(), p.voided_at ? 'yes' : '']),
]);

/** "I'm back": shorten an applied pause so the scheduler resumes it now. */
export async function endEarly(db, member, today) {
  const p = await openPause(db, member.id);
  if (!p || !['paused', 'paused_by_hand'].includes(p.state)) return false;
  const to = addDays(today, -1);
  const skipped = to < p.from_date ? 0 : debitDates(member.day, p.from_date, to).length;
  await db.run('UPDATE pauses SET to_date = ?, skipped = ?, saved = ? WHERE id = ?', to, skipped, skipped * member.amount, p.id);
  return true;
}

export function validSignature(body, signature, secret) {
  const expected = Buffer.from(createHmac('sha256', secret).update(body).digest('hex'));
  const given = Buffer.from(String(signature ?? ''));
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Reflect changes made outside Rukko. */
export async function applyEvent(db, businessId, event) {
  const sub = event?.payload?.subscription?.entity?.id;
  if (typeof sub !== 'string') return;
  const move = (from, state, note) => db.run(`UPDATE pauses SET state = ?, note = ?
    WHERE state IN (${from}) AND member_id IN (SELECT id FROM members WHERE business_id = ? AND subscription_id = ?)`,
    state, note, businessId, sub);
  // Our own pause also sends this event, so leave rows the scheduler is working on.
  if (event.event === 'subscription.paused') {
    const idle = `AND (lease_until IS NULL OR lease_until < ${Date.now()})`;
    const set = (from, state, note) => db.run(`UPDATE pauses SET state = ?, note = ? WHERE state = ? ${idle}
      AND member_id IN (SELECT id FROM members WHERE business_id = ? AND subscription_id = ?)`, state, note, from, businessId, sub);
    await set('manual_pause', 'paused_by_hand', null);
    await set('scheduled', 'failed', 'Paused outside Rukko; it will not be resumed from here.');
  }
  const charge = event.payload.payment?.entity;
  if (event.event === 'subscription.charged' && Number.isInteger(charge?.amount) && Number.isInteger(charge.created_at)) {
    const month = new Date(charge.created_at * 1000 + 5.5 * 3_600_000).toISOString().slice(0, 7);
    for (const member of await db.all('SELECT * FROM members WHERE business_id = ? AND subscription_id = ?', businessId, sub)) {
      // A repeat delivery hits the one-payment-a-month index and is ignored.
      await recordPayment(db, { ...member, amount: Math.round(charge.amount / 100) }, { month, method: 'auto', reference: charge.id });
    }
  }
  if (event.event === 'subscription.cancelled') await move(OPEN_SQL, 'failed', 'The subscription was cancelled in Razorpay.');
  if (event.event === 'subscription.resumed') await move("'paused'", 'done', 'Resumed outside Rukko.');
}
