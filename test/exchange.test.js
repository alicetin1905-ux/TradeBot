// Exercises src/exchange.js against an in-memory stand-in for Bybit, so the
// order flow can be checked without network access or API keys.
'use strict';

// Tests run on config.js defaults, never on the live control/settings.json.
process.env.TRADEBOT_SETTINGS = 'off';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const exchange = require('../src/exchange');
const { sign, createClient } = require('../src/bybit');
const config = require('../config');

// These tests were written for 25% margin / max 4 positions; pin those so
// changing the live settings in config.js doesn't change what's tested.
config.PORTFOLIO.MARGIN_PCT = 25;
config.PORTFOLIO.MARGIN_USDT = null;
config.PORTFOLIO.MAX_SAME_DIRECTION = null;
config.PORTFOLIO.MAX_NEW_PER_CANDLE = null;
// A fixed coin universe for the tests, independent of the live coin list.
config.SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT', 'BNBUSDT', 'WLDUSDT'];
config.ALL_SYMBOLS = config.SYMBOLS.slice();
config.PORTFOLIO.MAX_OPEN_POSITIONS = 4;
config.PORTFOLIO.RISK_USDT = null;
config.PORTFOLIO.RISK_PCT = null;
config.TARGETS_R = null;
config.LOCK_T1_AFTER_T2 = false;
config.LIMIT_ENTRY_ATR = null; // market entries unless a test turns pullback limits on

const INST = {
  BTCUSDT: { qtyStep: 0.001, minOrderQty: 0.001, minNotional: 5, tickSize: 0.1 },
  ETHUSDT: { qtyStep: 0.01, minOrderQty: 0.01, minNotional: 5, tickSize: 0.01 },
  SOLUSDT: { qtyStep: 0.1, minOrderQty: 0.1, minNotional: 5, tickSize: 0.01 },
  XRPUSDT: { qtyStep: 1, minOrderQty: 1, minNotional: 5, tickSize: 0.0001 },
  BNBUSDT: { qtyStep: 0.01, minOrderQty: 0.01, minNotional: 5, tickSize: 0.1 },
  DOGEUSDT: { qtyStep: 1, minOrderQty: 1, minNotional: 5, tickSize: 0.00001 },
};

function fakeBybit({ equity = 10000, marks = {} } = {}) {
  let seq = 0;
  const ex = {
    equity, marks: { ...marks }, positions: {}, orders: {}, closedPnl: [], calls: [],
    id: () => 'o' + (++seq),
    // Test helpers: fill a resting TP order / hit the stop at its price.
    fillOrder(orderId, at = Date.now()) {
      const o = ex.orders[orderId];
      const p = ex.positions[o.symbol];
      const qty = Math.min(o.qty, p.size);
      ex.closedPnl.push({ symbol: o.symbol, orderId, qty, exit: o.price, pnl: (o.price - p.avgPrice) * p.bias * qty, at });
      p.size = +(p.size - qty).toFixed(8);
      delete ex.orders[orderId];
      if (p.size <= 0) delete ex.positions[o.symbol];
    },
    // a resting limit entry fills (fully, or qty of it) at its limit price
    fillEntry(orderId, qty = null) {
      const o = ex.orders[orderId];
      const q = qty == null ? o.qty - o.filled : qty;
      o.filled = +(o.filled + q).toFixed(8);
      const p = ex.positions[o.symbol];
      if (p) p.size = +(p.size + q).toFixed(8);
      else ex.positions[o.symbol] = { symbol: o.symbol, bias: o.bias, size: q, avgPrice: o.price, stopLoss: o.stopLoss, markPrice: o.price };
      o.status = o.filled >= o.qty ? 'Filled' : 'PartiallyFilled';
    },
    hitStop(symbol, at = Date.now()) {
      const p = ex.positions[symbol];
      ex.closedPnl.push({ symbol, orderId: ex.id(), qty: p.size, exit: p.stopLoss, pnl: (p.stopLoss - p.avgPrice) * p.bias * p.size, at });
      delete ex.positions[symbol];
    },
  };
  const client = {
    async getWallet() {
      const im = Object.values(ex.positions).reduce((s, p) => s + p.size * p.avgPrice / 10, 0);
      return { equity: ex.equity, available: ex.equity - im };
    },
    async getPositions() { return JSON.parse(JSON.stringify(ex.positions)); },
    async getInstrument(s) { return INST[s]; },
    async getMarkPrice(s) { return ex.marks[s]; },
    async setLeverage(s, l) { ex.calls.push(['setLeverage', s, l]); },
    async openMarket({ symbol, bias, qty, stopLoss }) {
      ex.calls.push(['openMarket', symbol, bias, qty, stopLoss]);
      ex.positions[symbol] = { symbol, bias, size: qty, avgPrice: ex.marks[symbol], stopLoss, markPrice: ex.marks[symbol] };
      return ex.id();
    },
    async openLimit({ symbol, bias, qty, price, stopLoss }) {
      const id = ex.id();
      ex.orders[id] = { symbol, bias, qty, price, stopLoss, entry: true, filled: 0, status: 'New' };
      ex.calls.push(['openLimit', symbol, bias, qty, price, stopLoss]);
      return id;
    },
    async getOrder(symbol, orderId) {
      const o = ex.orders[orderId];
      return o ? { status: o.status, filledQty: o.filled } : null;
    },
    async cancelOrder(symbol, orderId) {
      const o = ex.orders[orderId];
      if (o && o.status !== 'Filled') o.status = 'Cancelled';
      ex.calls.push(['cancelOrder', symbol, orderId]);
    },
    async placeTakeProfit({ symbol, bias, qty, price }) {
      const id = ex.id();
      ex.orders[id] = { symbol, bias, qty, price };
      return id;
    },
    async setStopLoss(symbol, sl) {
      const p = ex.positions[symbol];
      if ((ex.marks[symbol] - sl) * p.bias <= 0) throw new Error('SL on wrong side of mark');
      p.stopLoss = sl;
      ex.calls.push(['setStopLoss', symbol, sl]);
    },
    async closeMarket({ symbol, qty }) {
      const p = ex.positions[symbol];
      const id = ex.id();
      const m = ex.marks[symbol];
      ex.closedPnl.push({ symbol, orderId: id, qty, exit: m, pnl: (m - p.avgPrice) * p.bias * qty, at: Date.now() });
      delete ex.positions[symbol];
      ex.calls.push(['closeMarket', symbol, qty]);
      return id;
    },
    async cancelAll(symbol) {
      for (const [id, o] of Object.entries(ex.orders)) if (o.symbol === symbol) delete ex.orders[id];
      ex.calls.push(['cancelAll', symbol]);
    },
    async getClosedPnl(symbol, since) { return ex.closedPnl.filter(r => r.symbol === symbol && r.at >= since); },
  };
  return { ex, client };
}

function freshState() {
  return {
    account: { balance: 1000, startingBalance: 1000 },
    positions: {}, trades: [], flipEntries: {}, scores: {}, closing: {}, seenOrderIds: [],
  };
}

// Strategy candidate as run.js builds it; empty candles => no liquidity nudge.
function candidate(symbol, bias, score, entry, stopPct) {
  const stop = entry * (1 - bias * stopPct);
  return {
    symbol, data: { candles: { [config.ENTRY_TF]: [] } }, fibCheck: { agrees: true, impulse: null },
    analysis: { bias, score, price: entry, closedAt: Date.now() - 1000, plan: { entry, stop } },
  };
}

const marks = { BTCUSDT: 100000, ETHUSDT: 4000, SOLUSDT: 200, XRPUSDT: 2.5, BNBUSDT: 900, DOGEUSDT: 0.25 };

test('opens up to 4 positions, 25% margin at 10x, stop attached, 3 reduce-only targets', async () => {
  const { ex, client } = fakeBybit({ marks });
  const st = freshState();
  const events = [];
  const cands = [
    candidate('XRPUSDT', 1, 80, 2.5, 0.02),
    candidate('BTCUSDT', 1, 70, 100000, 0.01),
    candidate('ETHUSDT', -1, -60, 4000, 0.015),
    candidate('SOLUSDT', 1, 50, 200, 0.02),
    candidate('BNBUSDT', 1, 40, 900, 0.02),
  ];
  await exchange.runExchange({ client, st, signals: {}, candidates: cands, events });

  assert.equal(Object.keys(st.positions).length, 4);
  assert.ok(!st.positions.BNBUSDT, 'weakest candidate gets no slot');
  assert.ok(events.some(e => e.symbol === 'BNBUSDT' && /slots in use/.test(e.reason)));

  const x = st.positions.XRPUSDT;
  assert.equal(x.qtyTotal, 1000);                       // 250 margin * 10 / 2.5
  assert.ok(Math.abs(x.margin - 250) < 1e-9);
  assert.equal(x.stop, 2.45);                           // 2% below the fill
  assert.deepEqual([x.t1, x.t2, x.t3], [2.55, 2.6, 2.65]); // 1R / 2R / 3R
  assert.deepEqual([x.qtyT1, x.qtyT2, x.qtyT3], [400, 350, 250]);
  const xrpOrders = Object.values(ex.orders).filter(o => o.symbol === 'XRPUSDT');
  assert.equal(xrpOrders.length, 3);
  assert.ok(xrpOrders.every(o => o.bias === 1));

  const e = st.positions.ETHUSDT;                       // short: stop above, targets below
  assert.equal(e.bias, -1);
  assert.ok(e.stop > e.entry && e.t1 < e.entry && e.t3 < e.t2);
  assert.ok(ex.calls.some(c => c[0] === 'setLeverage' && c[2] === 10));
});

test('sizes off the 1000 USDT allocation, not a larger demo wallet', async () => {
  const { client } = fakeBybit({ equity: 50000, marks });
  const st = freshState();
  await exchange.runExchange({ client, st, signals: {}, candidates: [candidate('BTCUSDT', 1, 70, 100000, 0.01)], events: [] });
  assert.ok(Math.abs(st.positions.BTCUSDT.margin - 250) < 1, `margin ${st.positions.BTCUSDT.margin}`);
});

test('T1 fill moves the exchange stop to breakeven; T2/T3 fills book P&L and close out', async () => {
  const { ex, client } = fakeBybit({ marks });
  const st = freshState();
  await exchange.runExchange({ client, st, signals: {}, candidates: [candidate('XRPUSDT', 1, 80, 2.5, 0.02)], events: [] });
  const pos = st.positions.XRPUSDT;

  ex.marks.XRPUSDT = 2.56;
  ex.fillOrder(pos.orders.t1);
  let events = [];
  await exchange.runExchange({ client, st, signals: {}, candidates: [], events });
  assert.equal(st.positions.XRPUSDT.breakeven, true);
  assert.equal(ex.positions.XRPUSDT.stopLoss, 2.505); // entry 2.5 + 0.2% fee buffer
  assert.ok(Math.abs(st.account.balance - 1020) < 1e-6); // 400 * 0.05
  assert.equal(st.trades.at(-1).reason, 'T1 hit, stop moved to breakeven');

  ex.marks.XRPUSDT = 2.66;
  ex.fillOrder(pos.orders.t2);
  ex.fillOrder(pos.orders.t3);
  events = [];
  await exchange.runExchange({ client, st, signals: {}, candidates: [], events });
  assert.ok(!st.positions.XRPUSDT);
  assert.deepEqual(st.trades.map(t => t.reason), ['T1 hit, stop moved to breakeven', 'T2 hit', 'T3 hit, position closed']);
  assert.ok(Math.abs(st.account.balance - (1000 + 20 + 35 + 37.5)) < 1e-6);

  // Re-running doesn't double-book the same fills.
  await exchange.runExchange({ client, st, signals: {}, candidates: [], events: [] });
  assert.equal(st.trades.length, 3);
});

test('stop hit on the exchange: loss booked, leftover target orders cancelled', async () => {
  const { ex, client } = fakeBybit({ marks });
  const st = freshState();
  await exchange.runExchange({ client, st, signals: {}, candidates: [candidate('XRPUSDT', 1, 80, 2.5, 0.02)], events: [] });
  ex.hitStop('XRPUSDT');
  const events = [];
  await exchange.runExchange({ client, st, signals: {}, candidates: [], events });
  assert.ok(!st.positions.XRPUSDT);
  assert.equal(st.trades.at(-1).reason, 'stop hit');
  assert.ok(Math.abs(st.account.balance - 950) < 1e-6);  // 1000 * -0.05
  assert.equal(Object.values(ex.orders).filter(o => o.symbol === 'XRPUSDT').length, 0);
});

test('score flip closes the position at market', async () => {
  const { ex, client } = fakeBybit({ marks });
  const st = freshState();
  await exchange.runExchange({ client, st, signals: {}, candidates: [candidate('XRPUSDT', 1, 80, 2.5, 0.02)], events: [] });
  ex.marks.XRPUSDT = 2.52;
  const signals = { XRPUSDT: { analysis: { bias: -1, score: -40 } } };
  await exchange.runExchange({ client, st, signals, candidates: [], events: [] });
  assert.ok(!ex.positions.XRPUSDT && !st.positions.XRPUSDT);
  assert.equal(st.trades.at(-1).reason, 'signal-flip');
  assert.ok(Math.abs(st.account.balance - 1020) < 1e-6);
});

test('BREAKEVEN_AFTER t2: stop stays put after T1, moves to entry after T2', async () => {
  const { ex, client } = fakeBybit({ marks });
  const st = freshState();
  config.BREAKEVEN_AFTER = 't2';
  try {
    await exchange.runExchange({ client, st, signals: {}, candidates: [candidate('XRPUSDT', 1, 80, 2.5, 0.02)], events: [] });
  } finally { config.BREAKEVEN_AFTER = 't1'; }
  const pos = st.positions.XRPUSDT;
  assert.equal(pos.beAfter, 't2');
  ex.marks.XRPUSDT = 2.6;
  ex.fillOrder(pos.orders.t1);
  await exchange.runExchange({ client, st, signals: {}, candidates: [], events: [] });
  assert.equal(st.positions.XRPUSDT.breakeven, false);
  assert.equal(ex.positions.XRPUSDT.stopLoss, 2.45);
  assert.equal(st.trades.at(-1).reason, 'T1 hit');
  ex.fillOrder(pos.orders.t2);
  await exchange.runExchange({ client, st, signals: {}, candidates: [], events: [] });
  assert.equal(st.positions.XRPUSDT.breakeven, true);
  assert.equal(ex.positions.XRPUSDT.stopLoss, 2.505); // entry 2.5 + 0.2% fee buffer
  assert.equal(st.trades.at(-1).reason, 'T2 hit, stop moved to breakeven');
});

test('FLIP_EXIT false: a score flip leaves the position open', async () => {
  const { ex, client } = fakeBybit({ marks });
  const st = freshState();
  await exchange.runExchange({ client, st, signals: {}, candidates: [candidate('XRPUSDT', 1, 80, 2.5, 0.02)], events: [] });
  config.FLIP_EXIT = false;
  try {
    await exchange.runExchange({ client, st, signals: { XRPUSDT: { analysis: { bias: -1, score: -40 } } }, candidates: [], events: [] });
  } finally { config.FLIP_EXIT = true; }
  assert.ok(ex.positions.XRPUSDT && st.positions.XRPUSDT);
});

test('settings.json: valid overrides apply, bad ones keep the default and are reported', () => {
  const settings = require('../src/settings');
  const cfg = {
    SYMBOLS: ['BTCUSDT', 'ETHUSDT', 'XRPUSDT'], ALL_SYMBOLS: ['BTCUSDT', 'ETHUSDT', 'XRPUSDT'],
    PORTFOLIO: { RISK_USDT: 50, MARGIN_USDT: 200, LEVERAGE: 10, MAX_OPEN_POSITIONS: 5, MAX_SAME_DIRECTION: 3 },
    EXECUTION: { DAILY_LOSS_LIMIT_PCT: 20 }, NOTIFY: { STATUS_EVERY_H: 4 },
    TARGETS_R: [1.5, 3, 4.5], TARGET_SPLIT: [0.4, 0.35, 0.25], STOP_ATR: 1.5, BREAKEVEN_AFTER: 't1', FLIP_EXIT: true,
    ENTRY_TF: '240', ENTRY_MIN_SCORE: 50, USE_FIB: true, MAX_CHASE_ATR: 1, ENTRY_FRESH_MIN: 60,
  };
  const portfolio = cfg.PORTFOLIO;
  const r = settings.apply(cfg, {
    _note: 'comments are ignored',
    RISK_USDT: 40, LEVERAGE: 5, TARGETS_R: [2, 3, 4.5], SYMBOLS: ['XRPUSDT', 'BTCUSDT'], USE_FIB: false, MAX_SAME_DIRECTION: null,
    MARGIN_USDT: 5000, TARGET_SPLIT: [0.5, 0.5, 0.5], BREAKEVEN_AFTER: 't3', ENTRY_TF: '15', FOO: 1,
  });
  assert.equal(cfg.PORTFOLIO, portfolio);              // mutated in place, not replaced
  assert.equal(cfg.PORTFOLIO.RISK_USDT, 40);
  assert.equal(cfg.PORTFOLIO.LEVERAGE, 5);
  assert.equal(cfg.PORTFOLIO.MAX_SAME_DIRECTION, null);
  assert.deepEqual(cfg.TARGETS_R, [2, 3, 4.5]);
  assert.deepEqual(cfg.SYMBOLS, ['BTCUSDT', 'XRPUSDT']);  // kept in the usual order
  assert.equal(cfg.USE_FIB, false);
  assert.equal(cfg.PORTFOLIO.MARGIN_USDT, 200);        // rejected: over 1000
  assert.deepEqual(cfg.TARGET_SPLIT, [0.4, 0.35, 0.25]);
  assert.equal(cfg.BREAKEVEN_AFTER, 't1');
  assert.equal(cfg.ENTRY_TF, '240');
  assert.equal(r.errors.length, 5);
  assert.ok(r.errors.some(e => e.startsWith('FOO: unknown')));
  assert.equal(r.defaults.RISK_USDT, 50);
  assert.equal(settings.apply(cfg, [1, 2]).errors.length, 1);
});

test('halt and daily loss limit block new entries only', async () => {
  const { client } = fakeBybit({ marks });
  let st = freshState();
  let events = [];
  await exchange.runExchange({ client, st, signals: {}, candidates: [candidate('XRPUSDT', 1, 80, 2.5, 0.02)], events, halt: true });
  assert.equal(Object.keys(st.positions).length, 0);
  assert.ok(events.some(e => /halted/.test(e.reason)));

  st = freshState();
  st.account.balance = 750;
  st.trades.push({ symbol: 'BTCUSDT', pnl: -250, closedAt: Date.now() });
  events = [];
  await exchange.runExchange({ client, st, signals: {}, candidates: [candidate('XRPUSDT', 1, 80, 2.5, 0.02)], events });
  assert.equal(Object.keys(st.positions).length, 0);
  assert.ok(events.some(e => /daily loss limit/.test(e.reason)));
});

test('an untracked position on the exchange takes a slot and blocks that coin', async () => {
  const { ex, client } = fakeBybit({ marks });
  ex.positions.XRPUSDT = { symbol: 'XRPUSDT', bias: 1, size: 10, avgPrice: 2.5, stopLoss: 0 };
  const st = freshState();
  const events = [];
  await exchange.runExchange({ client, st, signals: {}, candidates: [candidate('XRPUSDT', 1, 80, 2.5, 0.02)], events });
  assert.ok(!st.positions.XRPUSDT);
  assert.ok(events.some(e => /already open on the exchange/.test(e.reason)));
});

test('target split folds slices below the minimum order size', () => {
  assert.deepEqual(exchange.splitTargets(3, { qtyStep: 1, minOrderQty: 1 }), [1, 1, 1]);
  assert.deepEqual(exchange.splitTargets(2, { qtyStep: 1, minOrderQty: 1 }), [0, 0, 2]);
  assert.deepEqual(exchange.splitTargets(0.005, { qtyStep: 0.001, minOrderQty: 0.001 }), [0.002, 0.001, 0.002]);
});

test('request signing matches Bybit v5: HMAC-SHA256(ts + key + recvWindow + payload)', async () => {
  const expected = crypto.createHmac('sha256', 'sec').update('1700000000000' + 'key' + '10000' + 'category=linear').digest('hex');
  assert.equal(sign('sec', '1700000000000', 'key', 'category=linear'), expected);

  let seen;
  const fetchImpl = async (url, opts) => { seen = { url, opts }; return { status: 200, text: async () => JSON.stringify({ retCode: 0, result: { orderId: 'x1' } }) }; };
  const c = createClient({ env: 'demo', apiKey: 'key', apiSecret: 'sec', fetchImpl });
  await c.openMarket({ symbol: 'XRPUSDT', bias: 1, qty: 10, stopLoss: 2.4 });
  assert.equal(seen.url, 'https://api-demo.bybit.com/v5/order/create');
  const body = JSON.parse(seen.opts.body);
  assert.deepEqual([body.side, body.orderType, body.qty, body.stopLoss, body.category], ['Buy', 'Market', '10', '2.4', 'linear']);
  const h = seen.opts.headers;
  assert.equal(h['X-BAPI-SIGN'], sign('sec', h['X-BAPI-TIMESTAMP'], 'key', seen.opts.body));
  assert.throws(() => createClient({ apiKey: 'k', apiSecret: 's', env: 'live' }), /only supports demo/);
  assert.throws(() => createClient({ apiKey: 'k', apiSecret: 's', env: 'testnet' }), /only supports demo/);
});

test('demo client: signed calls go to api-demo, market data to public mainnet without the key', async () => {
  const seen = [];
  const fetchImpl = async (url, opts) => {
    seen.push({ url, headers: opts.headers || {} });
    const result = url.includes('instruments-info')
      ? { list: [{ lotSizeFilter: { qtyStep: '1', minOrderQty: '1', minNotionalValue: '5' }, priceFilter: { tickSize: '0.0001' } }] }
      : url.includes('tickers') ? { list: [{ markPrice: '2.5' }] }
        : { list: [{ totalEquity: '50000', totalAvailableBalance: '49000', coin: [{ coin: 'USDT', equity: '50000' }] }] };
    return { status: 200, text: async () => JSON.stringify({ retCode: 0, result }) };
  };
  const c = createClient({ env: 'demo', apiKey: 'key', apiSecret: 'sec', fetchImpl });
  assert.deepEqual(await c.getWallet(), { equity: 50000, available: 49000 });
  assert.deepEqual(await c.getInstrument('XRPUSDT'), { qtyStep: 1, minOrderQty: 1, minNotional: 5, tickSize: 0.0001 });
  assert.equal(await c.getMarkPrice('XRPUSDT'), 2.5);

  assert.ok(seen[0].url.startsWith('https://api-demo.bybit.com/v5/account/wallet-balance?'));
  assert.equal(seen[0].headers['X-BAPI-API-KEY'], 'key');
  for (const r of seen.slice(1)) {
    assert.ok(r.url.startsWith('https://api.bybit.com/v5/market/'), r.url);
    assert.equal(r.headers['X-BAPI-API-KEY'], undefined, 'public calls must not carry the key');
  }
});

test('ntfy alerts: one message per entry / fill / exit, none for noise', async () => {
  const notify = require('../src/notify');
  const st = { account: { balance: 1037.1 }, positions: { XRPUSDT: {} } };
  const events = [
    { symbol: 'XRPUSDT', type: 'enter', bias: 1, score: 82, entry: 1.593, stop: 1.5404, t1: 1.6457, t2: 1.6983, t3: 1.751, margin: 249.97, riskAmt: 82.54 },
    { symbol: 'XRPUSDT', type: 'partial', reason: 'T1 hit, stop moved to breakeven', pnl: 37.1, price: 1.65 },
    { symbol: 'DOGEUSDT', type: 'exit', reason: 'stop hit', pnl: -71.08, price: 0.09737 },
    { symbol: 'DOGEUSDT', type: 'exit', reason: 'closed on exchange (P&L record pending)', pnl: 0 },
    { symbol: 'BTCUSDT', type: 'hold', reason: 'waiting', score: 60 },
    { symbol: 'XRPUSDT', type: 'info', reason: 'T1 filled, exchange stop moved to breakeven' },
  ];
  const msgs = notify.messagesFor(events, st);
  assert.deepEqual(msgs.map(m => m.title), ['XRP LONG opened', 'XRP T1 hit +$37.10', 'DOGE closed -$71.08']);
  assert.match(msgs[0].message, /Entry 1\.5930 · SL 1\.5404/);
  assert.match(msgs[2].message, /Balance \$1037\.10 · 1\/4 open/);

  const posted = [];
  const fetchImpl = async (url, opts) => { posted.push({ url, body: JSON.parse(opts.body) }); return { ok: true, status: 200 }; };
  process.env.NTFY_TOPIC = 'test-topic';
  assert.equal(await notify.send(events, st, { fetchImpl }), 3);
  assert.equal(posted[0].url, 'https://ntfy.sh/');
  assert.equal(posted[0].body.topic, 'test-topic');

  process.env.NTFY_TOPIC = 'off';
  assert.equal(await notify.send(events, st, { fetchImpl }), 0);

  // A failing push is logged, never thrown.
  process.env.NTFY_TOPIC = 'test-topic';
  const logs = [];
  const bad = async () => { throw new Error('offline'); };
  assert.equal(await notify.send(events, st, { fetchImpl: bad, log: (l) => logs.push(l) }), 0);
  assert.equal(logs.length, 3);
  delete process.env.NTFY_TOPIC;
});

test('one trade per signal: no re-entry in the same direction until the signal resets', () => {
  const { rememberSignals, signalUsed } = require('../src/strategy');
  const sig = (bias) => ({ XRPUSDT: { analysis: { bias } } });
  const mem = {};

  // Position opens long -> that long signal is used.
  rememberSignals(mem, sig(1), { XRPUSDT: { bias: 1 } });
  assert.equal(signalUsed(mem, 'XRPUSDT', 1), true);

  // Position closes, score still long -> still blocked.
  rememberSignals(mem, sig(1), {});
  assert.equal(signalUsed(mem, 'XRPUSDT', 1), true);
  // ...but the opposite direction is a different signal.
  assert.equal(signalUsed(mem, 'XRPUSDT', -1), false);

  // Score goes neutral -> re-armed; a new long later is allowed.
  rememberSignals(mem, sig(0), {});
  assert.equal(signalUsed(mem, 'XRPUSDT', 1), false);
  rememberSignals(mem, sig(1), {});
  assert.equal(signalUsed(mem, 'XRPUSDT', 1), false);

  // A reset seen while the position is still open counts too.
  rememberSignals(mem, sig(1), { XRPUSDT: { bias: 1 } });
  rememberSignals(mem, sig(0), { XRPUSDT: { bias: 1 } });
  rememberSignals(mem, sig(1), { XRPUSDT: { bias: 1 } });
  rememberSignals(mem, sig(1), {});
  assert.equal(signalUsed(mem, 'XRPUSDT', 1), false);
});

test('Fibonacci check only blocks on a fresh, unrecovered contradicting move', () => {
  const fib = require('../src/fib');
  // 20 flat candles at 100, then a 5% dump over 3 candles to 95, then `after` candles.
  const mk = (after) => {
    const c = [];
    for (let i = 0; i < 20; i++) c.push({ t: i, o: 100, h: 100.2, l: 99.8, c: 100 });
    [98.5, 96.5, 95].forEach((p, i) => c.push({ t: 20 + i, o: p + 1, h: p + 1.2, l: p, c: p + 0.2 }));
    after.forEach((p, i) => c.push({ t: 23 + i, o: p, h: p + 0.1, l: p - 0.1, c: p }));
    c.push({ t: 999, o: 0, h: 0, l: 0, c: 0 }); // the still-open candle (ignored)
    return c;
  };
  const check = (after) => fib.confluence({ candles1h: mk(after), thresholdPct: 3, windowN: 12, bias: 1, maxAgeH: 6, recovery: 0.618 });

  const fresh = check([95.3, 95.5]);             // 2h after the dump, barely bounced
  assert.equal(fresh.agrees, false);
  assert.equal(fresh.impulse.dir, 'down');

  assert.equal(check([95.5, 96, 96.5, 97, 97.5, 98, 97.2, 97.3]).agrees, true);   // > 6h old
  assert.equal(check([96, 97.5, 98.5]).agrees, true);                            // won back > 61.8%
  // Old behaviour (no age/recovery limits) would still block the stale case.
  assert.equal(fib.confluence({ candles1h: mk([95.5, 96, 96.5, 97, 97.5, 98, 97.2, 97.3]), thresholdPct: 3, windowN: 12, bias: 1 }).agrees, false);
});

test('shadow trades follow blocked entries with the real exit rules', () => {
  const shadow = require('../src/shadow');
  const sh = shadow.empty();
  const plan = { entry: 100, stop: 98 };
  const blocked = [{ symbol: 'SOLUSDT', analysis: { bias: 1, score: 50, price: 100, closedAt: 10, plan }, fibCheck: { impulse: { dir: 'down', movePct: 4 } } }];
  const sig = (bias, price, candles) => ({ SOLUSDT: { analysis: { bias, price, closedAt: candles.length ? candles[candles.length - 1].t : 10 }, data: { candles: { [config.ENTRY_TF]: [...candles, { t: 999, h: 0, l: 0, c: 0 }] } } } });

  shadow.update({ shadow: sh, signals: sig(1, 100, []), blocked, balance: 1000 });
  const pos = sh.open.SOLUSDT;
  assert.equal(pos.qty, 25);                       // $250 margin x10 / $100
  assert.deepEqual([pos.t1, pos.t2, pos.t3], [102, 104, 106]);

  // Blocked again next hour on the same signal -> no second shadow.
  shadow.update({ shadow: sh, signals: sig(1, 101, [{ t: 11, h: 101, l: 99.5, c: 101 }]), blocked, balance: 1000 });
  assert.equal(Object.keys(sh.open).length, 1);

  // T1 fills (stop -> breakeven), then price falls back to entry.
  shadow.update({ shadow: sh, signals: sig(1, 100, [{ t: 12, h: 102.5, l: 100.5, c: 102 }, { t: 13, h: 101, l: 99.9, c: 100 }]), blocked: [], balance: 1000 });
  assert.equal(sh.open.SOLUSDT, undefined);
  const done = sh.closed[0];
  assert.equal(done.exitReason, 'breakeven stop hit');
  assert.ok(Math.abs(done.pnl - 25 * 0.4 * 2) < 1e-9); // 40% booked at +2, rest at breakeven

  // Same long signal still blocked -> still no new shadow until it resets.
  shadow.update({ shadow: sh, signals: sig(1, 100, []), blocked, balance: 1000 });
  assert.equal(Object.keys(sh.open).length, 0);
});

test('daily summary: once a day after the set hour, with balance change and stats', () => {
  const summary = require('../src/summary');
  const at = (h, day = 23) => new Date(2026, 8, day, h, 10).getTime(); // local time
  const st = {
    account: { balance: 1037.1, startingBalance: 1000 },
    trades: [
      { symbol: 'XRPUSDT', openedAt: 1, closedAt: at(3), pnl: 20 },   // T1 fill ...
      { symbol: 'XRPUSDT', openedAt: 1, closedAt: at(4), pnl: 37.1 }, // ... and T3 of the same trade
      { symbol: 'DOGEUSDT', openedAt: 2, closedAt: at(5), pnl: -20 },
    ],
    positions: { HYPEUSDT: { symbol: 'HYPEUSDT', bias: 1 } },
    shadow: { closed: [{ pnl: -30 }] },
    summary: null,
  };
  assert.equal(summary.due(st, at(7)), null);            // before 08:00
  const m = summary.due(st, at(8));
  assert.match(m.title, /\+\$37\.10/);
  assert.match(m.message, /All trades: 1W \/ 1L \(50% win\)/);
  assert.match(m.message, /Open 1\/4: HYPE long/);
  assert.match(m.message, /Fib-blocked trades: 1, would have made -\$30\.00/);
  assert.equal(summary.due(st, at(9)), null);            // already sent today
  st.account.balance = 1000;
  assert.match(summary.due(st, at(8, 24)).title, /-\$37\.10/); // next day: change since yesterday
});

test('watchdog: alert when the bot stops, repeat every 6h, all-clear when back', () => {
  const { check } = require('../scripts/watchdog');
  const H = 3600000, t0 = Date.UTC(2026, 8, 23, 0, 6);
  let wd = { down: false };
  let r = check({ lastRun: t0, wd, now: t0 + 1.5 * H });
  assert.equal(r.message, null);                         // 90 min: fine
  r = check({ lastRun: t0, wd, now: t0 + 2.5 * H });
  assert.equal(r.message.title, 'TradeBot is not running'); wd = r.wd;
  r = check({ lastRun: t0, wd, now: t0 + 4 * H });
  assert.equal(r.message, null); wd = r.wd;              // no repeat within 6h
  r = check({ lastRun: t0, wd, now: t0 + 8.6 * H });
  assert.equal(r.message.title, 'TradeBot is not running'); wd = r.wd;
  r = check({ lastRun: t0 + 9 * H, wd, now: t0 + 9.2 * H });
  assert.equal(r.message.title, 'TradeBot is running again');
  assert.deepEqual(r.wd, { down: false });
});

test('status push only after every 4th UTC hour (4H closes)', () => {
  const summary = require('../src/summary');
  const at = (h) => Date.UTC(2026, 8, 24, h, 6);
  assert.deepEqual([0, 1, 3, 4, 8, 11, 12, 20, 23].map(h => summary.statusDue(at(h))), [true, false, false, true, true, false, true, true, false]);
});

test('hourly status: live P&L per trade, equity, slots, next-up coins; low priority', () => {
  const summary = require('../src/summary');
  const st = {
    account: { balance: 1037.1, startingBalance: 1000 },
    trades: [],
    positions: {
      XRPUSDT: { symbol: 'XRPUSDT', bias: 1, margin: 250, unrealisedPnl: 12.3, filled: { t1: true, t2: false }, breakeven: true },
      HYPEUSDT: { symbol: 'HYPEUSDT', bias: 1, margin: 250, unrealisedPnl: -8, filled: { t1: false, t2: false } },
    },
    scores: { BTCUSDT: { score: 55, bias: 1 }, SOLUSDT: { score: 49, bias: 1, wait: 'fib' }, BNBUSDT: { score: 5, bias: 0 }, XRPUSDT: { score: 60, bias: 1 } },
  };
  const m = summary.hourly(st);
  assert.equal(m.priority, 2);
  assert.equal(m.title, 'TradeBot $1041.40 (+4.1%)');
  assert.match(m.message, /XRP long \+\$12\.30 \(\+4\.9%\) · T1✓ · SL at entry/);
  assert.match(m.message, /HYPE long -\$8\.00 \(-3\.2%\)/);
  assert.match(m.message, /Slots 2\/4/);
  assert.match(m.message, /Next up: BTC \+55, SOL \+49 \(fib\)/);
  assert.doesNotMatch(m.message, /BNB|Next up:.*XRP/);
});

test('only full-size trades: waits instead of opening an undersized one', async () => {
  const { ex, client } = fakeBybit({ equity: 1200, marks }); // wallet has headroom; the 1000 allocation is the limit
  const st = freshState();
  // 3 trades already hold $250 margin each (as on the exchange) -> $250 free:
  // one more full $250 trade fits, a second must wait rather than go undersized.
  for (const s of ['ETHUSDT', 'SOLUSDT', 'BNBUSDT']) {
    const size = 2500 / marks[s];
    ex.positions[s] = { symbol: s, bias: 1, size, avgPrice: marks[s], stopLoss: 0 };
    st.positions[s] = { symbol: s, bias: 1, entry: marks[s], margin: 250, qtyTotal: size, qtyRemaining: size, qtyT1: size * 0.4, qtyT2: size * 0.35, qtyT3: size * 0.25, filled: { t1: false, t2: false, t3: false }, openedAt: Date.now() - 1000 };
  }
  const events = [];
  config.PORTFOLIO.MAX_OPEN_POSITIONS = 8;
  try {
    await exchange.runExchange({ client, st, signals: {}, candidates: [candidate('XRPUSDT', 1, 80, 2.5, 0.02), candidate('DOGEUSDT', 1, 70, 0.25, 0.02)], events });
  } finally { config.PORTFOLIO.MAX_OPEN_POSITIONS = 4; }
  assert.ok(st.positions.XRPUSDT && Math.abs(st.positions.XRPUSDT.margin - 250) < 1e-6);
  assert.equal(st.positions.DOGEUSDT, undefined);
  assert.ok(events.some(e => e.symbol === 'DOGEUSDT' && /not enough free margin for a full \$250 trade \(\$0 free\)/.test(e.reason)), JSON.stringify(events));
});

test('fixed MARGIN_USDT: every trade gets the same margin whatever the balance', async () => {
  const { client } = fakeBybit({ equity: 5000, marks });
  const st = freshState();
  st.account.balance = 1300;
  config.PORTFOLIO.MARGIN_USDT = 100;
  try {
    await exchange.runExchange({ client, st, signals: {}, candidates: [candidate('XRPUSDT', 1, 80, 2.5, 0.02), candidate('BTCUSDT', 1, 70, 100000, 0.01)], events: [] });
  } finally { config.PORTFOLIO.MARGIN_USDT = null; }
  assert.ok(Math.abs(st.positions.XRPUSDT.margin - 100) < 1e-9);
  assert.equal(st.positions.XRPUSDT.qtyTotal, 400);      // $100 x10 / 2.5
  assert.ok(Math.abs(st.positions.BTCUSDT.margin - 100) < 1e-9);
});

test('RISK_USDT sizing: a stop loses $30, capped at MARGIN_USDT; targets at TARGETS_R', async () => {
  const { client } = fakeBybit({ equity: 5000, marks });
  const st = freshState();
  st.account.balance = 1000;
  Object.assign(config.PORTFOLIO, { MARGIN_USDT: 200, RISK_USDT: 30 });
  config.TARGETS_R = [1.5, 3, 4.5];
  try {
    await exchange.runExchange({ client, st, signals: {}, candidates: [candidate('XRPUSDT', 1, 80, 2.5, 0.05), candidate('BTCUSDT', -1, -70, 100000, 0.01)], events: [] });
  } finally { Object.assign(config.PORTFOLIO, { MARGIN_USDT: null, RISK_USDT: null }); config.TARGETS_R = null; }
  const x = st.positions.XRPUSDT, b = st.positions.BTCUSDT;
  assert.equal(x.qtyTotal, 240);                         // 5% stop: $30 / 0.05 = $600 position, $60 margin
  assert.ok(Math.abs(x.margin - 60) < 1e-9);
  assert.ok(Math.abs(x.riskAmt - 30) < 1e-6);
  assert.deepEqual([x.stop, x.t1, x.t2, x.t3], [2.375, 2.6875, 2.875, 3.0625]);
  assert.equal(b.qtyTotal, 0.02);                        // 1% stop would need $3000: capped at $200 x10
  assert.ok(Math.abs(b.margin - 200) < 1e-9);
  assert.deepEqual([b.stop, b.t1, b.t2, b.t3], [101000, 98500, 97000, 95500]);
});

test('max 3 in one direction: a 4th long waits, a short still gets in', async () => {
  const { client } = fakeBybit({ equity: 10000, marks });
  const st = freshState();
  const events = [];
  config.PORTFOLIO.MAX_SAME_DIRECTION = 3;
  config.PORTFOLIO.MAX_OPEN_POSITIONS = 5;
  config.PORTFOLIO.MARGIN_USDT = 100;
  try {
    await exchange.runExchange({ client, st, signals: {}, events, candidates: [
      candidate('XRPUSDT', 1, 90, 2.5, 0.02), candidate('BTCUSDT', 1, 85, 100000, 0.01),
      candidate('SOLUSDT', 1, 80, 200, 0.02), candidate('BNBUSDT', 1, 75, 900, 0.02),
      candidate('ETHUSDT', -1, -70, 4000, 0.015),
    ] });
  } finally {
    config.PORTFOLIO.MAX_SAME_DIRECTION = null; config.PORTFOLIO.MAX_OPEN_POSITIONS = 4; config.PORTFOLIO.MARGIN_USDT = null;
  }
  assert.deepEqual(Object.keys(st.positions).sort(), ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT']);
  assert.ok(events.some(e => e.symbol === 'BNBUSDT' && /already 3 longs open/.test(e.reason)));
});

test('max 2 new trades per candle: the strongest two open, the rest wait — also across runs', async () => {
  const { client } = fakeBybit({ equity: 10000, marks });
  const st = freshState();
  const events = [];
  Object.assign(config.PORTFOLIO, { MAX_NEW_PER_CANDLE: 2, MAX_OPEN_POSITIONS: 5, MARGIN_USDT: 100 });
  try {
    await exchange.runExchange({ client, st, signals: {}, events, candidates: [
      candidate('XRPUSDT', 1, 90, 2.5, 0.02), candidate('BTCUSDT', 1, 85, 100000, 0.01), candidate('SOLUSDT', 1, 80, 200, 0.02),
    ] });
    assert.deepEqual(Object.keys(st.positions).sort(), ['BTCUSDT', 'XRPUSDT']);
    assert.ok(events.some(e => e.symbol === 'SOLUSDT' && /already 2 new trades on this candle \(max 2\)/.test(e.reason)));
    // a second run inside the same candle still counts those two
    const ev2 = [];
    await exchange.runExchange({ client, st, signals: {}, events: ev2, candidates: [candidate('ETHUSDT', -1, -70, 4000, 0.015)] });
    assert.ok(!st.positions.ETHUSDT);
  } finally {
    Object.assign(config.PORTFOLIO, { MAX_NEW_PER_CANDLE: null, MAX_OPEN_POSITIONS: 4, MARGIN_USDT: null });
  }
});

test('a newer trade on the same coin keeps its own fills (no mix-up with the closed one)', async () => {
  const { ex, client } = fakeBybit({ marks });
  const st = freshState();
  const t0 = Date.now();
  // Long XRP opened, then signal flips: closed at market, short opened right after.
  await exchange.runExchange({ client, st, signals: {}, candidates: [candidate('XRPUSDT', 1, 80, 2.5, 0.02)], events: [], now: t0 - 3 * 3600000 });
  ex.marks.XRPUSDT = 2.48;
  await exchange.runExchange({ client, st, signals: { XRPUSDT: { analysis: { bias: -1, score: -60 } } }, candidates: [], events: [], now: t0 - 2 * 3600000 });
  // simulate the market-close record arriving at the flip time
  for (const r of ex.closedPnl) r.at = t0 - 2 * 3600000 + 1000;
  await exchange.runExchange({ client, st, signals: {}, candidates: [candidate('XRPUSDT', -1, -60, 2.48, 0.02)], events: [], now: t0 - 2 * 3600000 + 2000 });
  const short = st.positions.XRPUSDT;
  assert.equal(short.bias, -1);

  // An hour later the short's T1 fills; the old long is still in `closing`.
  ex.marks.XRPUSDT = 2.42;
  ex.fillOrder(short.orders.t1, t0 - 3600000);
  await exchange.runExchange({ client, st, signals: {}, candidates: [], events: [], now: t0 });
  const t1 = st.trades.find(t => /T1 hit/.test(t.reason));
  assert.ok(t1, JSON.stringify(st.trades.map(t => t.reason)));
  assert.equal(t1.bias, -1);
  assert.equal(t1.openedAt, short.openedAt);                  // booked under the short, not the old long
  assert.ok(!st.trades.some(t => t.bias === 1 && t.pnl > 0 && /stop hit/.test(t.reason)));
});

test('real-liquidation tracking: buckets longs/shorts in USD, samples each candle, fills forward moves', async () => {
  const liq = require('../src/liqdata');
  const H = 3600000, now = Date.UTC(2026, 8, 24, 12, 6);
  const rows = [ // newest first, like OKX
    { ts: String(now - 1 * H), sz: '10', bkPx: '100', posSide: 'long', side: 'sell' },
    { ts: String(now - 2 * H), sz: '4', bkPx: '100', posSide: 'short', side: 'buy' },
    { ts: String(now - 3 * H), sz: '6', bkPx: '100', posSide: 'net', side: 'sell' }, // net mode: a sell = long liquidated
  ];
  const fetchImpl = async (url) => ({
    json: async () => url.includes('/instruments')
      ? { code: '0', data: [{ ctVal: '0.1' }] }
      : { code: '0', data: [{ details: url.includes('after=') ? [] : rows }] },
  });
  const log = liq.empty();
  await liq.collect(log, ['SOLUSDT'], { now, fetchImpl });
  const w = liq.windowSum(log, 'SOLUSDT', now, 4);
  assert.deepEqual([w.long, w.short], [160, 40]);      // (10 + 6) x 0.1 x 100 / 4 x 0.1 x 100
  await liq.collect(log, ['SOLUSDT'], { now, fetchImpl }); // same rows again: not double-counted
  assert.deepEqual(Object.values(liq.windowSum(log, 'SOLUSDT', now, 4)), [160, 40]);

  const t0 = Date.UTC(2026, 8, 24, 8);                 // 4H candle 08:00-12:00, closed at 12:00
  const candles = (n) => Array.from({ length: n }, (_, i) => ({ t: t0 + i * 4 * H, c: 100 + i }));
  const sig = (n) => ({ SOLUSDT: { analysis: { closedAt: t0 + (n - 2) * 4 * H, price: 100 + n - 2, score: 60, bias: 1 }, data: { candles: { [config.ENTRY_TF]: candles(n) } } } });
  config.ENTRY_TF = '240';
  liq.sample(log, sig(2), 4 * H);                      // candle 0 closed -> sample at 12:00
  assert.equal(log.samples.length, 1);
  assert.equal(log.samples[0].l4, 160);
  liq.sample(log, sig(2), 4 * H);                      // same candle: no duplicate
  assert.equal(log.samples.length, 1);
  liq.sample(log, sig(9), 4 * H);                      // 7 more candles closed
  const x = log.samples[0];
  assert.equal(x.f1, 1);                               // next close 101 vs 100
  assert.equal(x.f24, 6);                              // close 24h later: 106
});

test('BTC filter: no altcoin entry against BTC signal; BTC itself and agreeing alts still enter', () => {
  const { entryCandidates } = require('../src/run');
  const now = Date.now();
  const sig = (symbol, bias, score) => ({
    symbol, data: { candles: { [config.ENTRY_TF]: [] } },
    analysis: { bias, score, price: 100, closedAt: now - 4 * 3600000 - 60000, atr: 2, plan: { entry: 100, stop: 97 } },
  });
  const signals = { BTCUSDT: sig('BTCUSDT', -1, -55), XRPUSDT: sig('XRPUSDT', 1, 70), SOLUSDT: sig('SOLUSDT', -1, -60) };
  const st = { positions: {}, usedSignals: {}, scores: { XRPUSDT: {}, SOLUSDT: {}, BTCUSDT: {} } };
  const saved = [config.BTC_FILTER, config.USE_FIB, config.ENTRY_FRESH_MIN, config.SYMBOLS];
  config.USE_FIB = false; config.ENTRY_FRESH_MIN = 60;
  config.SYMBOLS = ['BTCUSDT', 'XRPUSDT', 'SOLUSDT'];
  try {
    config.BTC_FILTER = true;
    let events = [];
    assert.deepEqual(entryCandidates(signals, st, events, [], now).map(c => c.symbol), ['SOLUSDT', 'BTCUSDT']);
    assert.equal(st.scores.XRPUSDT.wait, 'btc');
    config.BTC_FILTER = false;
    assert.deepEqual(entryCandidates(signals, st, [], [], now).map(c => c.symbol), ['XRPUSDT', 'SOLUSDT', 'BTCUSDT']);
    // BTC off the traded list: never entered itself, but still filters the alts
    config.BTC_FILTER = true; config.SYMBOLS = ['XRPUSDT', 'SOLUSDT'];
    assert.deepEqual(entryCandidates(signals, st, [], [], now).map(c => c.symbol), ['SOLUSDT']);
  } finally { [config.BTC_FILTER, config.USE_FIB, config.ENTRY_FRESH_MIN, config.SYMBOLS] = saved; }
});

test('LOCK_T1_AFTER_T2: after T2 fills the exchange stop moves up to T1; a stop there is labelled', async () => {
  const { ex, client } = fakeBybit({ marks });
  const st = freshState();
  await exchange.runExchange({ client, st, signals: {}, candidates: [candidate('XRPUSDT', 1, 80, 2.5, 0.02)], events: [] });
  const pos = st.positions.XRPUSDT;
  config.LOCK_T1_AFTER_T2 = true;
  try {
    ex.marks.XRPUSDT = 2.56;
    ex.fillOrder(pos.orders.t1);
    await exchange.runExchange({ client, st, signals: {}, candidates: [], events: [] });
    assert.equal(ex.positions.XRPUSDT.stopLoss, 2.505);        // breakeven (entry + 0.2% fee buffer) after T1
    ex.marks.XRPUSDT = 2.61;
    ex.fillOrder(pos.orders.t2);
    await exchange.runExchange({ client, st, signals: {}, candidates: [], events: [] });
    assert.equal(st.positions.XRPUSDT.lockedT1, true);
    assert.equal(ex.positions.XRPUSDT.stopLoss, pos.t1);       // locked at T1
    assert.equal(st.trades.at(-1).reason, 'T2 hit, stop moved to T1');
    ex.hitStop('XRPUSDT');
    await exchange.runExchange({ client, st, signals: {}, candidates: [], events: [] });
    assert.equal(st.trades.at(-1).reason, 'stop hit at T1 (locked after T2)');
    assert.ok(st.trades.at(-1).pnl > 0);
  } finally { config.LOCK_T1_AFTER_T2 = false; }
});

test('funding fees: booked once into the balance, per coin and on the open position; other coins ignored', async () => {
  const { client } = fakeBybit({ marks });
  const st = freshState();
  const t0 = Date.now() - 3600000;
  st.account.fundingSince = t0;
  await exchange.runExchange({ client, st, signals: {}, candidates: [candidate('XRPUSDT', 1, 80, 2.5, 0.02)], events: [] });
  const rows = [
    { id: 'f1', symbol: 'XRPUSDT', amount: -1.25, at: t0 + 1000 },
    { id: 'f2', symbol: 'XRPUSDT', amount: 0.4, at: t0 + 2000 },
    { id: 'f3', symbol: 'PEPEUSDT', amount: -9, at: t0 + 3000 },     // not a bot coin
    { id: 'f4', symbol: 'XRPUSDT', amount: -5, at: t0 - 120000 },    // before the account started
  ];
  client.getFundingFees = async () => rows;
  const bal = st.account.balance;
  await exchange.runExchange({ client, st, signals: {}, candidates: [], events: [] });
  await exchange.runExchange({ client, st, signals: {}, candidates: [], events: [] }); // no double counting
  assert.ok(Math.abs(st.account.balance - (bal - 0.85)) < 1e-9);
  assert.ok(Math.abs(st.account.funding.total + 0.85) < 1e-9);
  assert.ok(Math.abs(st.account.funding.bySymbol.XRPUSDT + 0.85) < 1e-9);
  assert.ok(Math.abs(st.positions.XRPUSDT.funding + 0.85) < 1e-9);
  client.getFundingFees = async () => { throw new Error('boom'); };
  const events = [];
  await exchange.runExchange({ client, st, signals: {}, candidates: [], events });
  assert.ok(events.some(e => /funding fees not read/.test(e.reason)));
});

test('per-coin entry score: ENTRY_MIN_SCORE_BY_SYMBOL overrides ENTRY_MIN_SCORE for listed coins only', () => {
  const { entryCandidates } = require('../src/run');
  const now = Date.now();
  const sig = (symbol, score) => ({
    symbol, data: { candles: { [config.ENTRY_TF]: [] } },
    analysis: { bias: score > 0 ? 1 : -1, score, price: 100, closedAt: now - 4 * 3600000 - 60000, atr: 2, plan: { entry: 100, stop: 97 } },
  });
  const signals = { WLDUSDT: sig('WLDUSDT', 42), XRPUSDT: sig('XRPUSDT', 42) }; // 42: above WLD's override (40), below the 50 default
  const st = { positions: {}, usedSignals: {}, scores: { WLDUSDT: {}, XRPUSDT: {} } };
  const saved = [config.USE_FIB, config.ENTRY_FRESH_MIN, config.ENTRY_MIN_SCORE_BY_SYMBOL];
  config.USE_FIB = false; config.ENTRY_FRESH_MIN = 60; config.ENTRY_MIN_SCORE_BY_SYMBOL = { WLDUSDT: 40 };
  try {
    assert.deepEqual(entryCandidates(signals, st, [], [], now).map(c => c.symbol), ['WLDUSDT']);
    assert.equal(st.scores.XRPUSDT.wait, 'weak');
    config.ENTRY_MIN_SCORE_BY_SYMBOL = {};
    st.scores = { WLDUSDT: {}, XRPUSDT: {} };
    assert.deepEqual(entryCandidates(signals, st, [], [], now).map(c => c.symbol), []); // both fall back to the 50 default
  } finally { [config.USE_FIB, config.ENTRY_FRESH_MIN, config.ENTRY_MIN_SCORE_BY_SYMBOL] = saved; }
});

test('RISK_PCT sizing: the stop loses RISK_PCT % of the balance and follows the balance', async () => {
  const { client } = fakeBybit({ equity: 50000, marks });
  const st = freshState();
  st.account.balance = 2000;
  Object.assign(config.PORTFOLIO, { MARGIN_USDT: 400, RISK_USDT: 100, RISK_PCT: 2.5 });
  try {
    assert.equal(exchange.riskPerTrade(2000), 50);             // % wins over the fixed $100
    await exchange.runExchange({ client, st, signals: {}, candidates: [candidate('XRPUSDT', 1, 80, 2.5, 0.05)], events: [] });
    const x = st.positions.XRPUSDT;
    assert.equal(x.qtyTotal, 400);                              // $50 / 5% = $1000 position
    assert.ok(Math.abs(x.riskAmt - 50) < 1e-6);
    st.account.balance = 1200;                                  // after losses the risk shrinks with it
    await exchange.runExchange({ client, st, signals: {}, candidates: [candidate('SOLUSDT', 1, 80, 200, 0.05)], events: [] });
    assert.ok(Math.abs(st.positions.SOLUSDT.riskAmt - 30) < 1e-6); // 2.5% of 1200
  } finally { Object.assign(config.PORTFOLIO, { MARGIN_USDT: null, RISK_USDT: null, RISK_PCT: null }); }
});

// Bybit / OKX market-data stand-in: answers by URL, `down` makes Bybit fail.
function fakeMarket({ down = [] } = {}) {
  const calls = [];
  const ok = (result) => ({ status: 200, text: async () => JSON.stringify({ retCode: 0, result }) });
  const okxOk = (data) => ({ json: async () => ({ code: '0', data }) });
  const fn = async (url) => {
    calls.push(url);
    const u = new URL(url);
    if (u.host === 'api.bybit.com') {
      const p = u.pathname.split('/').pop();
      if (down.includes(p) || down.includes('all')) return { status: 403, text: async () => '<html>blocked</html>' };
      const n = +u.searchParams.get('limit');
      if (p === 'kline') return ok({ list: Array.from({ length: n }, (_, i) => [String(1e12 - i * 3600000), '10', '11', '9', '10.5', '100', '1000']) });
      if (p === 'tickers') return ok({ list: [{ fundingRate: '0.0001' }] });
      if (p === 'open-interest') return ok({ list: [{ openInterest: '2', timestamp: '2' }, { openInterest: '1', timestamp: '1' }] });
      if (p === 'account-ratio') return ok({ list: [{ buyRatio: '0.6', sellRatio: '0.4' }] });
      if (p === 'orderbook') return ok({ b: [['10', '5']], a: [['10.1', '3']] });
      if (p === 'recent-trade') return ok({ list: [{ side: 'Buy', size: '2' }, { side: 'Sell', size: '1' }] });
    }
    if (u.pathname.endsWith('/market/candles')) return okxOk(Array.from({ length: 300 }, (_, i) => [String(1e12 - i * 3600000), '20', '21', '19', '20', 'x', '50', 'x', '1']));
    if (u.pathname.endsWith('/funding-rate')) return okxOk([{ fundingRate: '0.0002' }]);
    return okxOk([]);
  };
  return { fn, calls };
}

test('market data: Bybit candles and flow in the shape analyse() expects', async () => {
  const bm = require('../src/bybitMarket');
  const m = fakeMarket();
  const saved = global.fetch; global.fetch = m.fn;
  try {
    const d = await bm.loadSymbolData('SOLUSDT', ['30', '60', '240', 'D'], '240');
    assert.equal(d.source, 'bybit');
    assert.equal(d.candles['240'].length, 401);                          // 400 closed + the forming one, like the backtest
    assert.ok(d.candles['240'][0].t < d.candles['240'][400].t);          // oldest first
    assert.deepEqual(d.candles['240'][0], { t: 1e12 - 400 * 3600000, o: 10, h: 11, l: 9, c: 10.5, v: 100 });
    assert.equal(d.ticker.fundingRate, '0.0001');
    assert.deepEqual(d.oi.map(x => x.openInterest), ['1', '2']);         // oldest first
    assert.deepEqual(d.ratio, { buyRatio: '0.6', sellRatio: '0.4' });
    assert.deepEqual(d.book, { b: [['10', '5']], a: [['10.1', '3']] });
    assert.deepEqual(d.tape, [{ S: 'Buy', v: '2' }, { S: 'Sell', v: '1' }]);
    assert.ok(m.calls.every(u => u.includes('category=linear') || !u.includes('bybit')));
  } finally { global.fetch = saved; }
});

test('market data: falls back to OKX — whole candle set, or one flow feed at a time', async () => {
  const bm = require('../src/bybitMarket');
  const saved = global.fetch;
  try {
    let m = fakeMarket({ down: ['kline'] }); global.fetch = m.fn;
    let d = await bm.loadSymbolData('SOLUSDT', ['60'], '240');
    assert.equal(d.source, 'okx');
    assert.equal(d.candles['60'][0].c, 20);                              // every timeframe from OKX, none mixed
    assert.equal(d.candles['240'][0].c, 20);
    assert.match(d.note, /HTTP 403/);
    assert.equal(d.ticker.fundingRate, '0.0001');                        // flow still from Bybit
    m = fakeMarket({ down: ['tickers'] }); global.fetch = m.fn;
    d = await bm.loadSymbolData('SOLUSDT', ['60'], '240');
    assert.equal(d.source, 'bybit+okx');
    assert.equal(d.candles['60'][0].c, 10.5);
    assert.equal(d.ticker.fundingRate, '0.0002');                        // OKX funding
  } finally { global.fetch = saved; }
});

test('OKX fallback for 1000PEPEUSDT: reads PEPE-USDT-SWAP, prices x1000', async () => {
  const okx = require('../src/okx');
  assert.equal(okx.instId('1000PEPEUSDT'), 'PEPE-USDT-SWAP');
  assert.equal(okx.instId('SOLUSDT'), 'SOL-USDT-SWAP');
  const saved = global.fetch;
  let url = '';
  global.fetch = async (u) => { url = u; return { json: async () => ({ code: '0', data: [['1000', '0.00001', '0.000012', '0.000009', '0.000011', 'x', '5000000', 'x', '1']] }) }; };
  try {
    const [c] = await okx.getKlines('1000PEPEUSDT', '240', 10);
    assert.match(url, /instId=PEPE-USDT-SWAP/);
    assert.ok(Math.abs(c.c - 0.011) < 1e-12 && Math.abs(c.h - 0.012) < 1e-12);
    assert.equal(c.v, 5000);
  } finally { global.fetch = saved; }
});

test('MARKET_DATA setting: only "bybit" or "okx"', () => {
  const settings = require('../src/settings');
  const cfg = JSON.parse(JSON.stringify({ MARKET_DATA: 'bybit', PORTFOLIO: {}, EXECUTION: {}, NOTIFY: {} }));
  for (const [k, f] of Object.entries(settings.FIELDS)) if (k !== 'MARKET_DATA') { let o = cfg; for (const x of f.at.slice(0, -1)) o = o[x] = o[x] || {}; }
  assert.deepEqual(settings.apply(cfg, { MARKET_DATA: 'okx' }).applied, { MARKET_DATA: 'okx' });
  assert.equal(cfg.MARKET_DATA, 'okx');
  assert.equal(settings.apply(cfg, { MARKET_DATA: 'binance' }).errors.length, 1);
});

test('close-all: a coin the exchange rejects (nothing open) does not block the reset', async () => {
  const calls = [];
  const client = {
    getPositions: async () => ({ SOLUSDT: { bias: 1, size: 3 } }),
    cancelAll: async (sym) => { calls.push('cancel ' + sym); if (sym === 'XRPUSDT') throw new Error('Bybit 10001: symbol invalid'); },
    closeMarket: async ({ symbol }) => { calls.push('close ' + symbol); return 'id1'; },
  };
  const st = freshState();
  st.positions.SOLUSDT = { symbol: 'SOLUSDT', bias: 1, orders: {} };
  const events = [];
  await exchange.closeAll({ client, st, events });
  assert.ok(calls.includes('close SOLUSDT'));
  assert.ok(!events.some(e => e.type === 'error'));          // the reset would go ahead
  assert.ok(events.some(e => e.symbol === 'XRPUSDT' && e.type === 'info'));
  assert.ok(!st.positions.SOLUSDT && st.closing.SOLUSDT);
});

test('pullback limit entry: rests 0.3 ATR better, holds a slot, sets up targets once filled', async () => {
  const saved = [config.LIMIT_ENTRY_ATR, config.LIMIT_ENTRY_HOURS, config.PORTFOLIO.MAX_OPEN_POSITIONS];
  config.LIMIT_ENTRY_ATR = 0.3; config.LIMIT_ENTRY_HOURS = 4; config.PORTFOLIO.MAX_OPEN_POSITIONS = 1;
  try {
    const { ex, client } = fakeBybit({ marks });
    const st = freshState();
    const xrp = candidate('XRPUSDT', 1, 80, 2.5, 0.02);
    xrp.analysis.atr = 0.05; // 2% of price -> limit 0.6% below
    const sol = candidate('SOLUSDT', 1, 70, 200, 0.02);
    sol.analysis.atr = 4;
    const t0 = Date.now();
    let events = [];
    await exchange.runExchange({ client, st, signals: {}, candidates: [xrp, sol], events, now: t0 });
    const o = st.pending.XRPUSDT;
    assert.ok(o, 'limit order is tracked as pending');
    assert.equal(o.price, 2.485);
    assert.equal(Object.keys(ex.positions).length, 0, 'nothing filled yet');
    assert.ok(events.some(e => e.type === 'order' && e.symbol === 'XRPUSDT'));
    assert.ok(events.some(e => e.symbol === 'SOLUSDT' && /slots in use/.test(e.reason)), 'the waiting order holds the only slot');
    assert.ok(o.stopLoss < o.price);

    // still waiting an hour later
    events = [];
    await exchange.runExchange({ client, st, signals: {}, candidates: [], events, now: t0 + 3600000 });
    assert.ok(st.pending.XRPUSDT);

    // fills: the position is tracked with targets at the strategy's distances from the fill
    ex.fillEntry(o.orderId);
    events = [];
    await exchange.runExchange({ client, st, signals: {}, candidates: [], events, now: t0 + 2 * 3600000 });
    assert.equal(st.pending.XRPUSDT, undefined);
    const pos = st.positions.XRPUSDT;
    assert.equal(pos.entry, 2.485);
    assert.ok(pos.t1 > pos.entry && pos.t2 > pos.t1 && pos.t3 > pos.t2);
    assert.ok(pos.orders.t1 && pos.orders.t2 && pos.orders.t3, 'three reduce-only targets placed');
    const ev = events.find(e => e.type === 'enter');
    assert.ok(ev && /limit entry filled/.test(ev.note));
  } finally { [config.LIMIT_ENTRY_ATR, config.LIMIT_ENTRY_HOURS, config.PORTFOLIO.MAX_OPEN_POSITIONS] = saved; }
});

test('pullback limit entry: cancelled after LIMIT_ENTRY_HOURS; a partial fill keeps what filled', async () => {
  const saved = [config.LIMIT_ENTRY_ATR, config.LIMIT_ENTRY_HOURS];
  config.LIMIT_ENTRY_ATR = 0.3; config.LIMIT_ENTRY_HOURS = 4;
  try {
    const { ex, client } = fakeBybit({ marks });
    const st = freshState();
    const xrp = candidate('XRPUSDT', 1, 80, 2.5, 0.02); xrp.analysis.atr = 0.05;
    const sol = candidate('SOLUSDT', -1, -70, 200, 0.02); sol.analysis.atr = 4;
    const t0 = Date.now();
    await exchange.runExchange({ client, st, signals: {}, candidates: [xrp, sol], events: [], now: t0 });
    assert.equal(st.pending.SOLUSDT.price, 201.2, 'a short rests 0.3 ATR above the price');
    ex.fillEntry(st.pending.XRPUSDT.orderId, 100); // part of XRP fills, SOL never does
    const xrpId = st.pending.XRPUSDT.orderId, solId = st.pending.SOLUSDT.orderId;
    const events = [];
    await exchange.runExchange({ client, st, signals: {}, candidates: [], events, now: t0 + 4 * 3600000 + 60000 });
    assert.deepEqual(st.pending, {});
    assert.ok(ex.calls.some(c => c[0] === 'cancelOrder' && c[2] === solId));
    assert.ok(ex.calls.some(c => c[0] === 'cancelOrder' && c[2] === xrpId));
    assert.ok(events.some(e => e.type === 'expired' && e.symbol === 'SOLUSDT'));
    assert.equal(st.positions.XRPUSDT.qtyTotal, 100, 'the filled part is kept and managed');
    assert.equal(st.positions.SOLUSDT, undefined);
  } finally { [config.LIMIT_ENTRY_ATR, config.LIMIT_ENTRY_HOURS] = saved; }
});

test('ADX cap: the entry gate holds a signal back when the 4H ADX is at or above ADX_MAX', () => {
  const strategy = require('../src/strategy');
  const saved = { fib: config.USE_FIB, adx: config.ADX_MAX, chase: config.MAX_CHASE_ATR };
  config.USE_FIB = false;
  config.MAX_CHASE_ATR = 1;
  try {
    const analysis = (adx) => ({ bias: 1, price: 100, atr: 2, adx, plan: { entry: 100 } });
    config.ADX_MAX = 40;
    assert.equal(strategy.entryFilters({ symbol: 'SOLUSDT', data: {}, analysis: analysis(39.9) }).ok, true);
    const held = strategy.entryFilters({ symbol: 'SOLUSDT', data: {}, analysis: analysis(40) });
    assert.equal(held.ok, false);
    assert.equal(held.code, 'adx');
    config.ADX_MAX = null; // off
    assert.equal(strategy.entryFilters({ symbol: 'SOLUSDT', data: {}, analysis: analysis(55) }).ok, true);
  } finally {
    config.USE_FIB = saved.fib; config.ADX_MAX = saved.adx; config.MAX_CHASE_ATR = saved.chase;
  }
});

test('closed-pnl: asks the whole span since the position opened in 7-day windows', async () => {
  const seen = [];
  const day = 86400000, now = Date.now();
  const fetchImpl = async (url) => {
    const q = new URL(url).searchParams;
    seen.push([+q.get('startTime'), +q.get('endTime')]);
    // Bybit files a record under its order's creation time: this target was placed 9 days ago
    const created = now - 9 * day;
    const list = created >= +q.get('startTime') && created <= +q.get('endTime')
      ? [{ orderId: 'tp1', closedSize: '10', avgExitPrice: '1.1', closedPnl: '5', updatedTime: String(now - day) }] : [];
    return { status: 200, text: async () => JSON.stringify({ retCode: 0, result: { list } }) };
  };
  const c = createClient({ env: 'demo', apiKey: 'key', apiSecret: 'sec', fetchImpl });
  const recs = await c.getClosedPnl('CHZUSDT', now - 10 * day);
  assert.deepEqual(recs.map(r => r.orderId), ['tp1']);
  assert.equal(seen.length, 2);
  for (const [s, e] of seen) assert.ok(e - s <= 7 * day, 'each window at most 7 days');
  assert.ok(seen[0][0] <= now - 10 * day + 1 && seen[1][1] >= now - 1000, 'windows cover the whole span');
});

test('closing: a position with only its T1 booked is kept and retried, not dropped after a day', async () => {
  const { client } = fakeBybit();
  const st = freshState();
  const t0 = Date.now() - 2 * 86400000;
  st.closing.XRPUSDT = { symbol: 'XRPUSDT', bias: 1, entry: 2, qtyTotal: 100, openedAt: t0, closedDetectedAt: t0 + 3600000, orders: {}, filled: { t1: true } };
  st.trades.push({ symbol: 'XRPUSDT', openedAt: t0, qty: 25, pnl: 5 });
  await exchange.runExchange({ client, st, signals: {}, candidates: [], events: [] });
  assert.ok(st.closing.XRPUSDT, 'kept: 25 of 100 booked');
  st.trades.push({ symbol: 'XRPUSDT', openedAt: t0, qty: 75, pnl: 9 });
  await exchange.runExchange({ client, st, signals: {}, candidates: [], events: [] });
  assert.equal(st.closing.XRPUSDT, undefined, 'dropped once fully booked');
});

test('fills: closed-pnl is asked from before the fill (a limit entry\'s stop is filed under its order time)', async () => {
  const { client } = fakeBybit();
  const asked = [];
  const orig = client.getClosedPnl;
  client.getClosedPnl = async (sym, since) => { asked.push(since); return orig(sym, since); };
  const st = freshState();
  const t0 = Date.now() - 3 * 86400000;
  st.closing.XRPUSDT = { symbol: 'XRPUSDT', bias: 1, entry: 2, qtyTotal: 100, openedAt: t0, closedDetectedAt: Date.now() - 3600000, orders: {}, filled: {} };
  await exchange.runExchange({ client, st, signals: {}, candidates: [], events: [] });
  assert.ok(asked.length && asked[0] <= t0 - ((config.LIMIT_ENTRY_HOURS || 4) * 3600000), 'asks from at least LIMIT_ENTRY_HOURS before the fill');
});

test('closing: a new trade on the same coin does not overwrite an older one still waiting for its records', async () => {
  const { ex, client } = fakeBybit({ marks: { XRPUSDT: 2.5 } });
  const st = freshState();
  const old = { symbol: 'XRPUSDT', bias: 1, entry: 2, qtyTotal: 100, openedAt: Date.now() - 5 * 86400000, closedDetectedAt: Date.now() - 2 * 86400000, orders: {}, filled: {} };
  st.closing.XRPUSDT = old;
  // a newer XRP position the bot tracks, already gone on the exchange
  st.positions.XRPUSDT = { symbol: 'XRPUSDT', bias: 1, entry: 2.4, qtyTotal: 50, qtyRemaining: 50, openedAt: Date.now() - 3600000, orders: {}, filled: {}, stop: 2.3 };
  await exchange.runExchange({ client, st, signals: {}, candidates: [], events: [] });
  assert.equal(st.closing.XRPUSDT.openedAt, st.closing.XRPUSDT.openedAt);
  assert.ok(st.closing['XRPUSDT:' + old.openedAt], 'older trade kept under symbol:openedAt');
  assert.notEqual(st.closing.XRPUSDT.openedAt, old.openedAt, 'newer trade under the plain symbol');
  void ex;
});

test('wallet: in isolated margin (account totals empty) free margin comes from the USDT coin', async () => {
  const fetchImpl = async () => ({ status: 200, text: async () => JSON.stringify({ retCode: 0, result: { list: [{
    accountType: 'UNIFIED', totalEquity: '2441.18', totalAvailableBalance: '', totalMarginBalance: '', totalInitialMargin: '',
    coin: [{ coin: 'USDT', equity: '2442.86', walletBalance: '2395.26', totalPositionIM: '32.94', totalOrderIM: '0', locked: '0' }],
  }] } }) });
  const c = createClient({ env: 'demo', apiKey: 'key', apiSecret: 'sec', fetchImpl });
  const w = await c.getWallet();
  assert.equal(w.equity, 2442.86);
  assert.ok(Math.abs(w.available - 2362.32) < 0.01, 'wallet minus position and order margin, not 0');
});

test('health: alarm on "no free margin" while slots are free, once, then all-clear', () => {
  const health = require('../src/health');
  const st = freshState();
  st.account.exchangeEquity = st.account.balance;
  const hold = [{ symbol: 'XRPUSDT', type: 'hold', reason: 'not enough free margin for a full $90 trade ($0 free)' }];
  let m = health.check(st, hold, 1000);
  assert.equal(m.length, 1);
  assert.match(m[0].title, /no free margin/);
  assert.equal(health.check(st, hold, 2000).length, 0, 'no repeat within REPEAT_H');
  assert.equal(health.check(st, hold, 2000 + health.REPEAT_H * 3600000).length, 1, 'reminder after REPEAT_H');
  m = health.check(st, [], 3000 + health.REPEAT_H * 3600000);
  assert.equal(m.length, 1);
  assert.match(m[0].title, /free margin is back/);
  // all slots full: a margin hold is normal, no alarm
  for (let i = 0; i < config.PORTFOLIO.MAX_OPEN_POSITIONS; i++) st.positions['C' + i] = { unrealisedPnl: 0 };
  assert.equal(health.check(st, hold, 9e12).length, 0);
});

test('health: balance mismatch with Bybit alarms only after two runs in a row', () => {
  const health = require('../src/health');
  const st = freshState();
  st.positions.XRPUSDT = { unrealisedPnl: 10 };
  st.account.exchangeEquity = st.account.balance + 10 - 36.33; // e.g. a manual trade on the account
  assert.equal(health.check(st, [], 1000).length, 0, 'first run: could be a fill not booked yet');
  const m = health.check(st, [], 2000);
  assert.equal(m.length, 1);
  assert.match(m[0].message, /-36\.33/);
  st.account.exchangeEquity = st.account.balance + 10 + 2; // within $5
  assert.match(health.check(st, [], 3000)[0].title, /matches Bybit again/);
});
