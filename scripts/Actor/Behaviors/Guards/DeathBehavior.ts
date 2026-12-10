/**
 * (c) Meta Platforms, Inc. and affiliates. Confidential and proprietary.
 */

// Actor Framework Scripts v43

import {
    ActorHealthControllerTypeId,
    type ActorHealthController,
} from "meta/worlds";
import { ActorCollisionControllerTypeId, type ActorCollisionController, ActorCollisionParams } from "meta/worlds";
import { ActorMovementControllerTypeId, ActorMoveParams, type ActorMovementController } from "meta/worlds";
import { ActorPickupItemControllerTypeId, type ActorPickupItemController, ActorRequestDropData, PickupItemSlot } from "meta/worlds";
import { ActorBehavior } from "meta/worlds";
import type { ActorController } from "meta/worlds";
import { ActorDeathReader } from "../../Utilities/ActorDeathReader";
import { DEAD_TAG } from "../../../Character/gas/CharacterTags";

/**
 * GUARD: claims axes while the actor is dead, and the collision axis after a
 * revive until the collision it disabled is back on. Owns no gameplay state.
 *
 * Behavior that takes over all controllers when the actor dies and can disable
 * collision on death.
 *
 * Death is the GAS `state.dead` tag on the actor's CharacterGASComponent, and
 * this follows it both ways: clearing the tag releases the axes, restores
 * collision it disabled, and arms the item drop for the next death. An actor
 * authored without one falls back to polling its ActorHealthController, and
 * that death latches: the controller has no revive.
 */
export class DeathBehavior extends ActorBehavior {
    /**
     * If true, disables collision on death.
     * WARNING: This removes ground support and may cause the entity to sink.
     * Only enable if you want the entity to fall through the floor on death.
     */
    disableCollisionOnDeath: boolean = false;

    /** If true, drops all held items (both hands) when the actor dies. */
    dropItemsOnDeath: boolean = false;

    /**
     * Priority used when dead. Must be higher than all other behaviors to ensure
     * the dead actor stops moving, attacking, and animating.
     */
    private static readonly deadPriority = 1000;

    private isDead: boolean = false;
    private itemsDropped: boolean = false;
    /**
     * Collision controllers this death disabled. Once alive again, the axis is
     * held until each one is handed over and turned back on, whichever frame
     * that is.
     */
    private readonly collisionDisabled = new Set<ActorCollisionController>();
    private readonly deathReader = new ActorDeathReader();
    private unsubscribeRevived: (() => void) | null = null;
    /**
     * Set by the tag's removal, so a revive and a new death between two
     * updates still starts a new life; polling alone would see dead both times.
     */
    private revivedSinceUpdate: boolean = false;

    update(_deltaTime: number): void {
        const gas = this.deathReader.gasOf(this.behaviorManager ? this.getEntity() : null);
        if (gas) {
            this.unsubscribeRevived ??= gas.onTagRemoved((tag: string): void => {
                if (tag === DEAD_TAG) {
                    this.revivedSinceUpdate = true;
                }
            });
            this.followDeath(this.detectDeath());
        } else if (!this.isDead) {
            this.isDead = this.detectDeath();
        }
        if (!this.isDead && this.collisionDisabled.size > 0) {
            this.forgetUnregisteredCollision();
        }
    }

    /** A controller unregistered since death is never handed over: stop waiting for it. */
    private forgetUnregisteredCollision(): void {
        const registered = this.behaviorManager?.getControllers<ActorCollisionController>(ActorCollisionControllerTypeId) ?? [];
        for (const collision of this.collisionDisabled) {
            if (!registered.includes(collision)) {
                this.collisionDisabled.delete(collision);
            }
        }
    }

    private followDeath(dead: boolean): void {
        if (this.revivedSinceUpdate || (this.isDead && !dead)) {
            this.itemsDropped = false;
        }
        this.revivedSinceUpdate = false;
        this.isDead = dead;
    }

    /**
     * Removed while alive (read live) with collision still to restore (it holds
     * that axis), so restores it here. Removed while dead, the corpse stays as it lies: a
     * replacement DeathBehavior (an ownership change) claims and tracks it again.
     */
    override onRemove(): void {
        this.unsubscribeRevived?.();
        this.unsubscribeRevived = null;
        // Read live: a revive since the last update has not reached isDead yet.
        const dead = this.behaviorManager ? this.detectDeath() : this.isDead;
        if (!dead) {
            for (const collision of this.collisionDisabled) {
                const params = new ActorCollisionParams();
                params.collisionEnabled = true;
                collision.setCollisionParams(params);
            }
        }
        this.collisionDisabled.clear();
    }

    private detectDeath(): boolean {
        return this.deathReader.read(
            this.behaviorManager ? this.getEntity() : null,
            this.behaviorManager?.getControllers<ActorHealthController>(ActorHealthControllerTypeId),
        );
    }

    override getControllerUsePriority(controllerType: string): number {
        if (this.isDead) {
            // Only claim the pickup controller if we need to drop items and haven't yet.
            // Once items are dropped (or dropItemsOnDeath is false), return -1 to release
            // the controller — no other behavior should need it post-death, but releasing
            // it keeps the priority model clean and avoids silently blocking cleanup behaviors.
            if (controllerType == ActorPickupItemControllerTypeId) {
                if (!this.dropItemsOnDeath || this.itemsDropped) {
                    return -1;
                }
            }
            return DeathBehavior.deadPriority;
        }
        if (this.collisionDisabled.size > 0 && controllerType == ActorCollisionControllerTypeId) {
            return DeathBehavior.deadPriority;
        }

        return super.getControllerUsePriority(controllerType);
    }

    override useController(controllerType: string, controller: ActorController): void {
        if (controllerType == ActorCollisionControllerTypeId) {
            const collision = controller as ActorCollisionController;
            const disable = this.isDead && this.disableCollisionOnDeath;
            if (disable || (!this.isDead && this.collisionDisabled.has(collision))) {
                const params = new ActorCollisionParams();
                params.collisionEnabled = !disable;
                collision.setCollisionParams(params);
                if (disable) {
                    this.collisionDisabled.add(collision);
                } else {
                    this.collisionDisabled.delete(collision);
                }
            }
        }

        // Stop movement when dead — zero velocity prevents sliding/drifting
        if (controllerType == ActorMovementControllerTypeId) {
            (controller as ActorMovementController).moveToPosition(new ActorMoveParams(null, null));
        }

        if (controllerType == ActorPickupItemControllerTypeId && this.isDead && this.dropItemsOnDeath && !this.itemsDropped) {
            const pickupController = controller as ActorPickupItemController;
            pickupController.dropItem(new ActorRequestDropData(PickupItemSlot.RightHand));
            pickupController.dropItem(new ActorRequestDropData(PickupItemSlot.LeftHand));
            this.itemsDropped = true;
        }
    }
}
