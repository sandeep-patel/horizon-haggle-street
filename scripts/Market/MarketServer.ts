// Haggle Street server: owns the shared market day (phases, clock, stalls,
// shoppers, haggles, VIP, bots, quests) and broadcasts it to every client.
import {
  Component, component, property, subscribe, ExecuteOn, EventService, NetworkingService,
  OnEntityStartEvent, OnWorldUpdateEvent, OnPlayerCreateEvent, OnPlayerDestroyEvent, LeaderboardsService, PlayerVariablesService,
} from 'meta/worlds';
import type {Entity, Maybe, OnWorldUpdateEventPayload, OnPlayerCreateEventPayload, OnPlayerDestroyEventPayload} from 'meta/worlds';
import * as D from './MarketData';
import {MarketStateEvent, MarketStatePayload, MarketPrivateEvent, MarketPrivatePayload, MarketActionEvent, MarketActionPayload, MarketFxEvent, MarketFxPayload} from './MarketNet';
import {newHaggle, applyMove, botResolve, findItem} from './HaggleRules';
import type {Haggle, Shopper, StockItem} from './HaggleRules';

// ---- tuning
const BROADCAST_EVERY = 0.2;
const SPAWN_EVERY = 3.2;
const WALK_SPEED = 1.7;
const WAIT_FOR_TAP = 14;
const BOT_HAGGLE_DELAY = 2.6;
const VIP_AT_LEFT = 0.55; // fraction of trading left when the VIP arrives
const VIP_WINDOW = 18;
const GATE_Z = -29;
const EXIT_Z = 22;
const LEADERBOARD = 'weekly_street';
/** Shortest gap between two writes of one player's save (the backend allows 3 a second per variable). */
const SAVE_MIN_INTERVAL_MS = 1000;
/** Wait before retrying a failed write. */
const SAVE_RETRY_MS = 3000;
/** A read that has not answered by now is treated as failed, so a player is never left unable to buy. */
const SAVE_LOAD_TIMEOUT_MS = 8000;
/** Bot stalls show the whole tier ladder along the street. */
const BOT_TIERS = [1, 3, 0, 2, 4, 2, 1, 3];
const BOT_NAMES = ['Mabel', 'Ozzie', 'Priya', 'Dez', 'Juno', 'Bart', 'Lola', 'Kit'];
/** The haggle moves a client may send. */
const MOVES = ['accept', 'hold', 'drop', 'bundle', 'pitch', 'walk'];

/** One item on a stall. `id` is unique for the session and is how haggles and VIP bids refer to it. */
export type Item = StockItem;
/** A crate on the delivery truck: not owned by anyone yet, so it has no id. */
interface Offer { c: number; i: number; cost: number; price: number; }
export interface Quest { k: string; p: number; done: boolean; }
export interface Deal { name: string; shopper: string; price: number; value: number; profit: number; }
/**
 * Where a player's saved progress stands. Nothing is written until the saved value has
 * been read (`loaded`), so a slow read can never overwrite progress with a new player's
 * defaults; if the read fails the session is played without saving at all (`disabled`).
 */
export interface SaveState { loaded: boolean; disabled: boolean; dirty: boolean; writing: boolean; nextWriteAt: number; left: boolean; askedAt: number; }
export interface Stall {
  owner: Maybe<Entity>; key: string; bot: boolean; name: string;
  coins: number; rep: number; tier: number; decor: number;
  stock: Item[]; bought: number; startCoins: number; dayRep: number; sold: number; fair: number;
  quests: Quest[]; book: Set<number>; best: Deal | null; haggle: Haggle | null; finds: string[];
  /** Id of the item pitched to the VIP, or -1. */
  vipBid: number;
  save: SaveState;
}

function rnd(a: number, b: number): number { return a + Math.random() * (b - a); }
function pickWeighted<T>(arr: T[], w: (t: T) => number): T | null {
  let sum = 0; for (const a of arr) sum += Math.max(0, w(a));
  if (sum <= 0) return null;
  let r = Math.random() * sum;
  for (const a of arr) { r -= Math.max(0, w(a)); if (r <= 0) return a; }
  return arr[arr.length - 1];
}

@component()
export class MarketServer extends Component {
  /** Multiplies every frame's time; 3 speeds up test runs. */
  @property() public timeScale: number = 1;

  private isServer = false;
  private stalls: Stall[] = [];
  private shoppers: Shopper[] = [];
  private nextShopperId = 1;
  private nextItemId = 1;
  private phase = 0;
  private timeLeft = D.PHASE_SECONDS[0];
  private day = 1;
  private offers: Offer[] = [];
  private spawnTimer = 0;
  private sendTimer = 0;
  private privTimer = 0;
  private auto = false;
  private vip = {state: 0, t: 0, winner: -1, bids: [] as number[]}; // 0 none yet, 1 bidding, 2 walking, 3 done
  private botTimers: number[] = [];
  private board = '';
  private weekly = new Map<string, number>();
  private week = D.weekNumber(Date.now());

  @subscribe(OnEntityStartEvent, {execution: ExecuteOn.Everywhere})
  onStart(): void {
    this.isServer = NetworkingService.get().isServerContext();
    if (!this.isServer) return;
    for (let i = 0; i < D.STALL_COUNT; i++) this.stalls.push(this.makeStall(i, null));
    this.startPhase(0);
    console.log('[market] server started, 8 stalls');
  }

  private makeStall(i: number, owner: Maybe<Entity>): Stall {
    const s: Stall = {
      owner, key: owner ? owner.toString() : '', bot: owner == null, name: owner ? 'Trader ' + (i + 1) : BOT_NAMES[i] + ' (bot)',
      coins: D.START_COINS, rep: 0, tier: owner ? 0 : BOT_TIERS[i], decor: 0, stock: [], bought: 0, startCoins: D.START_COINS,
      dayRep: 0, sold: 0, fair: 0, quests: [], book: new Set(), best: null, haggle: null, vipBid: -1, finds: [],
      save: {loaded: false, disabled: false, dirty: false, writing: false, nextWriteAt: 0, left: false, askedAt: Date.now()},
    };
    if (s.bot) s.rep = D.TIER_REP[s.tier];
    s.quests = this.drawQuests();
    return s;
  }

  private drawQuests(): Quest[] {
    const pool = D.QUESTS.slice();
    const out: Quest[] = [];
    while (out.length < 3 && pool.length) out.push({k: pool.splice(Math.floor(Math.random() * pool.length), 1)[0].key, p: 0, done: false});
    return out;
  }

  // ---------------- players
  @subscribe(OnPlayerCreateEvent, {execution: ExecuteOn.Everywhere})
  onPlayerCreate(p: OnPlayerCreateEventPayload): void {
    if (!this.isServer) return;
    this.claimStall(p.entity);
  }

  private claimStall(player: Maybe<Entity>): void {
    if (player == null) return;
    if (this.stallOf(player) >= 0) return;
    const idx = this.stalls.findIndex((s) => s.bot);
    if (idx < 0) return;
    const old = this.stalls[idx];
    const s = this.makeStall(idx, player);
    s.stock = old.stock.map((it) => ({...it})); // keep what the bot left on the table
    this.stalls[idx] = s;
    console.log('[market] player took stall ' + idx);
    this.loadSave(s);
    if (this.auto && this.humans() > 1) this.stopAutoplay(); // the demo must never run over someone else's game
    this.sendPrivate(idx);
  }

  @subscribe(OnPlayerDestroyEvent, {execution: ExecuteOn.Everywhere})
  onPlayerDestroy(p: OnPlayerDestroyEventPayload): void {
    if (!this.isServer) return;
    const idx = this.stallOf(p.entity);
    if (idx < 0) return;
    const s = this.stalls[idx];
    if (s.haggle) {
      // do not leave their shopper frozen mid-haggle in front of the stall
      const waiting = this.shoppers.find((x) => x.id === s.haggle!.shopperId);
      if (waiting) this.leave(waiting);
    }
    // A fresh bot takes over the stall and whatever is on the table.
    const bot = this.makeStall(idx, null);
    bot.stock = s.stock;
    this.stalls[idx] = bot;
    // The leaver's unsold stock is counted back at cost, then their progress is saved one last time.
    s.coins += this.stockCost(s);
    s.stock = []; s.haggle = null; s.save.left = true;
    if (s.save.loaded) { s.save.dirty = true; this.trySave(s, true); }
    console.log('[market] stall ' + idx + ' back to a bot');
  }

  // ---------------- saved progress
  private stockCost(s: Stall): number { let c = 0; for (const it of s.stock) c += it.cost; return c; }

  /** Reads the player's saved progress and applies it to the stall they just took. */
  private loadSave(s: Stall): void {
    const owner = s.owner;
    if (owner == null) return;
    PlayerVariablesService.get()
      .fetchVariable<D.SaveData>(owner, D.SAVE_VARIABLE)
      .then((raw) => {
        if (s.save.left || s.save.loaded) return; // they left before it arrived, or it arrived after the timeout
        const saved = D.readSave(raw);
        if (saved) this.applySave(s, saved);
        s.save.loaded = true;
        this.ensureFloat(s);
        const idx = this.stalls.indexOf(s);
        if (idx >= 0) this.sendPrivate(idx);
      })
      .catch((error: unknown) => {
        console.warn('[market] could not read saved progress; this session is played without saving', error);
        s.save.loaded = true; s.save.disabled = true;
      });
  }

  /** Gives up on a read that never answered: the player plays on from the defaults and nothing is written. */
  private checkLoadTimeout(s: Stall): void {
    if (s.save.loaded || Date.now() - s.save.askedAt < SAVE_LOAD_TIMEOUT_MS) return;
    console.warn('[market] saved progress did not load in time; this session is played without saving');
    s.save.loaded = true; s.save.disabled = true;
  }

  /** Spending is held back until the save has loaded, so only what was earned in that moment is added on top. */
  private applySave(s: Stall, saved: D.SaveData): void {
    const earned = Math.max(0, s.coins - D.START_COINS);
    s.coins = saved.coins + earned;
    s.startCoins = s.coins;
    s.rep = saved.rep + s.rep;
    s.tier = Math.max(s.tier, saved.tier);
    s.decor = Math.max(s.decor, saved.decor);
    for (const id of D.decodeBook(saved.book)) s.book.add(id);
    if (saved.week === D.weekNumber(Date.now())) this.weekly.set(s.key, saved.weekTotal);
    console.log('[market] loaded saved progress: ' + s.coins + ' coins, ' + s.rep + ' rep, tier ' + s.tier);
  }

  private snapshot(s: Stall): D.SaveData {
    return {v: D.SAVE_VERSION, coins: s.coins + this.stockCost(s), rep: s.rep, tier: s.tier, decor: s.decor,
      book: D.encodeBook(s.book), week: D.weekNumber(Date.now()), weekTotal: this.weekly.get(s.key) ?? 0};
  }

  /** Writes the stall's progress if it changed. One write at a time per player; a failed write is retried. */
  private trySave(s: Stall, now = false): void {
    const sv = s.save;
    const owner = s.owner;
    if (owner == null || s.bot || !sv.loaded || sv.disabled || !sv.dirty || sv.writing) return;
    if (!now && Date.now() < sv.nextWriteAt) return;
    sv.writing = true; sv.dirty = false;
    PlayerVariablesService.get()
      .setVariable(owner, D.SAVE_VARIABLE, this.snapshot(s))
      .then(() => {
        sv.writing = false; sv.nextWriteAt = Date.now() + SAVE_MIN_INTERVAL_MS;
        if (sv.left && sv.dirty) this.trySave(s, true); // something changed while that write was in flight
      })
      .catch((error: unknown) => {
        sv.writing = false; sv.nextWriteAt = Date.now() + SAVE_RETRY_MS;
        if (sv.left) { console.warn('[market] could not save a leaving player\'s progress', error); return; }
        sv.dirty = true;
        console.warn('[market] could not save progress; retrying', error);
      });
  }

  /** Nobody is left unable to play: an empty stall that cannot afford to restock gets a small float. */
  private ensureFloat(s: Stall): void {
    if (s.bot || !s.save.loaded || s.stock.length > 0 || s.coins >= D.STALL_FLOAT) return;
    s.coins = D.STALL_FLOAT;
    s.save.dirty = true;
  }

  private humans(): number { return this.stalls.filter((s) => !s.bot).length; }

  private stallOf(player: Maybe<Entity>): number {
    if (player == null) return -1;
    const k = player.toString();
    return this.stalls.findIndex((s) => !s.bot && s.key === k);
  }

  // ---------------- phases
  private phaseSeconds(p: number): number { return (this.auto ? D.AUTOPLAY_PHASE_SECONDS : D.PHASE_SECONDS)[p]; }

  private startPhase(p: number): void {
    this.phase = p;
    this.timeLeft = this.phaseSeconds(p);
    if (p === 0) {
      this.offers = [];
      for (let k = 0; k < D.OFFER_COUNT; k++) {
        const c = Math.floor(Math.random() * 6);
        const i = Math.min(19, Math.floor(Math.pow(Math.random(), 1.8) * 20));
        this.offers.push({c, i, cost: D.wholesale(c, i), price: D.itemValue(c, i)});
      }
      for (const s of this.stalls) {
        this.ensureFloat(s);
        s.bought = 0; s.startCoins = s.coins; s.dayRep = 0; s.sold = 0; s.fair = 0; s.best = null; s.haggle = null; s.vipBid = -1; s.finds = [];
        if (this.day > 1) s.quests = this.drawQuests();
      }
      this.botTimers = this.stalls.map(() => rnd(1, 4));
      this.vip = {state: 0, t: 0, winner: -1, bids: []};
    }
    if (p === 1) for (const s of this.stalls) if (s.bot) for (const it of s.stock) it.price = Math.round(D.itemValue(it.c, it.i) * rnd(1.0, 1.3));
    if (p === 3) {
      this.postScores();
      for (const sh of this.shoppers) if (sh.state !== 'leave') this.leave(sh);
      for (const s of this.stalls) { s.haggle = null; if (!s.bot) s.save.dirty = true; } // the day's result is worth saving
    }
    this.fx({k: 'phase', p});
    console.log('[market] day ' + this.day + ' phase ' + D.PHASE_NAMES[p]);
  }

  @subscribe(OnWorldUpdateEvent, {execution: ExecuteOn.Everywhere})
  onUpdate(e: OnWorldUpdateEventPayload): void {
    if (!this.isServer) return;
    const dt = Math.min(0.1, e.deltaTime) * this.timeScale;
    if (!(this.auto && this.phase === 3 && this.timeLeft <= 0)) this.timeLeft -= dt;
    if (this.phase === 0) this.botBuy(dt);
    if (this.phase === 2) this.trading(dt);
    this.moveShoppers(dt);
    if (this.timeLeft <= 0 && !(this.auto && this.phase === 3)) {
      if (this.phase === 3) {
        if (this.auto) { this.timeLeft = 0; } else { this.day++; this.startPhase(0); }
      } else {
        this.startPhase(this.phase + 1);
      }
    }
    this.sendTimer -= dt;
    if (this.sendTimer <= 0) { this.sendTimer = BROADCAST_EVERY; this.broadcast(); }
    this.privTimer -= dt;
    if (this.privTimer <= 0) {
      this.privTimer = 0.5;
      for (let i = 0; i < this.stalls.length; i++) if (!this.stalls[i].bot) { this.checkLoadTimeout(this.stalls[i]); this.sendPrivate(i); this.trySave(this.stalls[i]); }
    }
  }

  // ---------------- delivery
  private buy(s: Stall, k: number): boolean {
    const o = this.offers[k];
    if (!o || s.bought >= D.MAX_STOCK || s.stock.length >= D.MAX_STOCK || s.coins < o.cost) return false;
    s.coins -= o.cost; s.bought++;
    s.stock.push({id: this.nextItemId++, c: o.c, i: o.i, cost: o.cost, price: Math.round(D.itemValue(o.c, o.i) * 1.1)});
    this.addToBook(s, o.c, o.i);
    return true;
  }
  private addToBook(s: Stall, c: number, i: number): void {
    const id = c * 20 + i;
    if (!s.book.has(id)) { s.book.add(id); s.finds.unshift(D.itemName(c, i)); if (s.finds.length > 4) s.finds.pop(); }
  }
  private botBuy(dt: number): void {
    this.stalls.forEach((s, idx) => {
      if (!s.bot) return;
      this.botTimers[idx] -= dt;
      if (this.botTimers[idx] > 0 || s.stock.length >= 5) return;
      this.botTimers[idx] = rnd(1.5, 4);
      this.buy(s, Math.floor(Math.random() * this.offers.length));
    });
  }

  // ---------------- trading
  private trading(dt: number): void {
    this.spawnTimer -= dt;
    const active = this.shoppers.filter((s) => s.type < 5).length;
    if (this.spawnTimer <= 0 && active < 16) {
      this.spawnTimer = SPAWN_EVERY * (this.auto ? 0.4 : 1) * rnd(0.6, 1.3);
      this.spawnShopper();
    }
    const total = this.phaseSeconds(2);
    if (this.vip.state === 0 && this.timeLeft < total * VIP_AT_LEFT) {
      this.vip.state = 1; this.vip.t = this.auto ? 8 : VIP_WINDOW;
      this.spawnShopper(5);
      this.fx({k: 'vip'});
      for (const s of this.stalls) if (s.bot) this.vipBid(s);
    }
    if (this.vip.state === 1) {
      this.vip.t -= dt;
      if (this.vip.t <= 0) this.resolveVip();
    }
    // bots answer shoppers waiting at their stall
    for (const sh of this.shoppers) {
      if (sh.state !== 'wait') continue;
      sh.wait -= dt;
      const s = this.stalls[sh.stall];
      if (s.bot && sh.wait < WAIT_FOR_TAP - BOT_HAGGLE_DELAY) {
        const h = newHaggle(sh, s, this.reserved(sh.stall));
        if (!h) { this.leave(sh); continue; }
        const r = botResolve(h);
        if (r.deal) this.closeDeal(sh.stall, h, r.price, false); else this.walkAway(sh, h, false);
      } else if (sh.wait <= 0) {
        this.leave(sh);
      }
    }
  }

  private spawnShopper(type = -1): void {
    if (type < 0) {
      const t = pickWeighted(D.SHOPPERS.map((x, k) => k), (k) => D.SHOPPERS[k].weight * (this.shoppers.filter((s) => s.type === k).length < D.POOL_PER_TYPE ? 1 : 0));
      if (t == null) return;
      type = t;
    }
    const sh: Shopper = {
      id: this.nextShopperId++, type, x: rnd(-1.2, 1.2), z: type === 5 || Math.random() < 0.55 ? GATE_Z + 1 : EXIT_Z - 1, tx: 0, tz: EXIT_Z, state: 'walk', stall: -1, wait: 0,
      fav: Math.floor(Math.random() * 6), checked: false, pf: 1, slot: this.poolSlot(type),
    };
    if (sh.slot < 0) return;
    if (type < 5) this.chooseStall(sh);
    this.shoppers.push(sh);
  }
  private poolSlot(type: number): number {
    const used = new Set(this.shoppers.filter((s) => s.type === type).map((s) => s.slot));
    const n = type === 5 ? 1 : D.POOL_PER_TYPE;
    for (let k = 0; k < n; k++) if (!used.has(k)) return k;
    return -1;
  }
  private chooseStall(sh: Shopper): void {
    const busy = new Set(this.shoppers.filter((s) => s !== sh && s.stall >= 0 && s.state !== 'leave').map((s) => s.stall));
    const ids = this.stalls.map((_, k) => k).filter((k) => !busy.has(k) && this.stalls[k].stock.length > 0);
    const k = pickWeighted(ids, (k) => {
      const s = this.stalls[k];
      let w = D.TIER_PULL[s.tier] * (1 + s.rep / 120);
      if (sh.type === 1 && s.stock.some((it) => it.c === sh.fav)) w *= 3;
      if (!s.bot) w *= this.auto ? 4 : 1.8; // keep real players busy
      return w;
    });
    if (k == null) { sh.tx = rnd(-1, 1); sh.tz = sh.z > -8 ? GATE_Z - 4 : EXIT_Z; sh.stall = -1; return; }
    sh.stall = k;
    const p = D.stallPos(k);
    sh.tx = p.x > 0 ? 3.9 : -3.9; sh.tz = p.z + 0.2;
  }

  private moveShoppers(dt: number): void {
    for (const sh of this.shoppers) {
      if (sh.state === 'wait' || sh.state === 'haggle') continue;
      const dx = sh.tx - sh.x, dz = sh.tz - sh.z;
      const d = Math.sqrt(dx * dx + dz * dz);
      const step = WALK_SPEED * (this.auto ? 1.5 : 1) * (sh.type === 0 ? 0.75 : sh.type === 5 ? 0.9 : 1) * dt;
      if (d > step) {
        // walk the lane first, then step across to the stall
        const lane = sh.stall >= 0 && Math.abs(dz) > 1.2 ? 0 : 1;
        const tx = lane ? sh.tx : Math.max(-1.6, Math.min(1.6, sh.x));
        const ddx = tx - sh.x;
        const L = Math.sqrt(ddx * ddx + dz * dz) || 1;
        sh.x += (ddx / L) * step; sh.z += (dz / L) * step;
        continue;
      }
      sh.x = sh.tx; sh.z = sh.tz;
      if (sh.state === 'walk' && sh.stall >= 0) {
        if (sh.type === 5) { this.vipBuy(sh); continue; }
        if (this.phase !== 2) { this.leave(sh); continue; }
        sh.state = 'wait'; sh.wait = WAIT_FOR_TAP;
      } else if (sh.state === 'check') {
        this.afterCheck(sh);
      } else if (sh.state === 'walk' && sh.type === 5 && this.vip.state <= 1) {
        // VIP strolls in the middle of the street while stalls compete
        sh.tx = rnd(-1, 1); sh.tz = rnd(-16, 4);
      } else {
        sh.state = 'gone';
      }
    }
    this.shoppers = this.shoppers.filter((s) => s.state !== 'gone');
  }

  private leave(sh: Shopper): void {
    // head out by the nearer end of the street
    sh.state = 'leave'; sh.stall = -1; sh.tx = rnd(-1.4, 1.4); sh.tz = sh.z > -8 ? EXIT_Z : GATE_Z - 4;
  }

  // ---------------- haggling
  /** Item ids at this stall that are spoken for: on the table in the open haggle, or promised to the VIP. */
  private reserved(si: number): Set<number> {
    const s = this.stalls[si];
    const out = new Set<number>(s.haggle ? s.haggle.itemIds : []);
    if (this.vip.state === 2 && this.vip.winner === si && s.vipBid >= 0) out.add(s.vipBid);
    return out;
  }

  /** A sale with no haggling: a neighbour's sticker price, a shopper coming back, or the VIP. */
  private instantDeal(sh: Shopper, itemIds: number[], price: number, max: number, last: string): Haggle {
    return {shopperId: sh.id, type: sh.type, itemIds, ask: price, offer: price, max, patience: 1, patience0: 1,
      pitches: 0, bundle: itemIds.length > 1, pitched: false, dealPrice: price, tell: '', last};
  }

  private onTap(si: number, id: number): void {
    const s = this.stalls[si];
    if (this.phase !== 2 || s.haggle) return;
    const sh = this.shoppers.find((x) => x.id === id && x.stall === si && x.state === 'wait');
    if (!sh) return;
    const h = newHaggle(sh, s, this.reserved(si));
    if (!h) { this.leave(sh); return; }
    sh.state = 'haggle';
    s.haggle = h;
    console.log('[market] haggle opened stall ' + si + ' with ' + (h.type === 5 ? 'VIP' : D.SHOPPERS[h.type].key) + ' offer ' + h.offer + ' ask ' + h.ask);
    this.fx({k: 'open', s: si});
  }

  private onMove(si: number, move: string): void {
    const s = this.stalls[si];
    const h = s.haggle;
    if (!h) return;
    const sh = this.shoppers.find((x) => x.id === h.shopperId);
    if (!sh) { s.haggle = null; return; }
    const r = applyMove(h, move, s, this.reserved(si));
    sh.pf = h.patience / h.patience0;
    this.fx({k: 'move', s: si, m: move});
    if (r === 'deal') this.closeDeal(si, h, h.dealPrice, true);
    else if (r === 'walk' || r === 'out') this.walkAway(sh, h, r === 'out');
  }

  private closeDeal(si: number, h: Haggle, price: number, human: boolean): void {
    const s = this.stalls[si];
    const sh = this.shoppers.find((x) => x.id === h.shopperId);
    // Only ever clear this haggle: a neighbour's shopper or the VIP can buy here while the owner is mid-haggle with someone else.
    if (s.haggle === h) s.haggle = null;
    const items: Item[] = [];
    for (const id of h.itemIds) { const it = findItem(s, id); if (it) items.push(it); }
    if (!items.length || items.length !== h.itemIds.length) {
      // something on the table has already gone: no sale and no coins
      if (sh) this.leave(sh);
      return;
    }
    let value = 0, cost = 0; const names: string[] = [];
    for (const it of items) {
      value += D.itemValue(it.c, it.i); cost += it.cost; names.push(D.itemName(it.c, it.i));
      this.addToBook(s, it.c, it.i);
    }
    s.stock = s.stock.filter((it) => !h.itemIds.includes(it.id));
    s.coins += price; s.sold += items.length;
    const ratio = price / Math.max(1, value);
    const fair = (ratio >= 0.75 && ratio <= 1.3) || (h.type === 3 && ratio <= 2.2) || h.type === 2;
    const rep = fair ? 3 : ratio < 0.75 ? 1 : 0;
    s.rep += rep; s.dayRep += rep; if (fair) s.fair++;
    const profit = price - cost;
    const deal: Deal = {name: names.join(' + '), shopper: h.type === 5 ? 'VIP' : D.SHOPPERS[h.type].label, price, value, profit};
    if (!s.best || profit > s.best.profit) s.best = deal;
    this.questEvent(s, h, price, value);
    if (sh) this.leave(sh);
    this.fx({k: 'deal', s: si, price, x: sh ? sh.x : 0, z: sh ? sh.z : 0});
    if (human) console.log('[market] deal stall ' + si + ' ' + deal.name + ' for ' + price + ' (value ' + value + ', rep +' + rep + ')');
  }

  private walkAway(sh: Shopper, h: Haggle, patienceOut: boolean): void {
    const s = this.stalls[sh.stall];
    if (patienceOut) { s.rep = Math.max(0, s.rep - 2); s.dayRep -= 2; this.fx({k: 'lost', s: sh.stall}); }
    if (s.haggle === h) s.haggle = null;
    // check the neighbouring stall's price for the same kind of thing
    const want = h.itemIds.length ? findItem(s, h.itemIds[0]) : undefined;
    const ns = D.neighbours(sh.stall); // they glance at the price beside the stall even if someone is browsing there
    if (!ns.length || sh.checked) { this.leave(sh); return; }
    const k = ns[Math.floor(Math.random() * ns.length)];
    sh.checked = true;
    sh.home = sh.stall; sh.homeAsk = h.ask; sh.homeMax = h.max; sh.homeIds = h.itemIds.slice(); sh.wantCat = want ? want.c : -1;
    sh.patienceOut = patienceOut;
    sh.stall = k; sh.state = 'check';
    console.log('[market] shopper walked from stall ' + sh.home + ' to check neighbour ' + k);
    const p = D.stallPos(k);
    sh.tx = p.x > 0 ? 3.2 : -3.2; sh.tz = p.z + 1.0;
  }

  private afterCheck(sh: Shopper): void {
    const n = this.stalls[sh.stall];
    const max = sh.homeMax ?? 0;
    const wantCat = sh.wantCat ?? -1;
    const taken = this.reserved(sh.stall);
    const cand = n.stock.filter((it) => !taken.has(it.id) && (wantCat < 0 || it.c === wantCat) && it.price <= max);
    if (cand.length && this.phase === 2) {
      const it = cand.sort((a, b) => a.price - b.price)[0];
      this.closeDeal(sh.stall, this.instantDeal(sh, [it.id], it.price, max, 'neighbour'), it.price, false);
      return;
    }
    // neighbour was dearer or had nothing: come back and pay the last ask if it fits
    const home = sh.home ?? -1;
    const hs = home >= 0 ? this.stalls[home] : null;
    const ids = sh.homeIds ?? [];
    const homeAsk = sh.homeAsk ?? 1e9;
    if (hs && !sh.patienceOut && this.phase === 2 && ids.length && homeAsk <= max * 1.08) {
      // they come back for exactly what was on the table, if it is all still there and not promised elsewhere
      const held = this.reserved(home);
      if (ids.every((id) => findItem(hs, id) !== undefined && !held.has(id))) {
        sh.returning = true;
        this.closeDeal(home, this.instantDeal(sh, ids, homeAsk, max, 'came back'), homeAsk, !hs.bot);
        this.fx({k: 'back', s: home});
        return;
      }
    }
    this.leave(sh);
  }

  // ---------------- VIP
  private vipBid(s: Stall): void {
    if (!s.stock.length) return;
    let best = s.stock[0];
    for (const it of s.stock) if (D.itemValue(it.c, it.i) > D.itemValue(best.c, best.i)) best = it;
    s.vipBid = best.id;
  }
  private resolveVip(): void {
    let win = -1, score = -1e9;
    this.stalls.forEach((s, k) => {
      const it = s.vipBid >= 0 ? findItem(s, s.vipBid) : undefined;
      if (!it) return;
      const v = D.itemValue(it.c, it.i);
      if (it.price > v * D.VIP_MUL) return;
      const sc = (v * D.VIP_MUL - it.price) * (1 + 0.12 * s.tier) + s.rep * 0.15 + v * 0.5;
      if (sc > score) { score = sc; win = k; }
    });
    this.vip.state = 2; this.vip.winner = win;
    console.log('[market] VIP chose stall ' + win + ' from ' + this.stalls.filter((x) => x.vipBid >= 0).length + ' bids');
    const sh = this.shoppers.find((x) => x.type === 5);
    if (!sh) return;
    if (win < 0) { this.leave(sh); this.vip.state = 3; return; }
    sh.stall = win; sh.state = 'walk';
    const p = D.stallPos(win);
    sh.tx = p.x > 0 ? 3.9 : -3.9; sh.tz = p.z + 0.2;
    this.fx({k: 'vipwin', s: win});
  }
  private vipBuy(sh: Shopper): void {
    const s = this.stalls[sh.stall];
    const it = s.vipBid >= 0 ? findItem(s, s.vipBid) : undefined;
    this.vip.state = 3;
    if (!it) { this.leave(sh); return; }
    s.quests.forEach((q) => { if (q.k === 'vip') q.p = 1; });
    this.closeDeal(sh.stall, this.instantDeal(sh, [it.id], it.price, it.price, 'vip'), it.price, !s.bot);
  }

  // ---------------- quests and progression
  private questEvent(s: Stall, h: Haggle, price: number, value: number): void {
    const profitNow = s.coins - s.startCoins;
    for (const q of s.quests) {
      const def = D.QUESTS.find((d) => d.key === q.k)!;
      if (q.done) continue;
      if (q.k === 'sell') q.p = Math.min(def.goal, q.p + h.itemIds.length);
      if (q.k === 'profit') q.p = Math.max(0, Math.min(def.goal, profitNow));
      if (q.k === 'bundle' && h.bundle) q.p = 1;
      if (q.k === 'collector' && h.type === 1) q.p = 1;
      if (q.k === 'student' && h.type === 2) q.p = 1;
      if (q.k === 'fair') q.p = Math.min(def.goal, s.fair);
      if (q.k === 'pitch' && h.pitched) q.p = 1;
      if (q.k === 'tourist' && h.type === 3 && price >= value * 2) q.p = 1;
      if (q.p >= def.goal) { q.done = true; s.coins += def.reward; s.rep += 2; s.dayRep += 2; this.fx({k: 'quest', s: this.stalls.indexOf(s)}); }
    }
  }

  // ---------------- weekly street leaderboard (per player, best weekly total profit)
  private postScores(): void {
    const lb = LeaderboardsService.get();
    const week = D.weekNumber(Date.now());
    if (week !== this.week) { this.week = week; this.weekly.clear(); } // a new week starts everyone's total again
    for (const s of this.stalls) {
      if (s.bot || !s.owner) continue;
      const total = (this.weekly.get(s.key) ?? 0) + Math.max(0, s.coins - s.startCoins);
      this.weekly.set(s.key, total);
      lb.updateEntryForPlayer(s.owner, LEADERBOARD, Math.round(total)).catch(() => {});
    }
    setTimeout(() => {
      lb.fetchEntries(LEADERBOARD, {startingRank: 0, numEntries: 3}).then((es) => {
        this.board = es.map((e) => '#' + e.rank + ' ' + e.playerAlias + ' ' + e.score).join('   ');
      }).catch(() => { this.board = ''; });
    }, 1500);
  }

  // ---------------- autoplay (the self-playing demo used for test runs)
  /**
   * Autoplay shortens the day and holds the end card for the whole street, so it
   * only runs while at most one player is here, and it ends as soon as a second
   * player joins. Any client can send the request, so it must never be able to
   * take over a shared game.
   */
  private startAutoplay(): void {
    if (this.humans() > 1) { console.log('[autoplay] refused: other players are on the street'); return; }
    this.auto = true; this.day = 1;
    for (const s of this.stalls) if (!s.bot) s.save.disabled = true; // a demo run is never written to the player's save
    this.shoppers = [];
    this.startPhase(0);
    console.log('[autoplay] server switched to short day');
  }
  private stopAutoplay(): void {
    if (!this.auto) return;
    this.auto = false;
    this.shoppers = [];
    this.startPhase(0);
    console.log('[autoplay] stopped: another player joined');
  }

  // ---------------- client actions
  /**
   * Known limit: network events carry no caller identity, so `p.player` is whatever
   * the sending client put in the payload. A modified client could act for another
   * player's stall. Closing that needs a per-player token handed out over an RPC on
   * the player's own character, as scripts/ItemSystem/container/ItemRequestServer.ts does.
   */
  @subscribe(MarketActionEvent, {execution: ExecuteOn.Everywhere})
  onAction(p: MarketActionPayload): void {
    if (!this.isServer) return;
    let a: any;
    try { a = JSON.parse(p.json); } catch { return; }
    if (a == null || typeof a !== 'object' || typeof a.a !== 'string') return;
    if (a.a === 'autoplay') { this.startAutoplay(); return; }
    let si = this.stallOf(p.player);
    if (si < 0 && p.player) { this.claimStall(p.player); si = this.stallOf(p.player); }
    if (si < 0) return;
    const s = this.stalls[si];
    // Spending waits for the player's saved coins to load, so it is never done with a new player's defaults.
    const canSpend = s.save.loaded;
    if (a.a === 'buy' && this.phase === 0 && canSpend && Number.isInteger(a.i)) this.buy(s, a.i);
    if (a.a === 'price' && this.phase <= 1 && Number.isInteger(a.i)) {
      const it = s.stock[a.i];
      if (it) { const step = Math.max(1, Math.round(D.itemValue(it.c, it.i) * 0.1)); it.price = Math.max(1, it.price + step * (a.d > 0 ? 1 : -1)); }
    }
    if (a.a === 'tap' && Number.isInteger(a.id)) this.onTap(si, a.id);
    if (a.a === 'move' && MOVES.includes(a.m)) this.onMove(si, a.m);
    if (a.a === 'vip' && this.vip.state === 1) { this.vipBid(s); this.fx({k: 'vipbid', s: si}); }
    if (a.a === 'upgrade' && canSpend && s.tier < 4 && s.rep >= D.TIER_REP[s.tier + 1] && s.coins >= D.TIER_COST[s.tier + 1]) {
      s.coins -= D.TIER_COST[s.tier + 1]; s.tier++; s.save.dirty = true; this.fx({k: 'upgrade', s: si});
    }
    if (a.a === 'decor' && canSpend) {
      const k = s.decor; // decorations are bought in order and only change the look
      if (k < D.DECOR_COST.length && s.coins >= D.DECOR_COST[k]) { s.coins -= D.DECOR_COST[k]; s.decor++; s.save.dirty = true; this.fx({k: 'decor', s: si}); }
    }
    this.sendPrivate(si);
  }

  // ---------------- broadcast
  private broadcast(): void {
    const st = this.stalls.map((s) => ({n: s.name, b: s.bot ? 1 : 0, c: s.coins, r: s.rep, tr: s.tier, dc: s.decor, pr: s.coins - s.startCoins,
      it: s.stock.map((it) => [it.c, it.i, it.price, it.id]), h: s.haggle ? s.haggle.shopperId : 0}));
    const sh = this.shoppers.map((x) => [x.id, x.type, x.slot, Math.round(x.x * 100) / 100, Math.round(x.z * 100) / 100, x.state === 'wait' ? 1 : x.state === 'haggle' ? 2 : 0, x.stall, Math.round(x.pf * 100) / 100]);
    const state = {p: this.phase, t: Math.max(0, Math.ceil(this.timeLeft)), d: this.day, a: this.auto ? 1 : 0, st, sh,
      off: this.offers.map((o) => [o.c, o.i, o.cost]), vip: [this.vip.state, Math.ceil(this.vip.t), this.vip.winner]};
    EventService.sendGlobally(MarketStateEvent, new MarketStatePayload(JSON.stringify(state)));
  }

  private sendPrivate(si: number): void {
    const s = this.stalls[si];
    if (s.bot || !s.owner) return;
    const h = s.haggle;
    const counts = D.CATEGORIES.map((_, c) => { let n = 0; for (let i = 0; i < 20; i++) if (s.book.has(c * 20 + i)) n++; return n; });
    const priv = {
      s: si, b: s.bought, dr: s.dayRep, sold: s.sold,
      q: s.quests.map((q) => [q.k, q.p, q.done ? 1 : 0]),
      bk: counts, bt: s.book.size, fd: s.finds, best: s.best,
      h: h ? {id: h.shopperId, ty: h.type, sl: h.itemIds, ask: h.ask, off: h.offer, pt: h.patience, p0: h.patience0, tell: h.tell, last: h.last, pitches: h.pitches} : null,
      vb: s.vipBid, wk: this.board, wks: this.weekly.get(s.key) ?? 0,
    };
    EventService.sendGlobally(MarketPrivateEvent, new MarketPrivatePayload(s.owner, JSON.stringify(priv)));
  }

  private fx(o: object): void {
    EventService.sendGlobally(MarketFxEvent, new MarketFxPayload(JSON.stringify(o)));
  }
}
