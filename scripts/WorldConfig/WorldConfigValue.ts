/**
 * (c) Meta Platforms, Inc. and affiliates. Confidential and proprietary.
 */

// World Config Scripts v1

/**
 * WorldConfigValue - one World Config key (a game tunable such as an XP
 * multiplier, shop prices or a double-XP weekend switch) read on the server
 * and kept up to date on every client without republishing the world.
 * Self-contained, but the key itself must exist first: a script can only read
 * keys, it cannot create them.
 *
 * EXAMPLE, NOT PLACED. No scene in this world carries this component, so no
 * world reads a config key until someone adds it. To use it:
 *   1. Create the key for this world and publish it, for example by asking
 *      the agent:
 *        remix storage world-config --name xp_multiplier --value 2 --type number
 *        remix storage world-config --name xp_multiplier --status published
 *      Keys are capped at 50 per world. Values are String, Number, Boolean
 *      or JSON; a change to a published key reaches running worlds within
 *      seconds, with no republish.
 *   2. Add `WorldConfigValue` to its own scene entity and set `configName`,
 *      e.g. `xp_multiplier`. Use one entity per key: two components of the
 *      same class on one entity share one set of properties.
 *   3. Read it from server code, or show it in UI from a client component:
 *      both sides hold the current value once it has arrived.
 *        WorldConfigValue.find('xp_multiplier')?.addListener(value => {
 *          this.viewModel.xpMultiplier = typeof value === 'number' ? value : 1;
 *        });
 *      `get()` returns the current value, or undefined until it arrives (and
 *      for as long as the key does not exist). Look the component up in
 *      `OnEntityStartEvent` or later, not at module load.
 *
 * How it works:
 * - Only the server can read World Config. The server reads the key once when
 *   the component starts (`WorldService.getConfigValue`, which waits for the
 *   config service to be ready) and again whenever
 *   `OnWorldConfigUpdatedEvent` names the key, so an edit, a publish or a
 *   scheduled change is picked up live.
 * - The server sends each loaded or changed value to clients with
 *   `EventService.sendGlobally`, as the serialized value. A client asks for
 *   the value again when it starts, in case it started after the value was
 *   sent. Config values are the same for every player, so unlike a saved
 *   player number nothing here is per player.
 * - A key that has not been created reads as undefined on both sides.
 *   Creating and publishing it later is enough: the update event carries the
 *   new value in, with no restart and no republish.
 *
 * Limits:
 * - The key name is the slot. Renaming `configName` reads a different key,
 *   starting again from undefined until that key exists and arrives.
 * - Values are visible on the network to every client. Do not put anything
 *   private in a config key this component replicates.
 * - Reads and update events happen on the server only; on a client `get()`
 *   can lag the server by the time the replicated value takes to arrive.
 *
 * Component Attachment: its own scene entity, one per config key.
 * Component Networking: runs everywhere. The server owns the value; clients
 * receive a replicated copy of it.
 */

import {
  Component,
  component,
  editor,
  EventService,
  ExecuteOn,
  NetworkEvent,
  NetworkingService,
  OnEntityDestroyEvent,
  OnEntityStartEvent,
  OnWorldConfigUpdatedEvent,
  property,
  serializable,
  subscribe,
  WorldService,
  type Maybe,
  type OnWorldConfigUpdatedPayload,
  type WorldConfigType,
} from 'meta/worlds';

/** Called when the config value loads and every time it changes. */
export type WorldConfigListener = (value: WorldConfigType | undefined) => void;

/**
 * Parse a raw config value the way `WorldService.getConfigValue` does: JSON
 * when it parses, the raw string otherwise, undefined for no value.
 */
export function parseWorldConfigValue(raw: string | null | undefined): WorldConfigType | undefined {
  if (raw == null || raw === '') {
    return undefined;
  }
  try {
    return JSON.parse(raw) as WorldConfigType;
  } catch {
    return raw;
  }
}

/** Serialize a config value for replication; parsing the result restores it. */
export function serializeWorldConfigValue(value: WorldConfigType): string {
  return JSON.stringify(value);
}

/**
 * The current value of one config key. It decides whether a newly arrived
 * value is a change; `WorldConfigValue` performs the reads and replication.
 * Kept free of the backend so it can be unit tested.
 */
export class WorldConfigCache {
  private loaded = false;
  private current: WorldConfigType | undefined = undefined;

  /** The value, or undefined until one has loaded or while the key does not exist. */
  get value(): WorldConfigType | undefined {
    return this.current;
  }

  /** True once a read or an update has arrived, even if the key has no value. */
  get hasLoaded(): boolean {
    return this.loaded;
  }

  /** Store a newly arrived value. Returns true only when the value changed. */
  apply(value: WorldConfigType | undefined): boolean {
    if (this.loaded && serializeOrUndefined(this.current) === serializeOrUndefined(value)) {
      return false;
    }
    this.current = value;
    this.loaded = true;
    return true;
  }

  /** Store a raw value from an update event. Returns true only when the value changed. */
  applyRaw(raw: string | null | undefined): boolean {
    return this.apply(parseWorldConfigValue(raw));
  }
}

function serializeOrUndefined(value: WorldConfigType | undefined): string | undefined {
  return value === undefined ? undefined : serializeWorldConfigValue(value);
}

/** Server to clients: the current value of one config key, serialized. */
@serializable()
export class WorldConfigValuePayload {
  @property() public readonly configName: string = '';
  @property() public readonly hasValue: boolean = false;
  @property() public readonly serializedValue: string = '';
  constructor(configName: string = '', hasValue: boolean = false, serializedValue: string = '') {
    this.configName = configName;
    this.hasValue = hasValue;
    this.serializedValue = serializedValue;
  }
}

export const WorldConfigValueEvent = new NetworkEvent('WorldConfigValue', WorldConfigValuePayload);

/** Client to server: send the current value of `configName` again. */
@serializable()
export class WorldConfigValueRequestPayload {
  @property() public readonly configName: string = '';
  constructor(configName: string = '') {
    this.configName = configName;
  }
}

export const WorldConfigValueRequestEvent = new NetworkEvent('WorldConfigValueRequest', WorldConfigValueRequestPayload);

@component({
  description:
    'Example: reads one World Config key on the server, keeps it live as the key changes and sends the value to clients for UI. Not placed in any scene.',
})
export class WorldConfigValue extends Component {
  private static readonly byName = new Map<string, WorldConfigValue>();

  /** The component reading `configName`, or null if no scene carries one. Works on the server and on clients. */
  public static find(configName: string): Maybe<WorldConfigValue> {
    const found = WorldConfigValue.byName.get(configName) ?? null;
    return found != null && found.isAlive() ? found : null;
  }

  @editor({
    description:
      'Required. The World Config key to read, e.g. xp_multiplier. The key must be created and published for this world first; until then the value reads as undefined.',
  })
  @property()
  public configName: string = '';

  private readonly listeners: WorldConfigListener[] = [];
  private readonly cache = new WorldConfigCache();
  private registered = false;
  private registeredName = '';
  private isServer = false;

  /** The current config value, or undefined until it has arrived or while the key does not exist. */
  public get(): WorldConfigType | undefined {
    return this.cache.value;
  }

  /** Call `listener` when the config value loads and whenever it changes. Returns an unsubscribe function. */
  public addListener(listener: WorldConfigListener): () => void {
    this.listeners.push(listener);
    return () => {
      const index = this.listeners.indexOf(listener);
      if (index >= 0) {
        this.listeners.splice(index, 1);
      }
    };
  }

  @subscribe(OnEntityStartEvent, {execution: ExecuteOn.Everywhere})
  private onStart(): void {
    if (this.configName === '') {
      console.warn('[WorldConfigValue] configName is not set; nothing is read.');
      return;
    }
    const existing = WorldConfigValue.byName.get(this.configName);
    if (existing != null && existing !== this && existing.isAlive()) {
      console.warn(`[WorldConfigValue] two components read '${this.configName}'; only the first is used.`);
      return;
    }
    WorldConfigValue.byName.set(this.configName, this);
    this.registered = true;
    this.registeredName = this.configName;
    this.isServer = NetworkingService.get().isServerContext();
    if (this.isServer) {
      void this.load();
    } else {
      this.requestValue();
    }
  }

  @subscribe(OnEntityDestroyEvent, {execution: ExecuteOn.Everywhere})
  private onDestroy(): void {
    // The entity's data is not safe to read during destroy, so use the name saved at registration.
    if (this.registered && WorldConfigValue.byName.get(this.registeredName) === this) {
      WorldConfigValue.byName.delete(this.registeredName);
    }
    this.registered = false;
  }

  // The registry is static and outlives its components: when the entity is
  // destroyed and a new copy starts in the same script context (as when a preview
  // runtime restarts the world), the old registration can still be here. A
  // registration counts only while its entity is alive.
  private isAlive(): boolean {
    return !this.entity.isDestroyed();
  }

  @subscribe(OnWorldConfigUpdatedEvent, {execution: ExecuteOn.Everywhere})
  private onConfigUpdated(payload: OnWorldConfigUpdatedPayload): void {
    if (!this.registered || !this.isServer || payload.configName !== this.configName) {
      return;
    }
    if (this.cache.applyRaw(payload.configValue)) {
      this.publish();
    }
  }

  @subscribe(WorldConfigValueEvent, {execution: ExecuteOn.Everywhere})
  private onValue(payload: WorldConfigValuePayload): void {
    if (!this.registered || this.isServer || payload.configName !== this.configName) {
      return;
    }
    const value = payload.hasValue ? parseWorldConfigValue(payload.serializedValue) : undefined;
    if (this.cache.apply(value)) {
      this.notify();
    }
  }

  @subscribe(WorldConfigValueRequestEvent, {execution: ExecuteOn.Everywhere})
  private onRequest(payload: WorldConfigValueRequestPayload): void {
    if (!this.registered || !this.isServer || payload.configName !== this.configName) {
      return;
    }
    if (this.cache.hasLoaded) {
      this.broadcast();
    }
  }

  private requestValue(): void {
    EventService.sendGlobally(WorldConfigValueRequestEvent, new WorldConfigValueRequestPayload(this.configName));
  }

  private async load(): Promise<void> {
    try {
      const value = await WorldService.get().getConfigValue(this.configName);
      if (this.registered && this.cache.apply(value)) {
        this.publish();
      }
    } catch (error: unknown) {
      // A failed read (for example in a preview with no world to read from)
      // leaves the value undefined; a later update event can still fill it in.
      console.warn(`[WorldConfigValue] could not read '${this.configName}'; no value this session.`, error);
    }
  }

  /** Server: tell server listeners and every client about a loaded or changed value. */
  private publish(): void {
    this.notify();
    this.broadcast();
  }

  private broadcast(): void {
    const value = this.cache.value;
    const payload =
      value === undefined
        ? new WorldConfigValuePayload(this.configName, false, '')
        : new WorldConfigValuePayload(this.configName, true, serializeWorldConfigValue(value));
    EventService.sendGlobally(WorldConfigValueEvent, payload);
  }

  private notify(): void {
    for (const listener of [...this.listeners]) {
      listener(this.cache.value);
    }
  }
}
