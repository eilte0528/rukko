// Customers prove they own the email or phone their business saved for them.
import { randomInt } from 'node:crypto';
import { sha } from './security.js';

const TEN_MINUTES = 600_000;

export const cleanEmail = (v) => {
  const s = String(v ?? '').trim().toLowerCase();
  return s.length <= 200 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) ? s : null;
};
/** Indian mobile numbers, stored as 91XXXXXXXXXX. */
export const cleanPhone = (v) => {
  const m = /^(?:\+?91|0)?([6-9]\d{9})$/.exec(String(v ?? '').replace(/[\s-]/g, ''));
  return m ? `91${m[1]}` : null;
};

/** Record one use of `key`; true once it has been used `max` times in the window. */
export async function tooMany(db, key, max, windowMs) {
  const now = Date.now();
  await db.run('DELETE FROM hits WHERE at < ?', now - 3_600_000);
  const { n } = await db.get('SELECT count(*) AS n FROM hits WHERE key = ? AND at > ?', key, now - windowMs);
  await db.run('INSERT INTO hits (key, at) VALUES (?,?)', key, now);
  return n >= max;
}

export async function sendCode(db, channel, contact, send) {
  // Only saved contacts get a message, so strangers cannot use this to spam.
  if (!await db.get(`SELECT id FROM members WHERE ${channel === 'email' ? 'email' : 'phone'} = ?`, contact)) return;
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  await db.run(`INSERT INTO codes (contact, hash, expires, tries) VALUES (?,?,?,0)
    ON CONFLICT (contact) DO UPDATE SET hash = excluded.hash, expires = excluded.expires, tries = 0`,
    contact, sha(`${contact}:${code}`), Date.now() + TEN_MINUTES);
  await send(contact, code);
}

/** Returns this contact's memberships, or null. A code works once and allows five guesses. */
export async function checkCode(db, channel, contact, code) {
  const row = await db.get('UPDATE codes SET tries = tries + 1 WHERE contact = ? RETURNING hash, expires, tries', contact);
  if (!row || row.tries > 5 || row.expires < Date.now() || row.hash !== sha(`${contact}:${String(code ?? '').trim()}`)) return null;
  await db.run('DELETE FROM codes WHERE contact = ?', contact);
  return db.all(`SELECT m.token, b.name FROM members m JOIN businesses b ON b.id = m.business_id
    WHERE m.${channel === 'email' ? 'email' : 'phone'} = ? ORDER BY b.name`, contact);
}
