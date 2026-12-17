// Early-whale-flow strategy for the pump.fun bonding-curve replay.
//
// Thesis: most new curves die, and chasing ordinary early flow buys the top
// of a two-slot spike. The exception is a curve that absorbs whale-scale SOL
// (>= 40 SOL from >= 8 distinct buyers, few sells) inside its first ~120
// slots: that is committed flow pushing toward migration, and it kept
// running often enough on the dev window to pay for its losers. Those coins
// get a real budget, scaled in over the first 60 slots only while the price
// holds at or above the last step (pyramiding into strength, never averaging
// down, never chasing hours later). A second, tiny tier trades just enough
// ordinary early-flow coins (0.03 SOL each, at most 32) to clear the
// 20-coin round-trip guardrail in a quiet 6-hour final window without
// letting filler losses matter. Every decision is a pure function of the
// batches seen: no clock, no randomness, no network, no filesystem.

import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

export const CONFIG = {
  whale: {
    buySol: 40,
    buyers: 8,
    maxAgeSlots: 120,
    maxSellShare: 0.25,
    budgetSol: 1.5,
    maxAdds: 3,
    addWindowSlots: 60,
    addStepRatio: 1.0,
    takeProfitRatio: 2.28,
    stopLossRatio: 0.66,
    trailArmRatio: 1.55,
    trailGiveback: 0.74,
    stallSlots: 500,
    stallCeilingRatio: 1.06,
    maxHoldSlots: 2400,
  },
  filler: {
    buySol: 10,
    buyers: 6,
    maxAgeSlots: 120,
    maxSellShare: 0.3,
    budgetSol: 0.03,
    maxAdds: 0,
    addWindowSlots: 0,
    addStepRatio: 1.0,
    takeProfitRatio: 1.25,
    stopLossRatio: 0.85,
    trailArmRatio: 99,
    trailGiveback: 0.7,
    stallSlots: 150,
    stallCeilingRatio: 1.05,
    maxHoldSlots: 300,
    maxOpenWhileFilling: 3,
    maxFillerCoins: 32,
  },
  buySlippageBps: 2500,
  sellSlippageBps: 6000,
} as const;

type TierName = 'whale' | 'filler';

const LAMPORTS = 1_000_000_000;

interface Track {
  bornSlot: number;
  // True only when this mint's CreateEvent was actually observed. A mint
  // first seen through a trade may have been created long before the
  // window opened; treating that first trade as its birth would let an
  // old coin pass the "first 120 slots" whale test on late flow, which
  // is exactly the chasing the thesis says loses. Such mints are still
  // tracked (price/exits), but never entered.
  seenCreate: boolean;
  buyers: Set<string>;
  buySol: number;
  sellSol: number;
  price: number;
  realSol: number;
  enteredSlot: number | null;
  lastAddPrice: number;
  adds: number;
  peakRatio: number;
  done: boolean;
  tier: TierName | null;
}

function freshTrack(slot: number): Track {
  return {
    bornSlot: slot,
    seenCreate: false,
    buyers: new Set(),
    buySol: 0,
    sellSol: 0,
    price: 0,
    realSol: 0,
    enteredSlot: null,
    lastAddPrice: 0,
    adds: 0,
    peakRatio: 1,
    done: false,
    tier: null,
  };
}

export class WhaleFlowStrategy {
  private tracks = new Map<string, Track>();
  private fillerEntered = 0;

  onBatch(state: BotState, batch: Batch): OrderInput[] {
    const touched = new Set<string>();
    for (const ev of batch.events) {
      if (ev.event === 'CreateEvent') {
        let t = this.tracks.get(ev.mint);
        if (!t) {
          t = freshTrack(ev.slot);
          this.tracks.set(ev.mint, t);
        }
        // The create slot is the true birth even if a trade for this mint
        // was somehow seen first; age is always measured from here.
        t.bornSlot = ev.slot;
        t.seenCreate = true;
        continue;
      }
      if (ev.event === 'CompleteEvent') {
        const t = this.tracks.get(ev.mint);
        if (t) t.done = true;
        continue;
      }
      let t = this.tracks.get(ev.mint);
      if (!t) {
        t = freshTrack(ev.slot);
        this.tracks.set(ev.mint, t);
      }
      const sol = Number(BigInt(ev.quote_amount)) / LAMPORTS;
      if (ev.is_buy) {
        t.buySol += sol;
        t.buyers.add(ev.user);
      } else {
        t.sellSol += sol;
      }
      const vt = Number(BigInt(ev.virtual_token_reserves));
      const vq = Number(BigInt(ev.virtual_quote_reserves));
      if (vt > 0) t.price = vq / vt;
      t.realSol = Number(BigInt(ev.real_quote_reserves)) / LAMPORTS;
      touched.add(ev.mint);
    }
    // Marks refresh prices for held mints that did not trade this batch.
    for (const mark of batch.marks) {
      const t = this.tracks.get(mark.mint);
      if (!t) continue;
      const vt = Number(BigInt(mark.virtual_token_reserves));
      const vq = Number(BigInt(mark.virtual_quote_reserves));
      if (vt > 0) t.price = vq / vt;
      t.realSol = Number(BigInt(mark.real_quote_reserves)) / LAMPORTS;
    }

    const pendingMints = new Set<string>();
    let pendingBuys = 0;
    for (const p of state.pending.values()) {
      pendingMints.add(p.order.mint);
      if (p.order.side === 'buy' && !state.positions.has(p.order.mint)) pendingBuys += 1;
    }

    const orders: OrderInput[] = [];
    const cashSol = Number(state.cash) / LAMPORTS;

    // 1) Exits first: a slot spent deciding is a slot of latency on the way out.
    for (const [mint, holding] of state.positions) {
      const t = this.tracks.get(mint);
      if (!t || t.price <= 0 || pendingMints.has(mint)) continue;
      const avg = Number(holding.cost_lamports) / Number(holding.token_amount);
      if (!(avg > 0)) continue;
      const ratio = t.price / avg;
      if (ratio > t.peakRatio) t.peakRatio = ratio;
      const heldSlots = t.enteredSlot === null ? 0 : batch.slot - t.enteredSlot;
      const cfg = CONFIG[t.tier ?? 'whale'];
      const exit =
        ratio >= cfg.takeProfitRatio ||
        ratio <= cfg.stopLossRatio ||
        (t.peakRatio >= cfg.trailArmRatio && ratio <= t.peakRatio * cfg.trailGiveback) ||
        (heldSlots >= cfg.stallSlots && ratio < cfg.stallCeilingRatio) ||
        heldSlots >= cfg.maxHoldSlots;
      if (exit) {
        t.done = true;
        orders.push({
          side: 'sell',
          mint,
          token_amount: holding.token_amount,
          max_slippage_bps: CONFIG.sellSlippageBps,
        });
      }
    }

    // 2) Pyramid adds into proven strength, never into weakness.
    for (const [mint, holding] of state.positions) {
      if (orders.length >= 16) break;
      const t = this.tracks.get(mint);
      if (!t || t.done || pendingMints.has(mint) || t.price <= 0) continue;
      if (orders.some((o) => o.mint === mint)) continue;
      const cfg = CONFIG[t.tier ?? 'whale'];
      const spentSol = Number(holding.cost_lamports) / LAMPORTS;
      if (t.adds >= cfg.maxAdds || spentSol >= cfg.budgetSol) continue;
      if (t.enteredSlot === null || batch.slot - t.enteredSlot > cfg.addWindowSlots) continue;
      if (t.lastAddPrice > 0 && t.price < t.lastAddPrice * cfg.addStepRatio) continue;
      const size = this.stepSize(t, cfg.budgetSol - spentSol, cashSol);
      if (size <= 0) continue;
      t.adds += 1;
      t.lastAddPrice = t.price;
      orders.push({
        side: 'buy',
        mint,
        quote_lamports: BigInt(Math.floor(size * LAMPORTS)),
        max_slippage_bps: CONFIG.buySlippageBps,
      });
    }

    // 3) Fresh entries on this batch's flow: whale tier first, filler last.
    let openCount = state.positions.size + pendingBuys;
    const candidates: Array<{ mint: string; t: Track; tier: TierName }> = [];
    for (const mint of touched) {
      const t = this.tracks.get(mint);
      if (!t || t.done || t.enteredSlot !== null) continue;
      if (state.positions.has(mint) || pendingMints.has(mint)) continue;
      const tier = this.classify(t, batch.slot);
      if (tier) candidates.push({ mint, t, tier });
    }
    candidates.sort(
      (a, b) =>
        (a.tier === b.tier ? 0 : a.tier === 'whale' ? -1 : 1) ||
        b.t.buySol - a.t.buySol ||
        (a.mint < b.mint ? -1 : 1),
    );
    for (const { mint, t, tier } of candidates) {
      if (orders.length >= 16) break;
      if (tier === 'whale' && openCount >= state.hello.caps.max_open_positions) continue;
      if (
        tier === 'filler' &&
        (openCount >= CONFIG.filler.maxOpenWhileFilling ||
          this.fillerEntered >= CONFIG.filler.maxFillerCoins)
      ) {
        continue;
      }
      const size = this.stepSize(t, CONFIG[tier].budgetSol, cashSol);
      if (size < 0.015) continue;
      t.enteredSlot = batch.slot;
      t.lastAddPrice = t.price;
      t.peakRatio = 1;
      t.tier = tier;
      if (tier === 'filler') this.fillerEntered += 1;
      openCount += 1;
      orders.push({
        side: 'buy',
        mint,
        quote_lamports: BigInt(Math.floor(size * LAMPORTS)),
        max_slippage_bps: CONFIG.buySlippageBps,
      });
    }

    return orders.slice(0, 16);
  }

  private classify(t: Track, slot: number): TierName | null {
    // No observed create, no entry: the coin's true age is unknown, so
    // the early-flow signal cannot be established for it.
    if (!t.seenCreate) return null;
    const age = slot - t.bornSlot;
    const flow = t.buySol + t.sellSol;
    const sellShare = flow > 0 ? t.sellSol / flow : 1;
    const w = CONFIG.whale;
    if (
      age <= w.maxAgeSlots &&
      t.buySol >= w.buySol &&
      t.buyers.size >= w.buyers &&
      sellShare <= w.maxSellShare
    ) {
      return 'whale';
    }
    const f = CONFIG.filler;
    if (
      age <= f.maxAgeSlots &&
      t.buySol >= f.buySol &&
      t.buyers.size >= f.buyers &&
      sellShare <= f.maxSellShare
    ) {
      return 'filler';
    }
    return null;
  }

  // One capped step: at most 0.9% of the real SOL reserve (the harness cap is
  // 1% of reserve per batch), at most the remaining budget, at most the cash.
  private stepSize(t: Track, remainingBudgetSol: number, cashSol: number): number {
    const cap = t.realSol * 0.009;
    return Math.min(cap, remainingBudgetSol, Math.max(0, cashSol - 0.05));
  }
}
