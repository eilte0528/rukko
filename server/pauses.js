// Business rules and the scheduler. Razorpay can only pause or resume "now",
// so the dates live here and tick() makes each call on the right day.
import { planPause, addDays, pauseDay } from '../src/engine.js';
export { pauseDay };

export const todayIST = (now = Date.now()) => new Date(now + 5.5 * 3_600_000).toISOString().slice(0, 10);
const OPEN = "('scheduled','paused','paused_by_hand','manual_pause')";

const LEASE_MS = 120_000;

/** Cancel a booking, unless the scheduler is applying it at this moment. */
export const cancelPause = (db, memberId) => db.run(`UPDATE pauses SET state = 'cancelled'
  WHERE member_id = ? AND state = 'scheduled' AND (lease_until IS NULL OR lease_until < ?)`, memberId, Date.now());

export async function createPause(db, member, business, window, today, { preview = false } = {}) {
  const plan = planPause(member, window, today);
  if (!plan.ok) return plan;
  const fail = (message) => ({ ok: false, message });
  const days = (Date.parse(window.to) - Date.parse(window.from)) / 86_400_000 + 1;
  if (days > business.max_days) return fail(`${business.name} allows pauses of up to ${business.max_days} days.`);
  const mine = await db.all("SELECT * FROM pauses WHERE member_id = ? AND state != 'cancelled'", member.id);
  if (mine.some((p) => p.state !== 'done' && p.state !== 'failed')) return fail('You already have a pause booked.');
  if (mine.some((p) => p.state !== 'failed' && window.from <= p.to_date && window.to >= p.from_date)) return fail('Those dates overlap an earlier pause.');
  const yearAgo = addDays(today, -365);
  if (mine.filter((p) => p.state !== 'failed' && p.created >= yearAgo).length >= business.max_per_year) {
    return fail(`${business.name} allows ${business.max_per_year} pauses a year.`);
  }
  if (!plan.skipped) return fail('No payment falls in those dates that can still be skipped.');
  if (preview) return plan;
  try {
    await db.run('INSERT INTO pauses (member_id, from_date, to_date, pause_on, saved, skipped, created) VALUES (?,?,?,?,?,?,?)',
    member.id, window.from, window.to, pauseDay(member, window.from, today), plan.saved, plan.skipped, today);
  } catch (error) {
    // Two bookings at the same instant: the unique index lets only one through.
    if (/unique/i.test(error.message)) return fail('You already have a pause booked.');
    throw error;
  }
  return plan;
}

/**
 * Move every due pause forward. `gatewayFor(businessId)` returns a Razorpay
 * client or null; without one the owner is asked to do the step by hand.
 */
export async function tick(db, gatewayFor, today, notify) {
  const due = await db.all(`SELECT p.*, m.subscription_id, m.business_id FROM pauses p JOIN members m ON m.id = p.member_id
    WHERE p.state IN ${OPEN}`);
    for (const found of due) {
    // Claim the row so an overlapping run skips it. A crashed run's claim lapses.
    const now = Date.now();
    const claimed = await db.get(`UPDATE pauses SET lease_until = ? WHERE id = ? AND state = ?
      AND (lease_until IS NULL OR lease_until < ?) RETURNING *`, now + LEASE_MS, found.id, found.state, now);
    if (!claimed) continue;
    const p = { ...found, ...claimed };
    // Only from the state we claimed, so a webhook that arrived meanwhile wins.
    const set = async (id, state, note = null) => {
      await db.run('UPDATE pauses SET state = ?, note = ? WHERE id = ? AND state = ?', state, note, id, p.state);
      if (notify && state !== p.state && ['manual_pause', 'manual_resume', 'failed'].includes(state)) await notify(p, state, note).catch(console.error);
    };
    const ending = today > p.to_date;
    try {
      const gateway = p.subscription_id ? await gatewayFor(p.business_id) : null;
      if (p.state === 'scheduled') {
        if (ending) { await set(p.id, 'failed', 'The dates passed before the pause could be applied. Check this member’s charges.'); continue; }
        if (today < p.pause_on) continue;
        if (!gateway) { await set(p.id, 'manual_pause'); continue; }
        const sub = await gateway.fetch(p.subscription_id);
        // Pausing anything but an active subscription can cancel it, so never do that.
        if (sub.status === 'paused') await set(p.id, 'failed', 'Already paused outside Rukko; it will not be resumed from here.');
        else if (sub.status !== 'active') await set(p.id, 'scheduled', `Waiting: subscription is ${sub.status}, not active.`);
        else { await gateway.pause(p.subscription_id); await set(p.id, 'paused'); }
      } else if (p.state === 'manual_pause' && ending) {
        await set(p.id, 'failed', 'Not marked as paused before the dates ended. Check this member’s charges.');
      } else if (p.state === 'paused_by_hand' && ending) {
        await set(p.id, 'manual_resume');
      } else if (p.state === 'paused' && ending) {
        if (!gateway) { await set(p.id, 'manual_resume', 'Razorpay is disconnected.'); continue; }
        const sub = await gateway.fetch(p.subscription_id);
        if (sub.status === 'active') await set(p.id, 'done');
        else if (sub.pause_initiated_by === 'customer') await set(p.id, 'failed', 'The member paused in their UPI app, so only they can resume.');
        else { await gateway.resume(p.subscription_id); await set(p.id, 'done'); }
      }
    } catch (error) {
      await set(p.id, p.state, `Will retry: ${error.message}`);
    } finally {
      await db.run('UPDATE pauses SET lease_until = NULL WHERE id = ?', p.id);
    }
  }
}
