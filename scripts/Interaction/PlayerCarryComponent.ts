/**
 * (c) Meta Platforms, Inc. and affiliates. Confidential and proprietary.
 */

// Interaction Scripts v25

/**
 * PlayerCarryComponent -- lets a player carry a placed entity (a tray, a box, a
 * part to assemble) in front of them or on a socket, without walking into it.
 *
 * An imported model keeps its collider, so an entity moved to the player every
 * frame by hand collides with the player's own capsule: the player gets stuck
 * or shoved. This component carries it from the carrying client, which owns it:
 *
 * - `pickUp(item)` takes ownership of a networked item, then saves
 *   `collisionEnabled` and `isAffectedByGravity` of every `PhysicsBodyComponent`
 *   on the item and its descendants and turns both off.
 * - Every frame the item follows the player at `holdOffset`, or follows the
 *   named socket child (`RightHand_Socket`). A `GripPoint` child of the item
 *   sets where it is held, as for NPCs.
 * - `putDown()` restores the saved values, so the item collides and rests
 *   again where it was carried, and hands ownership back. Destroying the
 *   carried item, or the player, restores what is left.
 *
 * ```ts
 * const carry = player.getComponent(PlayerCarryComponent);
 * if (await carry?.pickUp(tray)) { ... }   // on the player's owner
 * carry?.putDown();
 * ```
 *
 * Networking: call `pickUp` and `putDown` on the player's owner (their client,
 * e.g. from an `OnInteractionEvent` handler); they return false / null and warn
 * anywhere else. `pickUp` awaits `requestOwnership()` of a networked item and
 * returns false when it is refused, so the carrying client owns the item and
 * moves it and changes its physics locally, without waiting on the network.
 * The SDK accepts transform and physics writes only where the item is owned.
 * The held item, socket and saved physics flags are replicated: if another
 * machine takes the item while it is carried, the carrier puts it down and
 * the new owner restores the saved flags when the carry ends.
 *
 * An item is carried by one carrier at a time: `pickUp` refuses an item
 * another `PlayerCarryComponent` holds, or one whose bodies all have collision
 * and gravity off already (as while an NPC's `ActorPickupItemComponent` holds
 * it).
 *
 * Component Attachment: the player character root. `Templates/PlayerCharacter.hstf`
 * already carries it.
 */

import {
  Component,
  component,
  editor,
  type Entity,
  ExecuteOn,
  type Maybe,
  NetworkMode,
  OnEntityDestroyEvent,
  OnWorldUpdateEvent,
  type OwnershipHandle,
  PhysicsBodyComponent,
  property,
  Quaternion,
  subscribe,
  TransformComponent,
  Vec3,
} from 'meta/worlds';

/** A body's physics flags from before the pick-up. */
interface SavedBody {
  body: PhysicsBodyComponent;
  collisionEnabled: boolean;
  isAffectedByGravity: boolean;
}

/** What this machine knows about the carried item. */
class CarryState {
  entity: Entity;
  socket: Maybe<Entity> = null;
  /** Bodies this machine turned off; empty where another machine owned the item at pick-up. */
  saved: SavedBody[] = [];
  itemOwned: boolean;
  gripPositionOffset: Vec3 = Vec3.zero;
  gripRotationOffset: Quaternion = Quaternion.identity;

  constructor(entity: Entity) {
    this.entity = entity;
    this.itemOwned = entity.isOwned();
  }
}

/** Every carry this machine knows of, its own and replicated ones. */
const carriers = new Map<Entity, PlayerCarryComponent>();

/** `[item, ...descendants]` bodies, in an order every machine agrees on. */
function bodiesOf(item: Entity): PhysicsBodyComponent[] {
  const bodies: PhysicsBodyComponent[] = [];
  for (const entity of [item, ...item.getChildrenWithComponent(PhysicsBodyComponent, true)]) {
    const body = entity.getComponent(PhysicsBodyComponent);
    if (body != null && !bodies.includes(body)) {
      bodies.push(body);
    }
  }
  return bodies;
}

// One digit per body: bit 0 collision, bit 1 gravity.
function encodeSaved(saved: SavedBody[]): string {
  return saved
    .map(s => String((s.collisionEnabled ? 1 : 0) + (s.isAffectedByGravity ? 2 : 0)))
    .join('');
}

@component({
  networkedRequirement: NetworkMode.Networked,
  description:
    'Lets the player carry an entity at holdOffset or on a socket. Takes ownership of it, turns its collision and gravity off on pickUp and restores them on putDown, so the player does not collide with what it carries.',
})
export class PlayerCarryComponent extends Component {
  @property()
  @editor({
    description:
      "Where a carried item is held when no socket is given, in the player's local space: Y is up, -Z is forward.",
  })
  holdOffset: Vec3 = new Vec3(0, 1, -0.8);

  @property()
  @editor({
    description:
      'Name of a child of the player to carry on (e.g. RightHand_Socket). Empty holds at holdOffset.',
  })
  socketName: string = '';

  // Owner writes, every machine reads.
  @property({isNetworked: true})
  @editor({show: false})
  netHeldItem: Maybe<Entity> = null;

  @property({isNetworked: true})
  @editor({show: false})
  netSocketName: string = '';

  // Kept after putDown: a machine that took the item over restores from it.
  @property({isNetworked: true})
  @editor({show: false})
  netSavedPhysics: string = '';

  private state: CarryState | null = null;
  private ownershipHandle: Maybe<OwnershipHandle> = null;
  private pickUpInFlight = false;
  private carryGeneration = 0;

  /** The entity being carried, or null. */
  get heldItem(): Maybe<Entity> {
    return this.netHeldItem;
  }

  isCarrying(): boolean {
    return this.netHeldItem != null;
  }

  /**
   * Starts carrying `item` on `socketName` (a child of the player), or at
   * `holdOffset` when it is empty. Resolves false when not called on the
   * player's owner, when `item` is invalid or the player itself, when
   * something is already carried (put it down first), when another carrier
   * holds `item`, or when its ownership is refused.
   */
  async pickUp(item: Maybe<Entity>, socketName: string = this.socketName): Promise<boolean> {
    if (!this.entity.isOwned()) {
      console.warn(
        `[PlayerCarryComponent] '${String(this.entity.name)}': pickUp runs on the player's owner (their client). Call it there, e.g. from an OnInteractionEvent handler.`,
      );
      return false;
    }
    if (item == null || !item.valid || item === this.entity) {
      console.warn('[PlayerCarryComponent] pickUp needs a valid entity other than the player.');
      return false;
    }
    if (this.netHeldItem != null || this.pickUpInFlight) {
      return false;
    }
    if (this.isCarriedElsewhere(item)) {
      console.warn(`[PlayerCarryComponent] '${String(item.name)}' is already carried.`);
      return false;
    }
    const generation = this.carryGeneration;
    if (item.networked && !item.isOwned()) {
      this.pickUpInFlight = true;
      let handle: OwnershipHandle;
      try {
        handle = await item.requestOwnership();
      } catch (error) {
        console.warn(`[PlayerCarryComponent] could not take ownership of '${String(item.name)}'.`, error);
        return false;
      } finally {
        this.pickUpInFlight = false;
      }
      if (
        generation !== this.carryGeneration ||
        !this.entity.valid ||
        !item.valid ||
        !item.isOwned() ||
        this.netHeldItem != null ||
        this.isCarriedElsewhere(item)
      ) {
        void handle.release().catch(() => undefined);
        return false;
      }
      this.ownershipHandle = handle;
    }
    if (!item.isOwned()) {
      return false;
    }
    this.netSocketName = socketName;
    this.netHeldItem = item;
    this.sync();
    return true;
  }

  /**
   * Stops carrying and restores the item's collision and gravity, leaving it
   * where it was held. Returns the item, or null when nothing was carried or
   * when not called on the player's owner.
   */
  putDown(): Maybe<Entity> {
    if (!this.entity.isOwned()) {
      console.warn(
        `[PlayerCarryComponent] '${String(this.entity.name)}': putDown runs on the player's owner (their client).`,
      );
      return null;
    }
    this.carryGeneration++;
    const item = this.netHeldItem;
    this.netHeldItem = null;
    this.sync();
    return item;
  }

  @subscribe(OnWorldUpdateEvent, {execution: ExecuteOn.Everywhere})
  onUpdate(): void {
    this.sync();
    const state = this.state;
    if (state == null) {
      return;
    }
    if (!state.entity.valid) {
      this.forget(state);
      this.state = null;
      if (this.entity.isOwned()) {
        this.netHeldItem = null;
      }
      return;
    }
    // Polled: OnOwnershipTransferEvent fires on the player, not on the item.
    const itemOwned = state.entity.isOwned();
    if (itemOwned !== state.itemOwned) {
      state.itemOwned = itemOwned;
      if (!itemOwned) {
        state.saved.length = 0;
        this.ownershipHandle = null;
        if (this.entity.isOwned()) {
          this.putDown();
          return;
        }
      }
    }
    this.follow(state);
  }

  @subscribe(OnEntityDestroyEvent, {execution: ExecuteOn.Everywhere})
  onDestroy(): void {
    if (this.state != null) {
      this.release(this.state);
      this.state = null;
    }
  }

  /** True when another carrier holds `item`, as this machine sees it. */
  private isCarriedElsewhere(item: Entity): boolean {
    const other = carriers.get(item);
    if (other != null && other !== this) {
      if (other.entity.valid && other.state?.entity === item) {
        return true;
      }
      carriers.delete(item);
    }
    const bodies = bodiesOf(item);
    return bodies.length > 0 && bodies.every(b => !b.collisionEnabled && !b.isAffectedByGravity);
  }

  /** Matches this machine's state to the replicated held item. */
  private sync(): void {
    const item = this.netHeldItem;
    if (this.state != null && this.state.entity === item) {
      return;
    }
    if (this.state != null) {
      this.release(this.state);
      this.state = null;
    }
    if (item == null) {
      return;
    }
    if (!item.valid) {
      // Destroyed while held on the owner; elsewhere the entity may not have
      // arrived yet, so the next frame checks again.
      if (this.entity.isOwned()) {
        this.netHeldItem = null;
      }
      return;
    }
    this.state = this.hold(item);
  }

  private hold(item: Entity): CarryState {
    const state = new CarryState(item);
    if (!carriers.has(item)) {
      carriers.set(item, this);
    }
    if (this.netSocketName !== '') {
      state.socket = this.entity.findChildrenWithName(this.netSocketName, true)[0] ?? null;
      if (state.socket == null) {
        console.warn(
          `[PlayerCarryComponent] '${String(this.entity.name)}' has no child named '${this.netSocketName}'; holding at holdOffset.`,
        );
      }
    }
    const gripPoints = item.findChildrenWithName('GripPoint', true);
    if (gripPoints.length > 0) {
      const gripTransform = gripPoints[0].getComponent(TransformComponent);
      if (gripTransform) {
        state.gripPositionOffset = gripTransform.localPosition.mul(-1);
        state.gripRotationOffset = gripTransform.localRotation.inverse();
      }
    }
    if (!state.itemOwned) {
      return state;
    }
    for (const body of bodiesOf(item)) {
      state.saved.push({
        body,
        collisionEnabled: body.collisionEnabled,
        isAffectedByGravity: body.isAffectedByGravity,
      });
      body.collisionEnabled = false;
      body.isAffectedByGravity = false;
    }
    if (this.entity.isOwned()) {
      this.netSavedPhysics = encodeSaved(state.saved);
    }
    if (state.saved.length === 0) {
      console.warn(
        `[PlayerCarryComponent] '${String(item.name)}' has no PhysicsBodyComponent, so it has no collision to turn off.`,
      );
    }
    return state;
  }

  private forget(state: CarryState): void {
    if (carriers.get(state.entity) === this) {
      carriers.delete(state.entity);
    }
  }

  private release(state: CarryState): void {
    this.forget(state);
    const handle = this.ownershipHandle;
    this.ownershipHandle = null;
    if (state.entity.valid && state.entity.isOwned()) {
      if (state.saved.length > 0) {
        for (const saved of state.saved) {
          saved.body.collisionEnabled = saved.collisionEnabled;
          saved.body.isAffectedByGravity = saved.isAffectedByGravity;
        }
      } else if (state.entity.networked) {
        // Ownership moved here during the carry: restore the carrier's snapshot.
        bodiesOf(state.entity).forEach((body, i) => {
          const bits = Number(this.netSavedPhysics.charAt(i));
          if (i < this.netSavedPhysics.length && !Number.isNaN(bits)) {
            body.collisionEnabled = (bits & 1) !== 0;
            body.isAffectedByGravity = (bits & 2) !== 0;
          }
        });
      }
    }
    if (handle != null) {
      void handle.release().catch((error: unknown) => {
        console.warn(
          `[PlayerCarryComponent] could not hand back ownership of '${String(state.entity.name)}'.`,
          error,
        );
      });
    }
  }

  /** Copies the anchor pose (socket, or player plus holdOffset) onto the item where it is owned: the carrier's machine. */
  private follow(state: CarryState): void {
    if (!state.itemOwned) {
      return;
    }
    const anchorEntity = state.socket != null && state.socket.valid ? state.socket : this.entity;
    const anchor = anchorEntity.getComponent(TransformComponent);
    const itemTransform = state.entity.getComponent(TransformComponent);
    if (!anchor || !itemTransform) {
      return;
    }
    const anchorRotation = anchor.worldRotation;
    let anchorPosition = anchor.worldPosition;
    if (anchorEntity === this.entity) {
      anchorPosition = anchorPosition.add(anchorRotation.mulVec3(this.holdOffset));
    }
    itemTransform.worldPosition = anchorPosition.add(anchorRotation.mulVec3(state.gripPositionOffset));
    itemTransform.worldRotation = anchorRotation.mul(state.gripRotationOffset);
  }
}
