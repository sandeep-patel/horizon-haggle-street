/**
 * (c) Meta Platforms, Inc. and affiliates. Confidential and proprietary.
 */

// Character Scripts v19

import {component, property, TransformComponent, LocalEvent, type Entity} from 'meta/worlds';
import {CharacterForceControllerBase} from '../Force/CharacterForceControllerBase';
import {WorldsGroundInfoComponent} from '../Physics/WorldsGroundInfoComponent';
import {GraceTimer} from '../GraceTimer';
import {InputBuffer} from '../InputBuffer';
import {Cooldown} from '../Cooldown';
import {ICharacterInitializable} from '../ICharacterInitializable';

/**
 * Event emitted when a jump is executed.
 */
export const JumpStartedEvent = new LocalEvent('JumpStartedEvent');

@component({
  description: 'Jump ability that handles jump physics (impulse and abort)',
})
export class JumpAbility extends ICharacterInitializable {
  /**
   * Jump impulse (m/s up). Player facts that follow from it (measured, default player):
   * - Jump apex = jumpImpulse^2 / (2 x 9.8) = 1.275 m with the jump held at least 0.5 s; releasing earlier cuts the
   *   rise (held 0.35 s: 1.13 m; 0.4 s: 1.20 m).
   * - Highest landable top = apex + the airborne step-up (documented on the SDK's CharacterControllerBase.stepOffset):
   *   onto a box-collider top (the editor's Cube) 1.89 m, landing on 1.875 m and never on 1.90 m; onto a mesh-collider
   *   top (an imported model's default) 1.80 m, landing on 1.80 m and never on 1.825 m.
   *   Use at most 1.62 m for a top that must be reachable and at least 2.10 m for one that must not be, on either.
   * - Widest gap, clean take-off = moveSpeed x time in the air until the feet are one step-up below the target top, plus
   *   the capsule radius: onto a box top, level 5.89 m clears, 6.01 m fails; 1.2 m up, 4.66 m clears, 4.78 m fails.
   *   Onto a mesh top, the lower step-up makes it about 0.07 m (level) and 0.12 m (1.2 m up) narrower (computed, not
   *   measured). Jumping within coyoteTime (120 ms) after leaving the edge can add up to moveSpeed x 0.12 = 0.6 m.
   *   Use at most 5.3 m (level) or 4.1 m (1.2 m up) for a gap that must be clearable, and at least 7.0 m (level) for one
   *   that must not be, on either.
   * - Gravity is a script default (CharacterForceControllerBase.gravity, 9.8), not a template property.
   * These numbers hold for the default player only (jumpImpulse 5, moveSpeed 5, gravity 9.8, a 1.65 x 0.60 m capsule with stepOffset 0.5, staticFriction 0.5). If this game changes any of them, recompute with the formulas or measure.
   */
  @property()
  public jumpImpulse: number = 5.0;

  /**
   * Jump buffer window in milliseconds.
   * Allows jump input slightly before landing to still trigger a jump.
   */
  @property()
  public jumpBufferTime: number = 150;

  /**
   * Coyote time window in milliseconds.
   * Allows jumping shortly after walking off a ledge.
   */
  @property()
  public coyoteTime: number = 120;

  /**
   * Jump cooldown in milliseconds.
   * Minimum time between jumps to prevent spam.
   */
  @property()
  public jumpCooldown: number = 200;

  private cfc!: CharacterForceControllerBase;
  private transformComponent!: TransformComponent;
  private groundInfo!: WorldsGroundInfoComponent;

  // Created here so setJumpBlocked() works before setup; initialize() sets its window,
  // since properties can't be read during construction.
  private jumpBuffer: InputBuffer = new InputBuffer();
  private coyoteTimer!: GraceTimer;
  private cooldownTimer!: Cooldown;
  private isJumping: boolean = false;
  private hasLeftGround: boolean = false;
  private jumpBlocked: boolean = false;

  public initialize(characterRootEntity: Entity, characterSimulatedEntity: Entity): void {
    this.cfc = characterSimulatedEntity.getComponentOrThrow(CharacterForceControllerBase);
    this.transformComponent = characterRootEntity.getComponentOrThrow(TransformComponent);
    this.groundInfo = characterSimulatedEntity.getComponentOrThrow(WorldsGroundInfoComponent);

    this.jumpBuffer = new InputBuffer(this.jumpBufferTime);
    this.coyoteTimer = new GraceTimer(this.coyoteTime);
    this.cooldownTimer = new Cooldown(this.jumpCooldown);
  }

  /**
   * Suspend jumping. Blocking also drops the in-flight jump state, because a latched
   * `isJumping` survives into the unblock and CharacterStateMachine's
   * `{to: Jumping, condition: getIsJumping()}` rule would read it as a fresh jump.
   */
  public setJumpBlocked(blocked: boolean): void {
    this.jumpBlocked = blocked;
    if (!blocked) {
      return;
    }
    this.jumpBuffer.clear();
    this.isJumping = false;
    this.hasLeftGround = false;
  }

  /**
   * Updates timing utilities. Call this every frame.
   */
  public update(): void {
    if (this.jumpBlocked) {
      return;
    }
    const isGrounded = this.isGrounded();
    const currentTime = Date.now();
    this.coyoteTimer.update(isGrounded, currentTime);

    if (this.isJumping) {
      // If the jump is blocked by a collision, the player may never leave the ground,
      // so we cancel the jump state if the cooldown has elapsed and the player is still grounded.
      if (!isGrounded || this.cooldownTimer.isReady(currentTime)) this.hasLeftGround = true;
      if (this.hasLeftGround && isGrounded) {
        this.isJumping = false;
      }
    } else if (this.jumpBuffer.hasBufferedInput(currentTime) && this.canActivate(currentTime)) {
      // Consume the buffered jump if possible
      this.activate();
    }
  }

  /**
   * Returns whether the character is currently grounded.
   */
  public isGrounded(): boolean {
    return this.groundInfo.isNearlyGrounded(0.1);
  }

  /**
   * Records a jump input for buffering.
   */
  public recordInput(): void {
    if (this.jumpBlocked) {
      return;
    }
    const currentTime = Date.now();
    // Only buffer a jump if the player is in the air and is outside the cooldown period
    if (!this.isGrounded() && this.cooldownTimer.isReady(currentTime)) {
      this.jumpBuffer.record(currentTime);
    }
  }

  /**
   * Checks if the cooldown has elapsed and the jump is ready.
   * @param currentTime - Current time in milliseconds
   */
  public isCooldownReady(currentTime: number): boolean {
    return this.cooldownTimer.isReady(currentTime);
  }

  /**
   * Executes a jump by applying upward velocity.
   * Call this only when jump conditions are met (grounded or coyote time).
   * @returns true if jump was executed, false if blocked (already at max velocity)
   */
  public executeJump(): boolean {
    if (this.jumpImpulse <= 0.0) {
      return false;
    }

    const currentJumpVelocity = this.cfc.velocity.dot(this.transformComponent.worldUp);

    if (currentJumpVelocity > this.jumpImpulse) {
      return false;
    }

    this.cfc.addVelocity(
      this.transformComponent.worldUp.mul(Math.max(0, this.jumpImpulse - currentJumpVelocity))
    );

    // Targeted at THIS entity. `sendEventLocally` with no target broadcasts to every local
    // listener, and `JumpStartedEvent` is a module-level `LocalEvent` that every
    // `CharacterAnimationController` in the world subscribes to — so an untargeted send fired
    // the airborne animation pass on every character in the scene each time any one of them
    // jumped, including actors with no jump at all. It went unnoticed while nothing in the
    // tree jumped repeatedly near other characters.
    this.sendEventLocally(JumpStartedEvent, {}, this.entity);

    return true;
  }


  /**
   * Checks if the character is allowed to jump on this frame
   * @param currentTime - Current time in milliseconds
   */
  public canActivate(currentTime: number): boolean {
    if (this.jumpBlocked) return false;
    if (this.isJumping) return false;
    if (this.isGrounded()) {
      return this.cooldownTimer.isReady(currentTime);
    } else {
      return this.coyoteTimer.tryConsume(currentTime);
    }
  }

  public activate(): void {
    const currentTime = Date.now();
    this.jumpBuffer.clear();
    if (this.executeJump()) {
      this.cooldownTimer.trigger(currentTime);
      this.isJumping = true;
      this.hasLeftGround = false;
    }
  }

  public getIsJumping(): boolean {
    return this.isJumping;
  }

  /**
   * Aborts the jump by canceling upward velocity.
   * Call this when jump input is released for variable jump height.
   * Guard: only cancels velocity if the character is currently airborne,
   * preventing same-frame press+release from canceling the impulse before
   * the player has left the ground.
   */
  public abortJump(): void {
    if (!this.isJumping) {
      return;
    }

    // If still grounded (or nearly so), don't abort — the player hasn't
    // actually lifted off yet. This prevents same-frame press+release from
    // killing the jump impulse.
    if (this.isGrounded()) {
      return;
    }

    const upDirection = this.transformComponent.worldUp;
    const currentUpwardVelocity = this.cfc.velocity.dot(upDirection);

    if (currentUpwardVelocity > 0) {
      this.cfc.addVelocity(upDirection.mul(-currentUpwardVelocity));
    }
  }
}
