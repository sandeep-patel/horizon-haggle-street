// Haggle rules: opening offers, hidden maximums, patience, tells and the five moves.
import * as D from './MarketData';

export interface Shopper {
  id: number; type: number; slot: number; x: number; z: number; tx: number; tz: number;
  state: string; stall: number; wait: number; fav: number; checked: boolean; pf: number;
  home?: number; homeAsk?: number; homeMax?: number; wantCat?: number; patienceOut?: boolean; returning?: boolean;
}
export interface Haggle {
  shopperId: number; type: number; slots: number[]; ask: number; offer: number; max: number;
  patience: number; patience0: number; pitches: number; bundle: boolean; pitched: boolean;
  dealPrice: number; tell: string; last: string;
}
interface StockItem { c: number; i: number; cost: number; price: number; }
interface StallLike { stock: StockItem[]; tier: number; rep: number; }

function rnd(a: number, b: number): number { return a + Math.random() * (b - a); }

/** Shopper's tell for how much patience is left (shown over their head and in the haggle panel). */
export function tellFor(pf: number): string {
  if (pf > 0.75) return 'Keen';
  if (pf > 0.5) return 'Checking watch';
  if (pf > 0.25) return 'Tapping foot';
  return 'About to leave!';
}

/** Hidden maximum a shopper would pay for one item. */
export function hiddenMax(type: number, it: StockItem, fav: number, tier: number): number {
  const v = D.itemValue(it.c, it.i);
  if (type === 2) return D.STUDENT_COINS; // the Broke Student has exactly 3 coins
  if (type === 5) return v * D.VIP_MUL;
  const t = D.SHOPPERS[type];
  let mul = t.maxMul;
  if (type === 1 && it.c === fav) mul = D.COLLECTOR_FAV_MUL;
  return Math.max(2, Math.round(v * mul * rnd(0.88, 1.12) * (1 + tier * 0.03)));
}

/** Opens a haggle: the shopper picks what they want and makes a low opening offer. */
export function newHaggle(sh: Shopper, s: StallLike): Haggle | null {
  if (!s.stock.length) return null;
  let slot = Math.floor(Math.random() * s.stock.length);
  const byValue = s.stock.map((it, k) => ({k, v: D.itemValue(it.c, it.i)}));
  if (sh.type === 1) { const f = byValue.filter((o) => s.stock[o.k].c === sh.fav).sort((a, b) => b.v - a.v); slot = f.length ? f[0].k : byValue.sort((a, b) => b.v - a.v)[0].k; }
  if (sh.type === 2 || sh.type === 0) slot = byValue.sort((a, b) => a.v - b.v)[0].k;
  const it = s.stock[slot];
  const max = hiddenMax(sh.type, it, sh.fav, s.tier);
  const t = D.SHOPPERS[Math.min(sh.type, 4)];
  const p0 = sh.type === 2 ? 3 : Math.round(rnd(t.patienceMin, t.patienceMax + 0.49));
  const offer = sh.type === 2 ? Math.min(2, D.STUDENT_COINS) : Math.max(1, Math.round(max * t.open));
  return {shopperId: sh.id, type: sh.type, slots: [slot], ask: it.price, offer, max, patience: p0, patience0: p0,
    pitches: 0, bundle: false, pitched: false, dealPrice: 0, tell: tellFor(1), last: 'opens at ' + offer};
}

/** Applies one move. Returns 'deal', 'walk' (player walked away), 'out' (patience gone) or 'go' (keep haggling). */
export function applyMove(h: Haggle, move: string, s: StallLike): string {
  const t = D.SHOPPERS[Math.min(h.type, 4)];
  if (move === 'accept') { h.dealPrice = h.offer; h.last = 'You took ' + h.offer; return 'deal'; }
  if (move === 'walk') { h.last = 'You walked away'; return 'walk'; }
  if (move === 'drop') {
    const it = s.stock[h.slots[0]];
    const step = Math.max(1, Math.round((it ? D.itemValue(it.c, it.i) : h.ask) * 0.12));
    h.ask = Math.max(h.offer, h.ask - step);
    h.last = 'You drop to ' + h.ask;
  } else if (move === 'bundle') {
    const extra = s.stock.map((it, k) => ({it, k})).filter((o) => !h.slots.includes(o.k)).sort((a, b) => a.it.price - b.it.price)[0];
    if (!extra) { h.last = 'Nothing else to bundle'; return 'go'; }
    h.slots.push(extra.k);
    h.bundle = true;
    const v2 = D.itemValue(extra.it.c, extra.it.i);
    h.ask += Math.round(extra.it.price * 0.8);
    h.max += h.type === 2 ? 0 : Math.round(v2 * t.bundle * rnd(0.9, 1.1));
    if (h.type === 4) h.offer = Math.round(h.offer + v2 * 0.6); // the reseller loves a bundle
    h.last = 'Bundle: ' + D.itemName(extra.it.c, extra.it.i) + ' for ' + h.ask;
  } else if (move === 'pitch') {
    h.pitches++;
    if (h.pitches <= 2 && h.type !== 2) {
      h.max = Math.round(h.max * (1 + (h.type === 5 ? 0.1 : t.pitch)));
      h.pitched = true;
      h.last = h.type === 3 || h.type === 1 ? 'They love the story!' : 'They nod politely';
    } else {
      h.patience -= 1; // pitching again only annoys
      h.last = h.type === 2 ? 'Still only 3 coins' : 'They have heard enough';
    }
  } else {
    h.last = 'You hold at ' + h.ask;
  }
  h.patience -= 1;
  const pf = Math.max(0, h.patience / h.patience0);
  h.tell = tellFor(pf);
  // shopper accepts if the ask fits, more readily as patience runs out
  const accF = 0.86 + 0.14 * (1 - pf);
  if (h.ask <= h.offer || h.ask <= h.max * accF) { h.dealPrice = h.ask; h.last += ' - deal!'; return 'deal'; }
  if (h.patience <= 0) { h.last = 'Out of patience'; return 'out'; }
  // shopper raises their offer toward their hidden maximum
  const raise = move === 'hold' ? 0.4 : move === 'drop' ? 0.25 : 0.3;
  h.offer = Math.min(h.max, Math.round(h.offer + (h.max - h.offer) * raise + (move === 'hold' ? 1 : 0)));
  if (h.type === 2) h.offer = Math.min(D.STUDENT_COINS, h.offer + 1);
  h.last += ' / they offer ' + h.offer;
  return 'go';
}

/** Bots answer a shopper in one go: sell at the sticker price, or after one drop, or let them walk. */
export function botResolve(h: Haggle): {deal: boolean; price: number} {
  if (h.ask <= h.max) return {deal: true, price: h.ask};
  const dropped = Math.round(h.ask * 0.85);
  if (dropped <= h.max) { h.ask = dropped; return {deal: true, price: dropped}; }
  return {deal: false, price: 0};
}
