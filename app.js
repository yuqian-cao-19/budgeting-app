'use strict';

// ---------- Config ----------

const STORAGE_KEY = 'budget-app-v1';
const KEEP_MONTHS = 12; // current month + 11 previous

const DEFAULT_CATEGORIES = [
  { name: 'Rent', type: 'fixed', emoji: '🏠', amount: 0 },
  { name: 'Internet', type: 'fixed', emoji: '🌐', amount: 0 },
  { name: 'Phone', type: 'fixed', emoji: '📱', amount: 0 },
  { name: 'Insurance', type: 'fixed', emoji: '🛡️', amount: 0 },
  { name: 'Utility', type: 'fixed', emoji: '💡', amount: 0 },
  { name: 'Grocery', type: 'flex', emoji: '🛒' },
  { name: 'Dining', type: 'flex', emoji: '🍽️' },
  { name: 'Drinks', type: 'flex', emoji: '🧋' },
  { name: 'Entertainment', type: 'flex', emoji: '🎬' },
];

// ---------- Helpers ----------
// All money is stored as integer cents.

const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const fmt = (cents) => money.format(cents / 100);
const moneyWhole = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
// Drops ".00" on round amounts so the stats row fits on narrow phones.
const fmtShort = (cents) => (cents % 100 ? fmt(cents) : moneyWhole.format(cents / 100));
const fmtLeft = (cents) => (cents < 0 ? '−' : '') + fmt(Math.abs(cents));

const pad = (n) => String(n).padStart(2, '0');
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const isoOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const todayISO = () => isoOf(new Date());
const monthKey = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;

function addMonths(key, n) {
  const [y, m] = key.split('-').map(Number);
  return monthKey(new Date(y, m - 1 + n, 1));
}

function monthLabel(key) {
  const [y, m] = key.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
}

function dayLabel(iso) {
  if (iso === todayISO()) return 'Today';
  const yd = new Date();
  yd.setDate(yd.getDate() - 1);
  if (iso === isoOf(yd)) return 'Yesterday';
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
}

function parseAmount(str) {
  const n = parseFloat(String(str).replace(/[^0-9.]/g, ''));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : 0;
}

const toInput = (cents) => (cents ? (cents / 100).toFixed(2).replace(/\.00$/, '') : '');

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// ---------- Data ----------

function freshDb() {
  return {
    version: 1,
    budget: 0, // the sum of budgetParts
    budgetParts: [], // where the monthly budget comes from: { id, name, amount }
    categories: DEFAULT_CATEGORIES.map((c) => ({ id: uid(), deleted: false, ...c })),
    months: {}, // 'YYYY-MM' -> { budget, fixed: { catId: cents } }
    expenses: [], // { id, date, catId, amount, split, note, createdAt }
    startMonth: monthKey(),
    startCarry: 0, // rollover into startMonth (preserved when old months are pruned)
    rules: {}, // merchant key -> catId, learned from imports
    ignoredImports: [], // importIds of bank charges you chose not to import
    catMap: {}, // partner's category name (lowercase) -> your category id
    theme: 'dark', // 'dark' | 'light' | 'system'
    // Savings: a fund's balance is `base` plus its transactions. Old transactions fold into `base` when pruned.
    // `auto` = fixed amount added on the 1st; `target` = flexible amount set aside from leftovers. A fund can have both.
    funds: [], // { id, name, emoji, auto, target, goal, base, created, autoThrough, starred, deleted }
    fundTx: [], // { id, fundId, month, date, amount, kind: 'initial'|'auto'|'deposit'|'adjust' }
  };
}

function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return JSON.parse(raw);
  } catch (e) {
    console.error('Could not read saved data', e);
  }
  return freshDb();
}

// Running inside the Android app (Capacitor) rather than a browser. Native features are reached
// through Capacitor's plugins: WidgetBridge (ours, see android/), Filesystem, and Share.
const NATIVE = !!window.Capacitor?.isNativePlatform?.();
const Native = window.Capacitor?.Plugins || {};

function save() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
  updateWidget();
}

// Hands this month's numbers to the home-screen widget, so it always matches the app.
function updateWidget() {
  if (!NATIVE || !Native.WidgetBridge || !db.months?.[monthKey()]) return;
  const key = monthKey();
  const s = stats(key);
  // The most recent expense this month, for the 2×1 widget.
  const last = [...s.exps].sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt)[0];
  // How much of this month's savings targets you can still put aside: what's left after bills and spending,
  // up to the targets, never below zero. Overspending eats into savings first, then goes negative on Left.
  const targets = savingsTargets();
  const savings = Math.max(0, Math.min(targets, s.remaining));
  Native.WidgetBridge.update({
    lastEmoji: last ? cat(last.catId).emoji : '',
    lastName: last ? cat(last.catId).name : '',
    lastNote: last?.note || '',
    lastAmount: last ? counted(last) : 0, // your share, as on the Home list
    lastDate: last?.date || '',
    month: key,
    monthName: monthLabel(key).split(' ')[0],
    left: s.remaining - targets, // same as the big number on Home
    savings,
    spent: s.spent,
    showSavings: db.widget.savings,
    showSpent: db.widget.spent,
    showPerDay: db.widget.perDay,
    showDaysLeft: db.widget.daysLeft,
  }).catch(() => {});
}

let db = load();

const UNKNOWN_CAT = { name: 'Unknown', emoji: '❔', type: 'flex' };
const cat = (id) => db.categories.find((c) => c.id === id) || UNKNOWN_CAT;
const activeCats = (type) => db.categories.filter((c) => c.type === type && !c.deleted);
// What counts toward your spending: all of it, half if split 50/50, or your share if you set one
// (0 when it was all for your partner). Your partner owes the rest.
const counted = (e) => (!e.split ? e.amount : e.share ?? Math.round(e.amount / 2));
// Under an expense's amount in lists: how much of it was yours.
function shareText(e) {
  if (!e.split) return '';
  if (e.share == null) return `½ of ${fmt(e.amount)}`;
  return e.share === 0 ? `all ${esc(partnerShort())} · ${fmt(e.amount)}` : `of ${fmt(e.amount)}`;
}
const expensesIn = (key) => db.expenses.filter((e) => e.date.startsWith(key));

function newMonth() {
  return {
    budget: db.budget,
    parts: db.budgetParts.map((p) => ({ ...p })), // what the budget was made of that month
    fixed: Object.fromEntries(activeCats('fixed').map((c) => [c.id, c.amount || 0])),
  };
}

// The monthly budget is the sum of its sources. Changes apply to this month and the ones after.
function saveBudgetParts() {
  db.budget = db.budgetParts.reduce((sum, p) => sum + p.amount, 0);
  Object.assign(db.months[monthKey()], { budget: db.budget, parts: db.budgetParts.map((p) => ({ ...p })) });
  save();
}

// Extra income added to one month: [{ id, name, amount }].
const monthIncome = (m) => (m.income || []).reduce((sum, i) => sum + i.amount, 0);

// Every month from startMonth to now gets a snapshot of budget + fixed bills.
function ensureMonths() {
  const now = monthKey();
  if (db.startMonth > now) db.startMonth = now;
  for (let k = db.startMonth; k <= now; k = addMonths(k, 1)) {
    if (!db.months[k]) db.months[k] = newMonth();
  }
}

// activeFunds('flex') = funds with a leftover target; activeFunds('fixed') = funds with an automatic amount.
const activeFunds = (kind) =>
  db.funds.filter((f) => !f.deleted && (!kind || (kind === 'flex' ? f.target > 0 : f.auto > 0)));
const fundBalance = (f) => db.fundTx.reduce((sum, t) => (t.fundId === f.id ? sum + t.amount : sum), f.base);
const savingsTargets = () => activeFunds('flex').reduce((sum, f) => sum + f.target, 0);
// The fund that gets whatever's left after the targets when you close out a month (at most one).
const restFund = () => activeFunds().find((f) => f.rest);
// Money moved from a month's leftovers into flexible savings when that month was closed out.
const depositsFrom = (key) => db.fundTx.reduce((sum, t) => (t.kind === 'deposit' && t.month === key ? sum + t.amount : sum), 0);

// Your partner's split expenses for a month. Only they log those, so without them your budget would miss
// part of your own spending. Comes from their latest upload (partner sync), or from the month's settlement
// if that's all there is.
const partnerItems = (key) => syncConf().partners?.[key]?.items || db.settlements[key]?.theirItems || [];
const partnerLabel = (key) =>
  syncConf().partners?.[key]?.name || db.settlements[key]?.partner || syncConf().partnerName || 'Your partner';
// Your half of them.
const partnerShare = (key) => partnerItems(key).reduce((sum, item) => sum + owedOf(item), 0);

// Which of your categories each of your partner's categories counts toward. Their uploads carry only the
// category name, so the mapping is keyed by it. A name that matches one of yours maps on its own.
const catKey = (name) => String(name).trim().toLowerCase();
function mappedCat(name) {
  const id = db.catMap[catKey(name)];
  if (id && db.categories.some((c) => c.id === id && !c.deleted)) return id;
  return activeCats('flex').find((c) => catKey(c.name) === catKey(name))?.id || null;
}

// Every category name your partner has used, with its emoji, from uploads and settlements on this phone.
function partnerCats() {
  const all = new Map();
  const lists = [...Object.values(syncConf().partners || {}).map((p) => p.items),
    ...Object.values(db.settlements).map((r) => r.theirItems)];
  for (const items of lists) for (const [, , emoji, name] of items || []) if (name && !all.has(catKey(name))) all.set(catKey(name), { name, emoji });
  return [...all.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function stats(key) {
  const m = db.months[key] || newMonth();
  const fixed = Object.values(m.fixed).reduce((a, b) => a + b, 0);
  const exps = expensesIn(key);
  const mine = exps.reduce((a, e) => a + counted(e), 0);
  const partner = partnerShare(key);
  const spent = mine + partner; // includes your half of what your partner paid
  let carry = 0;
  if (key === db.startMonth) carry = db.startCarry;
  else if (key > db.startMonth) {
    const prev = stats(addMonths(key, -1));
    carry = prev.remaining - prev.saved; // what was left after moving money into savings
  }
  const extra = monthIncome(m); // a bonus or side income, for this month only; what's left rolls over
  const available = m.budget + extra + carry - fixed;
  return {
    budget: m.budget, extra, fixed, spent, mine, partner, carry, available,
    remaining: available - spent, saved: depositsFrom(key), exps,
  };
}

// Past months whose leftovers haven't been moved into savings yet, oldest first.
const unclosedMonth = () => Object.keys(db.months).filter((k) => k < monthKey() && !db.months[k].closed).sort()[0];

// Automatic amounts are added on the 1st of each month, starting the month after they're set.
function applyAutoSavings() {
  const now = monthKey();
  for (const f of activeFunds('fixed')) {
    f.autoThrough ||= now;
    for (let k = addMonths(f.autoThrough, 1); k <= now; k = addMonths(k, 1)) {
      db.fundTx.push({ id: uid(), fundId: f.id, month: k, date: `${k}-01`, amount: f.auto, kind: 'auto' });
    }
    if (f.autoThrough < now) f.autoThrough = now;
  }
}

// Older versions had separate fixed and flexible funds and one "show on Home" switch.
// Convert them, and merge funds with the same name into one shared balance.
function migrateFunds() {
  for (const f of db.funds) {
    if (!('type' in f)) continue;
    f.auto = f.type === 'fixed' ? f.monthly : 0;
    f.target = f.type === 'flex' ? f.monthly : 0;
    if (f.target) f.targetSince = f.created;
    f.starred = !!db.showSavingsOnHome;
    delete f.type;
    delete f.monthly;
  }
  delete db.showSavingsOnHome;

  const byName = new Map();
  for (const f of db.funds) {
    if (f.deleted) continue;
    const key = f.name.trim().toLowerCase();
    const keep = byName.get(key);
    if (!keep) {
      byName.set(key, f);
      continue;
    }
    keep.auto += f.auto;
    keep.target += f.target;
    keep.base += f.base;
    keep.goal = Math.max(keep.goal, f.goal);
    keep.starred ||= f.starred;
    if (f.created < keep.created) keep.created = f.created;
    if (f.autoThrough > (keep.autoThrough || '')) keep.autoThrough = f.autoThrough;
    if (f.targetSince && !(keep.targetSince < f.targetSince)) keep.targetSince = f.targetSince;
    db.fundTx.forEach((t) => { if (t.fundId === f.id) t.fundId = keep.id; });
    f.deleted = true;
  }
}

// Drop data older than KEEP_MONTHS, but keep the rollover it produced.
function prune() {
  const cutoff = addMonths(monthKey(), -(KEEP_MONTHS - 1));
  if (db.startMonth >= cutoff) return;
  const carry = stats(cutoff).carry;
  db.expenses = db.expenses.filter((e) => e.date.slice(0, 7) >= cutoff);
  for (const k of Object.keys(db.months)) if (k < cutoff) delete db.months[k];
  db.startMonth = cutoff;
  db.startCarry = carry;
  db.ignoredImports = db.ignoredImports.filter((id) => id.slice(0, 7) >= cutoff); // ids start with the date
  for (const k of Object.keys(db.settlements || {})) if (k < cutoff) delete db.settlements[k];

  const used = new Set(db.expenses.map((e) => e.catId));
  Object.values(db.months).forEach((m) => Object.keys(m.fixed).forEach((id) => used.add(id)));
  db.categories = db.categories.filter((c) => !c.deleted || used.has(c.id));

  // Balances must outlive the 12-month window, so fold old savings activity into each fund's base.
  for (const t of db.fundTx) {
    const f = t.month < cutoff && db.funds.find((x) => x.id === t.fundId);
    if (f) f.base += t.amount;
  }
  db.fundTx = db.fundTx.filter((t) => t.month >= cutoff);
  db.funds = db.funds.filter((f) => !f.deleted || db.fundTx.some((t) => t.fundId === f.id));
}

// A short-lived redesign stored drawn-icon names instead of emoji. Turn those back into emoji,
// and make sure every category and fund has one.
const ICON_EMOJI = {
  rent: '🏠', internet: '🌐', phone: '📱', insurance: '🛡️', utility: '💡', bill: '📄', grocery: '🛒',
  dining: '🍽️', drinks: '🧋', coffee: '☕', entertainment: '🎬', fitness: '💪', shopping: '🛍️',
  transport: '🚗', gas: '⛽', plane: '✈️', helicopter: '🚁', health: '🩺', gift: '🎁', pets: '🐾',
  travel: '✈️', education: '📚', music: '🎵', heart: '❤️', tag: '🏷️', jar: '💰', emergency: '🛟', stocks: '📈',
};
function restoreEmoji() {
  for (const c of db.categories) {
    c.emoji ||= ICON_EMOJI[c.icon] || (c.type === 'fixed' ? '📄' : '🏷️');
    delete c.icon;
  }
  for (const f of db.funds) {
    f.emoji ||= ICON_EMOJI[f.icon] || '💰';
    delete f.icon;
  }
}

// Dark by default; "Match phone" follows the system setting. The status bar color follows along.
function applyTheme() {
  document.documentElement.dataset.theme = db.theme;
  const dark = db.theme === 'dark' || (db.theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.querySelector('meta[name=theme-color]').content = dark ? '#0d1424' : '#f3f5fa';
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => applyTheme());

function startup() {
  // Fields added after the first release; older saved data won't have them.
  db.rules ||= {};
  db.ignoredImports ||= [];
  db.theme ||= 'dark';
  db.deviceId ||= uid(); // tells your own settle-up code apart from your partner's
  db.myName ||= '';
  db.settlements ||= {}; // 'YYYY-MM' -> { date, partner, net, mine, theirs, mineItems, theirItems }
  db.catMap ||= {}; // partner's category name (lowercase) -> your category id
  // The budget used to be one number; it's now a list of sources that add up to it.
  if (!db.budgetParts?.length) db.budgetParts = [{ id: uid(), name: db.budget ? 'Income' : '', amount: db.budget || 0 }];
  db.widget ||= { savings: true, spent: true, perDay: false, daysLeft: false }; // Android widget extras
  if (!('savings' in db.widget)) { // the 3×1 widget used to show Budget here
    db.widget.savings = db.widget.budget ?? true;
    delete db.widget.budget;
  }
  applyTheme();
  delete db.sheet; // left over from the removed Google Sheet sync
  if (!db.funds) {
    db.funds = [];
    db.fundTx = [];
  }
  migrateFunds();
  restoreEmoji();
  ensureMonths();
  applyAutoSavings();
  // With no flexible funds there's nothing to close out, so past months close on their own.
  if (!activeFunds('flex').length && !restFund()) Object.keys(db.months).forEach((k) => { if (k < monthKey()) db.months[k].closed = true; });
  prune();
  save();
  if (ui.month < db.startMonth || ui.month > monthKey()) ui.month = monthKey();
}

// ---------- Views ----------

const ui = { view: 'home', month: monthKey() };
const $app = document.getElementById('app');

function render() {
  const views = { home: homeView, savings: savingsView, history: historyView, month: monthView, settings: settingsView };
  $app.innerHTML = (views[ui.view] || homeView)();
  const tab = ui.view === 'month' ? 'history' : ui.view; // a month's page is part of History
  document.querySelectorAll('.tabbar [data-view]').forEach((b) => b.classList.toggle('active', b.dataset.view === tab));
  document.body.classList.toggle('no-add', ui.view === 'settings' || ui.view === 'savings');
  document.body.classList.toggle('on-home', ui.view === 'home');
}

const stat = (label, value) => `<div class="stat"><b>${value}</b><span>${label}</span></div>`;

// The Budget column, which you tap to add a bonus or other extra income to the month.
const budgetStat = (s) => `
  <button class="stat tap-stat" data-action="open-budget" aria-label="Budget, tap to add extra income">
    <b>${fmtShort(s.budget + s.carry + s.extra)}</b>
    <span>${s.extra ? `Budget <em class="stat-extra">+${fmtShort(s.extra)}</em>` : 'Budget <em class="stat-extra">＋</em>'}</span>
  </button>`;

// This month's budget: the regular amount, what rolled over, and any extra income, which you can add to.
function budgetSheet() {
  const key = ui.month;
  const m = db.months[key];
  const s = stats(key);
  const row = (label, value) => `<div class="sync-row"><span>${label}</span><b>${value}</b></div>`;
  openSheet(`
    <h2>${monthLabel(key).split(' ')[0]} budget</h2>
    <div class="sync-box">
      ${(m.parts?.length > 1 && m.parts.reduce((sum, p) => sum + p.amount, 0) === s.budget
        ? m.parts.map((p) => row(esc(p.name || 'Income'), fmt(p.amount))) : [row('Monthly budget', fmt(s.budget))]).join('')}
      ${s.carry ? row(`${s.carry < 0 ? 'Overspent' : 'Rolled over'} from ${monthLabel(addMonths(key, -1)).split(' ')[0]}`, `${s.carry < 0 ? '−' : '+'}${fmt(Math.abs(s.carry))}`) : ''}
    </div>
    <label class="lbl">Extra income this month</label>
    ${(m.income || []).map((i) => `
      <button class="row" data-action="edit-income" data-id="${i.id}">
        <span class="emoji">💰</span>
        <span class="row-main"><span class="row-title">${esc(i.name)}</span></span>
        <span class="row-amt pos">+${fmt(i.amount)}</span>
      </button>`).join('')}
    <button class="add-row" data-action="add-income">+ Add extra income</button>
    <div class="sync-box budget-total">${row(`${monthLabel(key).split(' ')[0]} total`, fmt(s.budget + s.carry + s.extra))}</div>
    <p class="hint">A bonus or side income, for ${monthLabel(key)} only. Whatever's left at the end of the month rolls into next month's budget. To change your regular budget, go to Settings.</p>
    <button class="text-btn" data-action="close">Close</button>`);
}

function incomeSheet(id) {
  const i = (db.months[ui.month].income || []).find((x) => x.id === id);
  openSheet(`
    <h2>${i ? 'Edit' : 'Add'} extra income · ${monthLabel(ui.month).split(' ')[0]}</h2>
    <div class="money-field big"><span>$</span><input id="inc-amt" inputmode="decimal" placeholder="0.00" value="${i ? toInput(i.amount) : ''}" autocomplete="off"></div>
    <input id="inc-name" class="text" placeholder="What it's from (e.g. Bonus)" maxlength="40" value="${i ? esc(i.name) : ''}">
    <button class="primary" data-action="save-income" data-id="${i ? i.id : ''}">${i ? 'Save' : 'Add to budget'}</button>
    ${i ? `<button class="danger-btn" data-action="delete-income" data-id="${i.id}">Delete</button>` : ''}
    <button class="text-btn" data-action="open-budget">Back</button>`, i ? null : 'inc-amt');
}

function homeView() {
  const key = ui.month;
  const s = stats(key);
  const isCurrent = key === monthKey();
  // This month sets aside your flexible savings targets; past months show what was actually moved.
  const setAside = isCurrent ? savingsTargets() : s.saved;
  const free = s.remaining - setAside;
  const neg = free < 0;
  const base = s.available - setAside;
  const pctLeft = base > 0 ? Math.max(0, Math.min(100, (free / base) * 100)) : 0;

  let sub = '';
  if (s.remaining < 0) {
    sub = `Over budget by ${fmt(-s.remaining)}`;
  } else if (neg) {
    sub = `${fmt(-free)} short of your savings targets`;
  } else if (isCurrent && free > 0) {
    const d = new Date();
    const daysLeft = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate() - d.getDate() + 1;
    sub = `~${fmt(Math.floor(free / daysLeft))}/day · ${daysLeft} day${daysLeft > 1 ? 's' : ''} left`;
  }
  const actual = setAside
    ? `<div class="hero-actual">
        <div><b>${fmtLeft(s.remaining)}</b> ${isCurrent ? 'in hand' : 'was left'}</div>
        <div><b>${fmt(setAside)}</b> ${isCurrent ? 'for savings' : 'to savings'}</div>
      </div>`
    : '';
  // The sum behind the big number: budget + extra income − fixed − spent − savings.
  const num = (c) => fmtShort(Math.abs(c)).replace('$', '');
  const terms = [-s.extra, s.fixed, s.spent, setAside].filter(Boolean);
  const equation = `${s.budget + s.carry < 0 ? '−' : ''}${num(s.budget + s.carry)}${terms.map((t) => ` ${t < 0 ? '+' : '−'} ${num(t)}`).join('')}`;

  const pending = unclosedMonth();
  const setup = !db.budget
    ? `<button class="card setup" data-action="go" data-view="settings">👋 Start by setting your monthly budget and fixed bills <span>›</span></button>`
    : pending ? closeBanner(pending) : needsBackupReminder() ? backupBanner : '';
  // A wiped or new phone: offer to bring a backup back.
  const restoreHint = !db.budget && !db.expenses.length
    ? '<button class="text-btn restore-hint" data-action="restore">Had data before? Restore from a backup</button>' : '';

  return `
    <header class="month-nav">
      <button class="icon-btn" data-action="month" data-delta="-1" ${key <= db.startMonth ? 'disabled' : ''} aria-label="Previous month">‹</button>
      <h1>${monthLabel(key)}</h1>
      <button class="icon-btn" data-action="month" data-delta="1" ${isCurrent ? 'disabled' : ''} aria-label="Next month">›</button>
    </header>
    ${setup}
    ${restoreHint}
    <div class="cols"><div class="col">
    <section class="card hero ${neg ? 'neg' : ''}">
      <div class="hero-label">${isCurrent ? 'Left to spend' : 'Left over'}</div>
      <div class="hero-amount">${fmtLeft(free)}</div>
      ${db.budget ? `<div class="hero-equation">${equation}</div>` : ''}
      <div class="meter"><span style="width:${pctLeft}%"></span></div>
      ${sub ? `<div class="hero-sub">${sub}</div>` : ''}
      ${actual}
    </section>
    <section class="card stats">
      ${budgetStat(s)}
      ${stat('Fixed', fmtShort(s.fixed))}
      ${stat('Spent', fmtShort(s.spent))}
    </section>
    ${syncOn() || s.partner ? partnerStatsCard(key, s) : ''}
    ${homeSavingsCard()}
    ${breakdownCard(key, s)}
    </div><div class="col">
    ${expensesCard(s)}
    ${fixedCard(key)}
    </div></div>
  `;
}

// Spending per category: your own expenses plus your half of your partner's, through the category mapping.
// Partner categories that aren't mapped yet get their own row, which you tap to map. Tap any other row to
// see its charges.
function breakdownCard(key, s) {
  const totals = new Map(activeCats('flex').map((c) => [c.id, 0]));
  s.exps.forEach((e) => totals.set(e.catId, (totals.get(e.catId) || 0) + counted(e)));
  const unmapped = new Map();
  for (const item of partnerItems(key)) {
    const [, , emoji, name] = item;
    const id = mappedCat(name);
    if (id) totals.set(id, (totals.get(id) || 0) + owedOf(item));
    else {
      const u = unmapped.get(catKey(name)) || { name, emoji, total: 0 };
      u.total += owedOf(item);
      unmapped.set(catKey(name), u);
    }
  }
  const rows = [...[...totals].map(([id, total]) => ({ id, c: cat(id), total })),
    ...[...unmapped.values()].map((u) => ({ u, total: u.total }))].sort((a, b) => b.total - a.total);
  if (!rows.length) return '';
  const max = Math.max(1, ...rows.map((r) => r.total));
  const partner = esc(partnerLabel(key));
  return `
    <section class="card">
      <h2>By category${s.partner ? ` <small>yours + your half of ${partner}'s</small>` : ''}</h2>
      ${rows.map(({ id, c, u, total }) => {
        const pct = s.spent ? Math.round((total / s.spent) * 100) : 0;
        const label = c ? `<span class="bar-emoji">${c.emoji}</span>${esc(c.name)}`
          : `<span class="bar-emoji">${esc(u.emoji)}</span>${esc(u.name)} <span class="unmapped">${partner}'s · tap to match</span>`;
        const tap = u ? `data-action="map-cat" data-name="${esc(u.name)}"` : `data-action="cat-detail" data-month="${key}" data-id="${id}"`;
        return `
          <div class="bar-row tappable ${total ? '' : 'zero'}" ${tap} role="button" tabindex="0">
            <div class="bar-head"><span>${label}</span><span>${fmt(total)} <small>${pct}%</small></span></div>
            <div class="bar"><span style="width:${(total / max) * 100}%"></span></div>
          </div>`;
      }).join('')}
    </section>`;
}

function expensesCard(s) {
  if (!s.exps.length) {
    return `<section class="card"><h2>Expenses</h2><p class="empty">No expenses yet. Tap <b>Add expense</b> to log one.</p></section>`;
  }
  return `<section class="card"><h2>Expenses <small>${s.exps.length}</small></h2>${expenseRows(s.exps)}</section>`;
}

// Your expenses as rows under day headings, newest first. Tap one to edit it.
function expenseRows(exps) {
  const sorted = [...exps].sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt);
  let html = '';
  let lastDate = '';
  for (const e of sorted) {
    if (e.date !== lastDate) {
      html += `<div class="day">${dayLabel(e.date)}</div>`;
      lastDate = e.date;
    }
    const c = cat(e.catId);
    html += `
      <button class="row" data-action="edit-expense" data-id="${e.id}">
        <span class="emoji">${c.emoji}</span>
        <span class="row-main">
          <span class="row-title">${esc(c.name)}</span>
          ${e.note ? `<span class="row-sub">${esc(e.note)}</span>` : ''}
        </span>
        <span class="row-amt">${fmt(counted(e))}${e.split ? `<span class="row-sub">${shareText(e)}</span>` : ''}</span>
      </button>`;
  }
  return html;
}

// One category's charges for a month: yours, plus your half of your partner's that are matched to it.
function categoryCharges(key, id) {
  const own = expensesIn(key).filter((e) => e.catId === id);
  const theirs = partnerItems(key).map((item, i) => ({ item, i })).filter(({ item }) => mappedCat(item[3]) === id);
  const total = own.reduce((sum, e) => sum + counted(e), 0) + theirs.reduce((sum, { item }) => sum + owedOf(item), 0);
  return { own, theirs, total };
}

// Every charge in one category for a month, newest first, with last month for comparison.
function categorySheet(key, id) {
  const c = cat(id);
  const { own, theirs, total } = categoryCharges(key, id);
  const spent = stats(key).spent;
  const prevKey = addMonths(key, -1);
  const prev = prevKey >= db.startMonth ? categoryCharges(prevKey, id).total : null;
  const diff = prev == null ? '' : total === prev ? ' · same'
    : ` · ${total > prev ? '↑' : '↓'} ${fmt(Math.abs(total - prev))}`;
  const partner = esc(partnerLabel(key));
  const back = `data-back-month="${key}" data-back-id="${id}"`;
  const entries = [
    ...own.map((e) => ({ date: e.date, order: e.createdAt, html: `
      <button class="row" data-action="cat-expense" data-id="${e.id}" ${back}>
        <span class="emoji">${c.emoji}</span>
        <span class="row-main"><span class="row-title">${esc(e.note || c.name)}</span>${e.split ? '<span class="row-sub">Split</span>' : ''}</span>
        <span class="row-amt">${fmt(counted(e))}${e.split ? `<span class="row-sub">${shareText(e)}</span>` : ''}</span>
      </button>` })),
    ...theirs.map(({ item, i }) => {
      const [day, , emoji, name, note] = item;
      return { date: `${key}-${pad(day)}`, order: 0, html: `
      <button class="row" data-action="partner-charge" data-month="${key}" data-i="${i}" ${back}>
        <span class="emoji">${esc(emoji)}</span>
        <span class="row-main"><span class="row-title">${esc(note || name)}</span><span class="row-sub">${partner} paid${catKey(name) === catKey(c.name) ? '' : ` · ${esc(name)}`}</span></span>
        <span class="row-amt">${fmt(owedOf(item))}<span class="row-sub">${owedText(item)}</span></span>
      </button>` };
    }),
  ].sort((a, b) => b.date.localeCompare(a.date) || b.order - a.order);
  let list = '';
  let lastDate = '';
  for (const e of entries) {
    if (e.date !== lastDate) list += `<div class="day">${dayLabel(e.date)}</div>`;
    lastDate = e.date;
    list += e.html;
  }
  const count = entries.length;
  openSheet(`
    <h2>${c.emoji} ${esc(c.name)} · ${monthLabel(key).split(' ')[0]}</h2>
    <div class="cat-summary">
      <b>${fmt(total)}</b>
      <span>${count} charge${count === 1 ? '' : 's'}${spent > 0 ? ` · ${Math.round((total / spent) * 100)}% of spending` : ''}</span>
      ${prev == null ? '' : `<span>${monthLabel(prevKey).split(' ')[0]} ${fmt(prev)}${diff}</span>`}
    </div>
    ${list || '<p class="empty">No charges in this category this month.</p>'}
    <button class="text-btn" data-action="close">Close</button>`, null, { short: true });
}

function fixedCard(key) {
  const m = db.months[key];
  const ids = Object.keys(m.fixed);
  if (!ids.length) return '';
  return `
    <section class="card">
      <h2>Fixed bills <small>tap to adjust this month</small></h2>
      ${ids.map((id) => {
        const c = cat(id);
        return `
          <button class="row" data-action="edit-month-fixed" data-id="${id}">
            <span class="emoji">${c.emoji}</span>
            <span class="row-main"><span class="row-title">${esc(c.name)}</span></span>
            <span class="row-amt">${fmt(m.fixed[id])}</span>
          </button>`;
      }).join('')}
    </section>`;
}

function historyView() {
  const rows = [];
  for (let k = monthKey(); k >= db.startMonth; k = addMonths(k, -1)) {
    const s = stats(k);
    const left = s.remaining - (k === monthKey() ? savingsTargets() : s.saved); // matches the Home number
    rows.push(`
      <button class="row" data-action="open-month" data-month="${k}">
        <span class="row-main">
          <span class="row-title">${monthLabel(k)}${db.settlements[k] ? ' <span class="badge">Settled</span>' : ''}</span>
          <span class="row-sub">Spent ${fmt(s.spent)} · Fixed ${fmt(s.fixed)}${s.extra ? ` · Extra +${fmt(s.extra)}` : ''}${s.saved ? ` · Saved ${fmt(s.saved)}` : ''}</span>
        </span>
        <span class="row-amt ${left < 0 ? 'neg' : 'pos'}">${fmtLeft(left)}<span class="row-sub">${left < 0 ? 'over' : 'left'}</span></span>
        <span class="chev">›</span>
      </button>`);
  }
  const month = defaultSettleMonth();
  const done = db.settlements[month];
  const status = done
    ? `${monthLabel(month)} settled: ${settledText(done)}`
    : `You paid ${fmt(splitItems(month).reduce((sum, [, a]) => sum + a, 0))} in split expenses in ${monthLabel(month)}`;
  return `
    <header class="page-head"><h1>History</h1><p>The last ${KEEP_MONTHS} months are kept on this device.</p></header>
    <button class="card settle-card" data-action="open-settle">
      <span class="emoji">🤝</span>
      <span class="row-main"><span class="row-title">Settle up with your partner</span><span class="row-sub">${status}</span></span>
      <span class="chev">›</span>
    </button>
    ${settleLogCard()}
    <section class="card">${rows.join('')}</section>`;
}

// A month opened from History: spent and left over, spending by category (yours plus your half of your
// partner's), your own charges, then the split charges from both of you.
function monthView() {
  const key = ui.month;
  const s = stats(key);
  const isCurrent = key === monthKey();
  const left = s.remaining - (isCurrent ? savingsTargets() : s.saved); // matches the Home number
  const rec = db.settlements[key];
  const partner = esc(partnerLabel(key));
  const own = s.exps.filter((e) => !e.split);
  const mineSplit = s.exps.filter((e) => e.split);
  // Newest first, keeping each charge's place in the list so a tap can find it.
  const theirs = partnerItems(key).map((item, i) => ({ item, i })).sort((a, b) => b.item[0] - a.item[0]);
  const status = rec
    ? `Settled ${dayLabel(rec.date).replace(/^(Today|Yesterday)$/, (d) => d.toLowerCase())}: ${settledText(rec)}.`
    : theirs.length || mineSplit.length ? 'Not settled yet.' : '';
  return `
    <header class="month-nav">
      <button class="icon-btn" data-action="go" data-view="history" aria-label="Back to History">‹</button>
      <h1>${monthLabel(key)}</h1>
      <span class="icon-btn spacer" aria-hidden="true"></span>
    </header>
    <div class="cols"><div class="col">
    <section class="card stats">
      ${stat('Spent', fmtShort(s.spent))}
      ${stat(left < 0 ? 'Over' : isCurrent ? 'Left to spend' : 'Left over', fmtShort(Math.abs(left)))}
    </section>
    ${status ? `<p class="settle-done">${status}</p>` : ''}
    ${s.extra ? `
      <section class="card">
        <h2>Extra income <small>+${fmt(s.extra)}</small></h2>
        ${db.months[key].income.map((i) => `
          <button class="row" data-action="edit-income" data-id="${i.id}">
            <span class="emoji">💰</span>
            <span class="row-main"><span class="row-title">${esc(i.name)}</span></span>
            <span class="row-amt pos">+${fmt(i.amount)}</span>
          </button>`).join('')}
      </section>` : ''}
    ${monthSavingsCard(key, s)}
    ${breakdownCard(key, s)}
    </div><div class="col">
    <section class="card">
      <h2>Charges <small>${own.length}</small></h2>
      ${own.length ? expenseRows(own) : '<p class="empty">No charges.</p>'}
    </section>
    ${mineSplit.length || theirs.length ? `
      <section class="card settle-list">
        <h2>Split charges <small>your half counts</small></h2>
        <h3>You paid <small>${mineSplit.length}</small>${splitTotal(mineSplit.map((e) => [0, e.amount, , , , e.amount - counted(e)]), `${partner} owes`)}</h3>
        ${mineSplit.length ? expenseRows(mineSplit) : '<p class="empty">No split charges.</p>'}
        <h3>${partner} paid <small>${theirs.length}</small>${splitTotal(theirs.map(({ item }) => item), 'you owe')}</h3>
        ${theirs.length ? theirs.map(({ item, i }) => partnerRow(item, key, i)).join('') : '<p class="empty">No split charges.</p>'}
      </section>` : ''}
    ${fixedCard(key)}
    </div></div>`;
}

// Right side of a "… paid" heading: the full amount paid, and how much of it the other person owes.
const splitTotal = (items, owesLabel) => (items.length ? `
  <span class="split-total">${fmt(items.reduce((sum, [, a]) => sum + a, 0))}<span>${owesLabel} ${fmt(owedSum(items))}</span></span>` : '');

const itemDate = (key, day) => {
  const [y, m] = key.split('-').map(Number);
  return new Date(y, m - 1, day).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
};

// One of your partner's split charges: your share, and which of your categories it counts toward.
// Tap it to see the whole thing, since long notes get cut off here.
function partnerRow(item, key, index) {
  const [day, , emoji, name, note] = item;
  const c = mappedCat(name) && cat(mappedCat(name));
  return `
    <button class="row" data-action="partner-charge" data-month="${key}" data-i="${index}">
      <span class="emoji">${esc(emoji)}</span>
      <span class="row-main">
        <span class="row-title">${esc(name)}</span>
        <span class="row-sub">${[itemDate(key, day), note].filter(Boolean).map(esc).join(' · ')}</span>
        <span class="row-sub ${c ? '' : 'unmapped'}">${c ? `Counts as ${c.emoji} ${esc(c.name)}` : 'Not matched yet'}</span>
      </span>
      <span class="row-amt">${fmt(owedOf(item))}<span class="row-sub">${owedText(item)}</span></span>
    </button>`;
}

// The full details of one of your partner's split charges. backId: opened from that category's list.
function partnerChargeSheet(key, index, backId) {
  const item = partnerItems(key)[index];
  if (!item) return;
  const [day, amount, emoji, name, note] = item;
  const [y, m] = key.split('-').map(Number);
  const date = new Date(y, m - 1, day).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  const c = mappedCat(name) && cat(mappedCat(name));
  const row = (label, value) => `<div class="sync-row"><span>${label}</span><b>${value}</b></div>`;
  openSheet(`
    <h2>${esc(emoji)} ${esc(name)}</h2>
    ${note ? `<p class="charge-note">${esc(note)}</p>` : ''}
    <div class="sync-box">
      ${row('Paid by', esc(partnerLabel(key)))}
      ${row('Date', date)}
      ${row('Amount', fmt(amount))}
      ${row(isHalf(item) ? 'Your half' : 'Your share', fmt(owedOf(item)))}
      ${row('Counts as', c ? `${c.emoji} ${esc(c.name)}` : '<span class="unmapped">Not matched yet</span>')}
    </div>
    <p class="hint">${esc(partnerLabel(key))} logged this, so it can only be edited on their phone. Change which category it counts as in <b>Settings → Partner's categories</b>.</p>
    ${backId ? `<button class="text-btn" data-action="cat-detail" data-month="${key}" data-id="${backId}">Back</button>`
      : '<button class="text-btn" data-action="close">Close</button>'}`);
}

// A dropdown per partner category for picking which of your categories it counts toward.
function mapRows(cats) {
  const flex = activeCats('flex');
  return cats.map(({ name, emoji }) => {
    const id = mappedCat(name);
    return `
      <label class="map-row">
        <span class="emoji">${esc(emoji)}</span>
        <span class="row-main"><span class="row-title">${esc(name)}</span></span>
        <span class="map-arrow">→</span>
        <select data-map="${esc(name)}" class="${id ? '' : 'need'}" aria-label="Your category for ${esc(name)}">
          ${id ? '' : '<option value="" selected disabled>Choose…</option>'}
          ${flex.map((c) => `<option value="${c.id}" ${c.id === id ? 'selected' : ''}>${c.emoji} ${esc(c.name)}</option>`).join('')}
        </select>
      </label>`;
  }).join('');
}

// The partner categories in a list of split charges, once each.
const catsIn = (items) => [...new Map(items.map(([, , emoji, name]) => [catKey(name), { name, emoji }])).values()];

function mapSheet(name) {
  const c = partnerCats().find((p) => catKey(p.name) === catKey(name)) || { name, emoji: '🏷️' };
  openSheet(`
    <h2>Match “${esc(c.name)}”</h2>
    <p class="hint" style="margin-top:0">Pick which of your categories this counts toward. It applies to every month, and you can change it any time in <b>Settings → Partner's categories</b>.</p>
    ${mapRows([c])}
    <button class="text-btn" data-action="close">Close</button>`);
}

function partnerCatsCard() {
  const cats = partnerCats();
  if (!cats.length) return '';
  return `
    <section class="card">
      <h2>Partner's categories</h2>
      <p class="hint" style="margin:0 0 4px">Which of your categories each of your partner's split charges counts toward. Names that match one of yours are matched automatically. To give one its own category, add it under Flexible categories, then pick it here.</p>
      ${mapRows(cats)}
    </section>`;
}

// Every saved settle-up, newest first. Tap one to see the breakdown from that day.
function settleLogCard() {
  const months = Object.keys(db.settlements).sort().reverse();
  if (!months.length) return '';
  return `
    <section class="card">
      <h2>Settle-ups</h2>
      ${months.map((k) => {
        const rec = db.settlements[k];
        const who = !rec.net ? 'Even' : rec.net > 0 ? `${esc(rec.partner)} paid you` : `You paid ${esc(rec.partner)}`;
        return `
          <button class="row" data-action="view-settlement" data-month="${k}">
            <span class="row-main">
              <span class="row-title">${monthLabel(k)}</span>
              <span class="row-sub">${who} · settled ${dayLabel(rec.date).replace(/^(Today|Yesterday)$/, (d) => d.toLowerCase())}</span>
            </span>
            <span class="row-amt ${rec.net < 0 ? 'neg' : ''}">${rec.net ? fmt(Math.abs(rec.net)) : '—'}</span>
            <span class="chev">›</span>
          </button>`;
      }).join('')}
    </section>`;
}

const closeBanner = (key) =>
  `<button class="card setup" data-action="close-month" data-month="${key}">🐷 Close out ${monthLabel(key)}: move leftovers to savings <span>›</span></button>`;

const monthsText = (n) => (n == null ? '—' : `${n} month${n === 1 ? '' : 's'}`);
const monthsToGoal = (toGo, perMonth) => (perMonth > 0 ? Math.ceil(toGo / perMonth) : null);

// Your real monthly pace: the automatic amount plus your average leftover deposits over closed-out
// months since the leftover target was set (up to the last 12). Months where you saved nothing count too.
// Returns null when there's no closed-out month yet to measure.
function actualPace(f) {
  if (!f.target) return f.auto;
  const months = [];
  for (let k = f.targetSince || f.created; k < monthKey(); k = addMonths(k, 1)) {
    if (k >= db.startMonth && db.months[k]?.closed) months.push(k);
  }
  const recent = new Set(months.slice(-12));
  if (!recent.size) return null;
  const deposited = db.fundTx.reduce((sum, t) =>
    t.fundId === f.id && t.kind === 'deposit' && recent.has(t.month) ? sum + t.amount : sum, 0);
  return f.auto + Math.round(deposited / recent.size);
}

function fundCard(f) {
  const bal = fundBalance(f);
  const toGo = f.goal - bal;
  const plan = f.auto + f.target;
  const actual = actualPace(f);
  const tags = [
    f.auto ? `<span class="tag">🔁&nbsp; Automatic ${fmtShort(f.auto)}/mo</span>` : '',
    f.target ? `<span class="tag">🎯&nbsp; From leftovers ${fmtShort(f.target)}/mo</span>` : '',
    f.rest ? `<span class="tag">🪣&nbsp; Gets whatever's left</span>` : '',
  ].join('');
  let goal = '';
  if (f.goal) {
    goal = `
      <div class="bar fund-bar"><span style="width:${Math.min(100, (bal / f.goal) * 100)}%"></span></div>
      <div class="fund-goal"><span>Goal ${fmt(f.goal)}</span><span>${toGo > 0 ? `${fmt(toGo)} to go` : 'Goal reached 🎉'}</span></div>`;
    if (toGo > 0) {
      goal += `
        <div class="fund-eta">
          <div><b>${monthsText(monthsToGoal(toGo, plan))}</b><span>plan ${fmtShort(plan)}/mo</span></div>
          <div><b>${actual == null ? '—' : monthsText(monthsToGoal(toGo, actual))}</b><span>${actual == null
            ? 'actual · no history yet'
            : `actual ${fmtShort(actual)}/mo`}</span></div>
        </div>`;
    }
  }
  // A div, not a button, so the star can be its own button inside it.
  return `
    <div class="fund" role="button" tabindex="0" data-action="edit-fund" data-id="${f.id}">
      <div class="fund-top">
        <span class="emoji">${f.emoji}</span>
        <span class="row-main"><span class="row-title">${esc(f.name)}</span></span>
        <span class="fund-bal">${fmt(bal)}</span>
        <button class="star ${f.starred ? 'on' : ''}" data-action="star-fund" data-id="${f.id}"
          aria-pressed="${!!f.starred}" aria-label="${f.starred ? 'Hide from' : 'Show on'} Home">${f.starred ? '★' : '☆'}</button>
      </div>
      ${tags ? `<div class="tags">${tags}</div>` : ''}
      ${goal}
    </div>`;
}

function savingsView() {
  const funds = activeFunds();
  const total = funds.reduce((sum, f) => sum + fundBalance(f), 0);
  const autoTotal = funds.reduce((sum, f) => sum + f.auto, 0);
  const pending = unclosedMonth();
  return `
    <header class="page-head">
      <h1>Savings</h1>
      <p><b>${fmt(total)}</b> saved · ${fmtShort(autoTotal)}/mo automatic · ${fmtShort(savingsTargets())}/mo from leftovers</p>
    </header>
    ${pending ? closeBanner(pending) : ''}
    <section class="card">
      <h2>Your funds <small>tap ☆ to show on Home</small></h2>
      ${funds.map(fundCard).join('') || `<p class="empty">Add funds like an emergency fund, travel or stocks. Each can get an automatic amount, a target from your leftovers, or both.</p>`}
      <button class="add-row" data-action="new-fund">+ Add savings fund</button>
    </section>`;
}

function homeSavingsCard() {
  const funds = activeFunds().filter((f) => f.starred);
  if (!funds.length) return '';
  const total = funds.reduce((sum, f) => sum + fundBalance(f), 0);
  return `
    <section class="card">
      <h2>Savings <small>${fmt(total)}</small></h2>
      ${funds.map((f) => {
        const bal = fundBalance(f);
        return `
          <button class="row" data-action="go" data-view="savings">
            <span class="emoji">${f.emoji}</span>
            <span class="row-main">
              <span class="row-title">${esc(f.name)}</span>
              ${f.goal ? `<span class="bar mini-bar"><span style="width:${Math.min(100, (bal / f.goal) * 100)}%"></span></span>` : ''}
            </span>
            <span class="row-amt">${fmt(bal)}${f.goal ? `<span class="row-sub">of ${fmtShort(f.goal)}</span>` : ''}</span>
          </button>`;
      }).join('')}
    </section>`;
}

function settingsView() {
  const row = (c) => `
    <button class="row" data-action="edit-cat" data-id="${c.id}">
      <span class="emoji">${c.emoji}</span>
      <span class="row-main"><span class="row-title">${esc(c.name)}</span></span>
      ${c.type === 'fixed' ? `<span class="row-amt">${fmt(c.amount || 0)}</span>` : ''}
      <span class="chev">›</span>
    </button>`;
  return `
    <header class="page-head"><h1>Settings</h1></header>
    <section class="card">
      <h2>Monthly budget <small id="budget-total">${fmt(db.budget)} total</small></h2>
      ${db.budgetParts.map((p, i) => `
        <div class="budget-part">
          <input class="text" data-part-name="${p.id}" placeholder="${i ? 'Source (e.g. Side job)' : 'Source (e.g. Salary)'}" maxlength="30" value="${esc(p.name)}" autocomplete="off">
          <div class="money-field"><span>$</span><input data-part-amt="${p.id}" inputmode="decimal" placeholder="0.00" value="${toInput(p.amount)}" autocomplete="off"></div>
          ${db.budgetParts.length > 1 ? `<button class="icon-btn part-del" data-action="del-part" data-id="${p.id}" aria-label="Remove ${esc(p.name || 'this source')}">×</button>` : ''}
        </div>`).join('')}
      <button class="add-row" data-action="add-part">+ Add another source</button>
      <p class="hint">Where your monthly budget comes from, like salary and a side job. The total includes your fixed bills. Changes apply to this month and every month after. For a one-off bonus, tap Budget on Home instead.</p>
    </section>
    <section class="card">
      <h2>Import from Chase</h2>
      <p class="hint" style="margin:0 0 4px">On chase.com, open your card, choose <b>Download account activity</b> and pick the <b>CSV</b> file type. Then tap below and select the file. Charges you've already imported are skipped automatically.</p>
      <button class="primary" data-action="import-chase">Import from Chase</button>
    </section>
    <section class="card">
      <h2>Fixed expenses <small>auto-applied monthly</small></h2>
      ${activeCats('fixed').map(row).join('')}
      <button class="add-row" data-action="new-cat" data-type="fixed">+ Add fixed expense</button>
    </section>
    <section class="card">
      <h2>Flexible categories</h2>
      ${activeCats('flex').map(row).join('')}
      <button class="add-row" data-action="new-cat" data-type="flex">+ Add category</button>
    </section>
    <section class="card">
      <h2>Appearance</h2>
      <div class="chips">
        ${[['dark', 'Dark'], ['light', 'Light'], ['system', 'Match phone']].map(([value, label]) =>
          `<button class="chip ${db.theme === value ? 'on' : ''}" data-action="set-theme" data-theme="${value}">${label}</button>`).join('')}
      </div>
    </section>
    ${syncCard()}
    ${partnerCatsCard()}
    ${NATIVE ? widgetCard() : ''}
    ${backupCard()}
    <section class="card">
      <h2>Data</h2>
      <p class="hint">Everything is stored only on this device. Expenses older than ${KEEP_MONTHS} months are deleted automatically.</p>
      <button class="danger-btn" data-action="reset">Erase all data</button>
    </section>`;
}

// Android app only: which extras the home-screen widget shows besides Left to spend.
function widgetCard() {
  const opts = [['savings', 'Savings'], ['spent', 'Spent'], ['perDay', '~$/day'], ['daysLeft', 'Days left']];
  return `
    <section class="card">
      <h2>Home-screen widget</h2>
      <p class="hint" style="margin:0 0 8px">There are three sizes. Long-press your home screen, tap <b>Widgets</b>, and find <b>Budget</b>:</p>
      <ul class="hint widget-sizes">
        <li><b>1×1:</b> Left to spend</li>
        <li><b>2×1:</b> Left to spend and your last expense</li>
        <li><b>3×1:</b> Left to spend, plus the extras below</li>
      </ul>
      <label class="lbl">On the 3×1 widget, also show</label>
      <div class="chips">
        ${opts.map(([key, label]) => `<button class="chip ${db.widget[key] ? 'on' : ''}" data-action="toggle-widget" data-key="${key}">${label}</button>`).join('')}
      </div>
      <p class="hint"><b>Savings</b> is how much of your savings targets you can still put aside this month. Spending past Left to spend lowers it first, down to $0. Text grows when you make a widget bigger.</p>
    </section>`;
}

// Partner sync setup: a private GitHub repo both phones can read and write.
function syncCard() {
  const c = syncConf();
  return `
    <section class="card">
      <h2>Partner sync</h2>
      <p class="hint" style="margin:0 0 4px">Settle up without meeting: both phones upload their split expenses to a <b>private</b> GitHub repo. Setup steps are in the README.</p>
      <input id="sync-name" class="text" placeholder="Your name (shown to your partner)" maxlength="30" autocomplete="off" value="${esc(db.myName)}">
      <input id="sync-partner-name" class="text" placeholder="Partner's name, as they entered it (like Will)" maxlength="30" autocomplete="off" value="${esc(c.partnerName || '')}">
      <input id="sync-repo" class="text" placeholder="Repo, like yuqian-cao-19/budget-sync" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(c.repo || '')}">
      <input id="sync-token" class="text" type="password" placeholder="GitHub token" autocomplete="off" value="${esc(c.token || '')}">
      <button class="secondary" data-action="sync-save">${syncOn() ? 'Save and test again' : 'Save and test'}</button>
      <p class="hint" id="sync-status">${syncOn() ? `Set up with <b>${esc(c.repo)}</b>.` : 'Not set up.'}</p>
      ${syncOn() ? '<button class="text-btn" data-action="sync-off">Turn off on this phone</button>' : ''}
    </section>`;
}

function backupCard() {
  const meta = backupMeta();
  const remind = meta.remind || 'open';
  const last = meta.lastAt ? dayLabel(isoOf(new Date(meta.lastAt))) : 'never';
  return `
    <section class="card">
      <h2>Backup</h2>
      <p class="hint" style="margin:0 0 4px">Last backup: <b>${last}</b>. ${hasUnbackedChanges() ? "You've made changes since then." : 'Up to date.'}</p>
      ${CAN_PICK_FILE ? `
        <p class="backup-file">${meta.fileName
          ? `Keeps <b>${esc(meta.fileName)}</b> up to date. <button class="link-btn" data-action="choose-backup-file">Change</button>`
          : `<button class="link-btn" data-action="choose-backup-file">Choose a backup file</button> to keep one file updated instead of saving new copies.`}</p>` : ''}
      <button class="primary" data-action="backup-now">Back up now</button>
      <button class="secondary" data-action="restore">Restore from a backup</button>
      <label class="lbl">Remind me to back up</label>
      <div class="chips">
        ${[['open', 'When I open the app'], ['weekly', 'Weekly'], ['off', 'Off']].map(([value, label]) =>
          `<button class="chip ${remind === value ? 'on' : ''}" data-action="set-backup-remind" data-remind="${value}">${label}</button>`).join('')}
      </div>
      ${NATIVE || CAN_PICK_FILE || IS_ANDROID ? `
        <label class="switch-row">
          <span><b>Back up automatically</b><span class="hint">${NATIVE
            ? `Updates <b>${NATIVE_BACKUP_PATH}</b> each time you open the app, if anything changed`
            : meta.fileName
              ? 'Updates your backup file each time you open the app, if anything changed'
              : 'Saves to Downloads when you open the app, at most once a day, if anything changed'}</span></span>
          <input type="checkbox" id="auto-backup" ${(NATIVE ? meta.auto !== false : meta.auto) ? 'checked' : ''}>
          <span class="switch"></span>
        </label>` : ''}
      <p class="hint">${NATIVE
        ? 'The backup stays in your Documents folder even if the app is deleted. Copy it to Google Drive now and then in case you lose the phone.'
        : CAN_PICK_FILE
          ? "Pick a spot that clearing Chrome's data doesn't touch, like Downloads or Google Drive."
          : IS_ANDROID
            ? "Backups go to your Downloads folder, which clearing Chrome's data doesn't touch."
            : `When the share sheet opens, choose <b>Save to Files</b> and the same iCloud Drive folder each time. Files will ask about the existing <b>${BACKUP_NAME}</b>: tap <b>Replace</b> to update it.`}
        A backup has everything, so restoring it on any phone brings back your budget exactly.</p>
    </section>`;
}

// ---------- Bottom sheet ----------

const $sheet = document.getElementById('sheet');
const $sheetBody = document.getElementById('sheet-body');

// short: a list sheet that opens at most ~70% of the screen tall and scrolls inside.
function openSheet(html, focusId, { short = false } = {}) {
  sheetBack = null;
  $sheetBody.innerHTML = html;
  $panel.classList.toggle('short', short);
  $panel.scrollTop = 0;
  $sheet.classList.add('open');
  $sheet.setAttribute('aria-hidden', 'false');
  // Must run synchronously inside the tap handler so iOS opens the keyboard.
  if (focusId) document.getElementById(focusId)?.focus();
}

// Reopens the sheet you came from once the one on top is saved. Cleared whenever a sheet closes.
let sheetBack = null;

// Swipe a sheet down to close it. The drag starts only when the sheet is scrolled to the top, so swiping
// up or down inside a long list still scrolls it.
const $panel = $sheet.querySelector('.panel');
let drag = null;
$panel.addEventListener('touchstart', (ev) => {
  if (ev.touches.length !== 1 || $panel.scrollTop > 0 || ev.target.closest('input, textarea, select, video')) return;
  drag = { y: ev.touches[0].clientY, t: Date.now(), dy: 0 };
}, { passive: true });
$panel.addEventListener('touchmove', (ev) => {
  if (!drag) return;
  const dy = ev.touches[0].clientY - drag.y;
  if (dy < 0 && !drag.dy) { // moving up first: it's a scroll, not a swipe
    drag = null;
    return;
  }
  drag.dy = Math.max(0, dy);
  $panel.style.transition = 'none';
  $panel.style.transform = `translateY(${drag.dy}px)`;
  ev.preventDefault();
}, { passive: false });
function endDrag() {
  if (!drag) return;
  const { dy, t } = drag;
  drag = null;
  $panel.style.transition = '';
  $panel.style.transform = '';
  if (dy > 90 || (dy > 30 && dy / (Date.now() - t) > 0.5)) closeSheet(); // far enough, or a quick flick
}
$panel.addEventListener('touchend', endDrag);
$panel.addEventListener('touchcancel', () => {
  if (drag) drag.dy = 0;
  endDrag();
});

function closeSheet() {
  sheetBack = null;
  stopScan(); // the settle-up camera, if it's on
  document.activeElement?.blur();
  $sheet.classList.remove('open');
  $sheet.setAttribute('aria-hidden', 'true');
}

function defaultExpenseDate() {
  if (ui.month === monthKey()) return todayISO();
  const [y, m] = ui.month.split('-').map(Number);
  return isoOf(new Date(y, m, 0)); // last day of the month being viewed
}

function expenseSheet(e) {
  let cats = activeCats('flex');
  if (e && !cats.some((c) => c.id === e.catId)) cats = [...cats, cat(e.catId)];
  if (!cats.length) {
    openSheet(`<h2>Add expense</h2><p class="empty">You have no flexible categories. Add one in Settings first.</p>`);
    return;
  }
  openSheet(`
    <h2>${e ? 'Edit expense' : 'Add expense'}</h2>
    <div class="money-field big"><span>$</span><input id="exp-amt" inputmode="decimal" placeholder="0.00" value="${e ? toInput(e.amount) : ''}" autocomplete="off"></div>
    <div class="chips cat-chips">
      ${cats.map((c) => `<button type="button" class="chip ${e && c.id === e.catId ? 'on' : ''}" data-action="pick-cat" data-id="${c.id}">${c.emoji} ${esc(c.name)}</button>`).join('')}
    </div>
    <label class="lbl">Who's it for?</label>
    <div class="chips who-chips">
      ${[['me', 'Me'], ['half', 'Split 50/50'], ['custom', 'Custom'], ['all', `All ${esc(partnerShort())}`]].map(([w, label]) =>
        `<button type="button" class="chip ${w === whoOf(e) ? 'on' : ''}" data-action="pick-who" data-who="${w}">${label}</button>`).join('')}
    </div>
    <div class="share-field" id="share-field">
      <span>My share</span>
      <div class="money-field"><span>$</span><input id="exp-share" inputmode="decimal" placeholder="0.00" value="${e && whoOf(e) === 'custom' ? toInput(Math.abs(e.share)) : ''}" autocomplete="off"></div>
    </div>
    <p class="hint who-hint" id="who-hint"></p>
    <input id="exp-note" class="text" placeholder="Note (optional)" maxlength="80" value="${e ? esc(e.note || '') : ''}">
    <input id="exp-date" class="text" type="date" value="${e ? e.date : defaultExpenseDate()}" min="${db.startMonth}-01" max="${todayISO()}">
    <button class="primary" id="exp-save" data-action="save-expense" data-id="${e ? e.id : ''}" disabled>${e ? 'Save' : 'Add'}</button>
    ${e ? `<button class="danger-btn" data-action="delete-expense" data-id="${e.id}">Delete expense</button>` : ''}
  `, e ? null : 'exp-amt');
  updateExpenseForm();
}

// Which "Who's it for?" option an expense uses. New expenses are just yours.
const whoOf = (e) => (!e?.split ? 'me' : e.share == null ? 'half' : e.share === 0 ? 'all' : 'custom');
// Your partner's first name for labels, or "partner" if the app doesn't know it yet.
const partnerShort = () => {
  const latest = Object.keys(db.settlements).sort().pop(); // this month may have no upload yet
  const name = partnerLabel(ui.month) !== 'Your partner' ? partnerLabel(ui.month) : db.settlements[latest]?.partner;
  return !name || name === 'Your partner' ? 'partner' : name;
};

// The amount and share from the expense form: { amount, split, share } (share only when it isn't 50/50).
function expenseForm() {
  const amount = parseAmount(document.getElementById('exp-amt').value);
  const who = $sheetBody.querySelector('.who-chips .chip.on')?.dataset.who || 'me';
  const share = who === 'all' ? 0 : who === 'custom' ? parseAmount(document.getElementById('exp-share').value) : null;
  return { amount, who, split: who !== 'me', share };
}

function updateExpenseForm() {
  const btn = document.getElementById('exp-save');
  if (!btn) return;
  const { amount, who, split, share } = expenseForm();
  const picked = $sheetBody.querySelector('.cat-chips .chip.on');
  const verb = btn.dataset.id ? 'Save' : 'Add';
  const track = counted({ amount, split, share: share ?? undefined });
  const tooBig = who === 'custom' && share > amount;
  btn.disabled = !amount || !picked || tooBig || (who === 'custom' && !share);
  btn.textContent = amount ? `${verb} ${fmt(track)}` : verb;
  document.getElementById('share-field').classList.toggle('on', who === 'custom');
  const hint = document.getElementById('who-hint');
  hint.classList.toggle('neg-text', tooBig);
  hint.textContent = tooBig ? 'Your share is more than the whole charge'
    : !amount ? ({ me: 'Counts fully toward your spending', half: 'Only your half counts', custom: 'Enter your share; your partner owes the rest', all: "Doesn't count for you; your partner owes all of it" })[who]
      : who === 'me' ? `All yours: you count ${fmt(amount)}`
        : `You count ${fmt(track)} · ${partnerShort() === 'partner' ? 'Your partner' : partnerShort()} owes you ${fmt(amount - track)}`;
}

function catSheet(c, type) {
  type = c ? c.type : type;
  const label = type === 'fixed' ? 'fixed expense' : 'category';
  openSheet(`
    <h2>${c ? 'Edit' : 'New'} ${label}</h2>
    <div class="field-row">
      <input id="cat-emoji" class="text emoji-input" maxlength="8" aria-label="Emoji" value="${c ? c.emoji : type === 'fixed' ? '📄' : '🏷️'}">
      <input id="cat-name" class="text" placeholder="Name (e.g. ${type === 'fixed' ? 'Gym membership' : 'Fitness'})" maxlength="30" value="${c ? esc(c.name) : ''}">
    </div>
    ${type === 'fixed' ? `
      <div class="money-field"><span>$</span><input id="cat-amt" inputmode="decimal" placeholder="Monthly amount" value="${c ? toInput(c.amount) : ''}" autocomplete="off"></div>
      <p class="hint">Applies to this month and every month after.</p>` : ''}
    <button class="primary" data-action="save-cat" data-id="${c ? c.id : ''}" data-type="${type}">Save</button>
    ${c ? `<button class="danger-btn" data-action="delete-cat" data-id="${c.id}">Delete ${label}</button>` : ''}
  `, c ? null : 'cat-name');
}

function monthFixedSheet(id) {
  const c = cat(id);
  const amt = db.months[ui.month].fixed[id];
  openSheet(`
    <h2>${c.emoji} ${esc(c.name)} · ${monthLabel(ui.month)}</h2>
    <div class="money-field big"><span>$</span><input id="mf-amt" inputmode="decimal" placeholder="0.00" value="${toInput(amt)}" autocomplete="off"></div>
    <p class="hint">Only changes ${monthLabel(ui.month)}. To change it for every month, edit it in Settings.</p>
    <button class="primary" data-action="save-month-fixed" data-id="${id}">Save</button>
  `, 'mf-amt');
}

function fundSheet(f) {
  const moneyInput = (id, value, placeholder = '0.00') =>
    `<div class="money-field"><span>$</span><input id="${id}" inputmode="decimal" placeholder="${placeholder}" value="${toInput(value)}" autocomplete="off"></div>`;
  openSheet(`
    <h2>${f ? 'Edit' : 'New'} savings fund</h2>
    <div class="field-row">
      <input id="fund-emoji" class="text emoji-input" maxlength="8" aria-label="Emoji" value="${f ? f.emoji : '💰'}">
      <input id="fund-name" class="text" placeholder="Name (e.g. Stocks)" maxlength="30" value="${f ? esc(f.name) : ''}">
    </div>
    <label class="lbl">🔁 Automatic each month <small>fixed · optional</small></label>
    ${moneyInput('fund-auto', f?.auto)}
    <p class="hint">Added to the balance on the 1st of each month, starting next month. Doesn't change your Left to spend.</p>
    <label class="lbl">🎯 From leftovers each month <small>flexible target · optional</small></label>
    ${moneyInput('fund-target', f?.target)}
    <p class="hint">Set aside from your Left to spend. At the end of the month you confirm how much you actually moved.</p>
    <label class="switch-row">
      <span><b>🪣 Gets whatever's left</b><span class="hint">At the end of the month, whatever's left after your targets goes here.${restFund() && restFund() !== f ? ` Turning this on turns it off for ${esc(restFund().name)}.` : ''}</span></span>
      <input type="checkbox" id="fund-rest" ${f?.rest ? 'checked' : ''}>
      <span class="switch"></span>
    </label>
    <label class="lbl">Savings goal <small>optional</small></label>
    ${moneyInput('fund-goal', f?.goal, 'e.g. 1500')}
    <label class="lbl">${f ? 'Current balance' : 'Starting balance'}</label>
    ${moneyInput('fund-balance', f ? fundBalance(f) : 0)}
    <button class="primary" data-action="save-fund" data-id="${f ? f.id : ''}">Save</button>
    ${f ? `<button class="danger-btn" data-action="delete-fund" data-id="${f.id}">Delete fund</button>` : ''}
    ${f ? fundHistory(f) : ''}
  `, f ? null : 'fund-name');
}

// What went into each fund for a month: moved from leftovers at close-out, and automatic transfers.
function monthSavingsCard(key, s) {
  const byFund = new Map();
  for (const t of db.fundTx) {
    if (t.month !== key || (t.kind !== 'deposit' && t.kind !== 'auto')) continue;
    const f = byFund.get(t.fundId) || { deposit: 0, auto: 0 };
    f[t.kind] += t.amount;
    byFund.set(t.fundId, f);
  }
  const m = db.months[key];
  const pending = key < monthKey() && !m.closed;
  const editable = key < monthKey() && m.closed && activeFunds().length;
  if (!byFund.size && !pending && !editable) return '';
  const total = [...byFund.values()].reduce((sum, f) => sum + f.deposit + f.auto, 0);
  const rows = [...byFund].sort((a, b) => (b[1].deposit + b[1].auto) - (a[1].deposit + a[1].auto)).map(([id, amt]) => {
    const f = db.funds.find((x) => x.id === id) || { name: 'Deleted fund', emoji: '💰' };
    const how = [amt.deposit && `${fmtShort(amt.deposit)} from leftovers`, amt.auto && `${fmtShort(amt.auto)} automatic`].filter(Boolean).join(' + ');
    return `
      <div class="row">
        <span class="emoji">${f.emoji}</span>
        <span class="row-main"><span class="row-title">${esc(f.name)}</span><span class="row-sub wrap">${how}</span></span>
        <span class="row-amt pos">+${fmt(amt.deposit + amt.auto)}</span>
      </div>`;
  }).join('');
  // Leftovers that weren't moved roll into the next month's budget.
  const rolled = s.remaining - s.saved;
  const summary = key < monthKey() && m.closed
    ? `<p class="hint">${fmt(s.remaining)} was left before savings: ${fmt(s.saved)} moved from leftovers, ${fmtLeft(rolled)} rolled into ${monthLabel(addMonths(key, 1)).split(' ')[0]}. Automatic transfers are already taken out of your budget.</p>` : '';
  return `
    <section class="card">
      <h2>Savings <small>+${fmt(total)}</small></h2>
      ${rows}
      ${summary}
      ${!byFund.size ? '<p class="empty">Nothing moved to savings.</p>' : ''}
      ${pending ? `<button class="add-row" data-action="close-month" data-month="${key}">🐷 Close out ${monthLabel(key).split(' ')[0]}: move leftovers to savings</button>`
        : editable ? `<button class="add-row" data-action="close-month" data-month="${key}">Edit what moved from leftovers</button>` : ''}
    </section>`;
}

// Everything that changed a fund's balance, newest first, grouped by the month it was for.
function fundHistory(f) {
  const label = { deposit: 'From leftovers', auto: 'Automatic', adjust: 'Balance edited', initial: 'Starting balance' };
  const txs = db.fundTx.filter((t) => t.fundId === f.id && t.amount).sort((a, b) => b.month.localeCompare(a.month) || b.date.localeCompare(a.date));
  if (!txs.length) return '';
  return `
    <label class="lbl">History</label>
    ${txs.map((t) => `
      <div class="row">
        <span class="row-main"><span class="row-title">${monthLabel(t.month)}</span><span class="row-sub">${label[t.kind] || ''}</span></span>
        <span class="row-amt ${t.amount < 0 ? 'neg' : 'pos'}">${t.amount < 0 ? '−' : '+'}${fmt(Math.abs(t.amount))}</span>
      </div>`).join('')}`;
}

let closingMonth = null;

// What you moved from a month's leftovers into each fund: fundId -> cents.
function movedIn(key) {
  const moved = new Map();
  for (const t of db.fundTx) if (t.kind === 'deposit' && t.month === key) moved.set(t.fundId, (moved.get(t.fundId) || 0) + t.amount);
  return moved;
}

// Closing out a month, or changing what you moved after closing it. Every fund is listed: those with a
// target first, then the rest, with the "whatever's left" fund last.
function closeMonthSheet(key) {
  closingMonth = key;
  const s = stats(key);
  const next = monthLabel(addMonths(key, 1));
  const editing = !!db.months[key].closed;
  const moved = movedIn(key);
  const funds = activeFunds();
  // Funds you'd since deleted still show if they got money that month, so it can be corrected.
  for (const id of moved.keys()) if (!funds.some((f) => f.id === id)) funds.push(db.funds.find((f) => f.id === id));
  const order = (f) => (f.rest ? 2 : f.target ? 0 : 1);
  funds.sort((a, b) => order(a) - order(b));
  // New close-out: each target in order until the leftovers run out, then whatever's left to that fund.
  let left = Math.max(0, s.remaining);
  const prefill = new Map(funds.map((f) => {
    const value = Math.min(f.target, left);
    left -= value;
    return [f.id, value];
  }));
  if (restFund()) prefill.set(restFund().id, prefill.get(restFund().id) + left);
  const rows = funds.map((f) => {
    const value = editing ? moved.get(f.id) || 0 : prefill.get(f.id) || 0;
    const sub = [f.target && `Target ${fmt(f.target)}`, f.rest && "Gets whatever's left", f.deleted && 'Deleted fund'].filter(Boolean).join(' · ') || 'No target';
    return `
      <label class="close-row">
        <span class="emoji">${f.emoji}</span>
        <span class="row-main"><span class="row-title">${esc(f.name)}</span><span class="row-sub">${sub}</span></span>
        <span class="money-field small"><span>$</span><input data-close-fund="${f.id}" inputmode="decimal" placeholder="0" value="${toInput(value)}" autocomplete="off"></span>
      </label>`;
  });
  openSheet(`
    <h2>${editing ? `Edit ${monthLabel(key).split(' ')[0]} savings` : `Close out ${monthLabel(key)}`}</h2>
    <p class="hint">${s.remaining >= 0
      ? `You had <b>${fmt(s.remaining)}</b> left. How much ${editing ? 'did you actually move' : 'did you move'} into each fund?`
      : `You went over by <b>${fmt(-s.remaining)}</b>, so there's nothing to save. The overspend carries into ${next}.`}</p>
    ${!funds.length ? '<p class="empty">Add a fund on the Savings tab first.</p>' : ''}
    <div class="close-list">${rows.join('')}</div>
    <div class="sheet-footer">
      <p class="close-remain" id="close-remain"></p>
      <button class="primary" id="close-save" data-action="confirm-close">Confirm</button>
      <button class="text-btn" data-action="close">${editing ? 'Cancel' : 'Later'}</button>
    </div>
  `);
  updateCloseForm();
}

function updateCloseForm() {
  const remain = document.getElementById('close-remain');
  if (!remain) return;
  const total = [...$sheetBody.querySelectorAll('[data-close-fund]')].reduce((sum, el) => sum + parseAmount(el.value), 0);
  const left = stats(closingMonth).remaining - total;
  remain.textContent = `${fmtLeft(left)} ${left < 0 ? 'overspend carries' : 'rolls'} into ${monthLabel(addMonths(closingMonth, 1))}`;
  remain.classList.toggle('neg', left < 0);
  document.getElementById('close-save').textContent = total ? `Move ${fmt(total)} to savings` : 'Confirm · nothing saved';
}

// ---------- Chase import ----------
// Reads the CSV from chase.com: credit card (Transaction Date, Description, Category, Type, Amount)
// or checking (Posting Date, Description, Amount, Type). Purchases are negative amounts.

const CHASE_CATEGORY_MAP = {
  'food & drink': 'dining',
  groceries: 'grocery',
  entertainment: 'entertainment',
  'health & wellness': 'fitness',
};
const DRINK_WORDS = /\b(starbucks|coffee|boba|tea|peet'?s|dunkin|philz|blue bottle|dutch bros|gong cha|kung fu tea|tiger sugar|sharetea|chatime)\b/i;
const BILL_CATEGORIES = new Set(['bills & utilities']);
const PROCESSOR_PREFIX = /^(tst|sq|sp|dd|py|pp|ic|bt)\s*\*\s*/i; // "TST* SUSHI PLACE" -> "SUSHI PLACE"

function parseCSV(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  text = text.replace(/^\uFEFF/, ''); // byte-order mark some exports start with
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch !== '"') field += ch;
      else if (text[i + 1] === '"') { field += '"'; i++; }
      else quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += ch;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((f) => f.trim()));
}

function csvDateToISO(s) {
  const us = s.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/);
  if (us) return `${us[3].length === 2 ? '20' + us[3] : us[3]}-${pad(us[1])}-${pad(us[2])}`;
  const iso = s.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  return iso ? `${iso[1]}-${iso[2]}-${iso[3]}` : null;
}

function readChaseCSV(text) {
  const [header, ...lines] = parseCSV(text);
  if (!header) return null;
  const h = header.map((x) => x.trim().toLowerCase());
  const col = (...names) => names.map((n) => h.indexOf(n)).find((i) => i >= 0) ?? -1;
  const iDate = col('transaction date', 'posting date', 'post date');
  const iDesc = col('description');
  const iAmt = col('amount');
  if (iDate < 0 || iDesc < 0 || iAmt < 0) return null;
  const iCat = col('category');
  const iType = col('type');
  const get = (r, i) => (i >= 0 ? (r[i] || '').trim() : '');
  return lines
    .map((r) => ({
      date: csvDateToISO(get(r, iDate)),
      desc: get(r, iDesc),
      amount: Math.round(parseFloat(get(r, iAmt).replace(/[$,\s]/g, '')) * 100),
      chaseCat: get(r, iCat),
      type: get(r, iType).toLowerCase(),
      isCard: iCat >= 0,
    }))
    .filter((t) => t.date && t.desc && Number.isFinite(t.amount) && t.amount !== 0);
}

// Short, stable key for a merchant so "STARBUCKS STORE 123" and "STARBUCKS STORE 456" match.
const merchantKey = (desc) =>
  desc.toLowerCase().replace(PROCESSOR_PREFIX, '').replace(/[^a-z&]+/g, ' ').trim().split(' ').slice(0, 2).join(' ');

const prettyMerchant = (desc) =>
  desc.replace(PROCESSOR_PREFIX, '').replace(/#?\d{3,}/g, '').replace(/\s+/g, ' ').trim()
    .toLowerCase().replace(/(^|\s)[a-z]/g, (c) => c.toUpperCase()).slice(0, 40);

function suggestCategory(t) {
  const flex = activeCats('flex');
  const byName = (name) => flex.find((c) => c.name.toLowerCase() === name)?.id || null;
  const learned = db.rules[merchantKey(t.desc)];
  if (learned && flex.some((c) => c.id === learned)) return learned;
  if (DRINK_WORDS.test(t.desc) && byName('drinks')) return byName('drinks');
  return byName(CHASE_CATEGORY_MAP[t.chaseCat.toLowerCase()]);
}

const daysApart = (a, b) => Math.abs(Date.parse(a) - Date.parse(b)) / 864e5;

// Every charge in the file becomes an item. Ones with a `skip` reason go in the collapsed
// "Skipped" section; `locked` ones can't be re-added (it would double-count or fall outside history).
function buildImport(txns) {
  const minDate = `${db.startMonth}-01`;
  const imported = new Set(db.expenses.map((e) => e.importId).filter(Boolean));
  const ignored = new Set(db.ignoredImports);
  const manual = db.expenses.filter((e) => !e.importId);
  const matched = new Set();
  const occurrences = {};
  const items = [];

  for (const t of txns) {
    // Two identical charges on the same day get different ids.
    const base = `${t.date}|${t.desc}|${t.amount}`;
    occurrences[base] = (occurrences[base] || 0) + 1;
    const importId = `${base}|${occurrences[base]}`;
    const amount = -t.amount; // positive = spending, negative = refund
    const item = { importId, date: t.date, desc: t.desc, note: prettyMerchant(t.desc), amount,
      chaseCat: t.chaseCat, catId: suggestCategory(t), split: false, warn: '', skip: '', locked: false, include: false };

    if (imported.has(importId)) Object.assign(item, { skip: 'Already imported', locked: true });
    else if (t.date < minDate) Object.assign(item, { skip: 'Before your history starts', locked: true });
    // Card returns are normal refunds; payments and checking deposits need a deliberate opt-in.
    else if (t.amount > 0 && !(t.isCard && t.type === 'return')) item.skip = 'Payment or deposit · would count as a refund';
    else if (ignored.has(importId)) item.skip = 'You unchecked this in an earlier import';
    if (item.skip) {
      items.push(item);
      continue;
    }

    const twin = manual.find((e) => !matched.has(e.id) && Math.abs(e.amount) === Math.abs(amount) && daysApart(e.date, t.date) <= 2);
    if (twin) {
      matched.add(twin.id);
      item.warn = 'Looks like one you already entered';
    } else if (BILL_CATEGORIES.has(t.chaseCat.toLowerCase())) {
      item.warn = 'Looks like a fixed bill';
    }
    item.include = !item.warn && !!item.catId;
    items.push(item);
  }
  items.sort((a, b) => b.date.localeCompare(a.date));
  return items;
}

let pendingImport = null;

function importRow(it, i, flex) {
  return `
    <div class="imp ${it.include ? '' : 'off'}" data-i="${i}">
      <input type="checkbox" class="imp-check" data-imp="include" ${it.include ? 'checked' : ''} ${it.locked ? 'disabled' : ''} aria-label="Import this charge">
      <div class="imp-main">
        <div class="imp-top"><span class="row-title">${esc(it.note)}</span><span class="row-amt">${fmtLeft(it.amount)}</span></div>
        <div class="row-sub">${dayLabel(it.date)}${it.chaseCat ? ` · ${esc(it.chaseCat)}` : ''}${it.amount < 0 && !it.skip ? ' · Refund' : ''}</div>
        ${it.warn ? `<div class="imp-warn">⚠️ ${it.warn}</div>` : ''}
        ${it.skip ? `<div class="imp-reason">${it.skip}</div>` : ''}
        ${it.locked ? '' : `
          <div class="imp-ctrls">
            <select data-imp="cat" class="${it.catId ? '' : 'empty'}" aria-label="Category">
              <option value="">Choose category…</option>
              ${flex.map((c) => `<option value="${c.id}" ${c.id === it.catId ? 'selected' : ''}>${c.emoji} ${esc(c.name)}</option>`).join('')}
            </select>
            <label class="imp-split"><input type="checkbox" data-imp="split"> Split ½</label>
          </div>`}
      </div>
    </div>`;
}

function importSheet(items) {
  pendingImport = items;
  if (!items.length) {
    openSheet(`
      <h2>No charges found</h2>
      <p class="hint">This file doesn't have any transactions in it.</p>
      <button class="primary" data-action="close">OK</button>`);
    return;
  }
  const flex = activeCats('flex');
  const rows = (skipped) => items.map((it, i) => (!!it.skip === skipped ? importRow(it, i, flex) : '')).join('');
  const newCount = items.filter((it) => !it.skip).length;
  const skipCount = items.length - newCount;
  openSheet(`
    <h2>${newCount ? `Review ${newCount} charge${newCount > 1 ? 's' : ''}` : 'Nothing new to import'}</h2>
    <p class="hint">${newCount
      ? 'Checked charges will be added. Unchecked ones will appear under Skipped next time.'
      : 'Everything in this file was skipped. Open the list below to add any of them anyway.'}</p>
    <div class="imp-list">${rows(false)}</div>
    ${skipCount ? `
      <details class="imp-skipped" ${newCount ? '' : 'open'}>
        <summary>Skipped (${skipCount})</summary>
        <p class="hint">Tick a charge to add it anyway. Greyed-out ones can't be added again.</p>
        <div class="imp-list">${rows(true)}</div>
      </details>` : ''}
    <div class="sheet-footer">
      <button class="primary" id="imp-save" data-action="do-import"></button>
      <button class="text-btn" data-action="close">Cancel</button>
    </div>
  `);
  updateImportButton();
}

function updateImportButton() {
  const btn = document.getElementById('imp-save');
  if (!btn) return;
  const ready = pendingImport.filter((it) => it.include && it.catId);
  const missing = pendingImport.filter((it) => it.include && !it.catId).length;
  const total = ready.reduce((sum, it) => sum + counted(it), 0);
  pendingImport.forEach((it, i) => {
    $sheetBody.querySelector(`.imp[data-i="${i}"] select`)?.classList.toggle('need', it.include && !it.catId);
  });
  btn.disabled = !ready.length || missing > 0;
  if (missing) btn.textContent = `Choose a category for ${missing} checked charge${missing > 1 ? 's' : ''}`;
  else btn.textContent = ready.length ? `Import ${ready.length} · ${fmtLeft(total)}` : 'Nothing selected';
}

function onImportField(el) {
  const row = el.closest('.imp');
  const it = pendingImport[row.dataset.i];
  if (el.dataset.imp === 'include') it.include = el.checked;
  if (el.dataset.imp === 'split') it.split = el.checked;
  if (el.dataset.imp === 'cat') {
    it.catId = el.value || null;
    el.classList.toggle('empty', !it.catId);
    if (it.catId) row.querySelector('[data-imp=include]').checked = it.include = true;
  }
  row.classList.toggle('off', !it.include);
  updateImportButton();
}

document.getElementById('chase-file').addEventListener('change', async (ev) => {
  const file = ev.target.files[0];
  ev.target.value = ''; // so picking the same file again still fires
  if (!file) return;
  const txns = readChaseCSV(await file.text());
  if (!txns) {
    openSheet(`
      <h2>Couldn't read that file</h2>
      <p class="hint">Make sure it's the CSV download from chase.com, not a PDF statement.</p>
      <button class="primary" data-action="close">OK</button>`);
    return;
  }
  importSheet(buildImport(txns));
});

// ---------- Backup ----------
// Browser storage can be wiped (clearing Chrome's data, reinstalling), so the app can save everything to a
// file you keep somewhere else. Backup bookkeeping lives under its own key so it isn't part of the backup.

const BACKUP_KEY = 'budget-app-backup'; // { lastAt, hash, remind: 'open'|'weekly'|'off', auto, lastAuto }
const IS_ANDROID = /Android/i.test(navigator.userAgent);
const WEEK = 7 * 864e5;

function backupMeta() {
  try {
    return JSON.parse(localStorage.getItem(BACKUP_KEY)) || {};
  } catch {
    return {};
  }
}
const setBackupMeta = (changes) => localStorage.setItem(BACKUP_KEY, JSON.stringify({ ...backupMeta(), ...changes }));

// A cheap fingerprint of your data, to tell whether anything changed since the last backup.
function dataHash() {
  const s = JSON.stringify(db);
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

const hasData = () => db.budget > 0 || db.expenses.length > 0 || db.funds.length > 0;
const hasUnbackedChanges = () => hasData() && backupMeta().hash !== dataHash();

function needsBackupReminder() {
  const meta = backupMeta();
  if (meta.remind === 'off' || !hasUnbackedChanges()) return false;
  return meta.remind !== 'weekly' || !meta.lastAt || Date.now() - meta.lastAt > WEEK;
}

const backupBanner = `<button class="card setup" data-action="backup-now">💾 You have changes that aren't backed up. Back up now <span>›</span></button>`;

// Always the same name, so saving to the same folder replaces the previous backup.
const BACKUP_NAME = 'budget-app-backup.json';
// Chrome's file access: pick a file once, then the app can keep rewriting it. iPhone Safari doesn't have it.
// (The Android app's web view lists this feature but can't use it; it backs up to Documents instead.)
const CAN_PICK_FILE = 'showSaveFilePicker' in window && !NATIVE;

const backupJson = () => JSON.stringify({ app: 'budget', format: 1, savedAt: new Date().toISOString(), data: db });
const backupFile = () => new File([backupJson()], BACKUP_NAME, { type: 'application/json' });

// The chosen file's handle lives in IndexedDB; localStorage can only hold text.
function idb(mode, fn) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('budget-app', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('kv');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction('kv', mode);
      const req = fn(tx.objectStore('kv'));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () => reject(tx.error);
    };
  });
}
const getBackupHandle = () => (CAN_PICK_FILE ? idb('readonly', (s) => s.get('backupFile')).catch(() => null) : Promise.resolve(null));
const setBackupHandle = (handle) => idb('readwrite', (s) => (handle ? s.put(handle, 'backupFile') : s.delete('backupFile')));

// Overwrites the chosen file. Without a tap, Chrome only allows it if permission is still granted.
async function writeBackupFile(handle, interactive) {
  let perm = (await handle.queryPermission?.({ mode: 'readwrite' })) ?? 'granted';
  if (perm !== 'granted' && interactive) perm = await handle.requestPermission({ mode: 'readwrite' });
  if (perm !== 'granted') return false;
  const writer = await handle.createWritable();
  await writer.write(backupJson());
  await writer.close();
  return true;
}

async function chooseBackupFile() {
  try {
    const handle = await window.showSaveFilePicker({
      suggestedName: BACKUP_NAME,
      types: [{ description: 'Budget backup', accept: { 'application/json': ['.json'] } }],
    });
    await setBackupHandle(handle);
    setBackupMeta({ fileName: handle.name });
    await backupNow();
  } catch (e) {
    if (e.name !== 'AbortError') toast("Couldn't use that file. Try another location.");
  }
}

function downloadFile(file) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = file.name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

const markBackedUp = (extra = {}) => setBackupMeta({ lastAt: Date.now(), hash: dataHash(), ...extra });

// Android app: one file in the phone's public Documents folder, rewritten each time. It stays put if the app
// is uninstalled or its storage cleared, so a restore can always find it.
const NATIVE_BACKUP_PATH = `Documents/${BACKUP_NAME}`;
async function nativeBackup(silent) {
  try {
    await Native.Filesystem.writeFile({ path: BACKUP_NAME, data: backupJson(), directory: 'DOCUMENTS', encoding: 'utf8' });
  } catch {
    if (!silent) toast("Couldn't save the backup. Check the app's storage permission in Android settings.");
    return;
  }
  markBackedUp();
  render();
  if (!silent) toast(`Backup saved: ${NATIVE_BACKUP_PATH}`);
}

// Android app: Documents. With a chosen file (Chrome): overwrite it. iPhone: the share sheet
// (Save to Files → iCloud Drive; tap Replace). Otherwise: a download.
async function backupNow() {
  if (NATIVE) return nativeBackup(false);
  const handle = await getBackupHandle();
  if (handle) {
    try {
      if (await writeBackupFile(handle, true)) {
        markBackedUp();
        render();
        toast(`Backup updated: ${handle.name}`);
        return;
      }
    } catch {}
    toast("Couldn't update your backup file. Choose it again in Settings.");
    return;
  }
  const file = backupFile();
  if (!IS_ANDROID && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
    } catch (e) {
      if (e.name === 'AbortError') return; // closed the share sheet without saving
      downloadFile(file);
    }
  } else {
    downloadFile(file);
  }
  markBackedUp();
  render();
  toast(IS_ANDROID ? 'Backup saved to Downloads' : 'Backup saved');
}

// On open, if something changed: rewrite the chosen file (every time; it's one file), or on Android without
// one, save to Downloads at most once a day. iPhone can't do either without a tap, so it gets the banner.
async function autoBackup() {
  const meta = backupMeta();
  // The Android app backs up automatically unless it's been switched off; it's free there (one file, no taps).
  if (NATIVE && meta.auto !== false && hasUnbackedChanges()) return nativeBackup(true);
  if (!meta.auto || !hasUnbackedChanges()) return;
  const handle = await getBackupHandle();
  if (handle) {
    try {
      if (await writeBackupFile(handle, false)) {
        markBackedUp();
        render();
      }
    } catch {} // permission lapsed or file moved: the reminder banner covers it
    return;
  }
  if (!IS_ANDROID || meta.lastAuto === todayISO()) return;
  downloadFile(backupFile());
  markBackedUp({ lastAuto: todayISO() });
  toast('Backup saved to Downloads');
}

async function restoreFrom(file) {
  let parsed = null;
  try {
    parsed = JSON.parse(await file.text());
  } catch {}
  const data = parsed?.app === 'budget' ? parsed.data : null;
  if (!data || !Array.isArray(data.categories) || !Array.isArray(data.expenses) || typeof data.months !== 'object') {
    openSheet(`
      <h2>That isn't a Budget backup</h2>
      <p class="hint">Pick your <b>budget-app-backup.json</b> file.</p>
      <button class="primary" data-action="close">OK</button>`);
    return;
  }
  const when = new Date(parsed.savedAt).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  const what = `${data.expenses.length} expense${data.expenses.length === 1 ? '' : 's'}`;
  if (!confirm(`Restore the backup from ${when} (${what})? This replaces everything currently on this phone.`)) return;
  db = data;
  startup();
  markBackedUp({ lastAt: Date.parse(parsed.savedAt) || Date.now() });
  ui.view = 'home';
  ui.month = monthKey();
  commit('Backup restored');
}

document.getElementById('restore-file').addEventListener('change', (ev) => {
  const file = ev.target.files[0];
  ev.target.value = ''; // so picking the same file again still fires
  if (file) restoreFrom(file);
});

// ---------- Settle up ----------
// Each of you logs what you paid for, marking shared things Split. To settle a month, one phone shows a
// code (QR or link) listing its split expenses and the other reads it. Every split expense is assumed to be
// shared with your partner, so they owe you the other half of each one, and you owe them the same for theirs.
// The code goes straight from phone to phone; nothing is uploaded.

const SETTLE_QR_LIMIT = 2900; // bytes a QR code can hold at low error correction
const SETTLE_QR_EASY = 900; // above this the code gets dense enough that phone cameras can struggle
const settle = { month: null, view: 'home', partner: null };
let scanStream = null;

// Your share of a split expense is counted() (half, rounded, unless you set it); the other person owes the rest.
const otherHalf = (amount) => amount - Math.round(amount / 2);

// A month's split expenses as compact rows: [day, full amount, emoji, category, note, what the other person owes].
const splitItems = (key) => expensesIn(key)
  .filter((e) => e.split)
  .sort((a, b) => a.date.localeCompare(b.date))
  .map((e) => [Number(e.date.slice(8)), e.amount, cat(e.catId).emoji, cat(e.catId).name, e.note || '', e.amount - counted(e)]);

// What the other person owes for a shared charge. Older versions of the app didn't send it, which meant 50/50.
const owedOf = (item) => item[5] ?? otherHalf(item[1]);
const isHalf = (item) => owedOf(item) === otherHalf(item[1]);
// Under someone's share of a charge in lists.
const owedText = (item) => (isHalf(item) ? `½ of ${fmt(item[1])}` : owedOf(item) === item[1] ? `all of ${fmt(item[1])}` : `of ${fmt(item[1])}`);
const owedSum = (items) => items.reduce((sum, item) => sum + owedOf(item), 0);
// av: the app's data version. 2 = shared charges carry what's owed, so uneven splits work.
const APP_DATA_VERSION = 2;

// Early in a month you're usually settling the one that just ended.
function defaultSettleMonth() {
  const prev = addMonths(monthKey(), -1);
  return new Date().getDate() <= 7 && prev >= db.startMonth ? prev : monthKey();
}

function settledText(rec) {
  if (!rec.net) return `you and ${esc(rec.partner)} were even`;
  return rec.net > 0 ? `${esc(rec.partner)} paid you ${fmt(rec.net)}` : `you paid ${esc(rec.partner)} ${fmt(-rec.net)}`;
}

function loadScript(src) {
  loadScript.cache ||= {};
  return (loadScript.cache[src] ||= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = () => {
      delete loadScript.cache[src];
      reject(new Error(`Couldn't load ${src}`));
    };
    document.head.appendChild(s);
  }));
}

// Code format: "B1." + base64url(deflate(JSON)), or "B0." uncompressed where compression isn't available.
const toB64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64url = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const pipeBytes = async (bytes, stream) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());

async function encodeSettle() {
  const json = JSON.stringify({ v: 1, av: APP_DATA_VERSION, id: db.deviceId, name: db.myName, m: settle.month, items: splitItems(settle.month) });
  const bytes = new TextEncoder().encode(json);
  if (!window.CompressionStream) return `B0.${toB64url(bytes)}`;
  return `B1.${toB64url(await pipeBytes(bytes, new CompressionStream('deflate-raw')))}`;
}

// Accepts a bare code, a link containing one, or a pasted message. Everything is validated and trimmed,
// because the code comes from outside the app.
async function decodeSettle(text) {
  const m = String(text).match(/B([01])\.([A-Za-z0-9_-]+)/);
  if (!m) return null;
  let bytes = fromB64url(m[2]);
  if (m[1] === '1') bytes = await pipeBytes(bytes, new DecompressionStream('deflate-raw'));
  const p = JSON.parse(new TextDecoder().decode(bytes));
  if (p?.v !== 1 || !/^\d{4}-\d{2}$/.test(p.m) || !Array.isArray(p.items)) return null;
  return { id: String(p.id || ''), name: cleanName(p.name), month: p.m, items: cleanItems(p.items), av: Number(p.av) || 1 };
}

// Split-expense lists and names from the other phone (a code or a synced file) are checked and trimmed.
const cleanName = (name) => String(name || 'Your partner').trim().slice(0, 30) || 'Your partner';
const cleanItems = (items) => (Array.isArray(items) ? items : [])
  .filter((i) => Array.isArray(i) && Number.isFinite(i[0]) && Number.isFinite(i[1]))
  .map(([day, amount, emoji, name, note, owed]) => {
    const row = [Math.trunc(day), Math.round(amount),
      String(emoji || '🏷️').slice(0, 8), String(name || '').slice(0, 30), String(note || '').slice(0, 80)];
    // What's owed can't be more than the charge (or the other way round for a refund).
    if (Number.isFinite(owed)) row.push(Math.max(Math.min(0, row[1]), Math.min(Math.max(0, row[1]), Math.round(owed))));
    return row;
  });

// Inside the Android app the page lives at localhost, so links point at the public web app instead.
const PUBLIC_URL = 'https://yuqian-cao-19.github.io/budgeting-app/';
const settleLink = (code) => `${NATIVE ? PUBLIC_URL : location.origin + location.pathname}#settle=${code}`;

// theirs: the row is your partner's, so also show which of your categories it counts toward.
function settleRow(item, key, theirs = false) {
  const [day, amount, emoji, name, note] = item;
  const c = theirs && mappedCat(name) && cat(mappedCat(name));
  return `
    <div class="row">
      <span class="emoji">${esc(emoji)}</span>
      <span class="row-main"><span class="row-title">${esc(name)}</span><span class="row-sub">${[itemDate(key, day), note].filter(Boolean).map(esc).join(' · ')}</span>
        ${theirs ? `<span class="row-sub ${c ? '' : 'unmapped'}">${c ? `Counts as ${c.emoji} ${esc(c.name)}` : 'Not matched yet'}</span>` : ''}</span>
      <span class="row-amt">${fmt(amount)}<span class="row-sub">${isHalf(item) ? 'half' : 'owed'} ${fmt(owedOf(item))}</span></span>
    </div>`;
}

// Who owes whom for a month, given both people's split expenses. Used for a live settle-up and for
// looking back at a saved one.
function settleBreakdown(partner, key, mine, theirs, settled = false) {
  const mineTotal = mine.reduce((sum, [, a]) => sum + a, 0);
  const theirTotal = theirs.reduce((sum, [, a]) => sum + a, 0);
  const owedToMe = owedSum(mine);
  const owedByMe = owedSum(theirs);
  const net = owedToMe - owedByMe;
  const name = esc(partner);
  const headline = settled
    ? (!net ? 'You were even' : net > 0 ? `${name} paid you` : `You paid ${name}`)
    : (!net ? "You're even" : net > 0 ? `${name} owes you` : `You owe ${name}`);
  return {
    net, mineTotal, theirTotal,
    summary: `
      <div class="settle-result ${net < 0 ? 'neg' : ''}">
        <div class="hero-label">${headline}</div>
        ${net ? `<div class="settle-amount">${fmt(Math.abs(net))}</div>` : ''}
        <div class="settle-math">
          <div>You paid <b>${fmt(mineTotal)}</b> split → ${name}'s share <b>${fmt(owedToMe)}</b></div>
          <div>${name} paid <b>${fmt(theirTotal)}</b> split → your share <b>${fmt(owedByMe)}</b></div>
        </div>
      </div>`,
    lists: `
      <section class="settle-list">
        <h3>You paid <small>${mine.length}</small></h3>
        ${mine.map((i) => settleRow(i, key)).join('') || '<p class="empty">No split expenses.</p>'}
        <h3>${name} paid <small>${theirs.length}</small></h3>
        ${theirs.map((i) => settleRow(i, key, true)).join('') || '<p class="empty">No split expenses.</p>'}
      </section>`,
  };
}

// A past settle-up exactly as it was when you marked it settled.
function settlementSheet(key) {
  const rec = db.settlements[key];
  const head = `
    <h2>${monthLabel(key)}</h2>
    <p class="settle-done">Settled ${dayLabel(rec.date).replace(/^(Today|Yesterday)$/, (d) => d.toLowerCase())} with ${esc(rec.partner)}</p>`;
  if (!rec.mineItems) { // settled before item lists were saved
    openSheet(`${head}
      <div class="settle-result ${rec.net < 0 ? 'neg' : ''}">
        <div class="hero-label">${settledText(rec).replace(/^./, (c) => c.toUpperCase())}</div>
      </div>
      <p class="hint">The item-by-item list wasn't saved for this settle-up.</p>
      <button class="text-btn" data-action="close">Close</button>`);
    return;
  }
  const b = settleBreakdown(rec.partner, key, rec.mineItems, rec.theirItems, true);
  openSheet(`${head}${b.summary}${b.lists}<button class="text-btn" data-action="close">Close</button>`);
}

function renderSettle() {
  const key = settle.month;
  const mine = splitItems(key);
  const mineTotal = mine.reduce((sum, [, a]) => sum + a, 0);
  const done = db.settlements[key];
  const nav = `
    <div class="settle-nav">
      <button class="icon-btn" data-action="settle-month" data-delta="-1" ${key <= db.startMonth ? 'disabled' : ''} aria-label="Previous month">‹</button>
      <b>${monthLabel(key)}</b>
      <button class="icon-btn" data-action="settle-month" data-delta="1" ${key >= monthKey() ? 'disabled' : ''} aria-label="Next month">›</button>
    </div>`;
  const doneNote = done ? `
    <p class="settle-done">Settled ${dayLabel(done.date).replace(/^(Today|Yesterday)$/, (d) => d.toLowerCase())}: ${settledText(done)}.${done.mine !== mineTotal || (done.mineItems && owedSum(done.mineItems) !== owedSum(mine))
      ? ' Your split expenses changed since then, so settle again to update it.' : ''}</p>` : '';

  if (settle.view === 'show') {
    openSheet(`
      <h2>Your code</h2>
      <p class="hint" style="margin-top:0">On your partner's phone: <b>History → Settle up → Scan partner's code</b>.</p>
      <div class="qr-box" id="qr-box"><span class="hint">Making your code…</span></div>
      <p class="hint" id="qr-note"></p>
      <button class="secondary" data-action="settle-share">Send as a link instead</button>
      <button class="text-btn" data-action="settle-back">Back</button>`);
    showQR();
    return;
  }
  if (settle.view === 'scan') {
    openSheet(`
      <h2>Scan your partner's code</h2>
      <p class="hint" style="margin-top:0">Point the camera at the code on their screen.</p>
      <video id="scan-video" class="scan-video" playsinline muted></video>
      <button class="text-btn" data-action="settle-back">Back</button>`);
    startScan();
    return;
  }
  if (settle.view === 'paste') {
    openSheet(`
      <h2>Paste a code</h2>
      <p class="hint" style="margin-top:0">Paste the link or code your partner sent you.</p>
      <textarea id="settle-code" class="text" rows="4" placeholder="https://…#settle=B1…" autocomplete="off"></textarea>
      <button class="secondary" data-action="settle-clipboard">Paste from clipboard</button>
      <button class="primary" data-action="settle-use-code">Use this code</button>
      <button class="text-btn" data-action="settle-back">Back</button>`, 'settle-code');
    return;
  }
  if (settle.view === 'result' && settle.partner) {
    const p = settle.partner;
    const b = settleBreakdown(p.name, key, mine, p.items);
    // Their categories have to be matched to yours first, so the month's breakdown is complete.
    const cats = catsIn(p.items);
    const unmatched = cats.filter((c) => !mappedCat(c.name)).length;
    // An older app on their phone reads every shared charge as 50/50, so its total won't match yours.
    const outdated = (p.av || 1) < APP_DATA_VERSION && !mine.every(isHalf);
    openSheet(`
      <h2>Settle up · ${monthLabel(key)}</h2>
      ${doneNote}
      ${outdated ? `<p class="settle-warn">${esc(p.name)}'s app needs updating. You have charges that aren't split 50/50, and their version counts them as 50/50, so their total won't match yours. Update their app, then settle again.</p>` : ''}
      ${b.summary}
      ${cats.length ? `
        <section class="settle-map">
          <h3>Match ${esc(p.name)}'s categories to yours</h3>
          <p class="hint" style="margin-top:0">Your half of each charge counts toward the category you pick. The app remembers it for next time.</p>
          ${mapRows(cats)}
        </section>` : ''}
      <button class="primary" data-action="settle-mark" ${unmatched ? 'disabled' : ''}>
        ${unmatched ? `Match ${unmatched} more categor${unmatched === 1 ? 'y' : 'ies'} to settle`
          : `${done ? 'Update' : 'Mark'} ${monthLabel(key).split(' ')[0]} as settled`}
      </button>
      ${b.lists}
      <button class="text-btn" data-action="settle-back">Back</button>`);
    return;
  }

  // Start screen
  const qrButtons = `
    <button class="${syncOn() ? 'secondary' : 'primary'}" data-action="settle-scan">Scan partner's code</button>
    <button class="secondary" data-action="settle-show">Show my code</button>
    <div class="settle-links">
      <button class="text-btn" data-action="settle-share">Send as a link</button>
      <button class="text-btn" data-action="settle-paste">Paste a code</button>
    </div>`;
  openSheet(`
    <h2>Settle up</h2>
    ${nav}
    ${doneNote}
    ${settleBalance(key, mine, mineTotal)}
    ${db.myName ? '' : `
      <label class="lbl">Your name <small>shown on your partner's phone</small></label>
      <input id="my-name" class="text" style="margin-top:0" placeholder="Your name" maxlength="30" autocomplete="off">`}
    ${syncOn() ? `
      <div class="sync-box">
        <div class="sync-row"><span>You</span><b id="sync-me">…</b></div>
        <div class="sync-row"><span>Your partner</span><b id="sync-partner">Checking…</b></div>
      </div>
      <button class="primary" id="sync-settle" data-action="sync-settle" disabled>Settle ${monthLabel(key).split(' ')[0]}</button>
      <button class="secondary" data-action="sync-upload">Upload ${monthLabel(key).split(' ')[0]}</button>
      <p class="hint">Uploads happen on their own when you open the app. Settle works on either phone once you've both uploaded, and the log shows up on both.</p>
      <details class="in-person">
        <summary>Settle in person with a QR code</summary>
        ${qrButtons}
      </details>` : `
      ${qrButtons}
      <p class="hint">Each of you scans the other's code so both phones see the same total. Only the person who paid logs a split expense. To settle without meeting, set up <b>Partner sync</b> in Settings.</p>`}`);
  if (syncOn()) refreshSyncStatus();
}

// The start screen's summary: the same final amount as the card on Home, with how it adds up.
function settleBalance(key, mine, mineTotal) {
  const bal = monthBalance(key);
  const name = esc(partnerLabel(key));
  const yours = `You paid <b>${fmt(mineTotal)}</b> in ${mine.length} split charge${mine.length === 1 ? '' : 's'}`;
  if (!bal) {
    return `<p class="settle-summary">${yours}, so ${name === 'Your partner' ? 'your partner' : name} owes you <b>${fmt(owedSum(mine))}</b> for yours.
      Once ${name === 'Your partner' ? 'they upload' : `${name} uploads`}, your share of their split charges is subtracted.</p>`;
  }
  const { toMe, toThem, net, rec, settledNow, owed } = bal;
  const headline = settledNow ? (!net ? 'You were even' : net > 0 ? `${name} paid you` : `You paid ${name}`)
    : !owed ? "You're even" : owed > 0 ? `${name} owes you` : `You owe ${name}`;
  const amount = settledNow ? Math.abs(net) : Math.abs(owed);
  return `
    <div class="settle-result ${!settledNow && owed < 0 ? 'neg' : ''}">
      <div class="hero-label">${headline}</div>
      ${amount ? `<div class="settle-amount">${fmt(amount)}</div>` : ''}
      <div class="settle-math">
        <div>${name}'s share of your ${fmt(mineTotal)} <b>+${fmt(toMe)}</b></div>
        <div>Your share of ${name}'s ${fmt(bal.theirTotal)} <b>−${fmt(toThem)}</b></div>
        ${rec && !settledNow ? `<div>Already settled <b>${net - owed < 0 ? '+' : '−'}${fmt(Math.abs(rec.net))}</b></div>` : ''}
      </div>
    </div>`;
}

function openSettle() {
  settle.month ||= defaultSettleMonth();
  settle.view = 'home';
  settle.partner = null;
  settle.viaSync = false;
  renderSettle();
}

// ---------- Partner sync (private GitHub repo) ----------
// Each phone uploads its split expenses for a month to months/<YYYY-MM>/<deviceId>.json in a private repo.
// When both are there, either phone can settle; that writes settlements/<YYYY-MM>.json, which both phones
// read into their Settle-ups log. The repo and token are kept under their own key, out of backups and codes.

const SYNC_KEY = 'budget-app-sync'; // { repo: 'owner/name', token, uploaded: { 'YYYY-MM': hash } }

function syncConf() {
  try {
    return JSON.parse(localStorage.getItem(SYNC_KEY)) || {};
  } catch {
    return {};
  }
}
const setSyncConf = (changes) => localStorage.setItem(SYNC_KEY, JSON.stringify({ ...syncConf(), ...changes }));
const syncOn = () => !!(syncConf().repo && syncConf().token);

// GitHub's file API needs base64 of UTF-8 bytes (notes and emoji aren't plain ASCII).
const utf8ToB64 = (str) => btoa(Array.from(new TextEncoder().encode(str), (b) => String.fromCharCode(b)).join(''));
const b64ToUtf8 = (b64) => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\s/g, '')), (c) => c.charCodeAt(0)));

async function github(path, options = {}) {
  const { repo, token } = syncConf();
  const res = await fetch(`https://api.github.com/repos/${repo}${path}`, {
    ...options,
    cache: 'no-store',
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    },
  });
  if (res.status === 404 && !options.method) return null; // a file or folder that doesn't exist yet
  if (!res.ok) throw Object.assign(new Error(`GitHub ${res.status}`), { status: res.status });
  return res.json();
}

async function syncRead(path) {
  const file = await github(`/contents/${path}`);
  return file && !Array.isArray(file) ? { sha: file.sha, data: JSON.parse(b64ToUtf8(file.content)) } : null;
}

async function syncWrite(path, data, message) {
  const existing = await github(`/contents/${path}`); // overwriting a file needs its current version
  return github(`/contents/${path}`, {
    method: 'PUT',
    body: JSON.stringify({ message, content: utf8ToB64(JSON.stringify(data, null, 1)), ...(existing?.sha ? { sha: existing.sha } : {}) }),
  });
}

const syncList = async (dir) => {
  const list = await github(`/contents/${dir}`);
  return Array.isArray(list) ? list : [];
};

function syncError(e) {
  if (e.status === 401) return 'GitHub rejected the token. It may have expired: make a new one and save it in Settings.';
  if (e.status === 403) return "The token can't write to that repo. Give it Contents: Read and write.";
  if (e.status === 404) return "Can't find that repo with this token. Check the name and the token's repo access.";
  return "Couldn't reach GitHub. Check your connection and try again.";
}

// A fingerprint of a month's split expenses, to know whether they've changed since the last upload.
function itemsHash(items) {
  const s = JSON.stringify(items);
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}
const uploadedHash = (month) => syncConf().uploaded?.[month];

async function uploadMonth(month) {
  const items = splitItems(month);
  await syncWrite(`months/${month}/${db.deviceId}.json`,
    { app: 'budget', v: 1, av: APP_DATA_VERSION, name: db.myName, deviceId: db.deviceId, month, uploadedAt: new Date().toISOString(), items },
    `${db.myName}: split expenses for ${month}`);
  setSyncConf({ uploaded: { ...syncConf().uploaded, [month]: itemsHash(items) } });
}

const sameName = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

// Your partner's upload for a month, or null if they haven't uploaded it yet. The folder can hold extra files
// (old test uploads, or a reinstalled app that got a new phone id), so: skip anything that's yours (this
// phone's id, or your name), keep uploads under your partner's name if one is set, and use the newest.
async function partnerUpload(month) {
  const files = (await syncList(`months/${month}`))
    .filter((f) => f.name.endsWith('.json') && f.name !== `${db.deviceId}.json`);
  const partnerName = syncConf().partnerName;
  const uploads = [];
  for (const f of files) {
    const d = (await syncRead(f.path))?.data;
    if (!d || sameName(d.name, db.myName)) continue;
    if (partnerName && !sameName(d.name, partnerName)) continue;
    uploads.push({ id: String(d.deviceId || ''), name: cleanName(d.name), month, items: cleanItems(d.items), uploadedAt: d.uploadedAt, av: Number(d.av) || 1 });
  }
  uploads.sort((a, b) => String(b.uploadedAt).localeCompare(String(a.uploadedAt))); // ISO times sort as text
  return uploads[0] || null;
}

// Settlement file -> this phone's Settle-ups log entry, seen from this phone's side.
function applySettlement(month, file) {
  const people = file.data?.people || {};
  const me = people[db.deviceId];
  const otherId = Object.keys(people).find((id) => id !== db.deviceId);
  if (!me || !otherId) return false; // not a settlement between this phone and a partner
  const mineItems = cleanItems(me.items);
  const theirItems = cleanItems(people[otherId].items);
  const partner = cleanName(people[otherId].name);
  const b = settleBreakdown(partner, month, mineItems, theirItems);
  db.settlements[month] = {
    date: /^\d{4}-\d{2}-\d{2}$/.test(file.data.settledOn) ? file.data.settledOn : todayISO(), partner, net: b.net,
    mine: b.mineTotal, theirs: b.theirTotal, mineItems, theirItems, sha: file.sha, synced: true,
  };
  return true;
}

// Brings in settlements your partner made, so both phones' logs match.
async function pullSettlements() {
  let changed = false;
  for (const f of await syncList('settlements')) {
    const month = f.name.replace(/\.json$/, '');
    if (!/^\d{4}-\d{2}$/.test(month) || month < db.startMonth || db.settlements[month]?.sha === f.sha) continue;
    const file = await syncRead(f.path);
    if (file && applySettlement(month, file)) changed = true;
  }
  if (changed) save();
  return changed;
}

// On open: upload months whose split expenses changed, pull in new settlements, and fetch your partner's
// uploads (this month, plus last month early in a new one). Quiet unless it fails.
async function autoSync() {
  if (!syncOn() || !db.myName) return;
  const months = [...new Set([defaultSettleMonth(), monthKey()])];
  try {
    for (const month of months) {
      if (uploadedHash(month) !== itemsHash(splitItems(month))) await uploadMonth(month);
    }
    await pullSettlements();
    for (const month of months) await refreshPartner(month);
  } catch (e) {
    const partners = syncConf().partners || {};
    const now = monthKey();
    setSyncConf({ partners: { ...partners, [now]: { ...partners[now], error: syncError(e), checkedAt: Date.now() } } });
  }
  render();
}

// Keeps a copy of your partner's latest upload for each month, so the numbers work offline too.
// The math is redone on every render, so your own new expenses count right away.
async function refreshPartner(month) {
  const p = await partnerUpload(month);
  const partners = syncConf().partners || {};
  const prev = partners[month] || {};
  setSyncConf({
    partners: {
      ...partners,
      [month]: {
        checkedAt: Date.now(), error: null,
        // Keep the last copy if they haven't uploaded again; null items = they haven't uploaded this month.
        name: p?.name || prev.name || syncConf().partnerName || null,
        items: p ? p.items : prev.items || null,
        uploadedAt: p?.uploadedAt || prev.uploadedAt || null,
      },
    },
  });
}

const shortTime = (ms) => new Date(ms).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

// "11:08 AM" today, otherwise "Oct 18, 9:14 PM".
function whenText(ms) {
  const d = new Date(ms);
  return isoOf(d) === todayISO()
    ? d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
    : shortTime(ms);
}

// Under Budget / Fixed / Spent, in the same style: your half of your partner's split expenses (already taken
// out of Left to spend), who owes whom, and when the partner's numbers were last checked.
// Who owes whom for a month, counting both people's split charges: what you're owed for yours minus what
// you owe for theirs. After settling, owed is only what's changed since. Null until your partner's charges
// are on this phone (their upload, or the month's settlement).
function monthBalance(key) {
  const c = syncConf().partners?.[key];
  const rec = db.settlements[key];
  const theirs = c?.items || rec?.theirItems;
  if (!theirs) return null;
  const mine = splitItems(key);
  const toMe = owedSum(mine);
  const toThem = owedSum(theirs);
  const net = toMe - toThem;
  const settledNow = !!rec && rec.mine === mine.reduce((sum, [, a]) => sum + a, 0)
    && rec.theirs === theirs.reduce((sum, [, a]) => sum + a, 0) && rec.net === net;
  return { toMe, toThem, net, rec, settledNow, theirTotal: theirs.reduce((sum, [, a]) => sum + a, 0), owed: rec ? net - rec.net : net };
}

function partnerStatsCard(key, s) {
  const c = syncConf().partners?.[key];
  const rec = db.settlements[key];
  const name = esc(c?.name || rec?.partner || syncConf().partnerName || 'Partner');
  const bal = monthBalance(key);
  let owedValue = '—';
  let owedLabel = 'Balance';
  if (bal) {
    const { settledNow, owed } = bal;
    if (settledNow) [owedValue, owedLabel] = ['✓', 'Settled'];
    else if (!owed) [owedValue, owedLabel] = ['$0', 'Even'];
    else [owedValue, owedLabel] = [fmtShort(Math.abs(owed)), owed > 0 ? `${name} owes you` : `You owe ${name}`];
  }
  const updated = c?.checkedAt ? whenText(c.checkedAt) : '—';
  const note = !syncOn() ? `From the ${monthLabel(key).split(' ')[0]} settlement`
    : c?.error ? `<span class="neg-text">Couldn't update: ${esc(c.error)}</span>`
      : !c ? 'Checking…'
        : !c.items ? `Waiting for ${name}'s upload`
          : `${name}'s upload from ${whenText(new Date(c.uploadedAt).getTime())}`;
  return `
    <section class="card stats partner-stats" ${syncOn() ? 'data-action="refresh-partner" role="button" tabindex="0"' : ''}>
      <div class="stats-row">
        ${stat(`${name}'s splits`, fmtShort(s.partner))}
        ${stat(owedLabel, owedValue)}
        ${stat('Updated', updated)}
      </div>
      <p class="partner-meta">${note}${syncOn() ? ' · tap to refresh' : ''}</p>
    </section>`;
}

// Fills in the "You / Your partner" upload status on the Settle up screen.
async function refreshSyncStatus() {
  const meEl = document.getElementById('sync-me');
  const partnerEl = document.getElementById('sync-partner');
  const btn = document.getElementById('sync-settle');
  if (!meEl) return;
  const month = settle.month;
  const current = itemsHash(splitItems(month));
  meEl.textContent = !uploadedHash(month) ? 'Not uploaded yet'
    : uploadedHash(month) === current ? 'Uploaded' : 'Changed since your last upload';
  try {
    if (await pullSettlements()) renderSettle(); // a settlement arrived while you were looking
    const p = await partnerUpload(month);
    if (settle.month !== month || !document.getElementById('sync-partner')) return; // moved on meanwhile
    partnerEl.textContent = p
      ? `${p.name} · uploaded ${new Date(p.uploadedAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`
      : `Hasn't uploaded ${monthLabel(month).split(' ')[0]} yet`;
    btn.disabled = !p;
  } catch (e) {
    partnerEl.textContent = syncError(e);
  }
}

async function syncUpload() {
  if (needName()) return;
  try {
    await uploadMonth(settle.month);
    toast(`${monthLabel(settle.month).split(' ')[0]} uploaded`);
  } catch (e) {
    toast(syncError(e));
  }
  refreshSyncStatus();
}

// Uploads your latest, fetches your partner's, and shows the result screen.
async function syncSettle() {
  if (needName()) return;
  toast('Getting both uploads…');
  try {
    await uploadMonth(settle.month);
    const p = await partnerUpload(settle.month);
    if (!p) return toast("Your partner hasn't uploaded this month yet");
    settle.partner = p;
    settle.viaSync = true;
    settle.view = 'result';
    renderSettle();
  } catch (e) {
    toast(syncError(e));
  }
}

// Saves the settlement to the repo so your partner's log gets it too.
async function pushSettlement(month, mineItems, theirItems) {
  const data = {
    // settledOn is the local date (settledAt is UTC, which can already be "tomorrow" in the evening).
    app: 'budget', v: 1, month, settledAt: new Date().toISOString(), settledOn: todayISO(), settledBy: db.deviceId,
    people: {
      [db.deviceId]: { name: db.myName, items: mineItems },
      [settle.partner.id]: { name: settle.partner.name, items: theirItems },
    },
  };
  const res = await syncWrite(`settlements/${month}.json`, data, `Settled ${month}`);
  db.settlements[month].sha = res.content.sha;
  db.settlements[month].synced = true;
  save();
}

async function testSync() {
  const status = document.getElementById('sync-status');
  try {
    const info = await github('');
    if (!info) throw Object.assign(new Error('missing'), { status: 404 });
    status.innerHTML = info.private
      ? `Connected to <b>${esc(info.full_name)}</b>.`
      : `Connected, but <b>${esc(info.full_name)}</b> is <b>public</b>. Make it private in the repo's settings, or anyone can see your split expenses.`;
    autoSync();
  } catch (e) {
    status.textContent = syncError(e);
  }
}

// Your name has to be set before your code goes to your partner.
function needName() {
  const input = document.getElementById('my-name');
  const name = input?.value.trim();
  if (name) {
    db.myName = name;
    save();
  }
  if (db.myName) return false;
  input?.focus();
  toast('Add your name first');
  return true;
}

async function showQR() {
  const box = document.getElementById('qr-box');
  try {
    const [code] = await Promise.all([encodeSettle(), loadScript('lib/qrcode.js')]);
    if (code.length > SETTLE_QR_LIMIT) {
      box.innerHTML = '<span class="hint">Too many expenses to fit in one code. Use <b>Send as a link</b> instead.</span>';
      return;
    }
    const qr = qrcode(0, 'L');
    qr.addData(code);
    qr.make();
    box.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 4, scalable: true });
    // Measured: up to ~50 split expenses (~900 characters) scans reliably from a phone screen.
    if (code.length > SETTLE_QR_EASY) {
      document.getElementById('qr-note').innerHTML = "That's a lot of expenses, so this code is dense. If it won't scan, turn up the brightness or use <b>Send as a link</b>.";
    }
  } catch {
    box.innerHTML = "<span class=\"hint\">Couldn't make a code. Try <b>Send as a link</b>.</span>";
  }
}

async function startScan() {
  try {
    await loadScript('lib/jsQR.js');
    scanStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
  } catch {
    stopScan();
    settle.view = 'home';
    renderSettle();
    toast('Camera unavailable. Allow camera access, or paste a code.');
    return;
  }
  const video = document.getElementById('scan-video');
  if (!video) return stopScan(); // the sheet was closed while the camera started
  video.srcObject = scanStream;
  await video.play().catch(() => {});
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const tick = () => {
    if (!scanStream) return;
    if (video.readyState >= 2 && video.videoWidth) {
      const scale = Math.min(1, 800 / Math.max(video.videoWidth, video.videoHeight)); // smaller frames decode faster
      canvas.width = Math.round(video.videoWidth * scale);
      canvas.height = Math.round(video.videoHeight * scale);
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const frame = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const hit = jsQR(frame.data, frame.width, frame.height, { inversionAttempts: 'dontInvert' });
      if (hit && /B[01]\./.test(hit.data)) {
        stopScan();
        receiveCode(hit.data);
        return;
      }
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

function stopScan() {
  scanStream?.getTracks().forEach((t) => t.stop());
  scanStream = null;
}

async function receiveCode(text) {
  let p = null;
  try {
    p = await decodeSettle(text);
  } catch {}
  const problem = !p ? "That code didn't work. Ask for a new one."
    : p.id === db.deviceId ? "That's your own code. Use your partner's." : '';
  if (problem) {
    if (settle.view === 'scan') {
      settle.view = 'home';
      renderSettle();
    }
    return toast(problem);
  }
  settle.partner = p;
  settle.month = p.month;
  settle.view = 'result';
  renderSettle();
}

async function shareSettle() {
  const link = settleLink(await encodeSettle());
  const text = `My split expenses for ${monthLabel(settle.month)}. In Budget, go to History → Settle up → Paste a code, and paste this link:\n${link}`;
  const share = NATIVE ? Native.Share?.share : navigator.share?.bind(navigator);
  if (share) {
    try {
      await share({ text });
    } catch {} // closing the share sheet isn't an error
  } else {
    await navigator.clipboard.writeText(link);
    toast('Link copied');
  }
}

// Opened from a shared link. If this browser has no budget data (on iPhone, Safari and the home-screen app
// keep separate data), the code has to be pasted into the app instead.
function handleSettleLink() {
  const code = location.hash.match(/settle=([A-Za-z0-9._-]+)/)?.[1];
  if (!code) return;
  history.replaceState(null, '', location.pathname);
  if (db.expenses.length || db.budget) {
    openSettle();
    receiveCode(code);
    return;
  }
  openSheet(`
    <h2>Open this in your Budget app</h2>
    <p class="hint" style="margin-top:0">This browser doesn't have your budget. Copy the code, then in the Budget app on your home screen go to <b>History → Settle up → Paste a code</b>.</p>
    <button class="primary" data-action="copy-settle-link" data-link="${esc(settleLink(code))}">Copy code</button>`);
}

// ---------- Actions ----------

let toastTimer;
function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 1800);
}

function commit(msg) {
  const back = sheetBack; // e.g. editing a charge from a category's list goes back to that list
  save();
  closeSheet();
  render();
  if (back) back();
  if (msg) toast(msg);
}

const val = (id) => document.getElementById(id).value;

const actions = {
  go(el) {
    ui.view = el.dataset.view;
    if (ui.view === 'home') ui.month = monthKey();
    render();
    window.scrollTo(0, 0);
  },
  month(el) {
    ui.month = addMonths(ui.month, Number(el.dataset.delta));
    render();
  },
  'map-cat': (el) => mapSheet(el.dataset.name),
  'partner-charge': (el) => partnerChargeSheet(el.dataset.month, Number(el.dataset.i), el.dataset.backId),
  'cat-detail': (el) => categorySheet(el.dataset.month, el.dataset.id),
  'cat-expense'(el) {
    const { backMonth, backId } = el.dataset;
    expenseSheet(db.expenses.find((e) => e.id === el.dataset.id));
    sheetBack = () => categorySheet(backMonth, backId);
  },
  'open-month'(el) {
    ui.month = el.dataset.month;
    ui.view = 'month';
    render();
    window.scrollTo(0, 0);
  },
  close: closeSheet,
  add: () => expenseSheet(null),
  'edit-expense': (el) => expenseSheet(db.expenses.find((e) => e.id === el.dataset.id)),
  'pick-cat'(el) {
    $sheetBody.querySelectorAll('.cat-chips .chip').forEach((c) => c.classList.toggle('on', c === el));
    updateExpenseForm();
  },
  'pick-who'(el) {
    $sheetBody.querySelectorAll('.who-chips .chip').forEach((c) => c.classList.toggle('on', c === el));
    updateExpenseForm();
    if (el.dataset.who === 'custom') document.getElementById('exp-share').focus();
  },
  'save-expense'(el) {
    const date = val('exp-date') || todayISO();
    const form = expenseForm();
    const data = {
      date,
      catId: $sheetBody.querySelector('.cat-chips .chip.on').dataset.id,
      amount: form.amount,
      split: form.split,
      note: val('exp-note').trim(),
    };
    if (!data.amount) return;
    const existing = db.expenses.find((e) => e.id === el.dataset.id);
    const refund = existing && existing.amount < 0; // keep imported refunds negative
    if (refund) data.amount = -data.amount;
    if (form.share != null) data.share = refund ? -form.share : form.share;
    if (existing) {
      delete existing.share; // back to 50/50 or just yours, unless set again below
      Object.assign(existing, data);
    }
    else db.expenses.push({ id: uid(), createdAt: Date.now(), ...data });
    const where = date.slice(0, 7) === ui.month ? '' : ` in ${monthLabel(date.slice(0, 7))}`;
    commit(`${existing ? 'Saved' : 'Added'} ${fmt(counted(data))} · ${cat(data.catId).name}${where}`);
  },
  'delete-expense'(el) {
    if (!confirm('Delete this expense?')) return;
    db.expenses = db.expenses.filter((e) => e.id !== el.dataset.id);
    commit('Expense deleted');
  },
  'add-part'() {
    db.budgetParts.push({ id: uid(), name: '', amount: 0 });
    saveBudgetParts();
    render();
    document.querySelector(`[data-part-name="${db.budgetParts.at(-1).id}"]`)?.focus();
  },
  'del-part'(el) {
    const p = db.budgetParts.find((x) => x.id === el.dataset.id);
    if (p.amount && !confirm(`Remove ${p.name || 'this source'} (${fmt(p.amount)}) from your budget?`)) return;
    db.budgetParts = db.budgetParts.filter((x) => x !== p);
    saveBudgetParts();
    render();
  },
  'open-budget': () => budgetSheet(),
  'add-income': () => incomeSheet(null),
  'edit-income': (el) => incomeSheet(el.dataset.id),
  'save-income'(el) {
    const amount = parseAmount(val('inc-amt'));
    if (!amount || amount < 0) return document.getElementById('inc-amt').focus();
    const name = val('inc-name').trim() || 'Extra income';
    const m = db.months[ui.month];
    m.income ||= [];
    const i = m.income.find((x) => x.id === el.dataset.id);
    if (i) Object.assign(i, { name, amount });
    else m.income.push({ id: uid(), name, amount });
    save();
    render();
    budgetSheet();
    toast(i ? 'Saved' : `${fmt(amount)} added to ${monthLabel(ui.month).split(' ')[0]}`);
  },
  'delete-income'(el) {
    const m = db.months[ui.month];
    m.income = m.income.filter((x) => x.id !== el.dataset.id);
    save();
    render();
    budgetSheet();
    toast('Removed');
  },
  'edit-month-fixed': (el) => monthFixedSheet(el.dataset.id),
  'save-month-fixed'(el) {
    db.months[ui.month].fixed[el.dataset.id] = parseAmount(val('mf-amt'));
    commit('Updated for this month');
  },
  'new-cat': (el) => catSheet(null, el.dataset.type),
  'edit-cat': (el) => catSheet(cat(el.dataset.id)),
  'save-cat'(el) {
    const name = val('cat-name').trim();
    if (!name) return document.getElementById('cat-name').focus();
    const emoji = val('cat-emoji').trim() || (el.dataset.type === 'fixed' ? '📄' : '🏷️');
    let c = db.categories.find((x) => x.id === el.dataset.id);
    if (!c) {
      c = { id: uid(), type: el.dataset.type, deleted: false };
      db.categories.push(c);
    }
    Object.assign(c, { name, emoji });
    if (c.type === 'fixed') {
      c.amount = parseAmount(val('cat-amt'));
      db.months[monthKey()].fixed[c.id] = c.amount;
    }
    commit(`${name} saved`);
  },
  'delete-cat'(el) {
    const c = cat(el.dataset.id);
    const msg = c.type === 'fixed'
      ? `Delete "${c.name}"? It will stop counting from this month on. Past months are unchanged.`
      : `Delete "${c.name}"? Past expenses in this category stay in your history.`;
    if (!confirm(msg)) return;
    c.deleted = true;
    delete db.months[monthKey()].fixed[c.id];
    commit(`${c.name} deleted`);
  },
  'new-fund': () => fundSheet(null),
  'edit-fund': (el) => fundSheet(db.funds.find((f) => f.id === el.dataset.id)),
  'star-fund'(el) {
    const f = db.funds.find((x) => x.id === el.dataset.id);
    f.starred = !f.starred;
    save();
    render();
    toast(f.starred ? `${f.name} will show on Home` : `${f.name} hidden from Home`);
  },
  'save-fund'(el) {
    const name = val('fund-name').trim();
    if (!name) return document.getElementById('fund-name').focus();
    // Same name means same money: point to the existing fund instead of making a second one.
    const twin = activeFunds().find((x) => x.id !== el.dataset.id && x.name.trim().toLowerCase() === name.toLowerCase());
    if (twin) return toast(`"${twin.name}" already exists. Edit it instead.`);
    let f = db.funds.find((x) => x.id === el.dataset.id);
    const isNew = !f;
    if (isNew) {
      f = { id: uid(), base: 0, auto: 0, target: 0, created: monthKey(), starred: false, deleted: false };
      db.funds.push(f);
    }
    const auto = parseAmount(val('fund-auto'));
    const target = parseAmount(val('fund-target'));
    if (auto && !f.auto) f.autoThrough = monthKey(); // first automatic deposit is next month
    if (target && !f.target) f.targetSince = monthKey(); // actual pace is measured from here
    const rest = document.getElementById('fund-rest').checked;
    if (rest) db.funds.forEach((x) => { if (x !== f) x.rest = false; }); // only one fund gets what's left
    Object.assign(f, {
      name, auto, target, rest,
      emoji: val('fund-emoji').trim() || '💰',
      goal: parseAmount(val('fund-goal')),
    });
    // Record a new starting balance, or a correction you typed in, as its own transaction.
    const diff = parseAmount(val('fund-balance')) - fundBalance(f);
    if (diff) db.fundTx.push({ id: uid(), fundId: f.id, month: monthKey(), date: todayISO(), amount: diff, kind: isNew ? 'initial' : 'adjust' });
    commit(`${name} saved`);
  },
  'delete-fund'(el) {
    const f = db.funds.find((x) => x.id === el.dataset.id);
    if (!confirm(`Delete "${f.name}"? Its ${fmt(fundBalance(f))} balance is removed from your savings. Past months aren't changed.`)) return;
    f.deleted = true;
    commit(`${f.name} deleted`);
  },
  'close-month': (el) => closeMonthSheet(el.dataset.month),
  'confirm-close'() {
    const key = closingMonth;
    const editing = !!db.months[key].closed;
    // Editing replaces what was moved before; the fund balances follow.
    db.fundTx = db.fundTx.filter((t) => !(t.kind === 'deposit' && t.month === key));
    let total = 0;
    $sheetBody.querySelectorAll('[data-close-fund]').forEach((input) => {
      const amount = parseAmount(input.value);
      if (!amount) return;
      total += amount;
      db.fundTx.push({ id: uid(), fundId: input.dataset.closeFund, month: key, date: `${addMonths(key, 1)}-01`, amount, kind: 'deposit' });
    });
    db.months[key].closed = true;
    commit(editing ? `${monthLabel(key)} savings updated` : total ? `Moved ${fmt(total)} to savings` : `${monthLabel(key)} closed out`);
    const next = unclosedMonth();
    if (next) closeMonthSheet(next);
  },
  'toggle-widget'(el) {
    db.widget[el.dataset.key] = !db.widget[el.dataset.key];
    save(); // also refreshes the widget
    render();
  },
  'backup-now': () => backupNow(),
  'choose-backup-file': () => chooseBackupFile(),
  restore: () => document.getElementById('restore-file').click(),
  'set-backup-remind'(el) {
    setBackupMeta({ remind: el.dataset.remind });
    render();
  },
  'open-settle': () => openSettle(),
  'view-settlement': (el) => settlementSheet(el.dataset.month),
  'settle-month'(el) {
    settle.month = addMonths(settle.month, Number(el.dataset.delta));
    renderSettle();
  },
  'settle-back'() {
    stopScan();
    settle.view = 'home';
    renderSettle();
  },
  'settle-show'() {
    if (needName()) return;
    settle.view = 'show';
    renderSettle();
  },
  'settle-share'() {
    if (needName()) return;
    shareSettle();
  },
  'settle-scan'() {
    settle.view = 'scan';
    renderSettle();
  },
  'settle-paste'() {
    settle.view = 'paste';
    renderSettle();
  },
  async 'settle-clipboard'() {
    try {
      document.getElementById('settle-code').value = await navigator.clipboard.readText();
    } catch {
      toast('Long-press the box and choose Paste');
    }
  },
  'settle-use-code'() {
    const text = val('settle-code').trim();
    if (!text) return toast('Paste the code first');
    receiveCode(text);
  },
  'settle-mark'() {
    // Keep both lists so the settle-up can be looked at again later, exactly as you both saw it.
    const mineItems = splitItems(settle.month);
    const theirItems = settle.partner.items;
    const b = settleBreakdown(settle.partner.name, settle.month, mineItems, theirItems);
    db.settlements[settle.month] = {
      date: todayISO(), partner: settle.partner.name, net: b.net,
      mine: b.mineTotal, theirs: b.theirTotal, mineItems, theirItems,
    };
    save();
    render();
    renderSettle();
    const month = monthLabel(settle.month).split(' ')[0];
    if (!settle.viaSync) return toast(`${month} settled`);
    // Settled through sync: save it to the repo too, so it shows up in your partner's log.
    pushSettlement(settle.month, mineItems, theirItems)
      .then(() => toast(`${month} settled on both phones`))
      .catch((e) => toast(`Settled here, but not saved for your partner: ${syncError(e)}`));
  },
  'sync-settle': () => syncSettle(),
  'sync-upload': () => syncUpload(),
  async 'refresh-partner'() {
    toast('Checking…');
    await autoSync(); // also uploads your latest first, so both sides are current
    const c = syncConf().partners?.[monthKey()];
    toast(c?.error ? c.error : c?.items ? 'Up to date' : `${c?.name || 'Your partner'} hasn't uploaded this month yet`);
  },
  'sync-save'() {
    const repo = val('sync-repo').trim().replace(/^https:\/\/github\.com\//, '').replace(/\.git$|\/$/g, '');
    const token = val('sync-token').trim();
    const name = val('sync-name').trim();
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return toast('Enter the repo as owner/name, like yuqian-cao-19/budget-sync');
    if (!token) return toast('Paste your GitHub token');
    if (!name) return toast('Add your name');
    const partnerName = val('sync-partner-name').trim();
    if (partnerName && sameName(partnerName, name)) return toast("Your partner's name can't be the same as yours");
    db.myName = name;
    save();
    // A new partner name means the cached balance on Home may be someone else's: fetch it again.
    if (!sameName(partnerName, syncConf().partnerName)) setSyncConf({ partners: {} });
    setSyncConf({ repo, token, partnerName });
    document.getElementById('sync-status').textContent = 'Testing…';
    testSync();
  },
  'sync-off'() {
    if (!confirm('Turn off partner sync on this phone? Your settle-ups log stays.')) return;
    localStorage.removeItem(SYNC_KEY);
    render();
    toast('Partner sync off');
  },
  async 'copy-settle-link'(el) {
    try {
      await navigator.clipboard.writeText(el.dataset.link);
      toast('Copied. Now open the Budget app.');
    } catch {
      toast("Couldn't copy. Long-press the link in your message instead.");
    }
  },
  'set-theme'(el) {
    db.theme = el.dataset.theme;
    save();
    applyTheme();
    render();
  },
  'import-chase': () => document.getElementById('chase-file').click(),
  'do-import'() {
    const ready = pendingImport.filter((it) => it.include && it.catId);
    for (const it of pendingImport) {
      if (it.include && it.catId) db.rules[merchantKey(it.desc)] = it.catId;
      else if (!it.skip) db.ignoredImports.push(it.importId);
    }
    const added = new Set(ready.map((it) => it.importId));
    db.ignoredImports = db.ignoredImports.filter((id) => !added.has(id));
    ready.forEach((it, n) => db.expenses.push({
      id: uid(), createdAt: Date.now() + n, importId: it.importId,
      date: it.date, catId: it.catId, amount: it.amount, split: it.split, note: it.note,
    }));
    pendingImport = null;
    commit(`Imported ${ready.length} expense${ready.length > 1 ? 's' : ''}`);
  },
  reset() {
    if (!confirm('Erase all expenses, categories and settings? This cannot be undone.')) return;
    db = freshDb();
    startup();
    ui.view = 'home';
    commit('All data erased');
  },
};

document.addEventListener('click', (ev) => {
  const el = ev.target.closest('[data-action]');
  if (el && !el.disabled && actions[el.dataset.action]) actions[el.dataset.action](el);
});

function onFieldChange(ev) {
  if (!ev.target.closest('#sheet-body')) return;
  updateExpenseForm();
  updateCloseForm();
}
document.addEventListener('input', onFieldChange);
document.addEventListener('change', (ev) => {
  onFieldChange(ev);
  if (ev.target.dataset.imp) onImportField(ev.target);
  if (ev.target.dataset.map != null) {
    const c = cat(ev.target.value);
    db.catMap[catKey(ev.target.dataset.map)] = c.id;
    save();
    render();
    if (ev.target.closest('.settle-map')) renderSettle(); // unlocks Mark as settled once all are matched
    else if (ev.target.closest('#sheet-body')) closeSheet();
    else ev.target.classList.remove('need');
    toast(`${ev.target.dataset.map} counts as ${c.name}`);
  }
  if (ev.target.id === 'auto-backup') {
    setBackupMeta({ auto: ev.target.checked });
    // Back up right away. Doing it during this tap also gets Chrome's permission for the later automatic ones.
    if (!ev.target.checked) toast('Automatic backups off');
    else if (NATIVE || backupMeta().fileName) backupNow();
    else if (CAN_PICK_FILE) chooseBackupFile(); // one file to keep updating beats a pile of copies
    else {
      downloadFile(backupFile());
      markBackedUp({ lastAuto: todayISO() });
      render();
      toast('Backup saved to Downloads. Future ones happen on their own.');
    }
  }
  const { partName, partAmt } = ev.target.dataset;
  if (partName || partAmt) {
    const p = db.budgetParts.find((x) => x.id === (partName || partAmt));
    if (partName) p.name = ev.target.value.trim();
    else p.amount = Math.max(0, parseAmount(ev.target.value));
    saveBudgetParts();
    document.getElementById('budget-total').textContent = `${fmt(db.budget)} total`;
    toast('Budget saved');
  }
});

// Enter key in the sheet submits it.
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape') closeSheet();
  if (ev.key !== 'Enter' || !ev.target.closest('#sheet-body')) return;
  const primary = $sheetBody.querySelector('.primary');
  if (primary && !primary.disabled) {
    ev.preventDefault();
    primary.click();
  }
});

// Keep the bottom sheet above the on-screen keyboard.
if (window.visualViewport) {
  const vv = window.visualViewport;
  const sync = () => {
    const kb = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
    document.documentElement.style.setProperty('--kb', `${kb}px`);
    document.documentElement.style.setProperty('--vvh', `${vv.height}px`);
  };
  vv.addEventListener('resize', sync);
  vv.addEventListener('scroll', sync);
  sync();
}

// Ask once per month-end to move leftovers into savings. "Later" leaves a banner on Home instead.
let promptedFor = null;
function promptCloseOut() {
  const pending = unclosedMonth();
  if (pending && pending !== promptedFor && !$sheet.classList.contains('open')) {
    promptedFor = pending;
    closeMonthSheet(pending);
  }
}

// A new month may have started while the app sat in the background.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && !$sheet.classList.contains('open')) {
    startup();
    render();
    autoBackup();
    autoSync();
    promptCloseOut();
  }
});

// ---------- Boot ----------

startup();
render();
autoBackup();
autoSync();
handleSettleLink(); // a shared settle-up link wins over the month-end prompt
promptCloseOut();

// Offline caching is skipped on localhost so local previews always show your latest edits,
// and in the Android app, which has its files built in.
if ('serviceWorker' in navigator && location.protocol === 'https:' && !NATIVE) {
  navigator.serviceWorker.register('sw.js');
}
navigator.storage?.persist?.();
