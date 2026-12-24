#!/usr/bin/env node
// Weekly report: the bot's live trades of the past week (and since the
// current rules went live on 8 Oct) next to the backtest of the same days,
// written to reports/weekly/<end date>.md. Run by the weekly Claude routine;
// also works by hand:  node scripts/weekly-report.js [--end YYYY-MM-DD] [--no-backtest]
// The routine adds its own commentary to the file afterwards.
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const STATE = path.join(ROOT, 'state', 'demo');
const DAY = 86400000;
const RULES_SINCE = Date.parse('2026-10-08T08:00:00Z'); // score 65, limit entry, ADX < 40
const args = process.argv.slice(2);
const arg = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : null);

const read = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(STATE, f + '.json'), 'utf8')); } catch (e) { return d; } };
const end = arg('--end') ? Date.parse(arg('--end') + 'T00:00:00Z') + DAY : Date.now();
const start = end - 7 * DAY;
const day = (t) => new Date(t).toISOString().slice(0, 10);
const when = (t) => new Date(t).toLocaleString('nl-NL', { timeZone: 'Europe/Amsterdam', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const usd = (x) => (x < 0 ? '−' : '+') + '$' + Math.abs(x).toFixed(2);

// ---- live: fills grouped into trades ----
const account = read('account', {}), positions = read('positions', {}), trades = read('trades', []);
const groups = {};
for (const f of trades) {
  const k = f.symbol + ':' + f.openedAt;
  const g = groups[k] || (groups[k] = { symbol: f.symbol, bias: f.bias, openedAt: f.openedAt, closedAt: 0, pnl: 0, fills: [] });
  g.pnl += f.pnl || 0; g.fills.push(f.reason); g.closedAt = Math.max(g.closedAt, f.closedAt || 0);
}
const openKeys = new Set(Object.values(positions).map(p => p.symbol + ':' + p.openedAt));
const closed = Object.entries(groups).filter(([k]) => !openKeys.has(k)).map(([, g]) => g).sort((a, b) => a.closedAt - b.closedAt);
const exitOf = (g) => g.fills.some(r => /T3 hit/.test(r)) ? 'T3' : g.fills.some(r => /locked/.test(r)) ? 'T1-lock' : g.fills.some(r => /signal-flip/.test(r)) ? 'flip'
  : g.fills.some(r => /breakeven stop/.test(r)) ? 'breakeven' : g.fills.some(r => /^stop hit$/.test(r)) ? 'stop' : g.fills[g.fills.length - 1] || '?';

function stats(list) {
  const won = list.filter(t => t.pnl > 1), lost = list.filter(t => t.pnl < -1);
  const gw = won.reduce((s, t) => s + t.pnl, 0), gl = -lost.reduce((s, t) => s + t.pnl, 0);
  return { n: list.length, won: won.length, win: list.length ? won.length / list.length * 100 : 0, net: gw - gl, pf: gl ? gw / gl : (gw ? Infinity : 0) };
}
const fmtStats = (s) => `${s.n} | ${s.won} | ${s.win.toFixed(0)}% | ${usd(s.net)} | ${s.pf === Infinity ? '∞' : s.pf.toFixed(2)}`;

const weekLive = closed.filter(t => t.closedAt >= start && t.closedAt < end);
const rulesLive = closed.filter(t => t.openedAt >= RULES_SINCE && t.closedAt < end);

// ---- backtest of the same days ----
let bt = null, btErr = null;
if (!args.includes('--no-backtest')) {
  const out = path.join(require('os').tmpdir(), 'weekly-compare.md');
  try {
    const days = Math.ceil((Date.now() - RULES_SINCE) / DAY) + 60; // + indicator warm-up
    execFileSync('node', [path.join(ROOT, 'scripts', 'backtest.js'), '--live-compare', day(RULES_SINCE), '--days', String(days), '--compare-out', out],
      { env: { ...process.env, TRADEBOT_SETTINGS: 'off', NTFY_TOPIC: 'off' }, stdio: ['ignore', 'ignore', 'ignore'], timeout: 45 * 60000 });
    bt = [];
    for (const line of fs.readFileSync(out, 'utf8').split('\n')) {
      const m = /^\| (\d{4}-\d\d-\d\dT\d\d:\d\d) \| (\S+) \| (long|short) \| (-?[\d.]+) \| (.*) \|$/.exec(line);
      if (m) bt.push({ openedAt: Date.parse(m[1] + ':00Z'), coin: m[2], bias: m[3] === 'long' ? 1 : -1, pnl: +m[4], path: m[5] });
    }
  } catch (e) { btErr = e.message.split('\n')[0]; }
}

// A live trade "matches" the backtest when the same coin and side opened within 24h.
const coinOf = (s) => s.replace('USDT', '');
const matches = (t) => bt && bt.some(b => b.coin === coinOf(t.symbol) && b.bias === t.bias && Math.abs(b.openedAt - t.openedAt) <= 24 * 3600000);
const btWeek = bt ? bt.filter(b => b.openedAt >= start - 3 * DAY && b.openedAt < end) : null; // opened around this week
const btWeekOpened = bt ? bt.filter(b => b.openedAt >= start && b.openedAt < end) : null;

// ---- what the price did during and after each live trade (OKX 1H candles) ----
// In R = the distance from entry to the original stop. mfe / mae: furthest move
// with / against the trade while it was open. after: first of T1 or 1R further
// against, within 72h of a stop or flip (was the exit too early, or right?).
async function excursions(t) {
  const f = trades.find(x => x.symbol === t.symbol && x.openedAt === t.openedAt && x.stop != null && x.t1 != null);
  if (!f) return null;
  const R = Math.abs(f.entry - f.stop), okx = require('../src/okx'), m = okx.priceMult(t.symbol);
  if (!(R > 0)) return null;
  const H = 3600000, to = Math.min(Date.now(), t.closedAt + 72 * H);
  const rows = [];
  for (let after = to + H; ;) {
    const d = await okx.api(`/api/v5/market/history-candles?instId=${okx.instId(t.symbol)}&bar=1H&limit=100&after=${after}`);
    if (!d.length) break;
    for (const k of d) rows.push({ t: +k[0], h: +k[2] * m, l: +k[3] * m });
    after = +d[d.length - 1][0];
    if (after <= t.openedAt) break;
    await new Promise(r => setTimeout(r, 300));
  }
  rows.sort((a, b) => a.t - b.t);
  // only whole candles inside the trade: the entry and exit candles also hold moves from before / after it
  const inside = rows.filter(c => c.t >= t.openedAt && c.t + H <= t.closedAt);
  const fav = (c) => (t.bias === 1 ? c.h - f.entry : f.entry - c.l) / R, adv = (c) => (t.bias === 1 ? f.entry - c.l : c.h - f.entry) / R;
  const out = { stopPct: R / f.entry * 100, score: f.score, mfe: Math.max(0, ...inside.map(fav)), mae: Math.max(0, ...inside.map(adv)), after: null };
  const e = exitOf(t);
  if (e === 'stop' || e === 'flip') {
    const last = trades.filter(x => x.symbol === t.symbol && x.openedAt === t.openedAt).sort((a, b) => a.closedAt - b.closedAt).pop();
    const against = last.exit - t.bias * R;
    out.after = Date.now() - t.closedAt < 72 * H ? 'nog open' : 'geen van beide';
    for (const c of rows.filter(c => c.t > t.closedAt)) {
      if (t.bias === 1 ? c.l <= against : c.h >= against) { out.after = 'verder tegen'; break; }
      if (t.bias === 1 ? c.h >= f.t1 : c.l <= f.t1) { out.after = 'alsnog T1'; break; }
    }
  }
  return out;
}

async function main() {
// 4 at a time: well under OKX's 20 requests per 2 s
const queue = rulesLive.slice();
await Promise.all([1, 2, 3, 4].map(async () => {
  for (let t; (t = queue.shift());) { try { t.x = await excursions(t); } catch (e) { t.x = null; } }
}));

// ---- report ----
const L = [];
L.push(`# TradeBot weekrapport ${day(start)} – ${day(end - 1)}`, '');
const upnl = Object.values(positions).reduce((s, p) => s + (p.unrealisedPnl || 0), 0);
L.push('## Account', '',
  `- Saldo (bot): **${(account.balance || 0).toFixed(2)} USDT** · open P&L ${usd(upnl)} · Bybit-equity ${(+account.exchangeEquity || 0).toFixed(2)}`,
  `- Sinds de start (2000 USDT): ${usd((account.balance || 0) + upnl - (account.startingBalance || 2000))} (${(((account.balance || 0) + upnl) / (account.startingBalance || 2000) * 100 - 100).toFixed(1)}%)`,
  `- Alarmen: ${Object.keys(account.health || {}).length ? Object.keys(account.health).join(', ') : 'geen'}${(account.adjustments || []).filter(a => a.at >= start).length ? ' · correcties deze week: ' + account.adjustments.filter(a => a.at >= start).map(a => usd(a.amount) + ' (' + a.note + ')').join('; ') : ''}`, '');

L.push('## Resultaten', '', '| | trades | gewonnen | winrate | netto | PF |', '|---|---:|---:|---:|---:|---:|',
  `| Live, deze week | ${fmtStats(stats(weekLive))} |`,
  `| Live, huidige regels (sinds 8 okt) | ${fmtStats(stats(rulesLive))} |`);
if (bt) {
  const toStats = (list) => stats(list.map(b => ({ pnl: b.pnl })));
  L.push(`| Backtest, trades geopend deze week | ${fmtStats(toStats(btWeekOpened))} |`,
    `| Backtest, sinds 8 okt (start 2000, 2,5% risico) | ${fmtStats(toStats(bt))} |`);
}
L.push('', 'Referentie (backtest 2020–2026, 23 munten): PF ≈ 1,56 · winrate ≈ 46% · ≈ 26 trades per maand · grootste daling tot ≈ 33%.', '');
if (btErr) L.push(`_Backtest niet gelukt: ${btErr}_`, '');

L.push('## Trades deze week', '');
if (!weekLive.length) L.push('Geen gesloten trades deze week.', '');
else {
  L.push('| geopend | gesloten | munt | richting | resultaat | exit | ook in backtest |', '|---|---|---|---|---:|---|---|');
  for (const t of weekLive) L.push(`| ${when(t.openedAt)} | ${when(t.closedAt)} | ${coinOf(t.symbol)} | ${t.bias === 1 ? 'long' : 'short'} | ${usd(t.pnl)} | ${exitOf(t)} | ${bt ? (matches(t) ? 'ja' : 'nee') : '–'} |`);
  L.push('');
}
if (bt && btWeek) {
  const missed = btWeekOpened.filter(b => !closed.concat(Object.values(positions).map(p => ({ symbol: p.symbol, bias: p.bias, openedAt: p.openedAt })))
    .some(t => coinOf(t.symbol) === b.coin && t.bias === b.bias && Math.abs(b.openedAt - t.openedAt) <= 24 * 3600000));
  L.push('## Backtest-trades die live niet genomen zijn (geopend deze week)', '');
  if (!missed.length) L.push('Geen: live nam dezelfde trades als de backtest.', '');
  else { L.push('| geopend (UTC) | munt | richting | backtest-resultaat | exit |', '|---|---|---|---:|---|'); for (const b of missed) L.push(`| ${new Date(b.openedAt).toISOString().slice(0, 16).replace('T', ' ')} | ${b.coin} | ${b.bias === 1 ? 'long' : 'short'} | ${usd(b.pnl)} | ${b.path} |`); L.push(''); }
}

L.push('## Open posities', '');
const open = Object.values(positions);
if (!open.length) L.push('Geen.', '');
else {
  L.push('| munt | richting | instap | nu | open P&L | targets geraakt |', '|---|---|---:|---:|---:|---|');
  for (const p of open) L.push(`| ${coinOf(p.symbol)} | ${p.bias === 1 ? 'long' : 'short'} | ${p.entry} | ${p.markPrice ?? '–'} | ${usd(p.unrealisedPnl || 0)} | ${['t1', 't2', 't3'].filter(k => p.filled && p.filled[k]).join(', ').toUpperCase() || '–'} |`);
  L.push('');
}

const exits = {};
for (const t of rulesLive) { const e = exitOf(t); exits[e] = exits[e] || { n: 0, pnl: 0 }; exits[e].n++; exits[e].pnl += t.pnl; }
L.push('## Exits sinds 8 okt (live)', '', '| exit | trades | netto |', '|---|---:|---:|', ...Object.entries(exits).sort((a, b) => b[1].n - a[1].n).map(([e, v]) => `| ${e} | ${v.n} | ${usd(v.pnl)} |`), '');

const r1 = (x) => x.toFixed(1) + 'R';
L.push('## Trade-analyse', '', '1R = afstand van instap tot de oorspronkelijke stop. Beste/slechtste = verste beweging mee/tegen terwijl de trade liep (hele 1H-candles, OKX). Na exit = wat binnen 72 uur na een stop of flip eerst kwam: T1, of nog 1R verder tegen.', '');
const weekX = weekLive.filter(t => t.x);
if (weekX.length) {
  L.push('| munt | richting | score | stop % | beste | slechtste | exit | na exit |', '|---|---|---:|---:|---:|---:|---|---|',
    ...weekX.map(t => `| ${coinOf(t.symbol)} | ${t.bias === 1 ? 'long' : 'short'} | ${t.x.score} | ${t.x.stopPct.toFixed(1)}% | ${r1(t.x.mfe)} | ${r1(t.x.mae)} | ${exitOf(t)} | ${t.x.after || '–'} |`), '');
}
const X = rulesLive.filter(t => t.x), S = X.filter(t => exitOf(t) === 'stop'), F = X.filter(t => exitOf(t) === 'flip');
const count = (xs, v) => xs.filter(t => t.x.after === v).length;
L.push(`Patronen sinds 8 okt (${X.length} van ${rulesLive.length} trades met niveaus):`, '',
  `- Volle stops: ${S.length}. Daarvan stonden er ${S.filter(t => t.x.mfe >= 1).length} eerst minstens 1R in de plus en ${S.filter(t => t.x.mfe < 0.3).length} nooit meer dan 0,3R.`,
  `- Na een stop: ${count(S, 'alsnog T1')}× alsnog T1, ${count(S, 'verder tegen')}× verder tegen, ${count(S, 'geen van beide')}× geen van beide, ${count(S, 'nog open')}× nog open.`,
  `- Na een signal flip: ${count(F, 'alsnog T1')}× alsnog T1, ${count(F, 'verder tegen')}× verder tegen, ${count(F, 'geen van beide')}× geen van beide, ${count(F, 'nog open')}× nog open.`, '');
L.push('| groep (sinds 8 okt) | trades | gewonnen | winrate | netto | PF |', '|---|---:|---:|---:|---:|---:|');
const scoreOf = (t) => Math.abs((trades.find(x => x.symbol === t.symbol && x.openedAt === t.openedAt) || {}).score || 0);
for (const [name, fn] of [['long', t => t.bias === 1], ['short', t => t.bias === -1], ['score 65–69', t => scoreOf(t) >= 65 && scoreOf(t) < 70], ['score 70–74', t => scoreOf(t) >= 70 && scoreOf(t) < 75], ['score 75+', t => scoreOf(t) >= 75],
  ['stop < 4%', t => t.x && t.x.stopPct < 4], ['stop 4–6%', t => t.x && t.x.stopPct >= 4 && t.x.stopPct < 6], ['stop ≥ 6%', t => t.x && t.x.stopPct >= 6]]) {
  const g = rulesLive.filter(fn); if (g.length) L.push(`| ${name} | ${fmtStats(stats(g))} |`);
}
const perCoin = {}; for (const t of rulesLive) (perCoin[coinOf(t.symbol)] = perCoin[coinOf(t.symbol)] || []).push(t);
L.push('', 'Per munt (sinds 8 okt): ' + Object.entries(perCoin).map(([c, xs]) => [c, xs.length, xs.reduce((s, t) => s + t.pnl, 0)]).sort((a, b) => b[2] - a[2]).map(([c, n, p]) => `${c} ${usd(p)} (${n})`).join(' · '), '');

const file = path.join(ROOT, 'reports', 'weekly', day(end - 1) + '.md');
fs.mkdirSync(path.dirname(file), { recursive: true });
fs.writeFileSync(file, L.join('\n') + '\n');
const w = stats(weekLive), r = stats(rulesLive);
console.log(JSON.stringify({ file: path.relative(ROOT, file), week: w, sinceRules: r, backtestSinceRules: bt ? stats(bt.map(b => ({ pnl: b.pnl }))) : null, balance: account.balance, equity: (account.balance || 0) + upnl }));
}

main().catch(e => { console.error(e); process.exit(1); });
