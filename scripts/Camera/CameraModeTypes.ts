/**
 * (c) Meta Platforms, Inc. and affiliates. Confidential and proprietary.
 */

// Camera Scripts v13

/**
 * Shared contract between CameraManager and the individual camera modes.
 *
 * Camera modes are plain classes, NOT Components. CameraManager owns one
 * instance of every mode and switches between them by changing which instance
 * it ticks, so changing camera never adds or removes a component.
 */

import type {CameraComponent, Entity, TransformComponent} from 'meta/worlds';
import {Quaternion, Vec3} from 'meta/worlds';

export enum CameraModeType {
  /** Orbit driven by look input; turns back behind the player after `autoRotateDelay` without it. */
  ThirdPerson = 0,
  /** Eye-level view driven entirely by look input. */
  FirstPerson = 1,
  /** Orbit that eases back behind the player's facing after input stops. */
  Follow = 2,
  /** Orbit locked to the player's facing; ignores look input (one-thumb). */
  AutoFollow = 3,
  /** High-angle orbit the player aims freely, for builder/strategy views. */
  Orbit = 4,
  /** Bird's-eye view looking straight down. */
  TopDown = 5,
  /** Fixed-angle view; pair with an orthographic CameraPlatformComponent. */
  Isometric = 6,
  /** 2D plane view with a fixed Z, for side-scrollers. */
  SideScroll = 7,
  /** Trails the player along +Z (it does not turn with the player), with speed-proportional FOV. */
  Chase = 8,
  /** Fixed placement that optionally pans toward and looks at the player. */
  Static = 9,
  /** ThirdPerson framed close over the player's shoulder, for shooters (the `overShoulder*` tuning). */
  OverShoulder = 10,
}

/**
 * Cross-cutting settings owned by CameraManager and shared by every mode, so
 * one editor property tunes the same concept regardless of the active mode.
 * Mode-specific knobs live as public fields on the mode itself.
 */
export interface CameraTuning {
  targetDistance: number;
  shoulderHeight: number;
  shoulderOffset: number;
  translationSpeed: number;
  rotationSpeed: number;
  followSpeed: number;
  defaultPitch: number;
  minPitch: number;
  maxPitch: number;
  fieldOfView: number;
  enableCollision: boolean;
  collisionSmoothing: boolean;
  autoRotateEnabled: boolean;
  autoRotateDelay: number;
  autoRotateSpeed: number;
  autoRotateDeadZone: number;
  autoRotateRampDuration: number;
  overShoulderDistance: number;
  overShoulderHeight: number;
  overShoulderOffset: number;
  overShoulderPitch: number;
}

/**
 * Per-frame state handed to the active mode.
 *
 * `yaw` and `pitch` are owned by the context rather than by any one mode, so a
 * switch from (say) ThirdPerson to FirstPerson keeps the player's heading
 * instead of snapping.
 */
export interface CameraModeContext {
  readonly cameraEntity: Entity;
  readonly cameraTransform: TransformComponent;
  readonly cameraComponent: CameraComponent | null;
  readonly targetEntity: Entity;
  readonly targetTransform: TransformComponent;
  /**
   * Camera pose as authored in the scene, captured before any mode has run.
   * Static mode needs it because by the time it activates the live transform
   * is wherever the previous mode left the camera.
   */
  readonly authoredPosition: Vec3;
  readonly authoredRotation: Quaternion;
  yaw: number;
  pitch: number;
  /**
   * Look input for this frame in degrees, already scaled by sensitivity.
   * CameraManager zeroes it after the mode has ticked; a mode that ignores
   * look input simply never reads it.
   */
  lookDeltaYaw: number;
  lookDeltaPitch: number;
  /** World time of the most recent non-zero look input, for auto-rotate. */
  lastLookInputTime: number;
  /**
   * The horizontal direction the player steers this frame (`MovementAbility.getMovementDirection()`),
   * zero while nothing steers. Auto-rotate follows it, so a script that moves the player, a moving
   * platform or a push does not turn the camera.
   */
  movementDirection: Vec3;
  worldTime: number;
  /**
   * True while a gameplay look override (`CameraManager.setLookOverride`)
   * steers `yaw` and `pitch`: a mode applies the look delta but skips its own
   * smoothing and auto-rotation, so the override's motion is what is shown.
   */
  steering: boolean;
}

export interface CameraModeResult {
  position: Vec3;
  rotation: Quaternion;
  /** Requested FOV in degrees; omit to leave the current FOV alone. */
  fov?: number;
}

export interface ICameraMode {
  readonly type: CameraModeType;
  /** Called when this mode becomes active, and on player (re)spawn. */
  onActivate?(ctx: CameraModeContext, tuning: CameraTuning): void;
  /** Called when another mode takes over. */
  onDeactivate?(): void;
  /** After `setLook` / `lookAt` set `ctx.yaw` and `ctx.pitch`: an easing mode jumps there. */
  onLookSet?(ctx: CameraModeContext): void;
  update(
    ctx: CameraModeContext,
    tuning: CameraTuning,
    deltaTime: number,
  ): CameraModeResult | null;
}

/** Shortest signed difference between two angles, wrapped to [-180, 180]. */
/**
 * True for modes the player aims (the camera follows look input or the player's
 * facing), where what the camera faces is what the player means. False for the
 * fixed-angle modes (TopDown, Isometric, SideScroll, Static) and unknown values.
 */
export function isPlayerAimedMode(mode: number): boolean {
  switch (mode) {
    case CameraModeType.ThirdPerson:
    case CameraModeType.OverShoulder:
    case CameraModeType.FirstPerson:
    case CameraModeType.Follow:
    case CameraModeType.AutoFollow:
    case CameraModeType.Orbit:
    case CameraModeType.Chase:
      return true;
    default:
      return false;
  }
}

export function shortestAngleDelta(from: number, to: number): number {
  return ((((to - from + 180) % 360) + 360) % 360) - 180;
}

/**
 * Frame-rate independent interpolation factor. Matches the exponential decay
 * used throughout MHE's C++ camera code: lerp = 1 - pow(4, -speed * dt).
 */
export function smoothingFactor(speed: number, deltaTime: number): number {
  return 1.0 - Math.pow(4.0, -speed * deltaTime);
}

export function clampAngle(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** Yaw in degrees that points along the entity's forward (local -Z). */
export function facingYawDegrees(transform: TransformComponent): number {
  const forward = transform.worldRotation.mulVec3(Vec3.forward);
  return Math.atan2(-forward.x, -forward.z) * (180 / Math.PI);
}

/** Camera rotation from yaw/pitch, decomposed to keep roll at zero. */
export function yawPitchRotation(yaw: number, pitch: number): Quaternion {
  return Quaternion.fromEuler(new Vec3(0, yaw, 0)).mul(
    Quaternion.fromEuler(new Vec3(pitch, 0, 0)),
  );
}

const RAD_TO_DEG = 180 / Math.PI;
const MIN_HORIZONTAL = 0.0001;

/**
 * Yaw and pitch, in degrees, that face `direction`, in the convention of
 * `yawPitchRotation`: yaw 0 faces -Z, positive pitch looks up. Null for a
 * direction straight up or down, which has no yaw.
 */
export function directionYawPitch(direction: Vec3): {yaw: number; pitch: number} | null {
  const horizontal = Math.hypot(direction.x, direction.z);
  if (horizontal < MIN_HORIZONTAL) {
    return null;
  }
  return {
    yaw: Math.atan2(-direction.x, -direction.z) * RAD_TO_DEG,
    pitch: Math.atan2(direction.y, horizontal) * RAD_TO_DEG,
  };
}
