// For whoever runs the server, when email is not set up:  node server/reset-password.js you@example.com
import { homedir } from 'node:os';
import { openDb, openPostgres } from './db.js';
import { resetLink } from './reset.js';

const email = (process.argv[2] ?? '').trim().toLowerCase();
const { DATABASE_URL, DATA_DIR = `${homedir()}/.local/share/rukko-data`, APP_URL = 'http://127.0.0.1:47615' } = process.env;
const db = DATABASE_URL ? await openPostgres(DATABASE_URL) : await openDb(`${DATA_DIR}/rukko.db`);
// Lost authenticator: add --off-2fa.
if (process.argv.includes('--off-2fa')) await db.run('UPDATE businesses SET totp_secret = NULL, totp_step = NULL WHERE email = ?', email);
const link = email && await resetLink(db, APP_URL.replace(/\/$/, ''), email);
console.log(link ? `Open this within 30 minutes, with Rukko running:\n${link}` : 'No account with that email. Usage: node server/reset-password.js you@example.com');
process.exit(link ? 0 : 1);
