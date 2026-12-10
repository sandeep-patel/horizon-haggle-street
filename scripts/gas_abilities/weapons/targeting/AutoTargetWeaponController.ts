/**
 * (c) Meta Platforms, Inc. and affiliates. Confidential and proprietary.
 */

// GAS Ability Scripts v15

import {
  CameraService,
  Component,
  component,
  editor,
  ExecuteOn,
  OnEntityDestroyEvent,
  OnEntityStartEvent,
  OnWorldUpdateEvent,
  property,
  subscribe,
  TransformComponent,
  Vec3,
  type Entity,
  type Maybe,
  type OnWorldUpdateEventPayload,
} from 'meta/worlds';
import {
  type CameraLookOverride,
  DEFAULT_LOOK_ANGULAR_ACCELERATION,
  DEFAULT_LOOK_MAX_ANGULAR_SPEED,
  DEFAULT_LOOK_RESUME_DELAY,
  LOOK_OVERRIDE_PLAYER_INPUTS,
  lookOverridePlayerInput,
} from '../../../Camera/CameraLookSteering';
import {CameraManager} from '../../../Camera/CameraManager';
import {isPlayerAimedMode} from '../../../Camera/CameraModeTypes';
import {AutoFaceRotationAbility} from '../../../Character/Abilities/AutoFaceRotationAbility';
import {HEALTH_ATTR} from '../../../Character/gas/CharacterAttributes';
import {GASComponent} from '../../../gas/core/GASComponent';
import {equippedWeaponOf} from '../../../ItemSystem/features/Weapon';
import type {AimProvider} from '../core/AimProvider';
import {
  aimTargetScore,
  type AimScoringParams,
  DEFAULT_AIM_SCORING,
  DEFAULT_AIM_SWITCH_MARGIN,
} from './AimTargetScoring';
import {
  allTargetsInRadius,
  passesTagFilter,
  hasClearShot,
  type TargetFilter,
} from './Targeting';
import {
  TargetAimProvider,
} from './TargetAimProvider';

const MIN_FIRE_RATE = 0.01;
// Meters of jump allowed on top of maxTargetSpeedMps, for network jitter.
const SNAP_SLACK_M = 0.5;
// Seconds a snapped target cannot be locked again.
const SNAP_SHUT_OUT_SEC = 1;

/** What the controller reads and drives on the ItemSystem weapon in hand. */
export interface AutoTargetWeapon {
  aimProvider: AimProvider | null;
  readonly muzzleOffset: Vec3;
  readonly reach: number;
  readonly targetTag: string;
  readonly fireRate: number;
  fireOnce(): void;
}

/** Allocation-free XZ alignment used by the per-frame controller path. */
export function horizontalDirectionsAligned(
  current: Vec3,
  desiredX: number,
  desiredZ: number,
  toleranceDegrees: number,
): boolean {
  const currentMagSq = current.x * current.x + current.z * current.z;
  const desiredMagSq = desiredX * desiredX + desiredZ * desiredZ;
  if (currentMagSq <= 0.000001 || desiredMagSq <= 0.000001) {
    return false;
  }
  const dot =
    (current.x * desiredX + current.z * desiredZ) /
    Math.sqrt(currentMagSq * desiredMagSq);
  const toleranceRadians =
    (Math.max(0, toleranceDegrees) * Math.PI) / 180;
  return Math.max(-1, Math.min(1, dot)) >= Math.cos(toleranceRadians);
}

/**
 * Owner-side orchestration for automatic targeting and attacking with the
 * ItemSystem weapon in hand.
 *
 * Candidates come from the shared GAS targeting utility and are ranked by
 * `targetSelection`: nearest first, or by where the camera aims
 * (`AimTargetScoring.ts` explains that score and how to tune it); aiming stays in an
 * AimProvider; body rotation stays in AutoFaceRotationAbility; camera turning
 * stays in CameraManager (its look override, when `autoCameraEnabled`); the
 * weapon still owns ammo, cooldown, delivery and damage. Targeting and attacking are
 * independently enabled so games can combine aim assistance with manual fire,
 * or repeatedly fire through the weapon's normal aim without acquiring targets.
 */
@component({
  description:
    'Optionally selects, faces, and aims at a visible GAS target, and independently controls automatic firing for the ItemSystem weapon in hand.',
})
export class AutoTargetWeaponController extends Component {
  @editor({
    description:
      'Select, face, and aim at visible targets. Does not fire automatically.',
  })
  @property()
  public autoTargetEnabled: boolean = false;

  @editor({
    description:
      "Fire automatically at the configured fireRate. Uses auto-target aim when enabled, otherwise the weapon's current aim.",
  })
  @property()
  public autoAttackEnabled: boolean = false;

  @editor({description: 'Maximum target-acquisition radius in meters.'})
  @property()
  public targetRange: number = 30;

  @editor({description: 'Seconds between asynchronous target-selection queries.'})
  @property()
  public targetRefreshIntervalSec: number = 0.15;

  @editor({
    description:
      'Maximum best-ranked candidates given a line-of-sight check per refresh. Bounds physics work in crowded scenes.',
  })
  @property()
  public maxCandidateChecks: number = 8;

  @editor({
    description:
      "How candidates in range are ranked. 'nearest': closest first; right for top-down, isometric and side-scroll cameras, where the camera says nothing about intent. 'aim': the target the camera points at, discounted for distance and with near targets favoured (see AimTargetScoring.ts); right for third and first person. 'auto' (default): 'aim' while the active camera mode is one the player aims, else 'nearest'.",
  })
  @property()
  public targetSelection: string = 'auto';

  @editor({
    description:
      "'aim' only: targets further than this many degrees off the camera's forward are never picked. Keeps off-screen targets out; portrait screens are narrow, so lower it if off-screen picks happen. 180 disables.",
  })
  @property()
  public aimMaxAngleDeg: number = DEFAULT_AIM_SCORING.maxAngleDeg;

  @editor({
    description:
      "'aim' only: meters from the player inside which how far the crosshair is off a target matters less, because a near target fills the screen and the player is plainly aiming at it.",
  })
  @property()
  public aimCloseRange: number = DEFAULT_AIM_SCORING.closeRange;

  @editor({
    description:
      "'aim' only: weight of the crosshair miss distance for a target at 0 m, ramping to 1 at aimCloseRange. Lower favours near on-screen targets over far ones that sit on the crosshair.",
  })
  @property()
  public aimCloseWeight: number = DEFAULT_AIM_SCORING.closeWeight;

  @editor({
    description:
      "'aim' only: score per meter of distance from the player, in the same meters as the crosshair miss distance. At 0.05, 20 m further costs as much as 1 m further off the crosshair ray.",
  })
  @property()
  public aimDistanceWeight: number = DEFAULT_AIM_SCORING.distanceWeight;

  @editor({
    description:
      "'aim' only: a new target must score better than the current one by this many meters to take the lock. Stops the lock flickering between neighbours; lower makes retargeting by aiming snappier.",
  })
  @property()
  public aimSwitchMargin: number = DEFAULT_AIM_SWITCH_MARGIN;

  @editor({description: 'Aim point height above the target root, in meters.'})
  @property()
  public targetHeightOffset: number = 1;

  @editor({description: 'Maximum horizontal facing error allowed before firing.'})
  @property()
  public alignmentToleranceDegrees: number = 4;

  @editor({
    description:
      'Optional GAS tag required on targets. Empty falls back to the held weapon targetTag; if both are empty, automatic targeting stays disabled.',
  })
  @property()
  public requiredTargetTag: string = '';

  @editor({description: 'Optional GAS tag that excludes a target.'})
  @property()
  public blockedTargetTag: string = 'state.dead';

  @editor({
    description:
      "GAS attribute read as the target's health: a target with it at 0 or below is dropped at once, even before its dead tag reaches this client. Empty skips the check.",
  })
  @property()
  public healthAttribute: string = HEALTH_ATTR;

  @editor({
    description:
      'A locked target whose position jumps faster than this, in meters per second, is dropped instead of followed: a dying target snapped away (parked, despawned, respawned) would otherwise drag the aim and camera after it. 0 disables.',
  })
  @property()
  public maxTargetSpeedMps: number = 40;

  @editor({
    description:
      'Also turn the camera toward the locked target, in the camera modes the player aims. Needs autoTargetEnabled.',
  })
  @property()
  public autoCameraEnabled: boolean = false;

  @editor({description: 'Top speed the camera turns toward the locked target, in degrees per second. 0 or less has no limit.'})
  @property()
  public cameraMaxAngularSpeedDegPerSec: number = DEFAULT_LOOK_MAX_ANGULAR_SPEED;

  @editor({
    description:
      'How fast the camera turn speeds up, and brakes approaching the target, in degrees per second squared. 0 or less starts and stops at full speed.',
  })
  @property()
  public cameraAngularAccelerationDegPerSec2: number = DEFAULT_LOOK_ANGULAR_ACCELERATION;

  @editor({description: 'Also steer camera pitch toward the target, not only yaw.'})
  @property()
  public cameraAffectPitch: boolean = true;

  @editor({
    description:
      "What the player's camera input does while the camera follows a target: 'yield' (input pauses the lock, which resumes after cameraResumeDelaySec), 'ignore' (input is dropped) or 'blend' (input adds to the lock, scaled by cameraLookScale).",
  })
  @property()
  public cameraPlayerInput: string = 'yield';

  @editor({description: "'yield' only: seconds after the player lets go of the camera control (finger up, no look input) before the lock takes over again."})
  @property()
  public cameraResumeDelaySec: number = DEFAULT_LOOK_RESUME_DELAY;

  @editor({
    description:
      "'blend' only: multiplier on the player's own camera input while the camera follows a target. Below 1 makes aiming stickier.",
  })
  @property()
  public cameraLookScale: number = 1;

  @editor({description: 'Multiplier on weapon recoil camera kicks while the camera follows a target: 0 keeps it on target.'})
  @property()
  public cameraKickScale: number = 1;

  private facing: Maybe<AutoFaceRotationAbility> = null;
  private transform: Maybe<TransformComponent> = null;
  private weapon: Maybe<AutoTargetWeapon> = null;
  private priorAimProvider: AimProvider | null = null;
  private targetAimProvider: TargetAimProvider | null = null;
  private target: Maybe<Entity> = null;
  // The locked target's position last frame, for the snap check.
  private lastTargetPosition: Vec3 | null = null;
  // A target dropped for snapping is not taken again until `clock` passes `snappedUntil`.
  private snappedTarget: Maybe<Entity> = null;
  private snappedUntil: number = 0;
  private clock: number = 0;
  private refreshElapsed: number = 0;
  private fireElapsed: number = 0;
  private queryInFlight: boolean = false;
  private fireCheckInFlight: boolean = false;
  private queryGeneration: number = 0;
  private destroyed: boolean = false;
  private targetingOperational: boolean = false;
  private cameraOverride: CameraLookOverride | null = null;
  private warnedCameraPlayerInput: string | null = null;
  private warnedTargetSelection: string | null = null;
  private warnedMissingTargetTag: boolean = false;
  private warnedMissingTargetDependencies: boolean = false;
  private facingDirectionX: number = 0;
  private facingDirectionZ: number = 0;
  private hasFacingDirection: boolean = false;

  @subscribe(OnEntityStartEvent, {execution: ExecuteOn.Owner})
  public onStart(): void {
    this.facing = this.entity.getComponent(AutoFaceRotationAbility);
    this.transform = this.entity.getComponent(TransformComponent);
  }

  @subscribe(OnWorldUpdateEvent, {execution: ExecuteOn.Owner})
  public onUpdate(payload: OnWorldUpdateEventPayload): void {
    if (this.destroyed) {
      return;
    }
    this.clock += payload.deltaTime;
    this.updateTargeting(payload);
    this.syncCameraOverride();
  }

  private updateTargeting(payload: OnWorldUpdateEventPayload): void {
    if (!this.autoTargetEnabled && !this.autoAttackEnabled) {
      this.setTargetingOperational(false);
      this.switchWeapon(null);
      return;
    }

    const heldWeapon: Maybe<AutoTargetWeapon> = equippedWeaponOf(this.entity);
    if (!heldWeapon) {
      this.setTargetingOperational(false);
      this.switchWeapon(null);
      return;
    }
    if (heldWeapon !== this.weapon) {
      this.switchWeapon(heldWeapon);
    }

    const canTarget =
      this.autoTargetEnabled && this.transform != null && this.facing != null;
    this.setTargetingOperational(canTarget);
    if (this.autoTargetEnabled && !canTarget) {
      this.warnMissingTargetDependencies();
      this.fireElapsed = 0;
      return;
    }
    this.warnedMissingTargetDependencies = false;

    if (canTarget) {
      this.refreshElapsed += payload.deltaTime;
      const refreshInterval = Math.max(0.02, this.targetRefreshIntervalSec);
      if (!this.queryInFlight && this.refreshElapsed >= refreshInterval) {
        this.refreshElapsed = 0;
        void this.refreshTarget(heldWeapon).catch((error: unknown): void => {
          // eslint-disable-next-line mhs-linter/no-console-in-update-loop -- only runs when the asynchronous physics query rejects, not on successful frames.
          console.warn(
            `[AutoTargetWeaponController] target refresh failed: ${String(error)}`,
          );
        });
      }
      this.driveTargetingAndAttack(payload.deltaTime, heldWeapon);
      return;
    }

    if (this.autoAttackEnabled) {
      this.driveCurrentAimAttack(payload.deltaTime, heldWeapon);
    } else {
      this.fireElapsed = 0;
    }
  }

  @subscribe(OnEntityDestroyEvent, {execution: ExecuteOn.Owner})
  public onDestroy(): void {
    this.destroyed = true;
    this.setTargetingOperational(false);
    this.switchWeapon(null);
    this.syncCameraOverride();
  }

  /**
   * Holds CameraManager's look override on the locked target while
   * `autoCameraEnabled`: the wanted direction runs from the camera to the
   * target's aim point and is refreshed every frame, as are the settings, so
   * editor edits apply live. Clears only an override this controller set.
   */
  private syncCameraOverride(): void {
    const target = this.target;
    const targetTransform =
      !this.destroyed &&
      this.autoCameraEnabled &&
      this.targetingOperational &&
      target != null &&
      this.weapon != null &&
      this.isTargetValid(target, this.weapon)
        ? target.getComponent(TransformComponent)
        : null;
    const camera = CameraManager.get();
    const cameraService = CameraService.tryGet();
    if (targetTransform == null || camera == null || cameraService == null) {
      if (this.cameraOverride != null) {
        if (camera?.getLookOverride() === this.cameraOverride) {
          camera.setLookOverride(null);
        }
        this.cameraOverride = null;
      }
      return;
    }
    // eslint-disable-next-line mhs-linter/no-allocation-in-update-loop -- Vec3 is immutable; the direction follows a moving target every frame.
    const aimPoint = targetTransform.worldPosition.add(new Vec3(0, this.targetHeightOffset, 0));
    const direction = aimPoint.sub(cameraService.position);
    let override = this.cameraOverride;
    if (override == null) {
      override = {direction};
      this.cameraOverride = override;
      camera.setLookOverride(override);
    }
    override.direction = direction;
    override.maxAngularSpeedDegPerSec = this.cameraMaxAngularSpeedDegPerSec;
    override.angularAccelerationDegPerSec2 = this.cameraAngularAccelerationDegPerSec2;
    override.affectPitch = this.cameraAffectPitch;
    override.playerInput = lookOverridePlayerInput(this.cameraPlayerInput);
    if (override.playerInput !== this.cameraPlayerInput && this.warnedCameraPlayerInput !== this.cameraPlayerInput) {
      this.warnedCameraPlayerInput = this.cameraPlayerInput;
      console.warn(
        `[AutoTargetWeaponController] unknown cameraPlayerInput '${this.cameraPlayerInput}'; expected ${LOOK_OVERRIDE_PLAYER_INPUTS.join(', ')}. Using 'yield'.`,
      );
    }
    override.resumeDelaySec = this.cameraResumeDelaySec;
    override.lookScale = this.cameraLookScale;
    override.kickScale = this.cameraKickScale;
  }

  private warnMissingTargetDependencies(): void {
    if (this.warnedMissingTargetDependencies) {
      return;
    }
    this.warnedMissingTargetDependencies = true;
    console.warn(
      '[AutoTargetWeaponController] autoTargetEnabled requires AutoFaceRotationAbility and TransformComponent on the same player root.',
    );
  }

  private setTargetingOperational(operational: boolean): void {
    if (operational === this.targetingOperational) {
      return;
    }
    this.targetingOperational = operational;
    if (!operational) {
      this.clearTargetingState();
    }
  }

  private clearTargetingState(): void {
    if (
      this.weapon &&
      this.targetAimProvider != null &&
      this.weapon.aimProvider === this.targetAimProvider
    ) {
      this.weapon.aimProvider = this.priorAimProvider;
    }
    this.facing?.setFacingOverride(null);
    this.target = null;
    this.targetAimProvider = null;
    this.refreshElapsed = 0;
    this.hasFacingDirection = false;
    this.queryGeneration++;
  }

  private switchWeapon(next: Maybe<AutoTargetWeapon>): void {
    if (next === this.weapon) {
      return;
    }
    this.clearTargetingState();
    this.weapon = next;
    const nextAimProvider = next?.aimProvider ?? null;
    this.priorAimProvider =
      nextAimProvider instanceof TargetAimProvider
        ? nextAimProvider.fallbackProvider
        : nextAimProvider;
    this.fireElapsed = 0;
  }

  private targetFilter(weapon: AutoTargetWeapon): TargetFilter | null {
    const required = this.requiredTargetTag.trim() || weapon.targetTag.trim();
    if (!required) {
      if (!this.warnedMissingTargetTag) {
        this.warnedMissingTargetTag = true;
        console.warn(
          '[AutoTargetWeaponController] no requiredTargetTag or weapon targetTag; automatic targeting is disabled to prevent friendly fire.',
        );
      }
      return null;
    }
    this.warnedMissingTargetTag = false;
    const blocked = this.blockedTargetTag.trim();
    return {
      required: [required],
      blocked: blocked ? [blocked] : undefined,
    };
  }

  private async refreshTarget(weaponSnapshot: AutoTargetWeapon): Promise<void> {
    const transform = this.transform;
    if (!transform || this.destroyed || weaponSnapshot !== this.weapon) {
      return;
    }
    this.queryInFlight = true;
    const generation = this.queryGeneration;
    const origin = transform.worldPosition;
    const range = Math.max(0, Math.min(this.targetRange, weaponSnapshot.reach));
    try {
      const filter = this.targetFilter(weaponSnapshot);
      if (!filter) {
        this.setTarget(null, weaponSnapshot);
        return;
      }
      const candidates = await allTargetsInRadius(
        origin,
        range,
        filter,
        {exclude: this.entity},
      );
      if (
        this.destroyed ||
        generation !== this.queryGeneration ||
        weaponSnapshot !== this.weapon
      ) {
        return;
      }
      const ranked = this.rankCandidates(candidates, origin);
      let selected: Maybe<Entity> = null;
      const candidateLimit = Math.min(
        ranked.length,
        Math.max(1, Math.floor(this.maxCandidateChecks)),
      );
      for (let index = 0; index < candidateLimit; index++) {
        const candidate = ranked[index];
        const probe = new TargetAimProvider(
          weaponSnapshot.muzzleOffset,
          this.targetHeightOffset,
        );
        probe.setTarget(candidate);
        const aim = probe.getAim(this.entity);
        if (!aim) {
          continue;
        }
        try {
          const clear = await hasClearShot({
            origin: aim.origin,
            direction: aim.direction,
            distance: range,
            shooter: this.entity,
            target: candidate,
            clearIfNothingHit: false,
          });
          if (clear) {
            selected = candidate;
            break;
          }
        } catch (error) {
          console.warn(
            `[AutoTargetWeaponController] visibility check failed for '${String(candidate.name)}': ${String(error)}`,
          );
        }
      }
      if (
        !this.destroyed &&
        generation === this.queryGeneration &&
        weaponSnapshot === this.weapon
      ) {
        this.setTarget(selected, weaponSnapshot);
      }
    } finally {
      this.queryInFlight = false;
    }
  }

  /**
   * The ranking `targetSelection` resolves to right now: an explicit
   * `'nearest'` or `'aim'`, or for `'auto'` the one that suits the active
   * camera mode.
   */
  public getActiveTargetSelection(): 'nearest' | 'aim' {
    const setting = this.targetSelection.trim().toLowerCase();
    if (setting === 'nearest' || setting === 'aim') {
      return setting;
    }
    if (setting !== 'auto' && this.warnedTargetSelection !== this.targetSelection) {
      this.warnedTargetSelection = this.targetSelection;
      console.warn(
        `[AutoTargetWeaponController] unknown targetSelection '${this.targetSelection}'; expected auto, nearest or aim. Using auto.`,
      );
    }
    const camera = CameraManager.get();
    return camera != null && isPlayerAimedMode(camera.getActiveModeType()) ? 'aim' : 'nearest';
  }

  /**
   * Candidates in line-of-sight check order. `'nearest'` keeps the query's
   * nearest-first order. `'aim'` drops targets behind the camera or outside
   * its cone and sorts the rest by `aimTargetScore`, the current target
   * credited `aimSwitchMargin` so the lock only moves for a clearly better one.
   */
  private rankCandidates(candidates: readonly Entity[], origin: Vec3): readonly Entity[] {
    if (this.getActiveTargetSelection() !== 'aim') {
      return candidates;
    }
    const params: AimScoringParams = {
      maxAngleDeg: this.aimMaxAngleDeg,
      closeRange: this.aimCloseRange,
      closeWeight: this.aimCloseWeight,
      distanceWeight: this.aimDistanceWeight,
    };
    const camera = CameraService.get();
    const cameraPosition = camera.position;
    const cameraForward = camera.forward;
    const heightOffset = new Vec3(0, this.targetHeightOffset, 0);
    const scored: {entity: Entity; score: number}[] = [];
    for (const entity of candidates) {
      const transform = entity.getComponent(TransformComponent);
      if (transform == null) {
        continue;
      }
      const root = transform.worldPosition;
      const score = aimTargetScore(
        {
          cameraPosition,
          cameraForward,
          aimPoint: root.add(heightOffset),
          distance: Math.sqrt(root.distanceSquared(origin)),
        },
        params,
      );
      if (score == null) {
        continue;
      }
      scored.push({entity, score: entity === this.target ? score - Math.max(0, this.aimSwitchMargin) : score});
    }
    scored.sort((a, b) => a.score - b.score);
    return scored.map(entry => entry.entity);
  }

  /**
   * Whether `target` still passes the tag filter it was selected by. Checked
   * every frame, not only on the asynchronous refresh: a target that dies gets
   * its blocked tag (`state.dead`) at once but may keep existing, parked or
   * playing a death, and following it until the next refresh drags the aim and
   * camera after it.
   */
  private isTargetValid(target: Entity, weapon: AutoTargetWeapon): boolean {
    if (target.isDestroyed() || (target === this.snappedTarget && this.clock < this.snappedUntil)) {
      return false;
    }
    const gas = target.getComponent(GASComponent);
    const filter = this.targetFilter(weapon);
    if (gas == null || filter == null || !passesTagFilter(gas, filter)) {
      return false;
    }
    // Health replicates with the killing hit; the dead tag and any death move
    // the target's owner applies afterwards can reach this client later.
    const health = this.healthAttribute.trim();
    return !(health !== '' && gas.hasAttribute(health) && gas.getAttributeValue(health) <= 0);
  }

  /**
   * Whether the locked target moved faster than `maxTargetSpeedMps` since last
   * frame: a snap (a death park, a respawn, a teleport) rather than motion to
   * follow. A snapped target is shut out briefly, so the next refresh does not
   * take it straight back before its dead tag arrives.
   */
  private targetSnapped(target: Entity, position: Vec3, deltaTime: number): boolean {
    const last = this.lastTargetPosition;
    this.lastTargetPosition = position;
    const maxSpeed = this.maxTargetSpeedMps;
    if (last == null || maxSpeed <= 0) {
      return false;
    }
    const allowed = maxSpeed * Math.max(deltaTime, 1 / 120) + SNAP_SLACK_M;
    if (Math.sqrt(last.distanceSquared(position)) <= allowed) {
      return false;
    }
    this.snappedTarget = target;
    this.snappedUntil = this.clock + SNAP_SHUT_OUT_SEC;
    return true;
  }

  private setTarget(
    next: Maybe<Entity>,
    weapon: AutoTargetWeapon,
  ): void {
    if (next != null && !this.isTargetValid(next, weapon)) {
      // An asynchronous refresh can resolve after its pick has died.
      next = null;
    }
    if (next === this.target) {
      this.updateFacingOverride(next);
      return;
    }
    this.target = next;
    this.lastTargetPosition = null;
    if (!next) {
      if (
        this.targetAimProvider != null &&
        weapon.aimProvider === this.targetAimProvider
      ) {
        weapon.aimProvider = this.priorAimProvider;
      }
      this.targetAimProvider = null;
      this.hasFacingDirection = false;
      this.facing?.setFacingOverride(null);
      return;
    }
    const provider = new TargetAimProvider(
      weapon.muzzleOffset,
      this.targetHeightOffset,
      this.priorAimProvider,
    );
    provider.setTarget(next);
    this.targetAimProvider = provider;
    weapon.aimProvider = provider;
    this.fireElapsed = 1 / Math.max(MIN_FIRE_RATE, weapon.fireRate);
    this.updateFacingOverride(next);
  }

  private updateFacingOverride(target: Maybe<Entity>): void {
    const sourceTransform = this.transform;
    const targetTransform = target?.getComponent(TransformComponent) ?? null;
    if (!sourceTransform || !targetTransform) {
      this.hasFacingDirection = false;
      this.facing?.setFacingOverride(null);
      return;
    }
    const dx = targetTransform.worldPosition.x - sourceTransform.worldPosition.x;
    const dz = targetTransform.worldPosition.z - sourceTransform.worldPosition.z;
    const magSq = dx * dx + dz * dz;
    if (magSq <= 0.000001) {
      this.hasFacingDirection = false;
      this.facing?.setFacingOverride(null);
      return;
    }
    const invMag = 1 / Math.sqrt(magSq);
    this.facingDirectionX = dx * invMag;
    this.facingDirectionZ = dz * invMag;
    this.hasFacingDirection = true;
    this.facing?.setFacingOverride(
      new Vec3(this.facingDirectionX, 0, this.facingDirectionZ),
    );
  }

  private driveTargetingAndAttack(
    deltaTime: number,
    weapon: AutoTargetWeapon,
  ): void {
    const target = this.target;
    const sourceTransform = this.transform;
    const targetTransform = target?.getComponent(TransformComponent) ?? null;
    if (
      !target ||
      !this.isTargetValid(target, weapon) ||
      !sourceTransform ||
      !targetTransform ||
      this.targetSnapped(target, targetTransform.worldPosition, deltaTime)
    ) {
      if (target != null) {
        // Re-query on the next frame rather than waiting out the refresh interval.
        this.refreshElapsed = Number.POSITIVE_INFINITY;
      }
      this.setTarget(null, weapon);
      return;
    }
    if (!this.hasFacingDirection) {
      this.facing?.setFacingOverride(null);
      return;
    }
    if (!this.autoAttackEnabled) {
      this.fireElapsed = 0;
      return;
    }

    const interval = 1 / Math.max(MIN_FIRE_RATE, weapon.fireRate);
    this.fireElapsed = Math.min(interval, this.fireElapsed + deltaTime);
    if (
      this.fireElapsed < interval ||
      this.fireCheckInFlight ||
      !horizontalDirectionsAligned(
        sourceTransform.worldForward,
        this.facingDirectionX,
        this.facingDirectionZ,
        this.alignmentToleranceDegrees,
      )
    ) {
      return;
    }
    this.fireElapsed = 0;
    void this.verifyAndFire(weapon, target).catch((error: unknown): void => {
      console.warn(
        `[AutoTargetWeaponController] fire preflight failed: ${String(error)}`,
      );
    });
  }

  private driveCurrentAimAttack(
    deltaTime: number,
    weapon: AutoTargetWeapon,
  ): void {
    const interval = 1 / Math.max(MIN_FIRE_RATE, weapon.fireRate);
    this.fireElapsed = Math.min(interval, this.fireElapsed + deltaTime);
    if (this.fireElapsed < interval) {
      return;
    }
    this.fireElapsed = 0;
    weapon.fireOnce();
  }

  private async verifyAndFire(
    weaponSnapshot: AutoTargetWeapon,
    targetSnapshot: Entity,
  ): Promise<void> {
    const provider = this.targetAimProvider;
    const transform = this.transform;
    const targetTransform = targetSnapshot.getComponent(TransformComponent);
    if (!provider || !transform || !targetTransform) {
      return;
    }
    const aim = provider.getAim(this.entity);
    if (!aim) {
      return;
    }
    this.fireCheckInFlight = true;
    try {
      const visible = await hasClearShot({
        origin: aim.origin,
        direction: aim.direction,
        distance: Math.min(this.targetRange, weaponSnapshot.reach),
        shooter: this.entity,
        target: targetSnapshot,
        clearIfNothingHit: false,
      });
      if (
        !visible ||
        !this.autoTargetEnabled ||
        !this.autoAttackEnabled ||
        !this.targetingOperational ||
        !this.hasFacingDirection ||
        this.destroyed ||
        weaponSnapshot !== this.weapon ||
        targetSnapshot !== this.target ||
        !horizontalDirectionsAligned(
          transform.worldForward,
          this.facingDirectionX,
          this.facingDirectionZ,
          this.alignmentToleranceDegrees,
        )
      ) {
        if (
          !visible &&
          weaponSnapshot === this.weapon &&
          targetSnapshot === this.target
        ) {
          this.setTarget(null, weaponSnapshot);
        }
        return;
      }
      weaponSnapshot.fireOnce();
    } finally {
      this.fireCheckInFlight = false;
    }
  }
}
