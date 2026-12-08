import { RAILS, planPause, parseWindow, addDays } from './src/engine.js';

const $ = (s) => document.querySelector(s);
const now = new Date();
const today = new Date(now - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
const plan = { amount: 1499, day: 5 };
const fmt = (iso) => new Date(iso + 'T00:00:00Z').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const rupees = (n) => '₹' + n.toLocaleString('en-IN');
const LABEL = { charge: 'Debits', skip: 'Skipped', locked: 'Locked, debits' };
const CHIP = { charge: 'Scheduled', skip: 'Skipped', locked: 'Locked' };

// Only values produced by the engine reach this markup, never raw input.
function render(p) {
  if (!p.ok) return `<p class="error">${p.message}</p>`;
  const rows = p.debits.slice(0, 6).map((d, i) =>
    `<li class="${d.status}" style="--i:${i}"><span>${fmt(d.date)}</span><span><i>${CHIP[d.status]}</i>${
      d.status === 'skip' ? `<s>${rupees(plan.amount)}</s>` : rupees(plan.amount)}</span></li>`).join('');
  return `<div class="sum"><div><small>You keep</small><strong>${rupees(p.saved)}</strong></div>
      <div><small>Debits skipped</small><strong>${p.skipped}</strong></div>
      <div><small>Resumes</small><strong>${fmt(p.resumesOn).replace(/ \d{4}$/, '')}</strong></div></div>
    <ul class="rows">${rows}</ul><p class="note">${p.action}.</p>`;
}

// Hero console: defaults to the next two calendar months.
const form = $('#console');
const [y, m] = today.split('-').map(Number);
const iso = (yy, mm, d) => new Date(Date.UTC(yy, mm, d)).toISOString().slice(0, 10);
form.from.value = iso(y, m, 1);
form.to.value = iso(y, m + 2, 0);
form.from.min = form.to.min = today;
const update = () => {
  const data = new FormData(form);
  $('#result').innerHTML = render(planPause({ ...plan, rail: data.get('rail') }, { from: data.get('from'), to: data.get('to') }, today));
};
form.addEventListener('input', update);
form.addEventListener('submit', (e) => e.preventDefault());
update();

// How it works: one slider, four stages.
const sample = { from: iso(y, m, 1), to: iso(y, m + 2, 0) };
const done = planPause({ ...plan, rail: 'upi' }, sample, today);
const row = (a, b, c = '') => `<li class="${c}"><span>${a}</span><span>${b}</span></li>`;
const STAGES = [
  ['First, pick two dates', 'The payer says when they are away. Nothing is cancelled and nothing is signed again.',
    row('From', fmt(sample.from)) + row('Until', fmt(sample.to))],
  ['Then, check the rail', 'Each payment method honours a pause in its own way. One request covers them all.',
    Object.values(RAILS).map((r) => row(r.name, r.method === 'native' ? 'Native pause' : r.method === 'hold' ? 'Hold debit' : 'Not possible', r.method === 'unsupported' ? 'locked' : '')).join('')],
  ['Next, skip the debits', 'Charges inside the window are not raised. The mandate stays registered.',
    done.debits.slice(0, 4).map((d) => row(fmt(d.date), LABEL[d.status], d.status)).join('')],
  ['Last, resume alone', 'The pause has an end date, so nobody has to remember to switch billing back on.',
    row('Resumes', fmt(done.resumesOn), 'skip') + row('Next debit', done.nextCharge ? fmt(done.nextCharge) : fmt(addDays(done.resumesOn, 30)))],
];
const range = $('#step');
const stage = () => {
  const i = +range.value, [title, detail, rows] = STAGES[i];
  $('#clause').textContent = title;
  $('#detail').textContent = detail;
  $('#step-ui').innerHTML = `<ul class="rows">${rows}</ul>`;
  range.style.setProperty('--p', `${(i / 3) * 100}%`);
  range.setAttribute('aria-valuetext', title);
  document.querySelectorAll('.stops span').forEach((s, n) => s.classList.toggle('on', n === i));
};
range.addEventListener('input', stage);
stage();

// Plain-language window.
const phrase = $('#phrase');
const answer = () => {
  const w = parseWindow(phrase.value, today);
  $('#answer').innerHTML = w
    ? `<p>${fmt(w.from)} to ${fmt(w.to)}</p>` + render(planPause({ ...plan, rail: 'upi' }, w, today))
    : '<p class="error">Try “10 jan to 9 mar” or “skip january”.</p>';
};
phrase.addEventListener('input', answer);
document.querySelectorAll('.examples button').forEach((b) => b.addEventListener('click', () => { phrase.value = b.textContent; answer(); }));
answer();

// Entrances.
if ('IntersectionObserver' in window) {
  document.documentElement.classList.add('js');
  const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }), { threshold: 0.1 });
  document.querySelectorAll('.how-text,.how-ui,.how-range,.try>*,.faq h2,details,.tile').forEach((el, i) => {
    el.classList.add('reveal'); el.style.transitionDelay = `${(i % 3) * 70}ms`; io.observe(el);
  });
}

// Installable app.
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(console.error);
const install = $('#install');
let prompt = null;
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); prompt = e; install.hidden = false; });
install.addEventListener('click', async () => {
  if (!prompt) return;
  await prompt.prompt();
  prompt = null;
  install.hidden = true;
});
addEventListener('appinstalled', () => { install.hidden = true; });
// iOS has no install prompt, so say how.
if (/iphone|ipad|ipod/i.test(navigator.userAgent) && !navigator.standalone) $('#ios-hint').hidden = false;
