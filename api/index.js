// Vercel entry point: the same app as `npm start`, on Postgres.
import { createApp } from '../server/app.js';
import { openPostgres } from '../server/db.js';
import { mailer, senders } from '../server/send.js';

let ready;
async function build() {
  const { DATABASE_URL, APP_SECRET, SIGNUP_CODE, CRON_SECRET, APP_URL, VERCEL_PROJECT_PRODUCTION_URL } = process.env;
  const origin = (APP_URL || `https://${VERCEL_PROJECT_PRODUCTION_URL}`).replace(/\/$/, '');
  // A public address must never run with open sign-up or a missing key.
  if (!DATABASE_URL || (APP_SECRET?.length ?? 0) < 32 || !SIGNUP_CODE) throw new Error('Set DATABASE_URL, APP_SECRET (32+ characters) and SIGNUP_CODE.');
  return createApp({
    db: await openPostgres(DATABASE_URL), secret: APP_SECRET, origin, signupCode: SIGNUP_CODE,
    cronSecret: CRON_SECRET, send: senders(process.env), mail: mailer(process.env), proxied: true,
  });
}

export default async function handler(req, res) {
  try {
    ready ??= build();
    return (await ready).handler(req, res);
  } catch (error) {
    ready = undefined;
    console.error(error);
    res.writeHead(500, { 'content-type': 'text/plain' });
    res.end('Rukko is not set up yet. See the server logs.');
  }
}
