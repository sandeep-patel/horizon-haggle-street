// Haggle rules: opening offers, hidden maximums, patience, tells and the five moves.
import * as D from './MarketData';

export interface Shopper {
  id: number; type: number; slot: number; x: number; z: number; tx: number; tz: number;
  state: string; stall: number; wait: number; fav: number; checked: boolean; pf: number;
  home?: number; homeAsk?: number; homeMax?: number; homeIds?: number[]; wantCat?: number; patienceOut?: boolean; returning?: boolean;
}
/**
 * One open haggle. `itemIds` are the stable ids of the items on the table (never
 * positions in the stall's stock, which shift whenever something else sells).
 */
export interface Haggle {
  shopperId: number; type: number; itemIds: number[]; ask: number; offer: number; max: number;
  patience: number; patience0: number; pitches: number; bundle: boolean; pitched: boolean;
  dealPrice: number; tell: string; last: string;
}
export interface StockItem { id: number; c: number; i: number; cost: number; price: number; }
export interface StallLike { stock: StockItem[]; tier: number; rep: number; }

function rnd(a: number, b: number): number { return a + Math.random() * (b - a); }

/** The stock item with this id, if the stall still has it. */
export function findItem(s: StallLike, id: number): StockItem | undefined {
  return s.stock.find((it) => it.id === id);
}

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

/**
 * Opens a haggle: the shopper picks what they want and makes a low opening offer.
 * Items whose id is in `reserved` (promised to someone else) are never picked.
 */
export function newHaggle(sh: Shopper, s: StallLike, reserved?: Set<number>): Haggle | null {
  const avail = reserved && reserved.size ? s.stock.filter((x) => !reserved.has(x.id)) : s.stock;
  if (!avail.length) return null;
  const value = (x: StockItem): number => D.itemValue(x.c, x.i);
  let it = avail[Math.floor(Math.random() * avail.length)];
  if (sh.type === 1) {
    const favs = avail.filter((x) => x.c === sh.fav);
    it = (favs.length ? favs : avail).slice().sort((a, b) => value(b) - value(a))[0];
  }
  if (sh.type === 2 || sh.type === 0) it = avail.slice().sort((a, b) => value(a) - value(b))[0];
  const max = hiddenMax(sh.type, it, sh.fav, s.tier);
  const t = D.SHOPPERS[Math.min(sh.type, 4)];
  const p0 = sh.type === 2 ? 3 : Math.round(rnd(t.patienceMin, t.patienceMax + 0.49));
  const offer = sh.type === 2 ? Math.min(2, D.STUDENT_COINS) : Math.max(1, Math.round(max * t.open));
  return {shopperId: sh.id, type: sh.type, itemIds: [it.id], ask: it.price, offer, max, patience: p0, patience0: p0,
    pitches: 0, bundle: false, pitched: false, dealPrice: 0, tell: tellFor(1),
    last: sh.type === 2 ? 'Has exactly ' + D.STUDENT_COINS + ' coins: take their offer or let them go' : 'opens at ' + offer};
}

/**
 * Applies one move. Returns 'deal', 'walk' (player walked away), 'out' (patience gone) or 'go' (keep haggling).
 * Items whose id is in `reserved` cannot be added to a bundle.
 */
export function applyMove(h: Haggle, move: string, s: StallLike, reserved?: Set<number>): string {
  const t = D.SHOPPERS[Math.min(h.type, 4)];
  if (move === 'accept') { h.dealPrice = h.offer; h.last = 'You took ' + h.offer; return 'deal'; }
  if (move === 'walk') { h.last = 'You walked away'; return 'walk'; }
  if (move === 'drop') {
    const it = findItem(s, h.itemIds[0]);
    const step = Math.max(1, Math.round((it ? D.itemValue(it.c, it.i) : h.ask) * 0.12));
    h.ask = Math.max(h.offer, h.ask - step);
    h.last = 'You drop to ' + h.ask;
  } else if (move === 'bundle') {
    const extra = s.stock.filter((x) => !h.itemIds.includes(x.id) && !(reserved && reserved.has(x.id))).sort((a, b) => a.price - b.price)[0];
    if (!extra) { h.last = 'Nothing else to bundle'; return 'go'; }
    h.itemIds.push(extra.id);
    h.bundle = true;
    const v2 = D.itemValue(extra.c, extra.i);
    h.ask += Math.round(extra.price * 0.8);
    h.max += h.type === 2 ? 0 : Math.round(v2 * t.bundle * rnd(0.9, 1.1));
    if (h.type === 4) h.offer = Math.round(h.offer + v2 * 0.6); // the reseller loves a bundle
    h.last = 'Bundle: ' + D.itemName(extra.c, extra.i) + ' for ' + h.ask;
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
  if (h.type === 2) {
    // the Broke Student scrapes together their last coin, and that is all there is
    h.offer = Math.min(D.STUDENT_COINS, h.offer + 1);
    h.last += ' / they offer ' + h.offer;
    return 'go';
  }
  // A price they think is silly gets no counter-offer at all: drop it, pitch them, or take what is on the table.
  if (h.ask > h.max * D.HAGGLE_RANGE) {
    h.last += ' / too dear for them - they will not budge';
    return 'go';
  }
  // Otherwise they come up toward their hidden maximum: most when you give ground, least when you stand firm.
  const raise = move === 'drop' ? D.RAISE_DROP : move === 'hold' ? D.RAISE_HOLD : D.RAISE_OTHER;
  h.offer = Math.min(h.max, Math.round(h.offer + (h.max - h.offer) * raise));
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
