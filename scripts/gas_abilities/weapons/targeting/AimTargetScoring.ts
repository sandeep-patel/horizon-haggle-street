/**
 * (c) Meta Platforms, Inc. and affiliates. Confidential and proprietary.
 */

// GAS Ability Scripts v15

/**
 * Aim-based target scoring for `AutoTargetWeaponController`
 * (`targetSelection: 'aim'`): pick the target the player is pointing the
 * camera at, not merely the nearest one.
 *
 * WHEN TO USE IT. Only when the camera is where the player aims: third person,
 * first person, follow and other `isPlayerAimedMode` modes. In a top-down,
 * isometric, side-scroll or static camera the camera's forward says nothing
 * about intent, so selection there should stay `'nearest'`; the controller's
 * `'auto'` setting makes exactly that choice from the active camera mode.
 *
 * THE SCORE (lower is better), for a target whose aim point is `P`, seen from
 * a camera at `O` looking along unit `F`, at `distance` meters from the player:
 *
 *   along = dot(P - O, F)                      how far down the crosshair ray P sits
 *   perp  = |(P - O) - F * along|              meters from the crosshair ray to P
 *   score = closeWeightAt(distance) * perp + distanceWeight * distance
 *
 * Every term is in meters, so the settings read directly: with
 * `distanceWeight` 0.05, a target 20 m further away pays as much as one 1 m
 * further off the crosshair ray.
 *
 * WHY THE PERPENDICULAR DISTANCE, IN METERS. It is how far the crosshair ray
 * misses the target. For the same angle off the crosshair a far target misses
 * by more meters, so it already favours nearer targets at the same screen
 * offset, which a pure angle would not.
 *
 * WHY A CLOSE-RANGE DISCOUNT (`closeRange`, `closeWeight`). A target a few
 * meters away is large on screen: the player "is aiming at it" even with the
 * crosshair a fair way off its centre, and in third person the camera sits
 * behind the player, so a near target's miss distance is inflated by that
 * offset. Without the discount, a far target that happens to sit almost
 * exactly on the crosshair ray beats the near one the player can plainly see.
 * The perpendicular term is therefore multiplied by `closeWeight` at 0 m,
 * rising linearly to 1 at `closeRange` and beyond: a ramp, not a step, so a
 * target walking across `closeRange` does not suddenly change score.
 *
 * WHY A CONE (`maxAngleDeg`). Anything behind the camera, or far off its
 * forward, is not being aimed at, however near; it is skipped rather than
 * scored. 180 or more turns the cone off.
 *
 * WHY HYSTERESIS (`switchMargin`, applied by the controller). Two targets
 * with nearly equal scores would otherwise trade the lock back and forth every
 * refresh as either moves a little. The current target's score is lowered by
 * the margin, so another must be better by more than that to take the lock.
 *
 * Worked examples at the defaults (third person, camera ~4 m behind the
 * player): a target 4 m away 10 degrees off the crosshair scores 0.96; one 5 m
 * away 15 degrees off 1.71; 12 m away 3 degrees off 1.44; 25 m away 1 degree
 * off 1.76. So an on-screen near target beats a far target sitting on the
 * crosshair, while a target 5 m away 30 degrees off (3.06, near the edge of a
 * portrait screen) loses to it.
 *
 * TUNING.
 *  - Locks jump to far targets near the crosshair while something closer is on
 *    screen: lower `closeWeight`, raise `closeRange`, or raise `distanceWeight`.
 *  - Locks stick to near targets the player is not aiming at: raise
 *    `closeWeight` toward 1, or lower `distanceWeight`.
 *  - Off-screen targets get picked: lower `maxAngleDeg` (portrait screens
 *    are narrow; their horizontal half-view is often under 30 degrees).
 *  - The lock flickers between neighbours: raise `switchMargin`.
 *  - Retargeting by moving the crosshair feels sluggish: lower `switchMargin`.
 *  - With the camera look override's `playerInput: 'ignore'`, the camera stays
 *    on the current target, so it always scores best and the player cannot
 *    retarget by aiming. Pair aim selection with `'yield'` or `'blend'`.
 */

import {Vec3} from 'meta/worlds';

export interface AimScoringParams {
  /** Targets further off the camera's forward than this, in degrees, are skipped. 180 or more disables. */
  maxAngleDeg: number;
  /** Distance, in meters from the player, below which the aim term is discounted. 0 disables the discount. */
  closeRange: number;
  /** Multiplier on the aim term at 0 m, ramping linearly to 1 at `closeRange`. */
  closeWeight: number;
  /** Score added per meter of distance from the player. */
  distanceWeight: number;
}

export const DEFAULT_AIM_SCORING: Readonly<AimScoringParams> = {
  maxAngleDeg: 45,
  closeRange: 10,
  closeWeight: 0.25,
  distanceWeight: 0.05,
};

/** Default score margin, in meters, a new target must win by to take the lock from the current one. */
export const DEFAULT_AIM_SWITCH_MARGIN = 0.3;

const RAD_TO_DEG = 180 / Math.PI;

/** The aim term's multiplier for a target `distance` meters from the player. */
export function closeWeightAt(distance: number, params: AimScoringParams): number {
  if (params.closeRange <= 0) {
    return 1;
  }
  const weight = Math.max(0, Math.min(1, params.closeWeight));
  return weight + (1 - weight) * Math.min(1, Math.max(0, distance) / params.closeRange);
}

/** One candidate as `aimTargetScore` sees it. */
export interface AimCandidate {
  cameraPosition: Vec3;
  /** The camera's forward; need not be normalized. */
  cameraForward: Vec3;
  /** The point on the target the weapon aims at. */
  aimPoint: Vec3;
  /** Meters from the player to the target. */
  distance: number;
}

/**
 * The score of `candidate`; lower is better. Null when the target is behind
 * the camera or outside the `maxAngleDeg` cone.
 */
export function aimTargetScore(candidate: AimCandidate, params: AimScoringParams): number | null {
  const {cameraPosition, cameraForward, aimPoint, distance} = candidate;
  const forwardLength = cameraForward.magnitude();
  if (forwardLength <= 0.000001) {
    return null;
  }
  const toTarget = aimPoint.sub(cameraPosition);
  const along =
    (toTarget.x * cameraForward.x + toTarget.y * cameraForward.y + toTarget.z * cameraForward.z) / forwardLength;
  if (along <= 0) {
    return null;
  }
  const perp = Math.sqrt(Math.max(0, toTarget.magnitudeSquared() - along * along));
  if (params.maxAngleDeg < 180 && Math.atan2(perp, along) * RAD_TO_DEG > params.maxAngleDeg) {
    return null;
  }
  return closeWeightAt(distance, params) * perp + params.distanceWeight * Math.max(0, distance);
}
