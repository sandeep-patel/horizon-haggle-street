// Haggle Street client: the player's own camera over their stall, and the
// street's moving parts (stall tiers, goods, shopkeepers, shoppers, truck),
// all driven from the server's broadcast state.
import {
  Component, component, property, subscribe, ExecuteOn, NetworkingService, PlayerService, EntityService, EventService,
  CameraService, CameraComponent, TransformComponent, OnEntityStartEvent, OnWorldUpdateEvent, Vec3, Quaternion,
  AudioService, AudioEmitterType, SoundAsset,
} from 'meta/worlds';
import type {Entity, Maybe, OnWorldUpdateEventPayload} from 'meta/worlds';
import * as D from './MarketData';
import {MarketStateEvent, MarketStatePayload, MarketPrivateEvent, MarketPrivatePayload, MarketActionEvent, MarketActionPayload, MarketFxEvent, MarketFxPayload, AutoplayEvent} from './MarketNet';

const SFX_COIN = new SoundAsset('@Audio/Sfx/meta/FBsfx_Coins_SingleCoinsCountChange_01/FBsfx_Coins_SingleCoinsCountChange_01.wav');
const SFX_TILL = new SoundAsset('@Audio/Sfx/meta/sfxlib_mec_CashRegister_01/sfxlib_mec_CashRegister_01.wav');
// decorations stand beside the stall, in stall-local metres (x along the counter, z toward the street)
const DECOR_SPOTS = [[-1.95, 0.7], [-2.05, -0.45], [-2.5, -2.6]];

// ---- camera tuning (see Docs/CAMERA.md)
const CAM_HEIGHT = 6.4;
const CAM_BACK = 8.6;
const CAM_SIDE = 0.32; // fraction of stall x the camera sits at
const LOOK_AHEAD = 6.0; // metres down the street toward the gate
const LOOK_SIDE = 0.5;
const LOOK_Y = 0.7;
const H_FOV = 62;
const FOCUS_RATE = 7;
const SHOPPER_SMOOTH = 10;

export interface CamPose { pos: Vec3; yaw: number; pitch: number; vfov: number; aspect: number; }

function lerp(a: number, b: number, t: number): number { return a + (b - a) * t; }
function tr(e: Maybe<Entity>): Maybe<TransformComponent> { return e ? e.getComponent(TransformComponent) : null; }

interface ShopperVis { e: Entity; legL: Maybe<Entity>; legR: Maybe<Entity>; armL: Maybe<Entity>; armR: Maybe<Entity>; body: Maybe<Entity>;
  x: number; z: number; yaw: number; phase: number; used: boolean; seen: boolean; tx: number; tz: number; st: number; stall: number; pf: number; id: number; }

@component()
export class MarketClient extends Component {
  /** Shared with the HUD on this client. */
  public static state: any = null;
  public static priv: any = null;
  public static myStall = 0;
  public static cam: CamPose | null = null;
  public static instance: Maybe<MarketClient> = null;
  /** Short shout-out for the HUD after a deal, walk-off or VIP moment, and when it was set. */
  public static flash = '';
  public static flashAt = -99;
  public static now = 0;

  @property() public timeScale: number = 1;

  private ready = false;
  private camEnt: Maybe<Entity> = null;
  private focus = new Vec3(0, 0, 0);
  private focusInit = false;
  private tiers: Maybe<Entity>[][] = [];
  private keepers: Maybe<Entity>[] = [];
  private goods: Entity[][] = [];
  private shopperPool: ShopperVis[][] = [];
  private truck: Maybe<Entity> = null;
  private wheels: Entity[] = [];
  private crates: Maybe<Entity>[] = [];
  private decor: Maybe<Entity>[][] = [];
  private lastDecor: number[] = [];
  private swaying: Entity[] = [];
  private lastTier: number[] = [];
  private time = 0;
  private truckZ = -60;
  private autoplay: any = null;

  @subscribe(OnEntityStartEvent, {execution: ExecuteOn.Everywhere})
  onStart(): void {
    if (!NetworkingService.get().isPlayerContext()) return;
    MarketClient.instance = this;
    const find = (n: string): Maybe<Entity> => EntityService.findEntitiesWithName(n)[0] ?? null;
    this.camEnt = find('Camera');
    for (let i = 0; i < D.STALL_COUNT; i++) {
      this.tiers.push(D.TIER_MODEL.map((m) => find('Stall' + i + '_' + m + '_1')));
      this.keepers.push(find('Keeper' + i + '_1'));
      this.decor.push([0, 1, 2].map((k) => find('Decor' + i + '_' + k + '_1')));
      this.lastDecor.push(-1);
      this.lastTier.push(-1);
    }
    for (let c = 0; c < 6; c++) {
      const arr: Entity[] = [];
      for (let n = 0; n < 14; n++) { const e = find('Goods_' + D.CATEGORY_MODEL[c] + '_' + n + '_1'); if (e) arr.push(e); }
      this.goods.push(arr);
    }
    const types = ['Pensioner', 'Collector', 'Student', 'Tourist', 'Reseller', 'VIP'];
    let found = 0;
    for (let t = 0; t < 6; t++) {
      const arr: ShopperVis[] = [];
      for (let n = 0; n < (t === 5 ? 1 : D.POOL_PER_TYPE); n++) {
        const e = find('Shopper_' + types[t] + '_' + n + '_1');
        if (!e) continue;
        const kid = (k: string): Maybe<Entity> => e.getChildren().find((c) => c.name.startsWith(k)) ?? null;
        const v: ShopperVis = {e, legL: kid('LegL'), legR: kid('LegR'), armL: kid('ArmL'), armR: kid('ArmR'), body: kid('Body'),
          x: 0, z: -40, yaw: 0, phase: Math.random() * 6, used: false, seen: false, tx: 0, tz: 0, st: 0, stall: -1, pf: 1, id: 0};
        if (v.legL && v.legR && v.armL && v.armR) found++;
        arr.push(v);
      }
      this.shopperPool.push(arr);
    }
    console.log('[rig] shoppers ' + found + '/21');
    this.swaying = EntityService.findEntitiesWithName('').length ? [] : [];
    for (let k = 1; k <= 5; k++) { const b = find('StringLights_' + k); if (b) this.swaying.push(b); }
    for (let k = 1; k <= 3; k++) { const b = find('Bunting_' + k); if (b) this.swaying.push(b); }
    this.truck = find('DeliveryTruck_1');
    if (this.truck) this.wheels = this.truck.getChildren().filter((c) => c.name.startsWith('Wheel'));
    for (let c = 0; c < 6; c++) this.crates.push(find('Crate' + c + '_1'));
    const cc = this.camEnt?.getComponent(CameraComponent);
    if (cc) { CameraService.get().setActiveCamera({camera: cc}); cc.farClippingPlane = 2500; }
    this.ready = true;
    console.log('[market] client ready');
  }

  // ---------------- network
  @subscribe(MarketStateEvent, {execution: ExecuteOn.Everywhere})
  onState(p: MarketStatePayload): void {
    if (!this.ready) return;
    try { MarketClient.state = JSON.parse(p.json); } catch { return; }
    this.applyState();
  }

  @subscribe(MarketPrivateEvent, {execution: ExecuteOn.Everywhere})
  onPrivate(p: MarketPrivatePayload): void {
    if (!this.ready || !PlayerService.get().isLocalPlayer(p.player)) return;
    try { MarketClient.priv = JSON.parse(p.json); } catch { return; }
    MarketClient.myStall = MarketClient.priv.s;
  }

  public static send(a: object): void {
    const me = PlayerService.get().getLocalPlayer();
    EventService.sendGlobally(MarketActionEvent, new MarketActionPayload(me, JSON.stringify(a)));
  }

  @subscribe(MarketFxEvent, {execution: ExecuteOn.Everywhere})
  onFx(p: MarketFxPayload): void {
    if (!this.ready) return;
    let f: any;
    try { f = JSON.parse(p.json); } catch { return; }
    const audio = AudioService.get();
    const mine = f.s === MarketClient.myStall;
    const say = (t: string): void => { MarketClient.flash = t; MarketClient.flashAt = this.time; };
    if (mine && f.k === 'deal') say('SOLD for ' + f.price + ' coins!');
    if (mine && f.k === 'lost') say('They lost patience and left... -2 rep');
    if (mine && f.k === 'back') say('They came back to pay your price!');
    if (mine && f.k === 'quest') say('Quest complete! Bonus coins');
    if (f.k === 'vip') say('A VIP has arrived on Haggle Street!');
    if (f.k === 'deal') {
      // the till rings where the deal happens, so players hear sales up and down the street
      audio.playOneShotAsset({soundAsset: mine ? SFX_TILL : SFX_COIN, emitterType: AudioEmitterType.Spatial, position: new Vec3(f.x, 1.2, f.z), orientation: Quaternion.identity});
    } else if (mine && (f.k === 'quest' || f.k === 'upgrade' || f.k === 'decor' || f.k === 'vipwin')) {
      audio.playOneShotAsset({soundAsset: SFX_TILL, emitterType: AudioEmitterType.NonSpatial});
    } else if (mine && (f.k === 'move' || f.k === 'open')) {
      audio.playOneShotAsset({soundAsset: SFX_COIN, emitterType: AudioEmitterType.NonSpatial});
    }
  }

  // ---------------- state to visuals
  private stallLocal(i: number, lx: number, lz: number, y: number): Vec3 {
    const p = D.stallPos(i);
    return new Vec3(p.x + p.facing * lz, y, p.z - p.facing * lx);
  }

  private applyState(): void {
    const s = MarketClient.state;
    if (!s) return;
    const usedGoods = [0, 0, 0, 0, 0, 0];
    s.st.forEach((st: any, i: number) => {
      // stall tier swap
      if (this.lastTier[i] !== st.tr) {
        this.lastTier[i] = st.tr;
        this.tiers[i].forEach((e, t) => { if (e) e.enabledSelf = t === st.tr; });
      }
      // cosmetic decorations bought with coins
      if (this.lastDecor[i] !== st.dc) {
        this.lastDecor[i] = st.dc;
        this.decor[i].forEach((e, k) => {
          const t = tr(e);
          if (t) t.worldPosition = k < st.dc ? this.stallLocal(i, DECOR_SPOTS[k][0], DECOR_SPOTS[k][1], 0.12) : new Vec3(0, -50, 0);
        });
      }
      // shopkeeper stands behind the counter, or beside the shop doors
      const k = this.keepers[i];
      const kt = tr(k);
      if (kt) {
        const big = st.tr >= 3;
        const pos = big ? this.stallLocal(i, st.tr === 4 ? 2.5 : 2.05, 0.5, 0.12) : this.stallLocal(i, 0, st.tr === 0 ? -1.15 : -0.8, 0.12);
        kt.worldPosition = pos;
      }
      // goods on display
      const top = D.TIER_TOP[st.tr];
      st.it.forEach((it: number[], slot: number) => {
        const c = it[0];
        const e = this.goods[c][usedGoods[c]++];
        const t = tr(e);
        if (!t) return;
        const row = slot < 3 ? 0 : 1;
        const lx = -1.0 + (slot % 3) * 1.0 + (row ? 0.45 : 0);
        const lz = st.tr === 0 ? (row ? 0.1 : 0.7) : (row ? -0.18 : 0.2);
        t.worldPosition = this.stallLocal(i, Math.min(1.3, lx), lz, 0.12 + top);
        const p = D.stallPos(i);
        t.worldRotation = Quaternion.fromEuler(new Vec3(0, p.facing > 0 ? 90 : -90, 0));
      });
    });
    for (let c = 0; c < 6; c++) for (let n = usedGoods[c]; n < this.goods[c].length; n++) { const t = tr(this.goods[c][n]); if (t && t.worldPosition.y > -30) t.worldPosition = new Vec3(0, -40, 0); }
    // shoppers
    for (const arr of this.shopperPool) for (const v of arr) v.used = false;
    for (const row of s.sh) {
      const [id, type, slot, x, z, st, stall, pf] = row;
      const v = this.shopperPool[type]?.[slot];
      if (!v) continue;
      if (v.id !== id || !v.seen) { v.x = x; v.z = z; v.seen = true; v.id = id; }
      v.used = true; v.tx = x; v.tz = z; v.st = st; v.stall = stall; v.pf = pf;
    }
  }

  // ---------------- per frame
  @subscribe(OnWorldUpdateEvent, {execution: ExecuteOn.Everywhere})
  onUpdate(e: OnWorldUpdateEventPayload): void {
    if (!this.ready) return;
    const dt = Math.min(0.1, e.deltaTime) * this.timeScale;
    this.time += dt;
    MarketClient.now = this.time;
    // bunting and string lights sway gently in the evening breeze
    this.swaying.forEach((b, k) => { const t = tr(b); if (t) t.localRotation = Quaternion.fromEuler(new Vec3(Math.sin(this.time * 1.3 + k) * 3, 0, 0)); });
    this.updateShoppers(dt);
    this.updateKeepers();
    this.updateTruck(dt);
    this.updateCamera(dt);
    if (this.autoplay) this.autoplay(dt);
  }

  private updateShoppers(dt: number): void {
    const k = 1 - Math.exp(-SHOPPER_SMOOTH * dt);
    for (let t = 0; t < this.shopperPool.length; t++) for (const v of this.shopperPool[t]) {
      const T = tr(v.e);
      if (!T) continue;
      if (!v.used) { if (v.seen) { v.seen = false; T.worldPosition = new Vec3(0, -30, 0); } continue; }
      const ox = v.x, oz = v.z;
      v.x = lerp(v.x, v.tx, k); v.z = lerp(v.z, v.tz, k);
      const dx = v.x - ox, dz = v.z - oz;
      const speed = Math.sqrt(dx * dx + dz * dz) / Math.max(1e-4, dt);
      let yawT = v.yaw;
      if (speed > 0.2) yawT = Math.atan2(dx, dz) * 180 / Math.PI;
      else if (v.stall >= 0 && v.st > 0) yawT = D.stallPos(v.stall).x > 0 ? 90 : -90; // face the stall
      let dy = yawT - v.yaw; while (dy > 180) dy -= 360; while (dy < -180) dy += 360;
      v.yaw += dy * (1 - Math.exp(-8 * dt));
      // walk cycle advanced by ground speed so feet never skate
      v.phase += speed * dt * 4.2;
      const walk = Math.min(1, speed / 1.2);
      const sw = Math.sin(v.phase) * 38 * walk;
      // tell: impatient shoppers bob and tap faster as patience drops
      const impatience = v.st > 0 ? (1 - v.pf) : 0;
      const idle = v.st > 0 ? Math.sin(this.time * (3 + impatience * 12)) : 0;
      const bob = Math.abs(Math.sin(v.phase)) * 0.06 * walk + (v.st > 0 ? Math.max(0, idle) * (0.02 + impatience * 0.12) : Math.sin(this.time * 2 + v.id) * 0.008);
      T.worldPosition = new Vec3(v.x, 0.12 + bob, v.z);
      T.worldRotation = Quaternion.fromEuler(new Vec3(0, v.yaw, v.st > 0 ? Math.sin(this.time * 9) * impatience * 6 : 0));
      const set = (en: Maybe<Entity>, ax: number): void => { const t2 = tr(en); if (t2) t2.localRotation = Quaternion.fromEuler(new Vec3(ax, 0, 0)); };
      set(v.legL, sw); set(v.legR, -sw);
      set(v.armL, -sw * 0.8 + (v.st > 0 ? idle * impatience * 25 : 0));
      set(v.armR, t === 1 ? sw * 0.2 : sw * 0.8);
    }
  }

  private updateKeepers(): void {
    for (let i = 0; i < this.keepers.length; i++) {
      const t = tr(this.keepers[i]);
      if (!t) continue;
      const p = D.stallPos(i);
      const sway = Math.sin(this.time * 1.6 + i) * 4;
      t.worldRotation = Quaternion.fromEuler(new Vec3(0, (p.facing > 0 ? 90 : -90) + sway, 0));
    }
  }

  private updateTruck(dt: number): void {
    const s = MarketClient.state;
    const t = tr(this.truck);
    if (!s || !t) return;
    // rolls in at the start of Delivery, parks at the end of the street
    const target = s.p === 0 ? -25 : -25;
    const startZ = s.p === 0 && s.t > (s.a ? 8 : 26) ? -52 : target;
    const goal = s.p === 0 ? (s.t > (s.a ? 8 : 26) ? startZ : target) : target;
    const old = this.truckZ;
    this.truckZ = lerp(this.truckZ, goal, 1 - Math.exp(-1.6 * dt));
    t.worldPosition = new Vec3(0, 0, this.truckZ);
    const v = (this.truckZ - old) / Math.max(1e-4, dt);
    for (const w of this.wheels) {
      const wt = tr(w);
      if (wt) wt.localRotation = wt.localRotation.mul(Quaternion.fromEuler(new Vec3(0, 0, -v * dt / 0.38 * 57.3)));
    }
    // crates sit beside the truck during Delivery and Set up
    this.crates.forEach((c, k) => {
      const ct = tr(c);
      if (!ct) return;
      const show = s.p <= 1 && Math.abs(this.truckZ - target) < 1.5;
      ct.worldPosition = show ? new Vec3(-2.4 + (k % 3) * 0.7 + (k >= 3 ? 0.35 : 0), 0.12 + (k >= 3 ? 0.6 : 0), -22.6 - (k % 2) * 0.2) : new Vec3(0, -20, 0);
    });
  }

  private updateCamera(dt: number): void {
    const t = tr(this.camEnt);
    if (!t) return;
    const i = MarketClient.myStall;
    const p = D.stallPos(i);
    const f = new Vec3(p.x * LOOK_SIDE, LOOK_Y, p.z - LOOK_AHEAD);
    if (!this.focusInit) { this.focus = f; this.focusInit = true; }
    const k = 1 - Math.exp(-FOCUS_RATE * dt);
    this.focus = new Vec3(lerp(this.focus.x, f.x, k), lerp(this.focus.y, f.y, k), lerp(this.focus.z, f.z, k));
    const pos = new Vec3(p.x * CAM_SIDE + (this.focus.x - f.x), CAM_HEIGHT, this.focus.z + LOOK_AHEAD + CAM_BACK);
    const d = this.focus.sub(pos);
    const yaw = Math.atan2(-d.x, -d.z) * 180 / Math.PI;
    const pitch = Math.atan2(d.y, Math.sqrt(d.x * d.x + d.z * d.z)) * 180 / Math.PI;
    t.worldPosition = pos;
    t.worldRotation = Quaternion.fromEuler(new Vec3(pitch, yaw, 0));
    const aspect = CameraService.get().aspectRatio || 0.54;
    const vfov = Math.max(45, Math.min(100, 2 * Math.atan(Math.tan(H_FOV * Math.PI / 360) / aspect) * 180 / Math.PI));
    const cc = this.camEnt?.getComponent(CameraComponent);
    if (cc) cc.fieldOfView = vfov;
    MarketClient.cam = {pos, yaw, pitch, vfov, aspect};
  }

  /** World point to screen fractions (0..1, y down), or null when behind the camera. */
  public static project(w: Vec3): {x: number; y: number} | null {
    const c = MarketClient.cam;
    if (!c) return null;
    const y = c.yaw * Math.PI / 180, p = c.pitch * Math.PI / 180;
    const f = new Vec3(-Math.sin(y) * Math.cos(p), Math.sin(p), -Math.cos(y) * Math.cos(p));
    const r = new Vec3(Math.cos(y), 0, -Math.sin(y));
    const u = r.cross(f);
    const d = w.sub(c.pos);
    const z = d.dot(f);
    if (z < 0.1) return null;
    const th = Math.tan(c.vfov * Math.PI / 360);
    return {x: 0.5 + 0.5 * (d.dot(r) / z) / (th * c.aspect), y: 0.5 - 0.5 * (d.dot(u) / z) / th};
  }

  /** Shopper waiting at my stall nearest a tap (screen fractions), if any. */
  public static pickShopper(sx: number, sy: number): number {
    const s = MarketClient.state;
    if (!s) return 0;
    let best = 0, bd = 0.12;
    for (const row of s.sh) {
      const [id, , , x, z, st, stall] = row;
      if (st !== 1 || stall !== MarketClient.myStall) continue;
      const q = MarketClient.project(new Vec3(x, 1.2, z));
      if (!q) continue;
      const dd = Math.hypot(q.x - sx, (q.y - sy) * 0.6);
      if (dd < bd) { bd = dd; best = id; }
    }
    return best;
  }

  // ---------------- autoplay: plays like a good player through the same actions
  @subscribe(AutoplayEvent, {execution: ExecuteOn.Everywhere})
  onAutoplay(): void {
    if (!this.ready || this.autoplay) return;
    console.log('[autoplay] start');
    MarketClient.send({a: 'autoplay'});
    let timer = 0, stuck = 0, started = false, ended = false, startT = this.time;
    this.autoplay = (dt: number): void => {
      timer -= dt;
      const s = MarketClient.state, pv = MarketClient.priv;
      if (!s || !s.a || !pv) return;
      started = true;
      if (timer > 0) return;
      timer = 0.7;
      const me = s.st[pv.s];
      if (s.p === 0 && pv.b < 5 && me.c > 32) {
        // buy the best-value crates it can afford
        const offs = s.off.map((o: number[], k: number) => ({k, r: D.itemValue(o[0], o[1]) / o[2], c: o[2]})).filter((o: any) => o.c <= Math.min(10, me.c - 25)).sort((a: any, b: any) => a.c - b.c);
        if (offs.length) MarketClient.send({a: 'buy', i: offs[pv.b % Math.min(3, offs.length)].k});
      } else if (s.p === 1) {
        me.it.forEach((it: number[], k: number) => { if (it[2] < D.itemValue(it[0], it[1]) * 1.2) MarketClient.send({a: 'price', i: k, d: 1}); });
      } else if (s.p === 2) {
        if (s.vip[0] === 1 && pv.vb < 0) MarketClient.send({a: 'vip'});
        const h = pv.h;
        if (h) {
          // h.sl holds item ids; each stock row is [category, index, price, id]
          const cost = h.sl.reduce((a: number, id: number) => { const it = me.it.find((x: number[]) => x[3] === id); return a + (it ? D.wholesale(it[0], it[1]) : 0); }, 0);
          if (h.off >= Math.max(cost * 1.25, h.ask * 0.85) || (h.pt <= 1 && h.off > cost)) MarketClient.send({a: 'move', m: 'accept'});
          else if (h.pt <= 1) MarketClient.send({a: 'move', m: 'walk'});
          else if (h.pitches < 1 && h.ty !== 2) MarketClient.send({a: 'move', m: 'pitch'});
          else if (h.ty === 4 && h.sl.length < 2 && me.it.length > 1) MarketClient.send({a: 'move', m: 'bundle'});
          else MarketClient.send({a: 'move', m: h.pt > 2 && !String(h.last).includes('will not budge') ? 'hold' : 'drop'}); // holding a price they think is silly gets nowhere
          void cost; stuck = 0; timer = 1.4; // let each move read on screen
        } else {
          const w = s.sh.find((r: number[]) => r[5] === 1 && r[6] === pv.s);
          if (w) { MarketClient.send({a: 'tap', id: w[0]}); stuck = 0; } else stuck += 0.7;
        }
      } else if (s.p === 3 && !ended) {
        ended = true;
        MarketClient.send({a: 'upgrade'});
        MarketClient.send({a: 'decor'});
        console.log('[autoplay] end won=' + (me.pr > 0) + ' profit=' + me.pr + ' rep=' + me.r + ' sold=' + pv.sold + ' secs=' + Math.round(this.time - startT));
      }
      void started; void stuck;
    };
  }
}
