# TradeBot

Auto trading bot — a pooled-balance bot trading SOL, XRP, DOGE, SUI, ENA,
WLD, DYDX, GALA, EGLD, NEAR, XLM, BLUR, SAND, AXS, ZIL, CHZ, POPCAT, KAITO, GRAM,
AERO and PEPE (Bybit: 1000PEPEUSDT) perps (BTC is scored only, for the BTC filter) on **Bybit Demo Trading** (mainnet prices, demo funds). It uses the same signal stack as
[UltimateTradingBot](https://github.com/alicetin1905-ux/UltimateTradingBot):

- **ATLAS** — primary signal: ~25-indicator weighted score, Chandelier Exit
  stop, flip-triggered entry (`src/indicators.js`, `src/atlasScore.js`).
- **GoldenRatio** — confluence filter: a *fresh* contradicting Fibonacci
  impulse holds the trade back (`src/fib.js`) — only while it ended within
  the last 6 closed 4H candles and price hasn't won back 61.8% of it
  (`config.js` → `FIB_MAX_AGE_H`, `FIB_RECOVERY`). Every trade it still
  blocks is followed as a **shadow trade** (`src/shadow.js`, same levels,
  size and exit rules, never sent to Bybit) so the dashboard can show
  whether the check is saving or costing money.
- **CRUCIBLE** — estimated liquidation-cluster model that nudges stops off
  dense clusters (`src/liquidity.js`). Backtested: placing T2/T3 at the
  heaviest cluster or skipping trades with a cluster "magnet" against them
  didn't help (no better / clearly worse), so it stays a minor stop nudge.
- **Real liquidations (tracking only)** — every hourly run collects OKX's
  real liquidation feed per coin (`src/liqdata.js` → `state/demo/liqlog.json`)
  and, at each 4H close, records the last 4h/24h of liquidated longs vs
  shorts and where price went next. The dashboard shows whether a big long
  flush or short squeeze predicts the next 24h. It doesn't affect trading;
  OKX only keeps ~1 day of history, so it can't be backtested — it has to
  prove itself over a few weeks first.

## Demo funds only

The bot reads signals from Bybit's public market data (OKX as a fallback,
`MARKET_DATA` setting) and places real orders
on a **Bybit Demo Trading** account (`api-demo.bybit.com`) — demo funds, not
real money. There is no real-money mode in this build: the Bybit client only
knows the Demo Trading environment and refuses anything else. Treat every
number as a rehearsal of the strategy, not investment advice.

## Rules (`config.js` → `PORTFOLIO`)

- **One shared 2000 USDT balance** for all 22 coins.
- **2.5% of the balance at risk per trade** (`RISK_PCT`): each position is
  sized so hitting its stop loses 2.5% of the bot's balance — $50 on 2000
  USDT, more as the account grows, less after losses. Capped at **400 USDT
  margin / 4000 USDT position** (`MARGIN_USDT`). `RISK_PCT: null` switches
  to a fixed dollar amount (`RISK_USDT`). Backtest from 12 start dates
  (`backtest/RISK_STARTS.md`): typically about the same 4-month profit as a
  fixed $100 (+237% vs +217%) with smaller drops (36% vs 44% typical).
- **Max 7 open positions** (only as many full-size trades as the balance
  can fund), **at most
  4 in the same direction**, and a new trade needs a score of **at least 50**
  (`ENTRY_MIN_SCORE`; 25 still counts as a flip for exits). Per-coin
  overrides are possible (`ENTRY_MIN_SCORE_BY_SYMBOL`) but off: in the
  walk-forward check (`backtest/SCORE_WF.md`) scores tuned per coin did
  worse than a flat 50 once all coins share the slots.
  If more coins qualify than there are free slots, the strongest |score|
  gets the slot. A trade never uses more margin than is still free.
- **4H signals** (`ENTRY_TF: '240'`): entries, flips and levels come from
  closed 4H candles only — nothing repaints intrabar. The bot still runs
  hourly (fills, breakeven, flips), but opens new trades only on the run
  right after a 4H close (00/04/08/12/16/20 UTC, `ENTRY_FRESH_MIN`), like
  the backtest.
- **BTC filter** (`BTC_FILTER`): no altcoin trade while BTC's own 4H
  signal points the other way. Backtest: +218% vs +256% over the year, but
  the weakest 4 months +55% instead of +23% and the worst drop 36% instead
  of 46%.
- **ADX cap** (`ADX_MAX`, 40): no new entry while the signal candle's 4H
  ADX(14) is at or above 40, an overstretched trend. Backtest 2020-2026
  (21 coins): PF 1.44 -> 1.49, worst drop 29.9% -> 29.2%, 43 of 1815
  trades skipped; 35/45/50 checked too (`backtest/ADX_LAB.md`).
- **One trade per signal:** once a coin has been traded long (or short), it
  isn't entered in that direction again until its score has gone neutral or
  flipped at least once since — closing a trade never triggers an instant
  re-entry on the same signal (`state/demo/usedSignals.json`).
- Scaled exit: 25% off at T1 (1.5R), 25% at T2 (2.5R), 50% at T3 (3.5R) —
  R = the stop distance (`TARGETS_R`, `TARGET_SPLIT`). The stop moves to
  breakeven the moment T1 fills, and up to T1 once T2 fills
  (`LOCK_T1_AFTER_T2`). A firm score flip against an open position closes it.

## Adjusting the settings

`control/settings.json` overrides the adjustable values in `config.js`
(`src/settings.js` lists them with their limits): risk and max margin per
trade, leverage, max positions (total / per direction), daily loss limit,
targets (T1/T2/T3 in R and the share closed at each), stop distance (x ATR),
when the stop moves to breakeven, flip exit on/off, signal timeframe (1H/4H),
min entry score, Fibonacci check on/off, max chase, entry window, which coins
to trade, and how often the status push comes.

Easiest from the phone: dashboard → **Settings → Edit settings → Save**,
then paste into the GitHub editor it opens and commit. The Mac pulls it on
its next run or sync (≤ 5 min); new trades use it from the next hourly run,
open positions keep the stop/targets they were opened with. Every value is
checked; anything missing, unknown or out of range keeps the default and is
listed in red on the dashboard. Deleting the file = all defaults.

## Running it

```
node src/run.js              # one run: sync with Bybit, score, open/close trades
node src/run.js --sync       # sync positions/fills only — no new entries
node src/run.js --close-all  # cancel all orders + close every position on Bybit
bash scripts/reset.sh demo   # close everything and start over from 2000 USDT
npm test                     # offline tests of the order logic
```

Requires Node 18+ (native `fetch`), no dependencies. Keys come from `.env`
(see `.env.example`).

## Automation

The bot runs from a Mac via cron, set up once with `bash scripts/setup-mac.sh`
(see *Setup* below):

- `:01` every hour — full run (`scripts/exchange-run.sh demo`)
- every 5 minutes — sync (`scripts/exchange-run.sh demo sync`)

Each run commits `state/demo/*.json` back to this repo — that is how the bot
remembers its balance and positions, and what the dashboard reads.
(GitHub Actions can't run it: Bybit geo-blocks GitHub's runners.)

`index.html` is the dashboard (GitHub Pages, branch `main`, root); it reads
`state/demo/*.json`.

## Backtest

`node scripts/backtest.js [--days 360] [--end-days N]` replays the rules
hour by hour on OKX 1H history for all coins and compares variants: 1H vs
4H signals (4H candles built from 1H, exits still checked on 1H), market vs
limit entries (0.25×ATR better, valid 3 h, skipped if unfilled), target
sets (live levels, 1.5/3/4.5R, 2/3/4R, 2/3/4.5R, 2/4/6R), sizing ($200 margin vs a fixed
dollar loss at the stop), breakeven rule and fees on/off. Results go to
`backtest/REPORT.md` and `backtest/results.json`; `--end-days N` tests an
earlier window (ending N days ago) and only prints. Candles are cached in
`backtest/cache/` (git-ignored). It's an approximation: price/volume
signals only (no funding, OI, long/short, book, tape — ~20% of the live
score), fills at candle close with no slippage, stop checked first when a
candle touches both, Bybit fees included.

Findings (Sep 2025 → Sep 2026, three 120-day windows):

| Variant | Sep–Jan | Jan–May | May–Sep | 360 days | Max DD (360d) | PF (360d) |
|---|---:|---:|---:|---:|---:|---:|
| 1H · $200 margin · live levels (old live rules) | −86% | −82% | −81% | −86% | 91% | 0.80 |
| 4H · $200 margin · 1.5/3/4.5R | −7% | +136% | +157% | +317% | 73% | 1.26 |
| 4H · $30 at stop · 1.5/3/4.5R | +25% | +66% | +85% | +177% | 30% | 1.35 |
| 4H · $50 at stop · 1.5/3/4.5R (live now) | +30% | +106% | +122% | +261% | 44% | 1.33 |
| 4H · $50 at stop · 2/3/4R | −4% | +108% | +111% | +215% | 57% | 1.25 |
| 4H · $50 at stop · 2/3/4.5R | +36% | +117% | +129% | +282% | 52% | 1.34 |
| 4H · $30 at stop · 2/4/6R | +17% | +80% | +91% | +195% | 39% | 1.40 |

The 1H signal doesn't cover its fees. 4H with bigger targets does, but with
$200 margin a 4H stop costs ~$80–90, so a bad stretch nearly wipes the
account; a fixed dollar risk per trade is what makes it survive every
window. Limit entries and breakeven-after-T2 didn't help.

## How it trades on Bybit

- **Entry (pullback):** a limit order 0.3×ATR better than the price at the
  signal (`LIMIT_ENTRY_ATR`), with the **stop attached**. It holds a slot while
  it waits; if it hasn't filled within 4 h (`LIMIT_ENTRY_HOURS`) it's
  cancelled (a partial fill keeps what filled). Once filled, three reduce-only
  limit orders go out for T1/T2/T3 (25/25/50%). `LIMIT_ENTRY_ATR: null` =
  market entry. backtest/LIMIT_ROBUST.md: PF 1.34 → 1.40, worst drop 37% → 29%,
  slightly fewer trades. Stops and targets live on Bybit, so they keep working
  if the machine running the bot is off.
- **Levels:** the strategy reads Bybit mainnet candles and flow data
  (`src/bybitMarket.js`: 400 closed candles per timeframe, like the backtest;
  if Bybit fails, the candles come from OKX as one set and each flow feed
  falls back on its own — the run log says so and `scores.json` records the
  source). Its stop/targets are carried over as % distances from Bybit's
  actual fill price. The backtest and liquidation tracking still use OKX. Instrument rules and mark prices come from
  Bybit's public mainnet API (`api.bybit.com`, no key sent); orders go to
  `api-demo`.
- **Funding fees:** every funding payment on the bot's coins (Bybit
  transaction log) is added to the bot's balance — paid is negative — and
  shown on the dashboard in total and per open position.
- **Sizing:** 2.5% of the balance at the stop (max 400 USDT margin at 10x), capped by the bot's **allocation**. The allocation
  starts at 2000 USDT and moves with realized P&L (from Bybit's closed-P&L
  records, net of fees), so a demo wallet with more USDT still trades like
  a 2000 USDT account. Never more margin than Bybit says is free.
- **Each hourly run:** books fills, moves the stop to breakeven on Bybit once
  T1 fills, closes at market on a firm score flip, cancels leftover target
  orders after a close, then fills free slots (max 5, max 4 per direction, max 3 new per 4H candle — strongest score first). Any open USDT-perp
  position on the account, including ones the bot didn't open, counts as a
  used slot; the bot leaves positions it didn't open alone. Best to give the
  bot its own (sub-)account.
- **Safety:**
  - `TRADEBOT_HALT=1` stops new entries (open positions keep their stops/targets).
  - Daily loss limit: no new entries for the rest of the UTC day once
    today's realized loss reaches 20% of the day's starting balance
    (`config.js` → `EXECUTION.DAILY_LOSS_LIMIT_PCT`).
  - `node src/run.js --close-all` cancels all orders and market-closes every
    position on the bot's coins.

### Phone alerts

Besides trade alerts, ntfy gets a quiet (low-priority) **status every 4 hours** on the run right after each 4H close (00/04/08/12/16/20 UTC, `NOTIFY.STATUS_EVERY_H`) — each open trade's live P&L from Bybit, targets hit, equity, free slots and the strongest waiting coins (`NOTIFY.HOURLY_STATUS`) — a **daily summary** (first hourly run
after 08:00 Mac time: balance and change, last-24h P&L, win rate, open
trades, Fibonacci-blocked results — `src/summary.js`) and a **bot-down
alarm**: `.github/workflows/watchdog.yml` runs `scripts/watchdog.js` on
GitHub every 30 minutes and alerts when the last hourly run is over ~2h old
(repeats every 6h, all-clear when it's back). GitHub may start scheduled
runs late, so the alarm can lag.

**Health alarms** (`src/health.js`, after every hourly run): a push when an
entry is refused for lack of free margin while slots are still free (e.g.
Bybit set to isolated margin, open orders or a manual trade holding the
margin), and when the tracked balance + open P&L differs from Bybit's equity
by more than $5 for two runs in a row. Reminder every 12h, all-clear when
it's resolved.

Every entry, T1/T2 fill and exit is pushed to the **ntfy** app
(`src/notify.js`): install ntfy, subscribe to the topic in `config.js` →
`NOTIFY.NTFY_TOPIC`, and alerts arrive even with the phone locked. Set
`NTFY_TOPIC` in `.env` to use another topic, or `NTFY_TOPIC=off` to stop them.

### Where it can run

Bybit geo-blocks GitHub Actions (and many cloud regions), so demo mode has
to run on your own computer or a small VPS in a region Bybit serves (it
needs both `api-demo.bybit.com` and `api.bybit.com`).

### Setup

1. **Get a key:** log in at <https://www.bybit.com>, switch to **Demo
   Trading** (top-right account menu), top up demo USDT there, then *API
   Management → Create New Key* while still in Demo Trading (a key made there
   only works on `api-demo.bybit.com`). **Unified Trading Account**,
   **one-way** position mode, *System-generated* key, **Read-Write**,
   permissions **Contract → Orders + Positions** only, **no
   withdrawal/transfer**, restricted to your machine's IP.
2. On that machine (Node 18+, git):
   ```
   git clone https://github.com/alicetin1905-ux/TradeBot.git && cd TradeBot
   cp .env.example .env      # set TRADEBOT_MODE=demo + the key
   npm test                  # offline tests of the order logic
   node src/run.js           # one demo run — check the output
   ```
   `.env` is git-ignored. Never commit it or paste the key anywhere else.
3. `bash scripts/setup-mac.sh` — asks once for a GitHub fine-grained token
   (TradeBot only, *Contents: Read and write*) so runs can upload their
   state, uploads the current state, and installs the two cron lines
   above. Safe to run again; it keeps any other cron jobs. Logs go to
   `logs/demo.log`.

To start over: `scripts/reset.sh demo` closes every
position and order on Bybit, resets the bot to 2000 USDT and uploads the
result; add `--clear-history` to also wipe the trade list. It holds the same
lock as the scheduled runs and stops without resetting if anything fails to
close.

`node src/run.js --reset` on its own only resets the bot's own
tracking (allocation back to 2000 USDT); it doesn't touch anything on Bybit.
