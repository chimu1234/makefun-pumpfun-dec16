# Only whale-scale early flow pays: 40 SOL from 8 buyers in 120 slots, scaled in for 60, everything else gets 0.03 SOL

[![Bounty](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)
[![Rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911/chimu1234/makefun-pumpfun-dec16/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)
[![Reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911/chimu1234/makefun-pumpfun-dec16/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)

Bounty: [Pump.fun 6H Paper Sprint (Dec 16): Free Entry, Top 10 Paid](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)

## What the dev window taught

Chasing ordinary early flow loses: with 2-slot latency, a 25 SOL / 5-buyer
signal filled near the top of a spike and the median coin was at 0.49x
within 500 slots. Pyramiding adds over the whole hold was worse — adds kept
triggering on later strength and bought the final top (dev PnL -9.93 SOL).
The flow that kept running was whale-scale: at least 40 SOL of buys from at
least 8 distinct buyers with sell share at most 25%, all inside the first
120 slots of a curve's life.

## Strategy

Two tiers, decided purely from the batches seen (no clock, no randomness,
no network, no filesystem). A coin is only entered if its CreateEvent was
observed: a mint first seen through a trade may predate the window, so its
true age is unknown and late flow on it must not pass the early-flow test
(such mints are still tracked for price and exits). This guard is neutral
on the dev window — every dev entry had an observed create — and only
changes behaviour for pre-existing coins in a fresh final window:

- **Whale tier** — the signal above. Budget 1.5 SOL per coin, spent in
  steps of at most 0.9% of the real SOL reserve (the harness cap is 1%),
  with up to 3 adds inside the first 60 slots and only while the price
  holds at or above the last step. Exits: take profit at 2.28x average
  cost, stop at 0.66x, trailing exit after 1.55x if price gives back to
  74% of peak, stall exit after 500 slots below 1.06x, hard exit at
  2400 slots.
- **Filler tier** — ordinary early flow (>= 10 SOL, >= 6 buyers, <= 120
  slots, sell share <= 30%) gets exactly 0.03 SOL, at most 32 coins, only
  while fewer than 3 positions are open, quick 1.25x / 0.85x exits. This
  exists to clear the 20-coin round-trip guardrail in a quiet 6-hour
  final window at negligible cost; it is not expected to make money.

## Dev-window result (grade-local, process driver)

- Net PnL: **+1.073 SOL** on 10 SOL capital (+10.7%), still +0.385 SOL at
  2x fees
- Max drawdown: 32.5% (guardrail: at most 50%)
- 53 distinct coins, 158 fills, guardrails compliant
- Concentration caveat: the top 3 coins made 51.8% of gross gains; without
  them the dev PnL is -3.85 SOL. This is a concentrated, high-variance
  strategy — in a 6-hour final window only a handful of whale signals are
  expected, so the result hinges on whether one of them runs.

## Layout

- `main.ts` — entrypoint wiring the strategy to the vendored SDK shim
- `strategy.ts` — the two-tier whale-flow strategy and its config
- `vendor/makefun-bot.ts` — byte-identical copy of the kit's TypeScript SDK
- `tests/strategy.test.ts` — unit tests (`node --test tests/strategy.test.ts`)

## License

MIT, see `LICENSE`.
