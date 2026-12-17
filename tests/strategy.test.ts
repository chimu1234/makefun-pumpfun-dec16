// Unit tests for the whale-flow strategy, driven with synthetic batches.
// Run: node --test tests/strategy.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WhaleFlowStrategy, CONFIG } from '../strategy.ts';

const MINT = 'WhaleMint1111111111111111111111111111111111';

function trade(slot, user, sol, isBuy = true, realSol = 45) {
  return {
    event: 'TradeEvent',
    slot,
    mint: MINT,
    user,
    is_buy: isBuy,
    quote_amount: String(Math.round(sol * 1e9)),
    virtual_token_reserves: '800000000000000',
    virtual_quote_reserves: String(Math.round((30 + realSol) * 1e9)),
    real_quote_reserves: String(Math.round(realSol * 1e9)),
  };
}

function batch(slot, events, positions = []) {
  return { type: 'batch', seq: slot, slot, events, marks: [], fills: [], account: { cash_lamports: '10000000000', positions } };
}

function state(positions = new Map()) {
  return {
    hello: { caps: { max_open_positions: 5 } },
    cash: 10_000_000_000n,
    positions,
    pending: new Map(),
  };
}

test('whale flow (>=40 SOL, >=8 buyers, young) triggers a capped buy', () => {
  const s = new WhaleFlowStrategy();
  const events = [{ event: 'CreateEvent', slot: 100, mint: MINT }];
  for (let i = 0; i < 8; i++) events.push(trade(101, `buyer${i}`, 5.5));
  const orders = s.onBatch(state(), batch(101, events));
  assert.equal(orders.length, 1);
  assert.equal(orders[0].side, 'buy');
  // 0.9% of the 45 SOL real reserve, under the 1.5 SOL budget.
  assert.equal(orders[0].quote_lamports, 405_000_000n);
});

test('ordinary early flow only gets the tiny filler size', () => {
  const s = new WhaleFlowStrategy();
  const events = [{ event: 'CreateEvent', slot: 100, mint: MINT }];
  for (let i = 0; i < 6; i++) events.push(trade(101, `buyer${i}`, 2, true, 12));
  const orders = s.onBatch(state(), batch(101, events));
  assert.equal(orders.length, 1);
  assert.equal(orders[0].quote_lamports, BigInt(Math.floor(CONFIG.filler.budgetSol * 1e9)));
});

test('old coins and sell-heavy flow are ignored', () => {
  const s = new WhaleFlowStrategy();
  const events = [{ event: 'CreateEvent', slot: 100, mint: MINT }];
  for (let i = 0; i < 8; i++) events.push(trade(500, `buyer${i}`, 5.5));
  assert.equal(s.onBatch(state(), batch(500, events)).length, 0);

  const s2 = new WhaleFlowStrategy();
  const ev2 = [{ event: 'CreateEvent', slot: 100, mint: MINT }];
  for (let i = 0; i < 8; i++) ev2.push(trade(101, `buyer${i}`, 5.5));
  ev2.push(trade(101, 'dumper', 30, false));
  const orders = s2.onBatch(state(), batch(101, ev2));
  // Sell share 30/74 > 25%: no whale entry (filler also blocked by sells).
  assert.equal(orders.length, 0);
});

test('take-profit exit sells the whole position', () => {
  const s = new WhaleFlowStrategy();
  const events = [{ event: 'CreateEvent', slot: 100, mint: MINT }];
  for (let i = 0; i < 8; i++) events.push(trade(101, `buyer${i}`, 5.5));
  s.onBatch(state(), batch(101, events));
  // Position: 1e12 raw tokens costing 0.4 SOL; mark price now 75/8e14 per raw
  // unit, average cost 0.4/1e12, ratio = 2.34 >= 2.28 take-profit.
  const positions = new Map([[MINT, { token_amount: 1_000_000_000_000n, cost_lamports: 400_000_000n }]]);
  const orders = s.onBatch(state(positions), batch(110, [trade(110, 'someone', 1, true, 45)]));
  assert.equal(orders.length, 1);
  assert.equal(orders[0].side, 'sell');
  assert.equal(orders[0].token_amount, 1_000_000_000_000n);
});

test('whale flow without an observed create is not entered', () => {
  // A coin first seen through trades may predate the window; its true age
  // is unknown, so late whale-scale flow must not pass the early test.
  const s = new WhaleFlowStrategy();
  const events = [];
  for (let i = 0; i < 8; i++) events.push(trade(101, `buyer${i}`, 5.5));
  assert.equal(s.onBatch(state(), batch(101, events)).length, 0);
});

test('deterministic: same batches, same orders', () => {
  const run = () => {
    const s = new WhaleFlowStrategy();
    const events = [{ event: 'CreateEvent', slot: 100, mint: MINT }];
    for (let i = 0; i < 8; i++) events.push(trade(101, `buyer${i}`, 5.5));
    return JSON.stringify(s.onBatch(state(), batch(101, events)), (_, v) => (typeof v === 'bigint' ? String(v) : v));
  };
  assert.equal(run(), run());
});
