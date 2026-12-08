// Money already collected elsewhere, recorded here. Rukko never takes or holds it.
// Rows are never edited or deleted: a mistake is voided and stays visible.
import { debitDates } from '../src/engine.js';
import { newToken } from './security.js';

export const METHODS = { upi: 'UPI', cash: 'Cash', card: 'Card', bank: 'Bank transfer', auto: 'Auto-debit' };
export const cleanUpiId = (v) => (/^[A-Za-z0-9._-]{2,64}@[A-Za-z][A-Za-z0-9]{1,63}$/.test(String(v ?? '').trim()) ? v.trim() : null);

/** Opens the payer's own UPI app with the amount filled in. */
export const upiLink = (business, amount, note) => `upi://pay?${new URLSearchParams({
  pa: business.upi_id, pn: business.name, am: String(amount), cu: 'INR', tn: note,
}).toString().replace(/\+/g, '%20')}`;

/** This month's position for one member: paid, paused, due or upcoming (null before they have a date). */
export function monthStatus(member, pauses, payments, today) {
  const month = today.slice(0, 7);
  const last = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5), 0)).toISOString().slice(0, 10);
  const [date] = debitDates(member.day, `${month}-01`, last);
  const payment = payments.find((p) => p.member_id === member.id && p.month === month && !p.voided_at);
  const paused = pauses.some((p) => p.member_id === member.id && !['cancelled', 'failed'].includes(p.state) && p.from_date <= date && date <= p.to_date);
  const status = payment ? 'paid' : paused ? 'paused' : date <= today ? 'due' : 'upcoming';
  return { member, month, date, status, payment };
}

/** Returns false if this month is already recorded. */
export async function recordPayment(db, member, { month, method, reference }) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month ?? '') || !Object.hasOwn(METHODS, method)) return false;
  try {
    await db.run('INSERT INTO payments (business_id, member_id, month, amount, method, reference, token, at) VALUES (?,?,?,?,?,?,?,?)',
      member.business_id, member.id, month, member.amount, method, String(reference ?? '').trim().slice(0, 60) || null, newToken(), Date.now());
    return true;
  } catch (error) {
    if (/unique/i.test(error.message)) return false;
    throw error;
  }
}
