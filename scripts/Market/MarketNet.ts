// Network events between the market server and each player's client.
import {NetworkEvent, LocalEvent, property, serializable} from 'meta/worlds';
import type {Entity, Maybe} from 'meta/worlds';

/** Server to everyone: the whole street as compact JSON, a few times a second. */
@serializable()
export class MarketStatePayload {
  @property({maxLength: 30000}) public readonly json: string = '';
  constructor(json: string = '') {
    this.json = json;
  }
}
export const MarketStateEvent = new NetworkEvent('HaggleMarketState', MarketStatePayload);

/** Server to everyone: which stall a player runs, and that player's private view (haggle, quests, book). */
@serializable()
export class MarketPrivatePayload {
  @property() public readonly player: Maybe<Entity> = null;
  @property({maxLength: 12000}) public readonly json: string = '';
  constructor(player: Maybe<Entity> = null, json: string = '') {
    this.player = player;
    this.json = json;
  }
}
export const MarketPrivateEvent = new NetworkEvent('HaggleMarketPrivate', MarketPrivatePayload);

/** Client to server: one player action, e.g. {"a":"buy","i":2}. */
@serializable()
export class MarketActionPayload {
  @property() public readonly player: Maybe<Entity> = null;
  @property({maxLength: 400}) public readonly json: string = '';
  constructor(player: Maybe<Entity> = null, json: string = '') {
    this.player = player;
    this.json = json;
  }
}
export const MarketActionEvent = new NetworkEvent('HaggleMarketAction', MarketActionPayload);

/** Server to everyone: a one-off moment for sound and floating text, e.g. a deal. */
@serializable()
export class MarketFxPayload {
  @property({maxLength: 300}) public readonly json: string = '';
  constructor(json: string = '') {
    this.json = json;
  }
}
export const MarketFxEvent = new NetworkEvent('HaggleMarketFx', MarketFxPayload);

/** Local, to the Game entity: start the self-playing demo run. */
export const AutoplayEvent = new LocalEvent('Autoplay');
