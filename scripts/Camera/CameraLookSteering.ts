/**
 * (c) Meta Platforms, Inc. and affiliates. Confidential and proprietary.
 */

// Camera Scripts v13

/**
 * The look override: gameplay steering of the camera toward a wanted view
 * direction (`CameraManager.setLookOverride`), and the motion profile that
 * turns the view there without ever passing it.
 *
 * HOW AN OVERRIDE DRIVES THE CAMERA, each frame, in `CameraManager`:
 *
 *  1. Only in the camera modes the player aims (`isPlayerAimedMode`: Third
 *     Person, First Person, Follow, AutoFollow, Orbit, Chase). Fixed-angle
 *     modes (TopDown, Isometric, SideScroll, Static) ignore the override.
 *  2. The player's look input for the frame is handled by `playerInput`:
 *     - `'yield'` (default): any look input pauses the lock, and so does a
 *       finger merely resting on the look area (`CameraManager.setLookInputHeld`,
 *       raised by the touch look drag on touch-down, before it moves). The
 *       camera is the player's, and behaves exactly as with no override. Once
 *       the finger is up and `resumeDelaySec` passes with no look input, the
 *       lock takes over again, starting from rest and speeding up, so it does
 *       not jerk.
 *     - `'ignore'`: look input is dropped. The lock alone turns the camera.
 *     - `'blend'`: look input, scaled by `lookScale`, adds to the lock's turn
 *       every frame. The player can push against the lock, which pulls back.
 *     Camera kicks (weapon recoil, `CameraManager.kick`) are not player input:
 *     they apply in every policy, scaled by `kickScale`, and never pause a
 *     `'yield'` lock.
 *  3. While the lock steers, the turn toward `direction` is added to the
 *     frame's look delta, so the mode applies it the way it applies a drag. The
 *     mode skips its own rotation smoothing and auto-rotation for that frame
 *     (`CameraModeContext.steering`), so the motion shown is exactly the one
 *     below.
 *  4. The turn follows a speed profile: it speeds up at
 *     `angularAccelerationDegPerSec2` up to `maxAngularSpeedDegPerSec`, and
 *     brakes at the same rate approaching `direction`. Each frame's step is
 *     also capped at the angle still to go, so the view never passes the wanted
 *     direction and swings back. It keeps easing toward a moving direction
 *     every frame, with no dead zone, so it follows smoothly instead of
 *     stopping and restarting.
 *  5. Pitch is clamped to the camera's pitch limits; `affectPitch: false`
 *     leaves pitch to the player and the mode.
 */

import {Vec3} from 'meta/worlds';
import {shortestAngleDelta} from './CameraModeTypes';

/** How the player's own look input interacts with a look override; see the module comment. */
export type LookOverridePlayerInput = 'yield' | 'ignore' | 'blend';

/** Legal `playerInput` values, for editor descriptions and warnings. */
export const LOOK_OVERRIDE_PLAYER_INPUTS: readonly string[] = ['yield', 'ignore', 'blend'];

/** Gameplay steering of the camera's view direction (`CameraManager.setLookOverride`). See the module comment. */
export interface CameraLookOverride {
  /**
   * The world-space direction the camera should face; need not be normalized.
   * CameraManager reads it every frame, so a caller following something that
   * moves updates this field in place. Straight up or down is ignored.
   */
  direction: Vec3;
  /** Top turn speed, in degrees per second. Default 360; 0 or less has no limit. */
  maxAngularSpeedDegPerSec?: number;
  /**
   * How fast the turn speeds up, and brakes approaching `direction`, in
   * degrees per second squared. Higher snaps harder, lower glides. Default
   * 1440; 0 or less starts and stops at full speed.
   */
  angularAccelerationDegPerSec2?: number;
  /** Steer pitch as well as yaw. Default true. */
  affectPitch?: boolean;
  /** What the player's look input does while the override is held. Default `'yield'`. */
  playerInput?: LookOverridePlayerInput;
  /** `'yield'` only: seconds after the look finger lifts, with no look input, before the lock takes over again. Default 0.5. */
  resumeDelaySec?: number;
  /** `'blend'` only: multiplier on the player's look input. Below 1 makes aim stickier. Default 1. */
  lookScale?: number;
  /** Multiplier on camera kicks (weapon recoil) while held, in every policy. 0 keeps the view on `direction`. Default 1. */
  kickScale?: number;
}

export const DEFAULT_LOOK_MAX_ANGULAR_SPEED = 360;
export const DEFAULT_LOOK_ANGULAR_ACCELERATION = 1440;
export const DEFAULT_LOOK_RESUME_DELAY = 0.5;

const ARRIVED_DEG = 0.0001;

/** `value` as a player-input policy; anything else reads as the default `'yield'`. */
export function lookOverridePlayerInput(value: string | undefined): LookOverridePlayerInput {
  return value === 'ignore' || value === 'blend' ? value : 'yield';
}

/** What a steering keeps between frames: its turn speed and the (yaw, pitch) direction it last turned in. */
export interface LookSteeringState {
  speed: number;
  dirYaw: number;
  dirPitch: number;
}

export function newLookSteeringState(): LookSteeringState {
  return {speed: 0, dirYaw: 0, dirPitch: 0};
}

/** Back to rest: the next step speeds up from zero. */
export function resetLookSteering(state: LookSteeringState): void {
  state.speed = 0;
  state.dirYaw = 0;
  state.dirPitch = 0;
}

/**
 * This frame's turn, in degrees, toward `error` (yaw, pitch) still to go,
 * updating `state`.
 *
 * The carried speed is first projected onto the new error direction, so a goal
 * that swings round does not keep its old momentum sideways. It then ramps up
 * at the acceleration, is capped at the top speed, and is held to
 * sqrt(2 * acceleration * error) so it can brake to rest exactly at the goal.
 * The step runs along the error and is never longer than it, so the view
 * cannot pass the wanted direction, whatever the frame time or goal motion.
 */
export function stepLookSteering(
  state: LookSteeringState,
  error: {yaw: number; pitch: number},
  deltaTime: number,
  params: CameraLookOverride,
): {yaw: number; pitch: number} {
  const errorYaw = error.yaw;
  const errorPitch = error.pitch;
  const remaining = Math.hypot(errorYaw, errorPitch);
  if (remaining <= ARRIVED_DEG || deltaTime <= 0) {
    resetLookSteering(state);
    return {yaw: 0, pitch: 0};
  }
  const dirYaw = errorYaw / remaining;
  const dirPitch = errorPitch / remaining;
  const carried = state.speed * Math.max(0, state.dirYaw * dirYaw + state.dirPitch * dirPitch);
  const maxSpeedSetting = params.maxAngularSpeedDegPerSec ?? DEFAULT_LOOK_MAX_ANGULAR_SPEED;
  const accelerationSetting = params.angularAccelerationDegPerSec2 ?? DEFAULT_LOOK_ANGULAR_ACCELERATION;
  const maxSpeed = maxSpeedSetting > 0 ? maxSpeedSetting : Infinity;
  const speed =
    accelerationSetting > 0
      ? Math.min(carried + accelerationSetting * deltaTime, maxSpeed, Math.sqrt(2 * accelerationSetting * remaining))
      : maxSpeed;
  const step = Math.min(speed * deltaTime, remaining);
  state.speed = step >= remaining ? 0 : speed;
  state.dirYaw = dirYaw;
  state.dirPitch = dirPitch;
  return {yaw: dirYaw * step, pitch: dirPitch * step};
}

/** The yaw error, in degrees, from `currentYaw` to `goalYaw`, the short way round. */
export function yawError(currentYaw: number, goalYaw: number): number {
  return shortestAngleDelta(currentYaw, goalYaw);
}
