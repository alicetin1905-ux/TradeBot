// Health alarms, checked after every hourly run. Each turns a quiet failure
// that cost real trades or hid real numbers into a push:
//   - margin:   an entry was refused for lack of free margin while slots
//               were still free (seen 4-10 Dec: isolated margin made Bybit
//               report no free margin, 6 days without a single trade)
//   - mismatch: the tracked balance + open P&L drifts from Bybit's equity by
//               more than MISMATCH_USD for two runs in a row (unbooked fills,
//               a manual trade on the same account)
// One push when a problem starts, a reminder every REPEAT_H while it lasts,
// and an all-clear when it is gone. State lives in st.account.health.
'use strict';

const config = require('../config');

const MISMATCH_USD = 5;
const REPEAT_H = 12;

function check(st, events, now = Date.now()) {
  const P = config.PORTFOLIO;
  const health = st.account.health || (st.account.health = {});
  const out = [];

  const busy = Object.keys(st.positions).length + Object.keys(st.pending || {}).length;
  const marginHold = events.find(e => e.type === 'hold' && /free margin/.test(e.reason || ''));
  const marginBad = !!marginHold && busy < P.MAX_OPEN_POSITIONS;

  const upnl = Object.values(st.positions).reduce((s, p) => s + (p.unrealisedPnl || 0), 0);
  const gap = st.account.exchangeEquity != null ? st.account.exchangeEquity - (st.account.balance + upnl) : 0;
  const gapBad = Math.abs(gap) > MISMATCH_USD;

  const conditions = {
    margin: {
      bad: marginBad, confirmRuns: 1,
      title: 'TradeBot: no free margin for new trades',
      message: () => `${marginHold.symbol.replace('USDT', '')}: ${marginHold.reason}, with only ${busy} of ${P.MAX_OPEN_POSITIONS} slots in use. ` +
        'Check the Bybit account: margin mode (Cross), open orders, manual trades.',
      clear: 'TradeBot: free margin is back, new trades possible again',
    },
    mismatch: {
      bad: gapBad, confirmRuns: 2,
      title: 'TradeBot: balance differs from Bybit',
      message: () => `Bybit equity $${st.account.exchangeEquity.toFixed(2)} vs bot $${(st.account.balance + upnl).toFixed(2)} ` +
        `(difference ${gap >= 0 ? '+' : ''}${gap.toFixed(2)}). A fill not booked yet, or a trade the bot didn't make?`,
      clear: 'TradeBot: balance matches Bybit again',
    },
  };

  for (const [key, c] of Object.entries(conditions)) {
    const h = health[key] || { runs: 0 };
    if (c.bad) {
      h.runs = (h.runs || 0) + 1;
      h.since = h.since || now;
      const due = h.runs >= c.confirmRuns && (!h.alertedAt || now - h.alertedAt >= REPEAT_H * 3600000);
      if (due) {
        out.push({ title: c.title, message: c.message(), tags: ['warning'], priority: 4 });
        h.alertedAt = now;
      }
      health[key] = h;
    } else {
      if (h.alertedAt) out.push({ title: c.clear, message: `Was a problem since ${new Date(h.since).toISOString().slice(0, 16).replace('T', ' ')} UTC.`, tags: ['white_check_mark'] });
      delete health[key];
    }
  }
  return out;
}

module.exports = { check, MISMATCH_USD, REPEAT_H };
