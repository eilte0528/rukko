// Browser-only sandbox. Same pause rules as the product; no server, no gateway.
import { planPause, pauseDay, addDays } from './src/engine.js';

const KEY = 'rukko-sandbox';
const $ = (s) => document.querySelector(s);
const start = new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
const fresh = () => ({ today: start, members: [], pauses: [], log: [] });
let state;
try { state = JSON.parse(localStorage.getItem(KEY)) ?? fresh(); } catch { state = fresh(); }

const rupees = (n) => '₹' + n.toLocaleString('en-IN');
const date = (iso) => new Date(iso + 'T00:00:00Z').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const el = (tag, text, cls) => Object.assign(document.createElement(tag), { textContent: text, className: cls ?? '' });
const say = (text, ok) => Object.assign($('#msg'), { textContent: text, className: text ? (ok ? 'ok' : 'error') : '' });
const note = (text) => state.log.unshift(`${date(state.today)}: ${text}`);

function tick() {
  for (const p of state.pauses) {
    const name = state.members[p.member].name;
    if (p.status === 'Booked' && state.today >= p.pauseOn) { p.status = 'Paused'; note(`Rukko paused ${name}'s plan.`); }
    if (p.status === 'Paused' && state.today > p.to) { p.status = 'Finished'; note(`Rukko resumed ${name}'s plan.`); }
  }
}

function render() {
  $('#today').textContent = date(state.today);
  $('#saved').textContent = rupees(state.pauses.reduce((sum, p) => sum + p.saved, 0));
  const select = $('#pause').member;
  const chosen = select.value;
  select.replaceChildren(...state.members.map((m, i) => new Option(m.name, i)));
  if (state.members[chosen]) select.value = chosen;
  $('#pause').from.min = $('#pause').to.min = state.today;
  $('#list').replaceChildren(...state.pauses.map((p) => {
    const row = document.createElement('tr');
    const status = document.createElement('td');
    status.append(el('span', p.status, `tag ${p.status === 'Booked' ? '' : 'done'}`));
    row.append(el('td', state.members[p.member].name), el('td', `${date(p.from)} to ${date(p.to)}`), el('td', rupees(p.saved)), status);
    return row;
  }));
  $('#log').replaceChildren(...state.log.slice(0, 20).map((t) => el('li', t)));
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* private mode: works, just not saved */ }
}

$('#add').addEventListener('submit', (e) => {
  e.preventDefault();
  const f = e.target;
  const name = f.elements.namedItem('name').value.trim();
  if (!name) return;
  state.members.push({ name, amount: +f.amount.value, day: +f.day.value, rail: f.rail.value });
  note(`${name} was added.`);
  render();
  $('#pause').member.value = state.members.length - 1;
  say(`${name} added. Now book a pause below.`, true);
});

$('#pause').addEventListener('submit', (e) => {
  e.preventDefault();
  const f = e.target;
  const index = +f.member.value;
  const member = state.members[index];
  if (!member) return say('Add a member first.');
  if (state.pauses.some((p) => p.member === index && p.status !== 'Finished')) return say('This member already has a pause open.');
  const window = { from: f.from.value, to: f.to.value };
  const plan = planPause(member, window, state.today);
  if (!plan.ok) return say(plan.message);
  if (!plan.skipped) return say('No payment falls in those dates that can still be skipped.');
  state.pauses.push({ member: index, ...window, saved: plan.saved, status: 'Booked', pauseOn: pauseDay(member, window.from, state.today) });
  note(`${member.name} booked a pause and keeps ${rupees(plan.saved)}.`);
  say(`Booked. Resumes ${date(plan.resumesOn)}.`, true);
  tick();
  render();
});

document.querySelectorAll('[data-days]').forEach((b) => b.addEventListener('click', () => {
  for (let i = 0; i < +b.dataset.days; i++) { state.today = addDays(state.today, 1); tick(); }
  render();
}));
$('#reset').addEventListener('click', () => { state = fresh(); say(''); render(); });

const nextMonth = new Date(Date.UTC(+state.today.slice(0, 4), +state.today.slice(5, 7), 1)).toISOString().slice(0, 10);
$('#pause').from.value = nextMonth;
$('#pause').to.value = addDays(nextMonth, 44);
tick();
render();
