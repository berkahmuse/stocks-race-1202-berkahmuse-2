// Four-hour breakout rider — entry for stocks-race-24h-20261202-0400.
//
// Idea: these xStock pools move in long, quiet stretches punctuated by
// sustained repricing runs (an underlying stock moving while the pool
// catches up). A 1-minute signal mostly trades noise and pays the ~30-42 bps
// round-trip cost for nothing, so this bot only acts on a slow signal:
//
//   - Entry: the close breaks the highest close of the previous 240 bars
//     (four hours) while also sitting at or above its 240-bar mean, and the
//     broad market is not falling (SPYX's trailing 60-bar return above
//     -0.3%). No core position, no dip buying: cash waits for a breakout.
//   - Scale in: 55% of the per-asset budget first, then +35% after the
//     price follows through +0.4% from the entry close, and +35% more
//     after +0.9%. Adds only happen into strength, never into a pullback.
//   - Scale out: sell 34% of the position at +1.0% over average cost and
//     half of what remains at +2.0%, banking part of a run while the rest
//     keeps riding it.
//   - Exit: the remainder leaves on a 0.85% trailing stop from the highest
//     close since entry, a -1.5% hard stop under average cost, or after
//     720 bars held, whichever comes first. A 30-bar cooldown follows an
//     exit so the bot does not immediately re-chase the same spike.
//   - Sizing: a $340 budget per asset at the $1,000 start, scaled with
//     equity, always inside the cash on hand and the 50% weight cap.
//     Buys refuse a fill more than 300 bps above the decision close, so a
//     one-minute gap cannot turn a breakout entry into a chase.
//
// Everything is deterministic: decisions come only from the bars in the
// batches (hello, batch, orders, bar), with no wall clock, no environment
// and no randomness. The bot speaks agent-fun/bars-replay/v1 through the
// kit's SDK shim vendored in vendor/.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const LOOKBACK = 240; // bars: four hours of one-minute closes
const MEAN_BARS = 240;
const MARKET_BARS = 60;
const MARKET_FLOOR = -0.003; // SPYX trailing return must stay above this
const BUDGET_SHARE = 0.34; // of equity, per asset, across all tranches
const FIRST_TRANCHE = 0.55;
const ADD_TRANCHE = 0.35;
const ADD_AT = [0.004, 0.009]; // follow-through needed for each add
const TAKE_PROFITS = [0.01, 0.02];
const TRAIL = 0.0085;
const HARD_STOP = 0.015;
const MAX_HOLD = 720;
const COOLDOWN = 30;
const BUY_SLIPPAGE_BPS = 300;
const SELL_SLIPPAGE_BPS = 1000;

interface Track {
  closes: number[];
  peak: number;
  entrySeq: number;
  entryClose: number;
  stage: number; // tranches bought: 0 flat, 1 first, 2/3 after adds
  banked: number; // take-profit steps already sold
  cooldownUntil: number;
}

const tracks = new Map<string, Track>();

function track(symbol: string): Track {
  let t = tracks.get(symbol);
  if (t === undefined) {
    t = { closes: [], peak: 0, entrySeq: -1, entryClose: 0, stage: 0, banked: 0, cooldownUntil: 0 };
    tracks.set(symbol, t);
  }
  return t;
}

function mean(values: number[], n: number): number {
  let sum = 0;
  for (let i = values.length - n; i < values.length; i++) sum += values[i]!;
  return sum / n;
}

/** Cash still free for buys in this reply, in quote units. */
let reserved = 0n;

function buy(state: BarsState, symbol: string, wantUsd: number): OrderInput | null {
  const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
  let amount = BigInt(Math.floor(wantUsd * 1_000_000));
  const free = state.cash - reserved;
  if (amount > free) amount = free;
  const room = state.weightRoom(symbol);
  if (amount > room) amount = room;
  if (amount < minNotional) return null;
  reserved += amount;
  return { side: 'buy', symbol, notional_quote_units: amount, max_slippage_bps: BUY_SLIPPAGE_BPS };
}

function sellPart(state: BarsState, symbol: string, qty: bigint, num: bigint, den: bigint): OrderInput | null {
  let part = (qty * num) / den;
  if (part <= 0n) part = qty;
  if (part > qty) part = qty;
  // A partial sell under the minimum notional becomes a full exit instead.
  const value = state.value(symbol, part);
  if (part < qty && value < BigInt(state.hello.fees.min_notional_quote_units)) part = qty;
  return { side: 'sell', symbol, qty: part, max_slippage_bps: SELL_SLIPPAGE_BPS };
}

await runBars({
  onBatch(state, batch) {
    reserved = 0n;
    const orders: OrderInput[] = [];
    const equityUsd = Number(state.equity) / 1_000_000;
    const budget = equityUsd * BUDGET_SHARE;

    // Record every close first so the market gate sees this batch too.
    const now = new Map<string, number>();
    for (const { symbol, price_scale } of state.hello.symbols) {
      const raw = state.close(symbol);
      if (raw === null) continue;
      const close = Number(raw) / 10 ** price_scale;
      now.set(symbol, close);
      track(symbol).closes.push(close);
    }

    const spy = track('SPYX').closes;
    const marketOk =
      spy.length <= MARKET_BARS || spy[spy.length - 1]! / spy[spy.length - 1 - MARKET_BARS]! - 1 > MARKET_FLOOR;

    for (const { symbol, qty_scale } of state.hello.symbols) {
      const close = now.get(symbol);
      if (close === undefined) continue;
      const t = track(symbol);
      const held = state.positions.get(symbol);

      if (held !== undefined && held.qty > 0n) {
        if (t.stage === 0) {
          // A position this session did not open (should not happen in a
          // fresh replay): adopt it so the exits still protect it.
          t.stage = 1;
          t.entrySeq = batch.seq;
          t.entryClose = close;
          t.peak = close;
        }
        t.peak = Math.max(t.peak, close);
        const avgCost = Number(held.cost) / 1_000_000 / (Number(held.qty) / 10 ** qty_scale);
        const gain = close / avgCost - 1;

        if (t.banked === 0 && gain >= TAKE_PROFITS[0]!) {
          const order = sellPart(state, symbol, held.qty, 34n, 100n);
          if (order) orders.push(order);
          t.banked = 1;
          continue;
        }
        if (t.banked === 1 && gain >= TAKE_PROFITS[1]!) {
          const order = sellPart(state, symbol, held.qty, 1n, 2n);
          if (order) orders.push(order);
          t.banked = 2;
          continue;
        }
        const trailedOut = close < t.peak * (1 - TRAIL);
        const stoppedOut = gain < -HARD_STOP;
        const timedOut = batch.seq - t.entrySeq > MAX_HOLD;
        if (trailedOut || stoppedOut || timedOut) {
          orders.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: SELL_SLIPPAGE_BPS });
          t.stage = 0;
          t.banked = 0;
          t.peak = 0;
          t.cooldownUntil = batch.seq + COOLDOWN;
          continue;
        }
        if (t.stage >= 1 && t.stage <= 2 && close > t.entryClose * (1 + ADD_AT[t.stage - 1]!)) {
          const order = buy(state, symbol, budget * ADD_TRANCHE);
          if (order) {
            orders.push(order);
            t.stage += 1;
          }
        }
        continue;
      }

      // Flat: reset any stale tracking, then look for a breakout.
      if (t.stage !== 0 && batch.seq > t.entrySeq + 1) {
        t.stage = 0;
        t.banked = 0;
        t.peak = 0;
      }
      if (t.stage !== 0 || batch.seq < t.cooldownUntil || !marketOk) continue;
      if (t.closes.length <= LOOKBACK) continue;
      let highest = 0;
      for (let i = t.closes.length - 1 - LOOKBACK; i < t.closes.length - 1; i++) {
        if (t.closes[i]! > highest) highest = t.closes[i]!;
      }
      if (close <= highest) continue;
      if (t.closes.length >= MEAN_BARS && close < mean(t.closes, MEAN_BARS)) continue;
      const order = buy(state, symbol, budget * FIRST_TRANCHE);
      if (order) {
        orders.push(order);
        t.stage = 1;
        t.banked = 0;
        t.entrySeq = batch.seq;
        t.entryClose = close;
        t.peak = close;
      }
    }
    return orders;
  },
});
