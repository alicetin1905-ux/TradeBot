#!/usr/bin/env node
// Diagnostic: why does the bot see no free margin? Prints the unified
// account's margin fields, all open linear orders and positions. No keys.
// Usage:  node scripts/wallet-debug.js
'use strict';
const { loadEnv } = require('../src/env');
const { sign, ENVIRONMENTS } = require('../src/bybit');
loadEnv();
const base = ENVIRONMENTS.demo.base, key = process.env.BYBIT_API_KEY, secret = process.env.BYBIT_API_SECRET;

async function get(path, params) {
  const q = new URLSearchParams(params).toString(), ts = Date.now().toString();
  const res = await fetch(base + path + '?' + q, { headers: { 'X-BAPI-API-KEY': key, 'X-BAPI-TIMESTAMP': ts, 'X-BAPI-RECV-WINDOW': '10000', 'X-BAPI-SIGN': sign(secret, ts, key, q) } });
  const j = await res.json();
  if (j.retCode !== 0) throw new Error(path + ': ' + j.retCode + ' ' + j.retMsg);
  return j.result;
}

(async () => {
  const w = (await get('/v5/account/wallet-balance', { accountType: 'UNIFIED' })).list[0];
  console.log('account:', w.accountType, '| equity', w.totalEquity, '| margin balance', w.totalMarginBalance, '| AVAILABLE', JSON.stringify(w.totalAvailableBalance),
    '| initial margin', w.totalInitialMargin, '| maint. margin', w.totalMaintenanceMargin, '| IM rate', w.accountIMRate);
  for (const c of w.coin || []) if (+c.equity) console.log('  coin', c.coin, 'equity', c.equity, 'wallet', c.walletBalance, 'orderIM', c.totalOrderIM, 'positionIM', c.totalPositionIM, 'borrow', c.borrowAmount, 'locked', c.locked);
  const info = await get('/v5/account/info', {});
  console.log('margin mode:', info.marginMode, '| unified status:', info.unifiedMarginStatus);
  const pos = (await get('/v5/position/list', { category: 'linear', settleCoin: 'USDT' })).list.filter(p => +p.size);
  console.log('positions:', pos.length); for (const p of pos) console.log('  ', p.symbol, p.side, p.size, '@', p.avgPrice, 'IM', p.positionIM, 'lev', p.leverage);
  const ord = (await get('/v5/order/realtime', { category: 'linear', settleCoin: 'USDT', limit: '50' })).list;
  console.log('open orders:', ord.length); for (const o of ord) console.log('  ', o.symbol, o.side, o.orderType, o.qty, '@', o.price, o.reduceOnly ? 'reduce-only' : 'OPENS', o.orderStatus);
  try {
    const spot = (await get('/v5/order/realtime', { category: 'spot', limit: '50' })).list;
    console.log('open spot orders:', spot.length); for (const o of spot) console.log('  ', o.symbol, o.side, o.orderType, o.qty, '@', o.price);
  } catch (e) { console.log('spot orders: ' + e.message); }
})().catch(e => { console.error(e.message); process.exit(1); });
