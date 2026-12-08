import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { checkPassword, hashPassword, newToken, seal, sha, unseal } from './security.js';
import { cancelPause, createPause, tick, todayIST } from './pauses.js';
import { razorpay, isTestKey } from './razorpay.js';
import * as view from './views.js';
import { matchStep, newSecret } from './totp.js';
import { resetLink, resetPassword, resetValid } from './reset.js';
import { cleanUpiId, monthStatus, recordPayment } from './payments.js';
import { checkCode, cleanEmail, cleanPhone, sendCode, tooMany } from './signin.js';
import { applyEvent, endEarly, memberFields, openPause, membersCsv, parseImport, paymentsCsv, toCsv, validSignature } from './features.js';

const file = (p) => readFileSync(new URL(p, import.meta.url));
const SESSION_MS = 7 * 86_400_000;

export function createApp({ db, secret, origin, signupCode = '', today = () => todayIST(), gatewayFactory = razorpay,
  send: channels = {}, mail = null, cronSecret = '', proxied = false }) {
  const assets = { '/app.css': ['text/css', file('./app.css')], '/logo.svg': ['image/svg+xml', file('../icons/logo.svg')] };
  assets['/theme.js'] = assets['/server/theme.js'] = ['text/javascript', file('./theme.js')];
  assets['/manifest.webmanifest'] = ['application/manifest+json', file('./manifest.webmanifest')];
  for (const name of ['icon-192', 'icon-512', 'maskable-512', 'apple-touch-icon']) {
    assets[`/icons/${name}.png`] = ['image/png', file(`../icons/${name}.png`)];
  }
  // Public guide and sandbox, when present (the Docker image leaves them out).
  for (const [path, name, type] of [['/guide.html', 'guide.html', 'text/html; charset=utf-8'], ['/try.html', 'try.html', 'text/html; charset=utf-8'],
    ['/try.js', 'try.js', 'text/javascript'], ['/src/engine.js', 'src/engine.js', 'text/javascript'],
    ['/server/app.css', 'server/app.css', 'text/css'], ['/icons/logo.svg', 'icons/logo.svg', 'image/svg+xml']]) {
    try { assets[path] = [type, file(`../${name}`)]; } catch { /* not shipped */ }
  }
  if (assets['/guide.html']) assets['/index.html'] = assets['/guide.html'];
  const one = (sql, ...a) => db.get(sql, ...a);
  const run = (sql, ...a) => db.run(sql, ...a);
  const gatewayFor = async (id) => {
    const b = await one('SELECT rzp_key_id, rzp_secret FROM businesses WHERE id = ?', id);
    return b?.rzp_key_id ? gatewayFactory(b.rzp_key_id, unseal(b.rzp_secret, secret)) : null;
  };
  // Email the owner when a pause needs a person.
  const notify = mail && (async (pause, state, note) => {
    const b = await one('SELECT email FROM businesses WHERE id = ?', pause.business_id);
    await mail(b.email, 'Rukko: a pause needs you', `A pause from ${pause.from_date} to ${pause.to_date} now shows "${state.replace('_', ' ')}". ${note ?? ''}\n\n${origin}/`);
  });
  let running = null;
  const advance = () => (running ??= tick(db, gatewayFor, today(), notify).finally(() => { running = null; }));

  async function handle(req, res) {
    const url = new URL(req.url, origin);
    const path = url.pathname;
    const send = (status, body, type = 'text/html; charset=utf-8', headers = {}) => {
      res.writeHead(status, {
        'content-type': type, 'cache-control': 'no-store', 'referrer-policy': 'same-origin', 'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'self'; frame-ancestors 'none'; form-action 'self'", ...headers,
      });
      res.end(body);
    };
    const redirect = (to, headers = {}) => send(303, '', 'text/plain', { location: to, ...headers });
    const cookie = (value, age) => `session=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${age}${origin.startsWith('https:') ? '; Secure' : ''}`;
    if (req.method === 'GET' && assets[path]) return send(200, assets[path][1], assets[path][0]);
    // Behind Vercel the socket is the proxy; Vercel sets this header itself.
    const ip = (proxied && req.headers['x-forwarded-for']?.split(',')[0]) || req.socket.remoteAddress;
    if (path === '/cron') {
      if (!cronSecret || req.headers.authorization !== `Bearer ${cronSecret}`) return send(401, 'No', 'text/plain');
      await advance();
      return send(200, 'ok', 'text/plain');
    }

    // Razorpay webhooks are authenticated by signature, not by cookie or origin.
    const hook = req.method === 'POST' && /^\/webhooks\/(\d+)$/.exec(path);
    if (hook) {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        if ((size += chunk.length) > 200_000) return send(413, 'Too large', 'text/plain');
        chunks.push(chunk);
      }
      const raw = Buffer.concat(chunks);
      const b = await one('SELECT webhook_secret FROM businesses WHERE id = ?', +hook[1]);
      if (!b?.webhook_secret || !validSignature(raw, req.headers['x-razorpay-signature'], unseal(b.webhook_secret, secret))) {
        return send(401, 'Bad signature', 'text/plain');
      }
      let event;
      try { event = JSON.parse(raw); } catch { return send(400, 'Bad JSON', 'text/plain'); }
      await applyEvent(db, +hook[1], event);
      return send(200, 'ok', 'text/plain');
    }

    let form = {};
    if (req.method === 'POST') {
      // Cross-site form posts carry a different (or "null") Origin.
      if (req.headers.origin !== origin) return send(403, 'Request blocked: wrong origin. Check APP_URL.', 'text/plain');
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 100_000) return send(413, 'Too large', 'text/plain');
      }
      form = Object.fromEntries(new URLSearchParams(body));
    } else if (req.method !== 'GET') return send(405, 'Method not allowed', 'text/plain');
    const post = req.method === 'POST';

    // Member pages: the unguessable link is the credential.
    const link = /^\/p\/([A-Za-z0-9_-]{20,})(\/cancel|\/back)?$/.exec(path);
    if (link) {
      const member = await one('SELECT * FROM members WHERE token = ?', link[1]);
      if (!member) return send(404, view.notFound());
      const business = await one('SELECT * FROM businesses WHERE id = ?', member.business_id);
      let flash;
      if (post && link[2] === '/back') {
        if (await endEarly(db, member, today())) await advance().catch(console.error);
        return redirect(`/p/${member.token}`);
      }
      if (post && link[2]) {
        await cancelPause(db, member.id);
        return redirect(`/p/${member.token}`);
      }
      let preview;
      if (post) {
        const dates = { from: form.from, to: form.to };
        const result = await createPause(db, member, business, dates, today(), { preview: Boolean(form.preview) });
        if (result.ok && form.preview) preview = { ...dates, saved: result.saved, skipped: result.skipped };
        else if (result.ok) { await advance().catch(console.error); return redirect(`/p/${member.token}`); }
        if (!result.ok) flash = { text: result.message };
      }
      const pause = await one("SELECT * FROM pauses WHERE member_id = ? AND state NOT IN ('done','cancelled','failed')", member.id);
      return send(flash ? 422 : 200, view.memberPage({
        member, business, pause, preview, today: today(), flash,
        month: monthStatus(member, await db.all('SELECT * FROM pauses WHERE member_id = ?', member.id),
          await db.all('SELECT * FROM payments WHERE member_id = ?', member.id), today()),
        receipts: await db.all('SELECT * FROM payments WHERE member_id = ? AND voided_at IS NULL ORDER BY month DESC LIMIT 6', member.id),
        history: await db.all("SELECT * FROM pauses WHERE member_id = ? AND state IN ('done','cancelled') ORDER BY id DESC LIMIT 5", member.id),
      }));
    }

    const receipt = !post && /^\/r\/([A-Za-z0-9_-]{20,})$/.exec(path);
    if (receipt) {
      const payment = await one('SELECT * FROM payments WHERE token = ?', receipt[1]);
      if (!payment) return send(404, view.notFound());
      return send(200, view.receiptPage({
        payment, business: await one('SELECT * FROM businesses WHERE id = ?', payment.business_id),
        member: await one('SELECT * FROM members WHERE id = ?', payment.member_id),
      }));
    }

    if (path === '/me' || path === '/me/code') {
      const open = Object.keys(channels);
      if (!open.length) return send(404, view.notFound());
      if (!post) return send(200, view.customerPage({ channels: open }));
      const channel = open.includes(form.channel) ? form.channel : open[0];
      const contact = channel === 'email' ? cleanEmail(form.contact) : cleanPhone(form.contact);
      const again = (text, status = 422, sent) => send(status, view.customerPage({ channels: open, channel, contact: sent && contact, flash: { text } }));
      if (!contact) return again(channel === 'email' ? 'Enter a full email address.' : 'Enter a 10-digit mobile number.');
      if (path === '/me') {
        if (await tooMany(db, `ip:${ip}`, 10, 900_000) || await tooMany(db, `code:${contact}`, 3, 3_600_000)) return again('Too many codes. Wait an hour.', 429);
        // The same answer either way, so this cannot be used to find out who is a customer.
        await sendCode(db, channel, contact, channels[channel]).catch(console.error);
        return send(200, view.customerPage({ channels: open, channel, contact }));
      }
      if (await tooMany(db, `try:${ip}`, 20, 900_000)) return again('Too many tries. Wait 15 minutes.', 429);
      const plans = await checkCode(db, channel, contact, form.code);
      if (!plans?.length) return again('That code is wrong or has expired.', 401, true);
      return plans.length === 1 ? redirect(`/p/${plans[0].token}`) : send(200, view.plansPage(plans));
    }

    if (path === '/forgot') {
      const canMail = Boolean(mail);
      if (!post || !canMail) return send(200, view.forgotPage({ canMail }));
      const email = cleanEmail(form.email);
      if (!email) return send(422, view.forgotPage({ canMail, flash: { text: 'Enter a full email address.' } }));
      if (await tooMany(db, `reset-ip:${ip}`, 10, 900_000) || await tooMany(db, `reset:${email}`, 3, 3_600_000)) {
        return send(429, view.forgotPage({ canMail, flash: { text: 'Too many tries. Wait an hour.' } }));
      }
      const link = await resetLink(db, origin, email);
      if (link) await mail(email, 'Reset your Rukko password', `Set a new password here within 30 minutes:\n${link}\n\nIf you did not ask for this, ignore this email.`).catch(console.error);
      return send(200, view.forgotPage({ canMail, sent: true }));
    }
    const reset = /^\/reset\/([A-Za-z0-9_-]{20,})$/.exec(path);
    if (reset) {
      const gone = () => send(404, view.resetPage({}));
      if (!await resetValid(db, reset[1])) return gone();
      if (!post) return send(200, view.resetPage({ token: reset[1] }));
      if ((form.password ?? '').length < 10) return send(422, view.resetPage({ token: reset[1], flash: { text: 'Use 10 characters or more.' } }));
      return await resetPassword(db, reset[1], form.password) ? redirect('/login') : gone();
    }

    if (!post && path === '/privacy') return send(200, view.privacyPage());
    if (!post && path === '/terms') return send(200, view.termsPage());

    if (path === '/signup' || path === '/login') {
      if (!post) return send(200, view.authPage(path.slice(1), '', Boolean(signupCode), Object.keys(channels).length > 0));
      const email = (form.email ?? '').trim().toLowerCase();
      const password = form.password ?? '';
      const bad = (text, status = 422) => send(status, view.authPage(path.slice(1), text, Boolean(signupCode), Object.keys(channels).length > 0));
      if (await tooMany(db, `login:${ip}|${email}`, 10, 900_000)) return bad('Too many tries. Wait 15 minutes.', 429);
      let business = await one('SELECT * FROM businesses WHERE email = ?', email);
      if (path === '/signup') {
        const name = (form.name ?? '').trim().slice(0, 80);
        if (!name || !email.includes('@') || password.length < 10) return bad('Enter a name, an email and a password of 10 characters or more.');
        if (signupCode && sha(form.code ?? '') !== sha(signupCode)) return bad('That invite code is not right.', 403);
        if (business) return bad('That email already has an account.');
        const id = await db.insert('INSERT INTO businesses (name, email, password) VALUES (?,?,?)', name, email, hashPassword(password));
        business = { id };
      } else if (!business || !checkPassword(password, business.password)) return bad('Email or password is wrong.', 401);
      else if (business.totp_secret) {
        const step = matchStep(unseal(business.totp_secret, secret), form.code, business.totp_step ?? 0);
        if (!step) return bad('Enter the current code from your authenticator app.', 401);
        await run('UPDATE businesses SET totp_step = ? WHERE id = ?', step, business.id);
      }
      const token = newToken();
      await run('INSERT INTO sessions VALUES (?,?,?)', sha(token), business.id, Date.now() + SESSION_MS);
      return redirect('/', { 'set-cookie': cookie(token, SESSION_MS / 1000) });
    }

    const token = /(?:^|; )session=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
    const business = token && await one(`SELECT b.* FROM sessions s JOIN businesses b ON b.id = s.business_id
      WHERE s.hash = ? AND s.expires > ?`, sha(token), Date.now());
    if (!business) return redirect('/login');

    const pausesOf = () => db.all(`SELECT p.*, m.name FROM pauses p JOIN members m ON m.id = p.member_id
      WHERE m.business_id = ? ORDER BY p.id DESC`, business.id);
    const show = async (flash, status = 200) => {
      const q = (url.searchParams.get('q') ?? '').trim().slice(0, 80);
      return send(status, view.dashboard({
        business: await one('SELECT * FROM businesses WHERE id = ?', business.id), origin, flash, q, today: today(),
        members: await db.all('SELECT * FROM members WHERE business_id = ? AND instr(lower(name), lower(?)) > 0 ORDER BY name', business.id, q),
        total: await one('SELECT count(*) AS n FROM members WHERE business_id = ?', business.id).n,
        pauses: await pausesOf(),
        activity: await db.all(`SELECT e.state, e.at, m.name FROM events e JOIN pauses p ON p.id = e.pause_id
          JOIN members m ON m.id = p.member_id WHERE m.business_id = ? ORDER BY e.id DESC LIMIT 10`, business.id),
      }));
    };
    const invalid = (text) => show({ text }, 422);
    const int = (v, min, max) => (/^\d+$/.test(v) && +v >= min && +v <= max ? +v : null);
    const MEMBER_SQL = 'INSERT INTO members (business_id, name, amount, day, rail, subscription_id, email, phone, token) VALUES (?,?,?,?,?,?,?,?,?)';
    const row = (m) => [business.id, m.name, m.amount, m.day, m.rail, m.subscription_id, m.email, m.phone, newToken()];
    // One member: always looked up within the signed-in business.
    const route = /^\/members\/(\d+)(\/delete|\/pause|\/cancel|\/back|\/newlink)?$/.exec(path);
    if (route) {
      const member = await one('SELECT * FROM members WHERE id = ? AND business_id = ?', +route[1], business.id);
      if (!member) return send(404, view.notFound());
      const here = `/members/${member.id}`;
      const showMember = async (text) => send(text ? 422 : 200, view.editPage({
        member, origin, today: today(), flash: text && { text }, pause: await openPause(db, member.id),
      }));
      const action = route[2];
      if (!post) return action ? send(404, view.notFound()) : showMember();
      if (action === '/delete') {
        if (await openPause(db, member.id)) return showMember('Finish or cancel the open pause first.');
        if (await one('SELECT id FROM payments WHERE member_id = ?', member.id)) return showMember('This member has payment records, which must be kept.');
        await run('DELETE FROM events WHERE pause_id IN (SELECT id FROM pauses WHERE member_id = ?)', member.id);
        await run('DELETE FROM pauses WHERE member_id = ?', member.id);
        await run('DELETE FROM members WHERE id = ?', member.id);
        return redirect('/');
      }
      if (action === '/newlink') {
        await run('UPDATE members SET token = ? WHERE id = ?', newToken(), member.id);
        return redirect(here);
      }
      if (action === '/pause') {
        const result = await createPause(db, member, business, { from: form.from, to: form.to }, today());
        if (!result.ok) return showMember(result.message);
        await advance().catch(console.error);
        return redirect(here);
      }
      if (action === '/cancel') {
        await cancelPause(db, member.id);
        return redirect(here);
      }
      if (action === '/back') {
        if (await endEarly(db, member, today())) await advance().catch(console.error);
        return redirect(here);
      }
      const m = memberFields(form);
      if (!m) return showMember('Check the member details.');
      const billingChanged = ['amount', 'day', 'rail', 'subscription_id'].some((k) => m[k] !== member[k]);
      if (billingChanged && await openPause(db, member.id)) return showMember('Billing details cannot change while a pause is open.');
      await run('UPDATE members SET name = ?, amount = ?, day = ?, rail = ?, subscription_id = ?, email = ?, phone = ? WHERE id = ?',
        m.name, m.amount, m.day, m.rail, m.subscription_id, m.email, m.phone, member.id);
      return redirect(here);
    }

    const receipts = () => db.all(`SELECT p.*, m.name FROM payments p JOIN members m ON m.id = p.member_id
      WHERE p.business_id = ? ORDER BY p.id DESC`, business.id);
    const showPayments = async (text) => {
      const members = await db.all('SELECT * FROM members WHERE business_id = ? ORDER BY name', business.id);
      const pauses = await pausesOf(), payments = await receipts();
      return send(text ? 422 : 200, view.paymentsPage({
        business: await one('SELECT * FROM businesses WHERE id = ?', business.id), payments, origin, today: today(), flash: text && { text },
        rows: members.map((m) => monthStatus(m, pauses, payments, today())),
      }));
    };
    if (post && path === '/payments') {
      const member = await one('SELECT * FROM members WHERE id = ? AND business_id = ?', Number(form.member) || 0, business.id);
      if (!member) return send(404, view.notFound());
      return await recordPayment(db, member, form) ? redirect('/payments') : showPayments('That month is already recorded, or the details are wrong.');
    }
    const voided = post && /^\/payments\/(\d+)\/void$/.exec(path);
    if (voided) {
      await run('UPDATE payments SET voided_at = ? WHERE id = ? AND business_id = ? AND voided_at IS NULL', Date.now(), +voided[1], business.id);
      return redirect('/payments');
    }
    if (post && path === '/upi') {
      const upi = cleanUpiId(form.upi_id);
      if (!upi) return showPayments('That does not look like a UPI ID.');
      await run('UPDATE businesses SET upi_id = ? WHERE id = ?', upi, business.id);
      return redirect('/payments');
    }
    if (!post) {
      if (path === '/') return show();
      if (path === '/payments') return showPayments();
      if (path === '/members.csv') {
        return send(200, membersCsv(await db.all('SELECT * FROM members WHERE business_id = ? ORDER BY name', business.id)),
          'text/csv; charset=utf-8', { 'content-disposition': 'attachment; filename="members.csv"' });
      }
      if (path === '/payments.csv') {
        return send(200, paymentsCsv(await receipts()), 'text/csv; charset=utf-8', { 'content-disposition': 'attachment; filename="payments.csv"' });
      }
      if (path === '/export.csv') {
        return send(200, toCsv(await pausesOf()), 'text/csv; charset=utf-8', { 'content-disposition': 'attachment; filename="pauses.csv"' });
      }
      return send(404, view.notFound());
    }
    if (path === '/logout') {
      await run('DELETE FROM sessions WHERE hash = ?', sha(token));
      return redirect('/login', { 'set-cookie': cookie('', 0) });
    }
    if (path === '/members') {
      const m = memberFields(form);
      if (!m) return invalid('Check the member details.');
      await run(MEMBER_SQL, ...row(m));
      return redirect('/');
    }
    if (path === '/import') {
      const { members, error } = parseImport(form.csv);
      if (error) return invalid(error);
      await db.insertMany(MEMBER_SQL, members.map(row));
      return redirect('/');
    }
    if (path === '/password') {
      if (!checkPassword(form.current ?? '', business.password)) return invalid('Current password is wrong.');
      if ((form.next ?? '').length < 10) return invalid('Use 10 characters or more.');
      await run('UPDATE businesses SET password = ? WHERE id = ?', hashPassword(form.next), business.id);
      await run('DELETE FROM sessions WHERE business_id = ? AND hash != ?', business.id, sha(token));
      return show({ ok: true, text: 'Password changed. Other devices are signed out.' });
    }
    if (path === '/2fa/start') {
      if (business.totp_secret) return invalid('Two-step sign-in is already on.');
      const fresh = newSecret();
      await run('UPDATE businesses SET totp_pending = ? WHERE id = ?', seal(fresh, secret), business.id);
      return send(200, view.twoStepPage({ secret: fresh, email: business.email }));
    }
    if (path === '/2fa/confirm') {
      if (!business.totp_pending) return redirect('/');
      const pending = unseal(business.totp_pending, secret);
      const step = matchStep(pending, form.code);
      if (!step) return send(422, view.twoStepPage({ secret: pending, email: business.email, flash: { text: 'That code did not match.' } }));
      await run('UPDATE businesses SET totp_secret = totp_pending, totp_pending = NULL, totp_step = ? WHERE id = ?', step, business.id);
      await run('DELETE FROM sessions WHERE business_id = ? AND hash != ?', business.id, sha(token));
      return show({ ok: true, text: 'Two-step sign-in is on.' });
    }
    if (path === '/2fa/off') {
      if (await tooMany(db, `2fa:${business.id}`, 10, 900_000)) return invalid('Too many tries. Wait 15 minutes.');
      if (!business.totp_secret || !checkPassword(form.current ?? '', business.password)
        || !matchStep(unseal(business.totp_secret, secret), form.code, business.totp_step ?? 0)) return invalid('Password or code is wrong.');
      await run('UPDATE businesses SET totp_secret = NULL, totp_step = NULL WHERE id = ?', business.id);
      return show({ ok: true, text: 'Two-step sign-in is off.' });
    }
    if (path === '/webhook') {
      if ((form.webhook_secret ?? '').length < 12) return invalid('Use a webhook secret of 12 characters or more.');
      await run('UPDATE businesses SET webhook_secret = ? WHERE id = ?', seal(form.webhook_secret, secret), business.id);
      return redirect('/');
    }
    if (path === '/settings') {
      const days = int(form.max_days, 7, 90), count = int(form.max_per_year, 1, 12);
      if (!days || !count) return invalid('Check the rules.');
      await run('UPDATE businesses SET max_days = ?, max_per_year = ? WHERE id = ?', days, count, business.id);
      return redirect('/');
    }
    if (path === '/razorpay') {
      if (!isTestKey(form.key_id ?? '') || !form.secret) return invalid('Only Razorpay test keys (rzp_test_…) are accepted.');
      await run('UPDATE businesses SET rzp_key_id = ?, rzp_secret = ? WHERE id = ?', form.key_id, seal(form.secret, secret), business.id);
      return redirect('/');
    }
    const done = /^\/pauses\/(\d+)\/done$/.exec(path);
    if (done) {
      await run(`UPDATE pauses SET state = CASE state WHEN 'manual_pause' THEN 'paused_by_hand' ELSE 'done' END, note = NULL
        WHERE id = ? AND state IN ('manual_pause','manual_resume') AND member_id IN (SELECT id FROM members WHERE business_id = ?)`,
        +done[1], business.id);
      return redirect('/');
    }
    return send(404, view.notFound());
  }

  const handler = (req, res) => handle(req, res).catch((error) => {
    console.error(error);
    if (!res.headersSent) res.writeHead(500);
    res.end('Something went wrong.');
  });
  return { server: createServer(handler), handler, advance };
}
