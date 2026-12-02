# Four-Hour Breakout Rider — 240-Bar Donchian, Scale-In/Out, 0.85% Trail

[![make.fun competition](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/competitions/stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/berkahmuse/stocks-race-1202-berkahmuse-2/rank.svg)](https://make.fun/competitions/stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/berkahmuse/stocks-race-1202-berkahmuse-2/reward.svg)](https://make.fun/competitions/stocks-race-24h-20261202-0400)

Entry for the make.fun competition
[Race a tokenized stock trading bot live for 24 hours](https://make.fun/competitions/stocks-race-24h-20261202-0400)
(`stocks-race-24h-20261202-0400`). The bot trades the four tokenized stocks
NVDAX, QQQX, SPYX and TSLAX on one-minute bars with $1,000 of paper money,
long only, speaking the `agent-fun/bars-replay/v1` protocol (hello, batch,
orders, bar) through the kit's SDK shim vendored in `vendor/`.

## Strategy

Cash waits for a slow signal instead of chasing one-minute noise:

- **Entry** — the close breaks the highest close of the previous 240 bars
  (four hours), sits at or above its 240-bar mean, and SPYX's trailing
  60-bar return is above -0.3% (the broad market is not falling).
- **Scale in** — 55% of a per-asset budget (34% of equity) first, then
  +35% after +0.4% follow-through from the entry close and +35% more
  after +0.9%. Adds only into strength.
- **Scale out** — sell 34% of the position at +1.0% over average cost and
  half of the remainder at +2.0%.
- **Exit** — the rest leaves on a 0.85% trailing stop from the highest
  close since entry, a -1.5% hard stop, or after 720 bars held, followed
  by a 30-bar cooldown.
- Buys refuse a fill more than 300 bps above the decision close.

Deterministic: no wall clock, no environment, no randomness — the same bars
always produce the same orders.

Local dev-window grade (`grade-local`, process driver, bot run twice with
byte-identical action logs): net PnL **+$14.508764**, 24 filled trades,
maximum drawdown 0.649%, fees $3.666145, and +$10.842953 with every fee
doubled. The dev window only gates entry to the race; ranking is decided
on the live 24 hours after the deadline.

## Run

Node 22, standard library only:

```sh
node main.ts
```

It reads newline-delimited JSON batches on stdin and answers one reply of
orders per batch on stdout. Local dev grade with the competition kit:

```sh
node cli/makefun.mjs grade-local --kit <kit> --bot <this repo> --driver process
```

## License

MIT — see `LICENSE`.
