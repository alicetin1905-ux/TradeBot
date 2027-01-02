# Ideas already tested

Read this before proposing a change. Full tables are in the file named per row;
older tests used the setup of that moment (score 65 unless noted), so compare a
row only with the "live" row in its own file. "Robust" = better over the whole
period, in both 2020-23 and 2024-26, and on both halves of the coins.

## Live now, because it was robust
| idea | result | file |
|---|---|---|
| Entry score 65 (was 50) | higher PF, about the same money | SCORE_NOW, SCORE_SCAN |
| Pullback limit 0.3 ATR, valid 4h | PF 1.34 -> 1.40, worst drop 36.8% -> 28.6% | LIMIT_ROBUST |
| ADX < 40 | PF 1.44 -> 1.49; 35 / 45 / 50 checked too | ADX_LAB |
| Breakeven at entry +0.2% after T1, stop to T1 after T2 | part of every later baseline | EXIT_LAB, TUNE |
| Targets 1.5 / 2.5 / 3.5R, 25 / 25 / 50% | best mix of drop and profit | COMBO, TP_GRID |

## Tested and not adopted
| idea | result | file |
|---|---|---|
| Chase limit 0.75 / 1.5 / 2 / 3 ATR or off | 1 ATR is best | CHASE_LAB |
| Stop 1.25 / 2 / 2.5 ATR | 1.5 ATR is best | STOP_LAB |
| Close on a neutral score | worst drop 28.6% -> 42% | STOP_LAB |
| Signal-flip exit only before T1, or no flip exit | PF 1.42 / 1.32 vs 1.44 | FLIP_LAB |
| Time stop (12h-72h without T1) | all much worse | TIME_STOP |
| Breakeven at +50 / 75 / 100 / 150% on margin | not better on both halves | BE_ROE_LAB |
| Daily trend: 1D score or EMA20 / 50 / 200 | less money, PF not robust | DAY_LAB |
| Market breadth 20-50% | lower or equal PF | PF2_BREADTH |
| Volume >= 0.7x average | second half of the coins worse | PF3_LAB |
| Score 65-74 only with volume | no gain | PF3_LAB |
| Min score 70 / 75 | PF 1.41 / 1.49 vs 1.44, much less money | PF3_LAB |
| Skip Sun + Mon, or the 08 UTC close | likely chance | PF3_LAB |
| Skip weekends, night or US evening | no gain | PF_LAB |
| ATR above / below normal | no gain | PF_LAB |
| Score rising before entry; entry on a +40 jump | no gain / not robust | SCORE_RISE, SCORE_JUMP_ROBUST |
| Cooldown per coin after a stop (12-48h) | halves disagree | COOL_LAB |
| Pause after a losing streak | small gain in some versions, owner declined | STREAK_ROBUST |
| BTC cooldown, stricter BTC line | less money, PF not better | BTC_COOL, BTC_LINE |
| Funding-rate filter (Hyperliquid data, 2023+) | halves disagree | FUND_LAB |
| Long / short separate score | halves disagree | PF2_LS |
| Risk by score strength | same PF, lower drop, less money | PF2_SIZE |
| Correlation cap per coin group | no effect | PF2_CORR |
| 3 per direction, 1-2 new per candle, 4 open | less money or not robust | SLOT_LAB2, SLOTS |
| Margin cap as % of the balance | worst drop about 58% | MARGIN_LAB |
| Graded score | worse than classic | SCORE_GRADED_21, SCORE_LAB |
| Score 65-69 only with volume >= 1x (ADX < 40 on, 23 coins) | PF 1.56 = live, first half of the coins worse, less money; drop 33% -> 25% | reports/weekly/2026-12-25.md |
| Score 65-69 only with volume >= 0.7x | PF 1.54 vs 1.56, less money | reports/weekly/2026-12-25.md |
| Coin cooldown 24h after a stop, both directions | PF 1.58 vs 1.56, no gain on the second half of the coins; 48h does not confirm it | reports/weekly/2026-12-25.md |
| Coin cooldown 48h after a stop, both directions | PF 1.56 = live, 2024-26 lower, less money | reports/weekly/2026-12-25.md |
| ADX >= 15 (ADX < 40 on, 23 coins) | PF 1.58 vs 1.56, but 2020-23 and the second half of the coins worse, less money | reports/weekly/2026-12-27.md |
| ADX >= 20 (same setup) | PF 1.61 vs 1.56, but second half of the coins 1.43 vs 1.53, much less money | reports/weekly/2026-12-27.md |
| Runner trails 2 ATR after T2 instead of T3 (targets 1.5 / 2.5 / 3.5R) | PF 1.53 vs 1.56, only the first half of the coins better, less money | reports/weekly/2026-12-27.md |
| Runner trails 3 ATR after T2 instead of T3 (same setup) | PF 1.49 vs 1.56, less money | reports/weekly/2026-12-27.md |
| Longs only when the BTC score is >= 25, shorts unchanged (ADX < 40 on, 23 coins) | proposed 2027-01-01, owner decides: PF 1.61 vs 1.55, better in both periods and on both halves of the coins, end balance $92,596 vs $94,360, worst drop 30.0% vs 33.1% (per half 2 to 3 points larger) | reports/weekly/2027-01-01.md |
| Longs only when the BTC score is > 15 (same setup; neighbour check of the row above) | PF 1.61 vs 1.55, also better everywhere, end balance $95,087; supports the proposal | reports/weekly/2027-01-01.md |
| Longs only when the BTC score is > 0 (same setup; neighbour check) | PF 1.57 vs 1.55, but 2020-23 worse (1.55 vs 1.58) | reports/weekly/2027-01-01.md |
| Longs only when the BTC score is > 40 (same setup; neighbour check) | PF 1.59 vs 1.55, but second half of the coins 1.51 vs 1.52, less money | reports/weekly/2027-01-01.md |
| Long score >= 70, short 65 (retest with ADX < 40 on, 23 coins) | PF 1.49 vs 1.55, worse in both periods and on both halves, less money | reports/weekly/2027-01-01.md |
| Coin cooldown 48h after any loss (flips too), both directions | PF 1.53 vs 1.55, second half of the coins worse, less money; drop 33% -> 25% | reports/weekly/2027-01-01.md |
| Coin cooldown 72h after any loss (flips too), both directions | PF 1.51 vs 1.55, second half of the coins worse, less money; drop 33% -> 27% | reports/weekly/2027-01-01.md |
| Targets 1.6 / 2.8 / 4.2R (live 1.5 / 2.5 / 3.5R) | PF 1.56 vs 1.55, about the same money; 2024-26 and the second half of the coins worse | TP_TEST |
| Targets 1.5 / 2.5 / 4.2R | PF 1.55 = live, a little less money | TP_TEST |
| Targets 1.6 / 2.8 / 3.5R | PF 1.58, $98k vs $95k, but the second half of the coins worse | TP_TEST |
| T3 stays + trail 1 ATR after T2 | PF 1.57 vs 1.55, $99k vs $94k, both periods better, but the second half of the coins worse (1.49 vs 1.52) | TRAIL_TEST |
| T3 stays + trail 1.5 ATR after T2 | PF 1.57, $99k, same pattern (second half 1.50 vs 1.52) | TRAIL_TEST |
| T3 stays + trail 2 ATR after T2 | PF 1.56, $97k, second half equal; small gain | TRAIL_TEST |
| Trail 1 / 1.5 / 2 / 4 ATR after T2 instead of T3 | PF 1.55 / 1.53 / 1.52 / 1.51 vs 1.55, second half of the coins worse | TRAIL_TEST |
| T1 1.5R, T2 2.5 / 2.75 / 3.0R, runner trails 3 ATR after T2 (no T3) | PF 1.48 / 1.52 / 1.52 vs 1.55, $80-83k vs $94k, 2024-26 and the second half of the coins worse | TRAIL_TEST |
| T2 at 3.0R, T3 3.5R, no trail | PF 1.58, $95k vs $94k, second half of the coins worse (1.50 vs 1.52) | TRAIL_TEST |
| T1 never further than 100 / 80 / 60% on the margin (10 / 8 / 6% price move) | PF 1.49 / 1.48 / 1.51 vs 1.55, $81-85k vs $94k, both halves of the coins worse | WIDE_STOP_TEST |
| Stop > 6% (small margin): T1 at 1R / all 1-2-3R / all 1.25-2.25-3.25R | PF 1.52 / 1.48 / 1.50, $80-85k vs $94k | WIDE_STOP_TEST |
| Stop > 7.5%: T1 at 1R / all 1-2-3R | PF 1.52 / 1.51, $88-89k vs $94k | WIDE_STOP_TEST |
| All targets capped at 100 / 170 / 250% on the margin | PF 1.46, $82k vs $94k | WIDE_STOP_TEST |

## Combinations of two weak spots (PAIR_LAB, 25 Dec 2026)
157 pairs of 22 conditions on 1,923 trades. Three lose in both periods (chance gives 0, and 3 or more in 2% of
random shuffles). Skipping them hardly matters: they are only 8 to 10 trades a year each.
| skip trades with | PF (live 1.56) | end balance (live $96,778) | verdict |
|---|---|---|---|
| chase > 0.75 ATR + weekend | 1.59 | $97,464 | 2024-26 not better |
| score 70-75 + volume < 0.7x | 1.56 | $92,896 | no gain |
| volume < 0.7x + chase > 0.75 ATR | 1.59 | $97,728 | a little better everywhere, too small to act on; first in line if live agrees |
| score 70-75 + weekend | 1.59 | $97,969 | second half of the coins not better |
| score 70-75 + BTC score < 25 | 1.60 | $98,710 | a little better, but 65-70 does not show it, so likely chance |
| the first three together | 1.61 | $96,772 | PF up, same money, bigger drop on the first half of the coins |

`--try` can test other combinations with "skipPairs" (condition names: PAIR_CONDS in scripts/backtest.js).

## Coins
Added: ATOM, ORDI, MANA, HBAR, FIL. Removed: AERO, POPCAT, SUI, 1000BONK (the
last two were the only losers in the 25-coin run, PF better without them on both
halves). Tested alone, not added: ALGO, PENGU, STX, JUP, AVAX, LINK, INJ, AAVE,
TIA, ADA, OP, LTC, BNB, ETH, ARB and others (NEW_COINS_LIVE, ADD_CHECK).

New results: add a row here.
