// Haggle Street HUD: phase clock, coins, reputation, and the per-phase panels
// (Delivery crates, Set up prices, Haggle moves, VIP, Close summary, Collection book).
import {
  Component, component, subscribe, ExecuteOn, NetworkingService, OnEntityStartEvent, OnWorldUpdateEvent,
  CustomUiComponent, uiViewModel, UiViewModel, UiEvent, serializable, property,
} from 'meta/worlds';
import * as D from './MarketData';
import {MarketClient} from './MarketClient';
import {TouchTapTarget} from '../Input/TouchTapTarget';
import {tellFor} from './HaggleRules';

@serializable()
export class HudParam {
  @property() public readonly parameter: string = '';
}
const buyEvent = new UiEvent('HaggleBuy', HudParam);
const setupEvent = new UiEvent('HaggleSetup', HudParam);
const moveEvent = new UiEvent('HaggleMove', HudParam);
const vipEvent = new UiEvent('HaggleVip');
const upgradeEvent = new UiEvent('HaggleUpgrade');
const decorEvent = new UiEvent('HaggleDecor');
const bookEvent = new UiEvent('HaggleBook');

@uiViewModel()
export class MarketHudViewModel extends UiViewModel {
  override readonly events = {buy: buyEvent, setup: setupEvent, move: moveEvent, vip: vipEvent, upgrade: upgradeEvent, decor: decorEvent, book: bookEvent};
  hudVisible = false;
  phaseText = 'Delivery';
  timerText = '0:30';
  coinsText = '60 coins';
  repText = '0 rep';
  tierText = 'Blanket';
  banner = '';
  bannerVisible = false;
  deliveryVisible = false;
  boughtText = '';
  offer0 = ''; offer1 = ''; offer2 = ''; offer3 = ''; offer4 = ''; offer5 = ''; offer6 = ''; offer7 = '';
  setupVisible = false;
  setupItem = '';
  setupPrice = '';
  setupHint = '';
  haggleVisible = false;
  hagWho = ''; hagItem = ''; hagOffer = ''; hagAsk = ''; hagPatience = ''; hagTell = ''; hagLast = ''; hagTellColor = '#FF3F9A4A';
  acceptText = 'Accept offer';
  tradeVisible = false;
  tradeHint = '';
  vipVisible = false;
  vipText = '';
  closeVisible = false;
  closeTitle = 'Market closed';
  profitText = ''; repGainText = ''; dealText = ''; questText = ''; boardText = '';
  upgradeText = ''; upgradeEnabled = false; decorText = ''; decorEnabled = false; bookText = 'Collection';
  bookVisible = false;
  bookBody = '';
}

function clock(t: number): string { const s = Math.max(0, Math.floor(t)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }

@component()
export class MarketHud extends Component {
  private vm = new MarketHudViewModel();
  private sel = 0;
  private book = false;
  private tapSub = false;

  @subscribe(OnEntityStartEvent, {execution: ExecuteOn.Everywhere})
  onStart(): void {
    if (!NetworkingService.get().isPlayerContext()) return;
    const ui = this.entity.getComponent(CustomUiComponent);
    if (ui) ui.dataContext = this.vm;
  }

  @subscribe(buyEvent, {execution: ExecuteOn.Everywhere})
  onBuy(p: HudParam): void { MarketClient.send({a: 'buy', i: Number(p.parameter)}); }

  @subscribe(setupEvent, {execution: ExecuteOn.Everywhere})
  onSetup(p: HudParam): void {
    const s = MarketClient.state;
    const n = s ? s.st[MarketClient.myStall].it.length : 0;
    if (p.parameter === 'next') this.sel = n ? (this.sel + 1) % n : 0;
    else if (p.parameter === 'prev') this.sel = n ? (this.sel + n - 1) % n : 0;
    else MarketClient.send({a: 'price', i: this.sel, d: p.parameter === 'up' ? 1 : -1});
  }

  @subscribe(moveEvent, {execution: ExecuteOn.Everywhere})
  onMove(p: HudParam): void { MarketClient.send({a: 'move', m: p.parameter}); }
  @subscribe(vipEvent, {execution: ExecuteOn.Everywhere})
  onVip(): void { MarketClient.send({a: 'vip'}); }
  @subscribe(upgradeEvent, {execution: ExecuteOn.Everywhere})
  onUpgrade(): void { MarketClient.send({a: 'upgrade'}); }
  @subscribe(decorEvent, {execution: ExecuteOn.Everywhere})
  onDecor(): void { MarketClient.send({a: 'decor'}); }
  @subscribe(bookEvent, {execution: ExecuteOn.Everywhere})
  onBook(): void { this.book = !this.book; }

  @subscribe(OnWorldUpdateEvent, {execution: ExecuteOn.Everywhere})
  onUpdate(): void {
    if (!NetworkingService.get().isPlayerContext()) return;
    if (!this.tapSub && TouchTapTarget.instance) {
      this.tapSub = true;
      TouchTapTarget.instance.subscribeTap((ev) => {
        const id = MarketClient.pickShopper(ev.screenPosition.x, ev.screenPosition.y);
        if (id) MarketClient.send({a: 'tap', id});
      });
    }
    const s = MarketClient.state, pv = MarketClient.priv, vm = this.vm;
    if (!s) return;
    const me = s.st[MarketClient.myStall];
    vm.hudVisible = true;
    vm.phaseText = 'Day ' + s.d + ' - ' + D.PHASE_NAMES[s.p];
    vm.timerText = clock(s.t);
    vm.coinsText = me.c + ' coins';
    vm.repText = me.r + ' rep';
    vm.tierText = D.TIER_NAMES[me.tr];
    vm.deliveryVisible = s.p === 0;
    vm.setupVisible = s.p === 1;
    vm.tradeVisible = s.p === 2 && !(pv && pv.h);
    vm.haggleVisible = s.p === 2 && !!(pv && pv.h);
    vm.closeVisible = s.p === 3 && !this.book;
    vm.bookVisible = this.book;
    let banner = '';
    if (s.p === 0) {
      const b = pv ? pv.b : 0;
      vm.boughtText = 'Tap crates to buy: ' + b + '/' + D.MAX_STOCK + ' items';
      const offs: string[] = s.off.map((o: number[]) => D.itemName(o[0], o[1]) + '\n' + o[2] + ' coins');
      vm.offer0 = offs[0] ?? ''; vm.offer1 = offs[1] ?? ''; vm.offer2 = offs[2] ?? ''; vm.offer3 = offs[3] ?? '';
      vm.offer4 = offs[4] ?? ''; vm.offer5 = offs[5] ?? ''; vm.offer6 = offs[6] ?? ''; vm.offer7 = offs[7] ?? '';
      banner = 'The truck is in! Buy stock at wholesale.';
    }
    if (s.p === 1) {
      const n = me.it.length;
      if (this.sel >= n) this.sel = 0;
      const it = me.it[this.sel];
      vm.setupItem = it ? (this.sel + 1) + '/' + n + '  ' + D.itemName(it[0], it[1]) : 'Your stall is empty';
      vm.setupPrice = it ? 'Sticker: ' + it[2] + ' coins' : '';
      vm.setupHint = it ? 'Worth about ' + D.itemValue(it[0], it[1]) + ' - ' + D.CATEGORIES[it[0]] : 'Buy stock in the next Delivery';
      banner = 'Set your sticker prices.';
    }
    if (s.p === 2) {
      const waiting = s.sh.some((r: number[]) => r[5] === 1 && r[6] === MarketClient.myStall);
      vm.tradeHint = waiting ? 'A shopper is waiting - tap them to haggle!' : me.it.length ? 'Shoppers are browsing the street...' : 'Sold out! Well done.';
      vm.vipVisible = s.vip[0] === 1;
      vm.vipText = pv && pv.vb >= 0 ? 'Pitched to the VIP! ' + s.vip[1] + 's' : 'VIP in the street! Pitch your best item  ' + s.vip[1] + 's';
      if (s.vip[0] >= 2 && s.vip[2] >= 0) banner = s.vip[2] === MarketClient.myStall ? 'The VIP chose YOUR stall!' : 'The VIP chose ' + s.st[s.vip[2]].n;
      const h = pv && pv.h;
      if (h) {
        const who = h.ty === 5 ? 'The VIP' : D.SHOPPERS[h.ty].label;
        vm.hagWho = who + (h.ty === 1 ? ' (loves ' + D.CATEGORIES[s.sh.find((r: number[]) => r[0] === h.id) ? 0 : 0] + ')' : '');
        if (h.ty === 1) vm.hagWho = who;
        // h.sl holds item ids; each stock row is [category, index, price, id]
        const names = h.sl.map((id: number) => { const it = me.it.find((x: number[]) => x[3] === id); return it ? D.itemName(it[0], it[1]) : ''; }).filter((x: string) => x);
        vm.hagItem = names.join(' + ');
        vm.hagOffer = String(h.off);
        vm.hagAsk = String(h.ask);
        const pf = h.pt / h.p0;
        vm.hagPatience = 'Patience ' + '|'.repeat(Math.max(0, h.pt)) + '.'.repeat(Math.max(0, h.p0 - h.pt));
        vm.hagTell = tellFor(pf);
        vm.hagTellColor = pf > 0.6 ? '#FF3F9A4A' : pf > 0.3 ? '#FFE0A33C' : '#FFD6453D';
        vm.hagLast = h.last;
        vm.acceptText = 'Accept ' + h.off + ' coins';
      }
    }
    if (s.p === 3 && pv) {
      vm.closeTitle = 'Market closed!';
      vm.profitText = (me.pr >= 0 ? '+' : '') + me.pr + ' coins profit';
      vm.repGainText = (pv.dr >= 0 ? '+' : '') + pv.dr + ' reputation';
      const b = pv.best;
      vm.dealText = b ? b.name + ' to the ' + b.shopper + ' for ' + b.price + ' coins (worth ' + b.value + ')' : 'No deals today - tomorrow is a new day!';
      vm.questText = pv.q.map((q: any[]) => { const d = D.QUESTS.find((x) => x.key === q[0])!; return (q[2] ? 'DONE  ' : '') + d.text + '  ' + Math.min(q[1], d.goal) + '/' + d.goal; }).join('\n');
      const ranks = s.st.map((x: any, k: number) => ({n: k === MarketClient.myStall ? 'You' : x.n, pr: x.pr})).sort((a: any, b2: any) => b2.pr - a.pr);
      vm.boardText = 'Street today: ' + ranks.slice(0, 3).map((r: any, k: number) => (k + 1) + '. ' + r.n + ' ' + r.pr).join('   ') +
        '\nWeekly street board: ' + (pv.wk ? pv.wk : 'your week so far ' + pv.wks + ' coins');
      const nt = me.tr + 1;
      if (nt <= 4) { vm.upgradeText = 'Upgrade: ' + D.TIER_NAMES[nt] + '\n' + D.TIER_COST[nt] + 'c, ' + D.TIER_REP[nt] + ' rep'; vm.upgradeEnabled = me.r >= D.TIER_REP[nt] && me.c >= D.TIER_COST[nt]; }
      else { vm.upgradeText = 'Top tier!'; vm.upgradeEnabled = false; }
      const dk = me.dc;
      if (dk < D.DECOR_NAMES.length) { vm.decorText = 'Decor: ' + D.DECOR_NAMES[dk] + '\n' + D.DECOR_COST[dk] + ' coins'; vm.decorEnabled = me.c >= D.DECOR_COST[dk]; }
      else { vm.decorText = 'Fully decorated'; vm.decorEnabled = false; }
      vm.bookText = 'Collection\n' + pv.bt + '/' + D.ITEM_TOTAL;
    }
    if (pv) vm.bookBody = D.CATEGORIES.map((c, k) => c + '  ' + pv.bk[k] + '/20').join('\n') + (pv.fd.length ? '\nNew: ' + pv.fd.slice(0, 2).join(', ') : '');
    if (MarketClient.now - MarketClient.flashAt < 2.5) banner = MarketClient.flash;
    vm.banner = banner;
    vm.bannerVisible = banner.length > 0;
  }
}
