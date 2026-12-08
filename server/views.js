import { RAILS } from '../src/engine.js';
import { METHODS, upiLink } from './payments.js';

// Every interpolated value is escaped unless it came from html`` itself.
class Safe { constructor(s) { this.s = s; } toString() { return this.s; } }
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const put = (v) => Array.isArray(v) ? v.map(put).join('') : v instanceof Safe ? v.s : v === false ? '' : esc(v);
export const html = (strings, ...values) => new Safe(strings.reduce((out, s, i) => out + put(values[i - 1]) + s));

const rupees = (n) => '₹' + n.toLocaleString('en-IN');
const date = (iso) => new Date(iso + 'T00:00:00Z').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const STATE = { scheduled: 'Booked', paused: 'Paused', manual_pause: 'Pause by hand', manual_resume: 'Resume by hand', paused_by_hand: 'Paused', done: 'Finished', cancelled: 'Cancelled', failed: 'Needs attention' };
const ICONS = {
  home: 'M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z', pauses: 'M8 5v14M16 5v14',
  members: 'M16 20v-1a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v1M9.5 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7M21 20v-1a4 4 0 0 0-3-3.9M16 4.1a3.5 3.5 0 0 1 0 6.8',
  rules: 'M4 7h10M18 7h2M4 17h4M12 17h8M14 4v6M8 14v6', razorpay: 'M3 7h18v11H3zM3 11h18',
  account: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8M4 21a8 8 0 0 1 16 0', guide: 'M5 4h13v16H5zM9 9h5M9 13h5',
};
const icon = (name) => html`<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${ICONS[name]}"/></svg>`;
const initials = (name) => name.trim().split(/\s+/).slice(0, 2).map((w) => [...w][0]).join('').toUpperCase();
const avatar = (name) => html`<span class="avatar c${[...name].reduce((n, c) => n + c.codePointAt(0), 0) % 5}" aria-hidden="true">${initials(name)}</span>`;
const who = (name, detail, href) => html`<span class="who">${avatar(name)}<span>${href ? html`<a href="${href}">${name}</a>` : html`<b>${name}</b>`}<small>${detail}</small></span></span>`;

const live = (p) => !['cancelled', 'failed'].includes(p.state);

// Fees skipped, grouped by the month each pause starts: two months back, three ahead.
function chart(pauses, today) {
  const months = [-2, -1, 0, 1, 2, 3].map((n) => new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - 1 + n, 1)));
  const totals = months.map((m) => pauses.filter((p) => live(p) && p.from_date.startsWith(m.toISOString().slice(0, 7))).reduce((s, p) => s + p.saved, 0));
  const max = Math.max(...totals, 1);
  return html`<svg class="chart" viewBox="0 0 600 220" role="img" aria-label="Fees skipped by month">
    ${[40, 100, 160].map((y) => html`<line x1="0" x2="600" y1="${y}" y2="${y}"/>`)}
    ${months.map((m, i) => {
      const h = totals[i] ? Math.max(8, Math.round(150 * totals[i] / max)) : 3;
      const x = i * 100 + 26;
      return html`<g><rect class="${totals[i] ? 'bar' : 'none'}" x="${x}" y="${190 - h}" width="48" height="${h}" rx="${h > 8 ? 6 : 1}"/>
        ${totals[i] > 0 && html`<text class="value" x="${x + 24}" y="${182 - h}">${rupees(totals[i])}</text>`}
        <text x="${x + 24}" y="212">${m.toLocaleDateString('en-IN', { month: 'short', timeZone: 'UTC' })}</text></g>`;
    })}</svg>`;
}

const HAPPENED = { scheduled: 'Pause booked', paused: 'Paused in Razorpay', paused_by_hand: 'Paused by hand', manual_pause: 'Waiting for you to pause', manual_resume: 'Waiting for you to resume', done: 'Pause finished', cancelled: 'Booking cancelled', failed: 'Needs attention' };
const when = (ms) => new Date(Number(ms)).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
const message = (m) => m && html`<p class="${m.ok ? 'ok' : 'error'}" role="status">${m.text}</p>`;

const brand = html`<a class="mark" href="/"><img src="/logo.svg" alt="" width="30" height="30">rukko</a>`;
const page = (title, body, { kind = 'plain', nav = '', installable = false } = {}) => String(html`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>${title} · Rukko</title><link rel="icon" href="/logo.svg" type="image/svg+xml"><link rel="stylesheet" href="/app.css"><script src="/theme.js"></script>
${installable && html`<link rel="manifest" href="/manifest.webmanifest"><meta name="theme-color" content="#08173a"><link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">`}</head>
<body class="${kind}"><header>${brand}${nav}</header><main>${body}</main></body></html>`);

export const authPage = (mode, error, needsCode, customers) => {
  const signup = mode === 'signup';
  return page(signup ? 'Create account' : 'Sign in', html`<aside class="pitch"><h2>Pause instead of cancel.</h2>
    <p>Members skip the months they are away. Billing restarts by itself.</p>
    <ul><li>A private pause link for every member</li><li>Your own limits on length and frequency</li><li>Works with your Razorpay subscriptions in test mode</li></ul>
    <div class="preview" aria-hidden="true"><small>Example</small><b>₹2,998 skipped</b><span>Two months away, member kept</span></div></aside>
  <form class="card narrow" method="post" action="/${mode}">
    <h1>${signup ? 'Keep members who travel' : 'Welcome back'}</h1>
    ${message(error && { text: error })}
    ${signup && html`<label>Business name<input name="name" required maxlength="80"></label>`}
    <label>Email<input type="email" name="email" required maxlength="200" autocomplete="username"></label>
    <label>Password<input type="password" name="password" required minlength="10" maxlength="200" autocomplete="${signup ? 'new-password' : 'current-password'}"></label>
    ${!signup && html`<label>Two-step code (only if you turned it on)<input name="code" inputmode="numeric" maxlength="6" autocomplete="one-time-code"></label>`}
    ${signup && needsCode && html`<label>Invite code<input name="code" required autocomplete="off"></label>`}
    <button>${signup ? 'Create account' : 'Sign in'}</button>
    <p class="muted">${signup ? html`Have an account? <a href="/login">Sign in</a>` : html`New here? <a href="/signup">Create an account</a>`}</p>
    ${!signup && html`<p class="muted"><a href="/forgot">Forgot password?</a></p>`}
    <p class="muted"><a href="/privacy">Privacy</a> · <a href="/terms">Terms</a></p>
    ${customers && html`<p class="muted">Here to pause your own plan? <a href="/me">Customer sign-in</a></p>`}
  </form>`, { kind: 'auth', installable: true });
};

const share = (origin, m) => `https://wa.me/?text=${encodeURIComponent(`Hi ${m.name}, going away? Pause your plan here: ${origin}/p/${m.token}`)}`;
const OPEN = ['scheduled', 'paused', 'paused_by_hand', 'manual_pause', 'manual_resume'];

const railSelect = (rail) => html`<select name="rail">${[['upi', 'UPI'], ['card', 'Card'], ['enach', 'eNACH']]
  .map(([v, label]) => v === rail ? html`<option value="${v}" selected>${label}</option>` : html`<option value="${v}">${label}</option>`)}</select>`;

export const editPage = ({ member, pause, origin, today, flash }) => page(member.name, html`
  <p><a href="/">Back to dashboard</a></p><h1>${member.name}</h1>${message(flash)}
  <section class="card"><h2>Pause link</h2><input readonly value="${origin}/p/${member.token}" aria-label="Pause link">
    <p><a href="${share(origin, member)}" target="_blank" rel="noopener noreferrer">Send on WhatsApp</a></p>
    <form method="post" action="/members/${member.id}/newlink"><button class="ghost">Make a new link</button></form>
    <small>The old link stops working. Use this if it was shared with the wrong person.</small></section>
  <section class="card"><h2>Pause</h2>
    ${pause ? html`<p>${STATE[pause.state]}: ${date(pause.from_date)} to ${date(pause.to_date)}</p>
      ${pause.state === 'scheduled' && html`<form method="post" action="/members/${member.id}/cancel"><button class="ghost">Cancel this pause</button></form>`}
      ${['paused', 'paused_by_hand'].includes(pause.state) && html`<form method="post" action="/members/${member.id}/back"><button>Member is back: resume now</button></form>`}`
    : html`<form class="row" method="post" action="/members/${member.id}/pause">
      <label>From<input type="date" name="from" min="${today}" required></label>
      <label>Until<input type="date" name="to" min="${today}" required></label><button>Book pause</button></form>`}</section>
  <section class="card"><h2>Details</h2><form class="row" method="post" action="/members/${member.id}">
    <label>Name<input name="name" value="${member.name}" required maxlength="80"></label>
    <label>Amount ₹<input type="number" name="amount" value="${member.amount}" required min="1" max="100000"></label>
    <label>Billing day<input type="number" name="day" value="${member.day}" required min="1" max="31"></label>
    <label>Paid by${railSelect(member.rail)}</label>
    <label>Subscription ID<input name="subscription_id" value="${member.subscription_id}" pattern="sub_[A-Za-z0-9]+"></label>
    <label>Email<input type="email" name="email" value="${member.email}" maxlength="200"></label>
    <label>Mobile<input type="tel" name="phone" value="${member.phone}" maxlength="16"></label>
    <button>Save</button></form></section>
  <section class="card"><h2>Remove member</h2><p class="muted">Deletes this member and their pause history. This cannot be undone.</p>
    <form method="post" action="/members/${member.id}/delete" class="row"><label class="check"><input type="checkbox" required> Yes, delete ${member.name}</label><button class="ghost">Delete</button></form></section>`);

export const dashboard = ({ business, members, total, pauses, activity, origin, flash, q, today }) => {
  const open = pauses.filter((p) => OPEN.includes(p.state));
  const back = open.filter((p) => p.to_date >= today).sort((a, b) => a.to_date.localeCompare(b.to_date)).slice(0, 5);
  const tasks = pauses.filter((p) => ['manual_pause', 'manual_resume', 'failed'].includes(p.state)).length;
  const kpi = (label, value, hint, cls = '') => html`<div class="card kpi ${cls}"><small>${label}</small><strong>${value}</strong><small>${hint}</small></div>`;
  return page('Dashboard', html`
  <div id="home" class="top"><div><h1>${business.name}</h1><small>${date(today)}</small></div>
    <span class="tag test">Test mode</span><a class="btn" href="#add">Add member</a></div>${message(flash)}
  <section class="stats">
    ${kpi('Fees skipped by pauses', rupees(pauses.filter(live).reduce((s, p) => s + p.saved, 0)), 'Across all booked pauses', 'hero')}
    ${kpi('Members', total, 'With a pause link')}
    ${kpi('Open pauses', open.length, 'Booked or running')}
    ${kpi('Need you', tasks, tasks ? 'See the pauses table' : 'Nothing to do')}
  </section>
  <section class="split">
    <div class="card"><h2>Fees skipped by month</h2>${chart(pauses, today)}</div>
    <div class="card"><h2>Coming back next</h2>${back.length
      ? html`<ul class="people">${back.map((p) => html`<li>${who(p.name, `Pause ends ${date(p.to_date)}`)}</li>`)}</ul>`
      : html`<p class="muted">No one is away. Booked pauses show here.</p>`}</div>
  </section>
  <section class="card" id="pauses"><div class="head"><h2>Pauses</h2>${pauses.length > 0 && html`<a class="btn ghost" href="/export.csv">Download CSV</a>`}</div>
    ${pauses.length ? html`<div class="scroll"><table><tr><th>Member</th><th>Dates</th><th class="num">Skipped</th><th>Status</th><th></th></tr>
    ${pauses.map((p) => html`<tr><td>${who(p.name, `${p.skipped} ${p.skipped === 1 ? 'debit' : 'debits'}`)}</td><td>${date(p.from_date)} to ${date(p.to_date)}</td><td class="num">${rupees(p.saved)}</td>
      <td><span class="tag ${p.state}">${STATE[p.state]}</span>${p.note && html`<small>${p.note}</small>`}</td>
      <td>${p.state.startsWith('manual') && html`<form method="post" action="/pauses/${p.id}/done"><button class="small">I did it</button></form>`}</td></tr>`)}
    </table></div>` : html`<p class="empty">No pauses yet. Send a member their link.</p>`}</section>
  <section class="card" id="members"><div class="head"><h2>Members</h2>
    <form class="search" method="get" action="/"><input type="search" name="q" value="${q}" maxlength="80" placeholder="Search by name" aria-label="Search by name"><button class="ghost">Search</button></form></div>
    ${q && !members.length && html`<p class="empty">No member matches “${q}”.</p>`}
    ${members.length > 0 && html`<div class="scroll"><table><tr><th>Member</th><th class="num">Monthly</th><th>Paid by</th><th>Pause link</th></tr>
    ${members.map((m) => html`<tr><td>${who(m.name, `Debits on day ${m.day}`, `/members/${m.id}`)}</td><td class="num">${rupees(m.amount)}</td><td><span class="tag rail">${RAILS[m.rail].name}</span></td>
      <td><div class="link"><input readonly value="${origin}/p/${m.token}" aria-label="Pause link for ${m.name}"><a class="btn ghost" href="${share(origin, m)}" target="_blank" rel="noopener noreferrer">WhatsApp</a></div></td></tr>`)}</table></div>`}
    <h2 id="add">Add a member</h2>
    <form class="row" method="post" action="/members">
      <label>Name<input name="name" required maxlength="80"></label>
      <label>Amount ₹<input type="number" name="amount" required min="1" max="100000"></label>
      <label>Billing day<input type="number" name="day" required min="1" max="31"></label>
      <label>Paid by<select name="rail"><option value="upi">UPI</option><option value="card">Card</option><option value="enach">eNACH</option></select></label>
      <label>Subscription ID (optional)<input name="subscription_id" pattern="sub_[A-Za-z0-9]+" placeholder="sub_…"></label>
      <label>Email (optional)<input type="email" name="email" maxlength="200"></label>
      <label>Mobile (optional)<input type="tel" name="phone" maxlength="16"></label>
      <button>Add member</button>
    </form>
    <details><summary>Import many from a spreadsheet</summary><form method="post" action="/import">
      <label>One per line: name, amount, billing day, upi/card/enach, then optionally subscription ID, email, mobile<textarea name="csv" rows="5" required placeholder="Priya Shah,1499,5,upi"></textarea></label>
      <button>Import</button></form></details></section>
  <section class="card" id="activity"><h2>Recent activity</h2>${activity.length
    ? html`<ul class="people">${activity.map((e) => html`<li>${who(e.name, `${HAPPENED[e.state]} · ${when(e.at)}`)}</li>`)}</ul>`
    : html`<p class="muted">Bookings, pauses and resumes show here.</p>`}</section>
  <section class="card" id="rules"><h2>Your rules</h2><form class="row" method="post" action="/settings">
    <label>Longest pause (days)<input type="number" name="max_days" min="7" max="90" value="${business.max_days}" required></label>
    <label>Pauses per year<input type="number" name="max_per_year" min="1" max="12" value="${business.max_per_year}" required></label>
    <button>Save rules</button></form></section>
  <section class="card" id="razorpay"><h2>Razorpay, test mode</h2>
    <p class="muted">${business.rzp_key_id ? `Connected with ${business.rzp_key_id}.` : 'Not connected. Pauses show up as tasks for you to do by hand.'}</p>
    <form class="row" method="post" action="/razorpay">
      <label>Test key ID<input name="key_id" pattern="rzp_test_[A-Za-z0-9]+" required autocomplete="off"></label>
      <label>Test key secret<input type="password" name="secret" required autocomplete="off"></label>
      <button>Connect</button></form>
    <p class="muted">Optional webhook, so changes made in Razorpay show here. URL: ${origin}/webhooks/${business.id}. Events: subscription.charged, subscription.paused, subscription.resumed, subscription.cancelled.</p>
    <form class="row" method="post" action="/webhook"><label>Webhook secret${business.webhook_secret ? ' (saved)' : ''}<input type="password" name="webhook_secret" required minlength="12" autocomplete="off"></label><button>Save webhook</button></form></section>
  <section class="card" id="account"><h2>Account</h2><form class="row" method="post" action="/password">
    <label>Current password<input type="password" name="current" required autocomplete="current-password"></label>
    <label>New password<input type="password" name="next" required minlength="10" autocomplete="new-password"></label>
    <button>Change password</button></form>
    <h2>Two-step sign-in</h2>${business.totp_secret
      ? html`<form class="row" method="post" action="/2fa/off"><label>Password<input type="password" name="current" required></label><label>Code from your app<input name="code" required maxlength="6"></label><button class="ghost">Turn off</button></form>`
      : html`<form method="post" action="/2fa/start"><button class="ghost">Set up</button></form>`}
    <h2>Your data</h2><p><a href="/members.csv">Members CSV</a> · <a href="/export.csv">Pauses CSV</a> · <a href="/payments.csv">Payments CSV</a></p></section>`,
  { kind: 'dash', installable: true, nav: html`<nav aria-label="Dashboard">${[['home', 'Home'], ['pauses', 'Pauses'], ['members', 'Members'], ['rules', 'Rules'], ['razorpay', 'Razorpay'], ['account', 'Account']]
    .map(([id, label]) => html`<a href="#${id}">${icon(id)}${label}</a>`)}<a href="/payments">${icon('razorpay')}Payments</a><a href="/guide.html">${icon('guide')}Guide</a></nav>
    <form method="post" action="/logout"><button class="ghost">Sign out</button></form>` });
};

export const memberPage = ({ member, business, pause, preview, history, month, receipts, today, flash }) => page('Pause your plan', html`
  <div class="card narrow pay">
    <div class="merchant">${avatar(business.name)}<div><b>${business.name}</b><small>${member.name}</small></div></div>
    <div class="amount"><strong>${rupees(member.amount)}</strong><small>every month on day ${member.day}</small></div>
    <h1>${!pause ? 'Going away?' : pause.state === 'scheduled' ? 'Pause booked' : 'You’re on pause'}</h1>
    ${message(flash)}
    ${pause ? html`<p class="ok">Pause ${pause.state === 'scheduled' ? 'booked' : 'in progress'}: ${date(pause.from_date)} to ${date(pause.to_date)}. You keep ${rupees(pause.saved)}.</p>
      ${pause.state === 'scheduled' && html`<form method="post" action="/p/${member.token}/cancel"><button class="ghost">Cancel this pause</button></form>`}
      ${['paused', 'paused_by_hand'].includes(pause.state) && html`<form method="post" action="/p/${member.token}/back"><button>I’m back early</button></form>`}`
    : preview ? html`<p class="ok">${date(preview.from)} to ${date(preview.to)}: ${preview.skipped} ${preview.skipped === 1 ? 'payment' : 'payments'} skipped. You keep ${rupees(preview.saved)}.</p>
      <form method="post" action="/p/${member.token}"><input type="hidden" name="from" value="${preview.from}"><input type="hidden" name="to" value="${preview.to}"><button>Confirm pause</button></form>
      <a href="/p/${member.token}">Change dates</a>`
    : html`<form method="post" action="/p/${member.token}">
      <div class="two"><label>Pause from<input type="date" name="from" min="${today}" required></label>
      <label>Until<input type="date" name="to" min="${today}" required></label></div>
      <button name="preview" value="1">See what I save</button></form>
      <small>Up to ${business.max_days} days. Billing restarts by itself.</small>`}
    <h2>${monthName(month.month)}</h2><p>${dueTag(month.status)} ${rupees(member.amount)}, ${date(month.date)}</p>
    ${month.status === 'due' && business.upi_id && html`<a class="btn" href="${upiLink(business, member.amount, `${monthName(month.month)} fee`)}">Pay with UPI</a>
      <small>Opens your UPI app. Skip this if your auto-debit already took it.</small>`}
    ${receipts.length > 0 && html`<h2>Receipts</h2><ul class="people">${receipts.map((p) => html`<li><a href="/r/${p.token}">${monthName(p.month)}, ${rupees(p.amount)}</a></li>`)}</ul>`}
    <small><a href="/privacy">Privacy</a> · <a href="/terms">Terms</a></small>
    ${history.length > 0 && html`<h2>Past pauses</h2><ul class="people">${history.map((p) => html`<li>${date(p.from_date)} to ${date(p.to_date)}<small>${p.state === 'done' ? `Finished, you kept ${rupees(p.saved)}` : 'Cancelled'}</small></li>`)}</ul>`}
  </div>`);

export const notFound = () => page('Not found', html`<div class="card narrow"><h1>Nothing here</h1><p>Check the link, or ask your business for a new one.</p></div>`);

export const customerPage = ({ channels, channel = channels[0], contact, flash }) => {
  const label = { email: 'Email', phone: 'Mobile number' };
  return page('Pause your plan', html`<div class="card narrow pay"><h1>${contact ? 'Enter your code' : 'Pause your plan'}</h1>${message(flash)}
    ${contact ? html`<p class="muted">If ${contact} is on a business’s list, we sent it a 6-digit code.</p>
      <form method="post" action="/me/code"><input type="hidden" name="channel" value="${channel}"><input type="hidden" name="contact" value="${contact}">
        <label>Code<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required></label><button>Continue</button></form>
      <a href="/me">Start again</a>`
    : channels.map((c) => html`<form method="post" action="/me"><input type="hidden" name="channel" value="${c}">
        <label>${label[c]}<input type="${c === 'email' ? 'email' : 'tel'}" name="contact" required maxlength="200" autocomplete="${c === 'email' ? 'email' : 'tel'}"></label>
        <button>Send code to my ${c === 'email' ? 'email' : 'phone'}</button></form>`)}
  </div>`);
};

export const plansPage = (plans) => page('Your plans', html`<div class="card narrow pay"><h1>Your plans</h1>
  <ul class="people">${plans.map((p) => html`<li>${who(p.name, 'Open to pause', `/p/${p.token}`)}</li>`)}</ul></div>`);

const monthName = (m) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const DUE = { paid: ['done', 'Paid'], paused: ['rail', 'Paused'], due: ['failed', 'Due'], upcoming: ['scheduled', 'Upcoming'] };
const dueTag = (s) => html`<span class="tag ${DUE[s][0]}">${DUE[s][1]}</span>`;

export const paymentsPage = ({ business, rows, payments, origin, today, flash }) => {
  const sum = (list) => list.reduce((s, r) => s + r.member.amount, 0);
  const of = (status) => rows.filter((r) => r.status === status);
  const collected = payments.filter((p) => p.month === today.slice(0, 7) && !p.voided_at).reduce((s, p) => s + p.amount, 0);
  const remind = (r) => `https://wa.me/${r.member.phone ?? ''}?text=${encodeURIComponent(`Hi ${r.member.name}, ${rupees(r.member.amount)} for ${monthName(r.month)} at ${business.name} is due. Details: ${origin}/p/${r.member.token}`)}`;
  const kpi = (label, value) => html`<div class="card"><small>${label}</small><strong>${value}</strong></div>`;
  return page('Payments', html`<p><a href="/">Back to dashboard</a></p><h1>Payments, ${monthName(today.slice(0, 7))}</h1>${message(flash)}
    <section class="stats">${kpi('Collected', rupees(collected))}${kpi('Due now', rupees(sum(of('due'))))}${kpi('Upcoming', rupees(sum(of('upcoming'))))}${kpi('Skipped by pauses', rupees(sum(of('paused'))))}</section>
    <section class="card"><h2>This month</h2>${rows.length ? html`<div class="scroll"><table><tr><th>Member</th><th class="num">Amount</th><th>Status</th><th>Action</th></tr>
      ${rows.map((r) => html`<tr><td>${who(r.member.name, date(r.date), `/members/${r.member.id}`)}</td><td class="num">${rupees(r.member.amount)}</td><td>${dueTag(r.status)}</td>
        <td>${['due', 'upcoming'].includes(r.status) && html`<form class="link" method="post" action="/payments">
          <input type="hidden" name="member" value="${r.member.id}"><input type="hidden" name="month" value="${r.month}">
          <select name="method" aria-label="Paid by">${Object.entries(METHODS).map(([v, l]) => html`<option value="${v}">${l}</option>`)}</select>
          <input name="reference" maxlength="60" placeholder="Reference (optional)" aria-label="Reference"><button class="small">Mark paid</button>
          ${r.status === 'due' && html`<a href="${remind(r)}" target="_blank" rel="noopener noreferrer">Remind</a>`}</form>`}
          ${r.payment && html`<a href="/r/${r.payment.token}">Receipt</a>`}</td></tr>`)}</table></div>` : html`<p class="empty">Add members to see what is due.</p>`}</section>
    <section class="card"><div class="head"><h2>Receipts</h2>${payments.length > 0 && html`<a class="btn ghost" href="/payments.csv">Download CSV</a>`}</div>
      ${payments.length ? html`<div class="scroll"><table><tr><th>No.</th><th>Member</th><th>Month</th><th class="num">Amount</th><th>Method</th><th></th></tr>
      ${payments.slice(0, 30).map((p) => html`<tr><td><a href="/r/${p.token}">${p.id}</a></td><td>${p.name}</td><td>${monthName(p.month)}</td><td class="num">${rupees(p.amount)}</td><td>${METHODS[p.method]}<small>${p.reference}</small></td>
        <td>${p.voided_at ? html`<span class="tag cancelled">Voided</span>` : html`<form method="post" action="/payments/${p.id}/void"><button class="small ghost">Void</button></form>`}</td></tr>`)}
      </table></div>` : html`<p class="empty">Recorded payments appear here.</p>`}</section>
    <section class="card"><h2>Collect by UPI</h2><p class="muted">Customers get a “Pay with UPI” button on their page. Money goes straight to this ID. Rukko cannot see it arrive, so check your bank and mark it paid.</p>
      <form class="row" method="post" action="/upi"><label>Your UPI ID<input name="upi_id" value="${business.upi_id}" maxlength="128" placeholder="yourgym@okbank" required></label><button>Save</button></form></section>`);
};

export const receiptPage = ({ payment, business, member }) => page(`Receipt ${payment.id}`, html`<div class="card narrow pay">
  <div class="merchant">${avatar(business.name)}<div><b>${business.name}</b><small>Receipt no. ${payment.id}</small></div></div>
  <div class="amount"><strong>${rupees(payment.amount)}</strong><small>${payment.voided_at ? 'VOIDED: this receipt is not valid' : 'Recorded as received'}</small></div>
  <p>From ${member.name}<br>For ${monthName(payment.month)}<br>Paid by ${METHODS[payment.method]}${payment.reference && html`<br>Reference ${payment.reference}`}<br>Recorded ${when(payment.at)}</p>
  <small>Issued by ${business.name}. This is not a tax invoice.</small></div>`);

export const forgotPage = ({ canMail, sent, flash }) => page('Forgot password', html`<div class="card narrow pay"><h1>Forgot password</h1>${message(flash)}
  ${sent ? html`<p class="ok">If that email has an account, a reset link is on its way. It works for 30 minutes.</p>`
    : canMail ? html`<form method="post" action="/forgot"><label>Email<input type="email" name="email" required maxlength="200" autocomplete="username"></label><button>Email me a reset link</button></form>`
    : html`<p>Email is not set up here. Whoever runs this server can make a reset link with:</p><p><code>node server/reset-password.js you@example.com</code></p>`}
  <a href="/login">Back to sign in</a></div>`);

export const resetPage = ({ token, flash }) => page('New password', html`<div class="card narrow pay"><h1>New password</h1>${message(flash)}
  ${token ? html`<form method="post" action="/reset/${token}"><label>New password<input type="password" name="password" required minlength="10" maxlength="200" autocomplete="new-password"></label><button>Save password</button></form>`
    : html`<p>This link is wrong, used or expired. <a href="/forgot">Ask for a new one</a>.</p>`}</div>`);

export const twoStepPage = ({ secret, email, flash }) => page('Two-step sign-in', html`<div class="card narrow pay"><h1>Set up two-step sign-in</h1>${message(flash)}
  <p>In your authenticator app, add an account and enter this key:</p><p><code>${secret.match(/.{4}/g).join(' ')}</code></p>
  <p><a href="otpauth://totp/Rukko:${encodeURIComponent(email)}?secret=${secret}&issuer=Rukko">Or open it in an app on this device</a></p>
  <form method="post" action="/2fa/confirm"><label>6-digit code from the app<input name="code" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required></label><button>Turn on</button></form>
  <a href="/">Cancel</a></div>`);

const legal = (title, items) => page(title, html`<div class="card"><h1>${title}</h1>
  <p class="error">Draft template, not legal advice. The operator must complete it and have it reviewed before real customers use this service.</p>
  <ul>${items.map((i) => html`<li>${i}</li>`)}</ul><p><a href="/login">Back</a></p></div>`);
export const privacyPage = () => legal('Privacy', [
  'The business that added you decides why your data is used. Rukko processes it for that business.',
  'Stored: name, monthly amount, billing day, payment method type, subscription ID, email and mobile if given, pauses and payment records.',
  'Not stored: card numbers, bank account numbers or UPI PINs.',
  'Shared with, only when used: the hosting and database provider, Razorpay, the email provider and the SMS provider.',
  'To see, correct or delete your data, contact the business. Payment records may have to be kept.',
  'Operator to add: legal name, address, grievance contact and how long data is kept.',
]);
export const termsPage = () => legal('Terms', [
  'Rukko asks the payment gateway to pause and resume subscriptions on the dates chosen. It does not hold or move money.',
  'A pause is not guaranteed: the gateway or bank can refuse or delay it. Check your statement.',
  'The business sets the pause rules and handles refunds and disputes.',
  'Operator to add: legal name, governing law, fees, liability and how the service can be ended.',
]);
