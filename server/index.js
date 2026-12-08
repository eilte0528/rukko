import { mkdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { createApp } from './app.js';
import { openDb, openPostgres } from './db.js';
import { consoleSenders, mailer, senders } from './send.js';

const { PORT = '3000', DATA_DIR = './data', APP_SECRET, NODE_ENV, SIGNUP_CODE, RENDER_EXTERNAL_URL, RAILWAY_PUBLIC_DOMAIN } = process.env;
const APP_URL = process.env.APP_URL || RENDER_EXTERNAL_URL
  || (RAILWAY_PUBLIC_DOMAIN ? `https://${RAILWAY_PUBLIC_DOMAIN}` : `http://localhost:${PORT}`);
if (NODE_ENV === 'production' && (!APP_SECRET || APP_SECRET.length < 32 || !APP_URL.startsWith('https://'))) {
  console.error('Production needs APP_SECRET (32+ characters) and an https APP_URL.');
  process.exit(1);
}
const { DATABASE_URL, CRON_SECRET } = process.env;
if (!DATABASE_URL) mkdirSync(DATA_DIR, { recursive: true });
if (!APP_SECRET) console.warn('APP_SECRET not set: saved Razorpay keys will not survive a restart.');

const { server, advance } = createApp({
  db: DATABASE_URL ? await openPostgres(DATABASE_URL) : await openDb(`${DATA_DIR}/rukko.db`),
  send: process.env.PRINT_CODES === '1' && NODE_ENV !== 'production' ? consoleSenders() : senders(process.env),
  mail: process.env.PRINT_CODES === '1' && NODE_ENV !== 'production' ? async (to, subject, text) => console.log(`[test mail] ${to}: ${text}`) : mailer(process.env),
  cronSecret: CRON_SECRET,
  secret: APP_SECRET ?? randomBytes(32).toString('hex'),
  origin: APP_URL.replace(/\/$/, ''),
  signupCode: SIGNUP_CODE,
});
// Only this computer can connect unless HOST says otherwise or this is production.
server.listen(+PORT, process.env.HOST ?? (NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1'), () => console.log(`Rukko running at ${APP_URL}`));
const run = () => advance().catch(console.error);
run();
setInterval(run, 15 * 60_000);
