// Password reset links: stored hashed, valid 30 minutes, used once.
import { hashPassword, newToken, sha } from './security.js';

/** Returns a link for this account, or null if there is no such account. */
export async function resetLink(db, origin, email) {
  const business = await db.get('SELECT id FROM businesses WHERE email = ?', email);
  if (!business) return null;
  const token = newToken();
  await db.run('DELETE FROM resets WHERE business_id = ? OR expires < ?', business.id, Date.now());
  await db.run('INSERT INTO resets (hash, business_id, expires) VALUES (?,?,?)', sha(token), business.id, Date.now() + 1_800_000);
  return `${origin}/reset/${token}`;
}

export const resetValid = (db, token) => db.get('SELECT business_id FROM resets WHERE hash = ? AND expires > ?', sha(token), Date.now());

export async function resetPassword(db, token, password) {
  // Deleting first means two requests cannot both use the link.
  const row = await db.get('DELETE FROM resets WHERE hash = ? AND expires > ? RETURNING business_id', sha(token), Date.now());
  if (!row) return false;
  await db.run('UPDATE businesses SET password = ? WHERE id = ?', hashPassword(password), row.business_id);
  await db.run('DELETE FROM sessions WHERE business_id = ?', row.business_id);
  return true;
}
