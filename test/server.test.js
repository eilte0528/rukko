import { createHmac } from 'node:crypto';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server/app.js';
import { openDb, postgres } from '../server/db.js';
import { pauseDay, tick } from '../server/pauses.js';
import { razorpay } from '../server/razorpay.js';
import { codeAt } from '../server/totp.js';

// DB=postgres runs the same tests against an in-process Postgres.
// One instance, wiped for each test: a new one per test uses too much memory.
let pg;
after(() => pg?.close());
async function testDb() {
  if (process.env.DB !== 'postgres') return openDb();
  const { PGlite } = await import('@electric-sql/pglite');
  pg ??= new PGlite({ parsers: { 20: Number } });
  await pg.exec('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  const query = (text, values) => pg.query(text, values);
  return postgres(query, async () => ({ query, release() {} }));
}

async function start(sub = { status: 'active' }, options = {}) {
  const db = await testDb();
  const calls = [];
  const clock = { today: '2026-12-08' };
  const gatewayFactory = () => ({
    fetch: async () => ({ ...sub }),
    pause: async () => { calls.push('pause'); sub.status = 'paused'; sub.pause_initiated_by = 'self'; },
    resume: async () => { calls.push('resume'); sub.status = 'active'; },
  });
  const origin = 'http://app.test';
  const { server, advance } = createApp({ db, secret: 'x'.repeat(32), origin, today: () => clock.today, gatewayFactory, ...options });
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const req = async (path, form, from = origin) => {
    const res = await fetch(base + path, {
      method: form ? 'POST' : 'GET', redirect: 'manual',
      headers: { cookie, ...(form && { origin: from }) }, body: form && new URLSearchParams(form),
    });
    cookie = res.headers.get('set-cookie')?.split(';')[0] ?? cookie;
    return { status: res.status, text: await res.text() };
  };
  const signup = (email = 'owner@gym.test') => { cookie = ''; return req('/signup', { name: 'Iron Yard', email, password: 'test-password-123' }); };
  const state = () => db.get('SELECT state, note FROM pauses ORDER BY id DESC');
  return { db, base, calls, clock, req, signup, advance, state, close: () => server.close() };
}
const member = { name: 'Asha', amount: '1499', day: '5', rail: 'upi', subscription_id: 'sub_TEST1' };
const window = { from: '2027-01-01', to: '2027-01-31' };

async function booked(sub) {
  const app = await start(sub);
  await app.signup();
  await app.req('/razorpay', { key_id: 'rzp_test_abc', secret: 'test-secret' });
  await app.req('/members', member);
  const link = `/p/${(await app.db.get('SELECT token FROM members')).token}`;
  assert.equal((await app.req(link, window)).status, 303);
  return { ...app, link };
}

test('a member books a pause, then it is applied and resumed on the right days', async (t) => {
  const app = await booked();
  t.after(app.close);
  assert.deepEqual(app.calls, []);
  app.clock.today = '2026-12-31';
  await app.advance(); await app.advance();
  assert.deepEqual(app.calls, ['pause']);
  app.clock.today = '2027-01-31';
  await app.advance();
  assert.deepEqual(app.calls, ['pause']);
  app.clock.today = '2027-02-01';
  await app.advance();
  assert.deepEqual(app.calls, ['pause', 'resume']);
  assert.equal((await app.state()).state, 'done');
  assert.match((await app.req('/')).text, /₹1,499/);
});

test('never pauses a subscription that is not active', async (t) => {
  const app = await booked({ status: 'authenticated' });
  t.after(app.close);
  app.clock.today = '2026-12-31';
  await app.advance();
  assert.deepEqual(app.calls, []);
  assert.match((await app.state()).note, /not active/);
});

test('never resumes a pause the member made themselves', async (t) => {
  const sub = { status: 'active' };
  const app = await booked(sub);
  t.after(app.close);
  app.clock.today = '2026-12-31';
  await app.advance();
  sub.pause_initiated_by = 'customer';
  app.clock.today = '2027-02-01';
  await app.advance();
  assert.deepEqual(app.calls, ['pause']);
  assert.equal((await app.state()).state, 'failed');
});

test('without Razorpay the owner gets pause and resume tasks', async (t) => {
  const app = await start();
  t.after(app.close);
  await app.signup();
  await app.req('/members', member);
  await app.req(`/p/${(await app.db.get('SELECT token FROM members')).token}`, window);
  const { id } = (await app.db.get('SELECT id FROM pauses'));
  app.clock.today = '2026-12-31';
  await app.advance();
  assert.equal((await app.state()).state, 'manual_pause');
  await app.req(`/pauses/${id}/done`, {});
  app.clock.today = '2027-02-01';
  await app.advance();
  assert.equal((await app.state()).state, 'manual_resume');
});

test('rules, isolation, escaping and origin checks', async (t) => {
  const app = await booked();
  t.after(app.close);
  assert.match((await app.req(app.link, { from: '2027-03-01', to: '2027-03-31' })).text, /already have a pause/);
  assert.equal((await app.req('/members', member, 'http://evil.test')).status, 403);
  await app.signup('other@gym.test');
  await app.req('/members', { ...member, name: '<script>x</script>' });
  const page = (await app.req('/')).text;
  assert.ok(!page.includes('<script>x'));
  assert.ok(!page.includes('Asha'));
  assert.match((await app.req('/razorpay', { key_id: 'rzp_live_abc', secret: 's' })).text, /Only Razorpay test keys/);
  assert.throws(() => razorpay('rzp_live_abc', 's'), /test keys/);
});

test('the pause is sent after the last debit the member still owes', () => {
  assert.equal(pauseDay({ rail: 'upi', day: 31 }, '2027-01-01', '2026-12-08'), '2027-01-01');
  assert.equal(pauseDay({ rail: 'upi', day: 5 }, '2027-01-01', '2026-12-08'), '2026-12-31');
});

test('edit, search, import, export and delete stay within one business', async (t) => {
  const app = await start();
  t.after(app.close);
  await app.signup();
  assert.match((await app.req('/import', { csv: 'Asha,1499,5,upi\nBad,x,1,upi' })).text, /Row 2 is not valid/);
  assert.equal((await app.db.get('SELECT count(*) n FROM members')).n, 0);
  await app.req('/import', { csv: 'name,amount,day,rail\nAsha,1499,5,upi\n=Evil,900,1,card' });
  const [asha, evil] = await app.db.all('SELECT * FROM members ORDER BY id');
  const found = (await app.req('/?q=ash')).text;
  assert.ok(found.includes(`/members/${asha.id}"`) && !found.includes(`/members/${evil.id}"`));
  await app.req(`/members/${evil.id}/pause`, window);
  assert.match((await app.req('/export.csv')).text, /"'=Evil"/);
  assert.match((await app.req(`/members/${evil.id}/delete`, {})).text, /open pause first/);
  await app.req(`/members/${asha.id}`, { name: 'Asha R', amount: '1599', day: '5', rail: 'upi' });
  assert.equal((await app.db.get('SELECT amount FROM members WHERE id = ?', asha.id)).amount, 1599);
  await app.signup('other@gym.test');
  assert.equal((await app.req(`/members/${asha.id}`)).status, 404);
  assert.equal((await app.req(`/members/${asha.id}/delete`, {})).status, 404);
});

test('a member back early is resumed at once and savings are corrected', async (t) => {
  const app = await booked();
  t.after(app.close);
  app.clock.today = '2026-12-31';
  await app.advance();
  app.clock.today = '2027-01-03';
  await app.req(`${app.link}/back`, {});
  await app.advance();
  assert.deepEqual(app.calls, ['pause', 'resume']);
  assert.equal((await app.db.get('SELECT saved FROM pauses')).saved, 0);
});

test('webhooks need a valid signature', async (t) => {
  const app = await booked();
  t.after(app.close);
  await app.req('/webhook', { webhook_secret: 'test-webhook-secret' });
  const body = JSON.stringify({ event: 'subscription.cancelled', payload: { subscription: { entity: { id: 'sub_TEST1' } } } });
  const send = (signature) => fetch(`${app.base}/webhooks/1`, { method: 'POST', body, headers: { 'x-razorpay-signature': signature } });
  assert.equal((await send('nope')).status, 401);
  assert.equal((await app.state()).state, 'scheduled');
  assert.equal((await send(createHmac('sha256', 'test-webhook-secret').update(body).digest('hex'))).status, 200);
  assert.equal((await app.state()).state, 'failed');
});

test('an invite code, when set, is required to sign up', async (t) => {
  const db = await testDb();
  const origin = 'http://app.test';
  const { server } = createApp({ db, secret: 'x'.repeat(32), origin, signupCode: 'test-invite' });
  await new Promise((r) => server.listen(0, r));
  t.after(() => server.close());
  const signup = (code) => fetch(`http://127.0.0.1:${server.address().port}/signup`, {
    method: 'POST', redirect: 'manual', headers: { origin },
    body: new URLSearchParams({ name: 'Gym', email: 'a@gym.test', password: 'test-password-123', code }),
  });
  assert.equal((await signup('wrong')).status, 403);
  assert.equal((await signup('test-invite')).status, 303);
});

test('a customer signs in with a code sent to their email or phone', async (t) => {
  const sent = [];
  const channel = async (to, code) => sent.push({ to, code });
  const app = await start(undefined, { send: { email: channel, phone: channel } });
  t.after(app.close);
  await app.signup();
  await app.req('/members', { ...member, email: 'Asha@Mail.test', phone: '98765 43210' });
  const { token } = await app.db.get('SELECT token FROM members');

  assert.match((await app.req('/me', { channel: 'email', contact: 'stranger@mail.test' })).text, /sent it a 6-digit code/);
  assert.equal(sent.length, 0);

  await app.req('/me', { channel: 'phone', contact: '+91 9876543210' });
  const { code } = sent[0];
  const wrong = code === '000000' ? '111111' : '000000';
  assert.equal((await app.req('/me/code', { channel: 'phone', contact: '9876543210', code: wrong })).status, 401);
  assert.equal((await app.req('/me/code', { channel: 'phone', contact: '9876543210', code })).status, 303);
  assert.equal((await app.req('/me/code', { channel: 'phone', contact: '9876543210', code })).status, 401);

  await app.req('/me', { channel: 'email', contact: 'asha@mail.test' });
  for (let i = 0; i < 5; i++) await app.req('/me/code', { channel: 'email', contact: 'asha@mail.test', code: 'nope' });
  assert.equal((await app.req('/me/code', { channel: 'email', contact: 'asha@mail.test', code: sent[1].code })).status, 401);
  assert.ok(token);
});

test('the cron address needs its secret', async (t) => {
  const app = await start(undefined, { cronSecret: 'test-cron-secret' });
  t.after(app.close);
  assert.equal((await fetch(`${app.base}/cron`)).status, 401);
  assert.equal((await fetch(`${app.base}/cron`, { headers: { authorization: 'Bearer test-cron-secret' } })).status, 200);
});

test('overlapping scheduler runs call the gateway once, and cancel waits its turn', async (t) => {
  const app = await booked();
  t.after(app.close);
  const calls = [];
  let release;
  const held = new Promise((r) => { release = r; });
  const gateway = {
    fetch: async () => { await held; return { status: 'active' }; },
    pause: async () => calls.push('pause'),
  };
  const run = () => tick(app.db, async () => gateway, '2026-12-31');
  const first = run();
  const claimed = async () => (await app.db.get('SELECT lease_until FROM pauses')).lease_until;
  while (!await claimed()) await new Promise((r) => setImmediate(r));
  await run();
  await app.req(`${app.link}/cancel`, {});
  release();
  await first;
  assert.deepEqual(calls, ['pause']);
  assert.equal((await app.state()).state, 'paused');
  assert.equal(await claimed(), null);
});

test('preview books nothing; history, new link and activity work', async (t) => {
  const app = await start();
  t.after(app.close);
  await app.signup();
  await app.req('/members', member);
  const token = async () => (await app.db.get('SELECT token FROM members')).token;
  const old = await token();
  const shown = (await app.req(`/p/${old}`, { ...window, preview: '1' })).text;
  assert.match(shown, /Confirm pause/);
  assert.ok(!shown.includes('class="error"'));
  assert.equal(await app.db.get('SELECT id FROM pauses'), undefined);

  const both = await Promise.all([app.req(`/p/${old}`, window), app.req(`/p/${old}`, window)]);
  assert.deepEqual(both.map((r) => r.status).sort(), [303, 422]);
  await app.req(`/p/${old}/cancel`, {});
  assert.match((await app.req(`/p/${old}`)).text, /Past pauses/);
  const dashboard = (await app.req('/')).text;
  assert.match(dashboard, /Pause booked ·/);
  assert.match(dashboard, /Booking cancelled ·/);

  const { id } = await app.db.get('SELECT id FROM members');
  await app.req(`/members/${id}/newlink`, {});
  assert.equal((await app.req(`/p/${old}`)).status, 404);
  assert.equal((await app.req(`/p/${await token()}`)).status, 200);
  await app.req(`/members/${id}/delete`, {});
  assert.equal(await app.db.get('SELECT id FROM events'), undefined);
});

test('payments: dues, one record a month, receipts, void, UPI link and isolation', async (t) => {
  const app = await start();
  t.after(app.close);
  await app.signup();
  await app.req('/members', member);
  const { id, token } = await app.db.get('SELECT id, token FROM members');
  assert.match((await app.req('/upi', { upi_id: 'not-an-id' })).text, /does not look like/);
  await app.req('/upi', { upi_id: 'ironyard@okbank' });
  assert.match((await app.req(`/p/${token}`)).text, /upi:\/\/pay\?pa=ironyard%40okbank/);

  const pay = { member: String(id), month: '2026-12', method: 'upi', reference: '=1+1' };
  assert.equal((await app.req('/payments', pay)).status, 303);
  assert.equal((await app.req('/payments', pay)).status, 422);
  const first = await app.db.get('SELECT * FROM payments');
  assert.match((await app.req(`/r/${first.token}`)).text, /Recorded as received/);
  assert.ok(!(await app.req(`/p/${token}`)).text.includes('upi://pay'));
  assert.match((await app.req('/payments.csv')).text, /"'=1\+1"/);
  assert.match((await app.req(`/members/${id}/delete`, {})).text, /payment records/);

  await app.signup('other@gym.test');
  assert.equal((await app.req('/payments', pay)).status, 404);
  await app.req(`/payments/${first.id}/void`, {});
  assert.equal((await app.db.get('SELECT voided_at FROM payments')).voided_at, null);
  await app.req('/login', { email: 'owner@gym.test', password: 'test-password-123' });
  await app.req(`/payments/${first.id}/void`, {});
  assert.match((await app.req(`/r/${first.token}`)).text, /VOIDED/);
  assert.equal((await app.req('/payments', pay)).status, 303);
});

test('a forgotten password is reset once, by email link, and signs out other sessions', async (t) => {
  const mails = [];
  const app = await start(undefined, { mail: async (to, subject, text) => mails.push({ to, text }) });
  t.after(app.close);
  await app.signup();
  const same = /If that email has an account/;
  assert.match((await app.req('/forgot', { email: 'nobody@gym.test' })).text, same);
  assert.equal(mails.length, 0);
  assert.match((await app.req('/forgot', { email: 'Owner@gym.test' })).text, same);
  const path = /\/reset\/[\w-]+/.exec(mails[0].text)[0];
  assert.equal((await app.req(path, { password: 'short' })).status, 422);
  assert.equal((await app.req(path, { password: 'a-new-password-456' })).status, 303);
  assert.equal((await app.req(path, { password: 'another-password-789' })).status, 404);
  assert.equal((await app.req('/')).status, 303);
  assert.equal((await app.req('/login', { email: 'owner@gym.test', password: 'test-password-123' })).status, 401);
  assert.equal((await app.req('/login', { email: 'owner@gym.test', password: 'a-new-password-456' })).status, 303);
});

test('two-step sign-in: RFC code, required at login, no replay', async (t) => {
  assert.equal(codeAt('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', 1), '287082');
  const app = await start();
  t.after(app.close);
  await app.signup();
  const key = /<code>([A-Z2-7 ]+)<\/code>/.exec((await app.req('/2fa/start', {})).text)[1].replaceAll(' ', '');
  const now = () => Math.floor(Date.now() / 30_000);
  const code = codeAt(key, now());
  assert.match((await app.req('/2fa/confirm', { code })).text, /Two-step sign-in is on/);
  const login = (extra) => app.req('/login', { email: 'owner@gym.test', password: 'test-password-123', ...extra });
  assert.equal((await login({})).status, 401);
  assert.equal((await login({ code })).status, 401);
  assert.equal((await login({ code: codeAt(key, now() + 1) })).status, 303);
});

test('webhooks record auto-debits once and notice outside pauses; owners are alerted', async (t) => {
  const mails = [];
  const app = await start(undefined, { mail: async (to, subject, text) => mails.push(text) });
  t.after(app.close);
  await app.signup();
  await app.req('/webhook', { webhook_secret: 'test-webhook-secret' });
  await app.req('/members', member);
  const send = async (event, payment) => {
    const body = JSON.stringify({ event, payload: { subscription: { entity: { id: 'sub_TEST1' } }, ...(payment && { payment: { entity: payment } }) } });
    const res = await fetch(`${app.base}/webhooks/1`, { method: 'POST', body, headers: { 'x-razorpay-signature': createHmac('sha256', 'test-webhook-secret').update(body).digest('hex') } });
    assert.equal(res.status, 200);
  };
  const charge = { id: 'pay_TEST1', amount: 149900, created_at: Date.parse('2026-12-05T06:00:00Z') / 1000 };
  await send('subscription.charged', charge);
  await send('subscription.charged', charge);
  assert.deepEqual((await app.db.all('SELECT month, amount, method FROM payments')).map((p) => ({ ...p })), [{ month: '2026-12', amount: 1499, method: 'auto' }]);

  await app.req(`/p/${(await app.db.get('SELECT token FROM members')).token}`, window);
  await send('subscription.paused');
  assert.equal((await app.state()).state, 'failed');

  await app.req(`/p/${(await app.db.get('SELECT token FROM members')).token}`, window);
  app.clock.today = '2026-12-31';
  await app.advance();
  assert.equal(mails.length, 1);
  assert.match((await app.req('/members.csv')).text, /"Asha"/);
});
