// Rukko: date-bounded pauses for recurring debits. Pure functions, no I/O.
// All dates are ISO strings (YYYY-MM-DD), handled in UTC.

/**
 * How each rail can honour a pause. `leadDays` is how long before a debit it is
 * already committed. These are this project's defaults, not a rulebook:
 * confirm them with your payment aggregator and sponsor bank.
 */
export const RAILS = {
  upi:   { name: 'UPI AutoPay',  method: 'native',      leadDays: 1, call: 'Pause the mandate, with start and end dates' },
  card:  { name: 'Card e-mandate', method: 'hold',      leadDays: 1, call: 'Send no pre-debit notice and raise no charge' },
  enach: { name: 'eNACH',        method: 'hold',        leadDays: 2, call: 'Leave the debit out of the presentation file' },
  si:    { name: 'Bank standing instruction', method: 'unsupported', leadDays: 0, call: 'Only the payer can stop it, at their bank' },
};

export const MAX_PAUSE_DAYS = 90;
const DAY = 86_400_000;

const toMs = (iso) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? '');
  const ms = m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : NaN;
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== iso) {
    throw new RangeError(`Not a calendar date: ${iso}`);
  }
  return ms;
};
const toIso = (ms) => new Date(ms).toISOString().slice(0, 10);
export const addDays = (iso, n) => toIso(toMs(iso) + n * DAY);

/** Monthly debit dates on `day` (clamped to month end), from `from` up to `to`. */
export function debitDates(day, from, to) {
  const start = toMs(from), end = toMs(to);
  const out = [];
  let y = new Date(start).getUTCFullYear(), m = new Date(start).getUTCMonth();
  for (;;) {
    const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    const ms = Date.UTC(y, m, Math.min(day, last));
    if (ms > end) return out;
    if (ms >= start) out.push(toIso(ms));
    if (++m > 11) { m = 0; y++; }
  }
}

/**
 * Work out what a pause does to a mandate.
 * @param {{amount:number, day:number, rail:keyof RAILS}} mandate
 * @param {{from:string, to:string}} window inclusive pause dates
 * @param {string} today
 * @param {string} horizon last date to list debits for
 */
export function planPause(mandate, window, today, horizon = addDays(today, 183)) {
  const rail = RAILS[mandate.rail];
  if (!rail) return fail('unknown_rail', 'That payment method is not recognised.');

  let length;
  try {
    length = (toMs(window.to) - toMs(window.from)) / DAY + 1;
    toMs(today);
  } catch {
    return fail('bad_date', 'Enter both dates.');
  }
  if (length < 1) return fail('reversed', 'The pause ends before it starts.');
  if (window.from < today) return fail('past', 'A pause cannot start in the past.');
  if (length > MAX_PAUSE_DAYS) return fail('too_long', `A pause can last ${MAX_PAUSE_DAYS} days at most.`);
  if (rail.method === 'unsupported') return fail('unsupported', `${rail.name}: ${rail.call.toLowerCase()}.`);

  const lockedUntil = addDays(today, rail.leadDays);
  const end = window.to > horizon ? window.to : horizon;
  const debits = debitDates(mandate.day, today, addDays(end, 31)).map((date) => {
    const inside = date >= window.from && date <= window.to;
    const status = !inside ? 'charge' : date <= lockedUntil ? 'locked' : 'skip';
    return { date, status };
  });
  const skipped = debits.filter((d) => d.status === 'skip').length;

  return {
    ok: true,
    method: rail.method,
    action: rail.call,
    debits: debits.filter((d) => d.date <= end || d.date === debits.find((x) => x.date > window.to)?.date),
    skipped,
    saved: skipped * mandate.amount,
    resumesOn: addDays(window.to, 1),
    nextCharge: debits.find((d) => d.date > window.to)?.date ?? null,
  };
}
const fail = (code, message) => ({ ok: false, code, message });

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/**
 * Read "10 jan to 9 mar", "skip january" or "away 6 weeks from 2 feb".
 * Returns {from, to} or null. A date already past means next year.
 */
export function parseWindow(text, today) {
  const s = String(text).toLowerCase();
  const year = +today.slice(0, 4);
  const month = (w) => MONTHS.indexOf(w.slice(0, 3));
  const iso = (y, m, d) => {
    const ms = Date.UTC(y, m, d);
    return new Date(ms).getUTCDate() === d ? toIso(ms) : null;
  };
  const upcoming = (d, m, after = today) => {
    const first = iso(+after.slice(0, 4), m, d);
    return first && first >= after ? first : iso(+after.slice(0, 4) + 1, m, d);
  };
  const name = `(${MONTHS.join('|')})[a-z]*`;

  let m = new RegExp(`(\\d{1,2})\\s*${name}\\s*(?:to|-|until|till)\\s*(\\d{1,2})\\s*${name}`).exec(s);
  if (m) {
    const from = upcoming(+m[1], month(m[2]));
    const to = from && upcoming(+m[3], month(m[4]), from);
    return to ? { from, to } : null;
  }
  m = new RegExp(`(\\d{1,2})\\s*(day|week)s?\\s*from\\s*(\\d{1,2})\\s*${name}`).exec(s);
  if (m) {
    const from = upcoming(+m[3], month(m[4]));
    const days = +m[1] * (m[2] === 'week' ? 7 : 1);
    return from && days > 0 ? { from, to: addDays(from, days - 1) } : null;
  }
  m = new RegExp(`\\bskip\\s+${name}`).exec(s);
  if (m) {
    const mi = month(m[1]);
    let y = year;
    if (toIso(Date.UTC(y, mi + 1, 0)) < today) y++;
    const first = toIso(Date.UTC(y, mi, 1));
    return { from: first < today ? today : first, to: toIso(Date.UTC(y, mi + 1, 0)) };
  }
  return null;
}

/** Day to send the pause: ahead of the notice period, but never so early it skips a wanted debit. */
export function pauseDay(member, from, today) {
  let day = addDays(from, -RAILS[member.rail].leadDays);
  const wanted = debitDates(member.day, day, addDays(from, -1)).at(-1);
  if (wanted) day = addDays(wanted, 1);
  return day < today ? today : day;
}
