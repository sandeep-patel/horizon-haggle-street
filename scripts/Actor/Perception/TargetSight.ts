/**
 * (c) Meta Platforms, Inc. and affiliates. Confidential and proprietary.
 */

// Actor Framework Scripts v43

import {Vec3, type Entity} from 'meta/worlds';
import {LineOfSightCache} from './LineOfSightCache';
import {SightDebounce} from './SightDebounce';

// World-time seconds between two ticks past which the frames between were
// skipped (an owner that stopped updating its follower, e.g. a dormant timed
// follow): the cache's clock did not age through them, so its answer is dropped.
const MAX_TICK_GAP_SECONDS = 0.5;

/** How a `TargetSight` looks: cast cadence, line heights and the debounce. */
export interface TargetSightOptions {
  /** Seconds between casts; the only cast trigger (no early recast on movement). */
  checkInterval: number;
  /** Height (m) above the looker's root the line leaves from. */
  eyeHeight: number;
  /** Height (m) above the looker's root the line ends at, over the target's XZ position. */
  aimHeight: number;
  /** Seconds a changed answer must hold; above `checkInterval`, so one cast cannot flip it. */
  switchSeconds: number;
}

/**
 * Whether a follower can see its target through world geometry (characters
 * do not block), debounced. Every frame call `tick`, then exactly one of
 * `check` or `pause`. `pause` (settled, another facing mode, no valid target)
 * casts nothing while the cache keeps aging. The next `check` keeps the
 * debounced answer only if the target's last cast is still fresh; otherwise,
 * or after skipped frames, it starts hidden until a fresh cast reads clear.
 * Casts stay on the `checkInterval` cadence across pauses.
 *
 * The line ends over the target's XZ position at the looker's own height, not
 * at the target's root: a large prop's pivot (a castle pivoted at its center,
 * or below ground) would otherwise lift the line over a wall that still blocks
 * the path, or sink it into the floor. A target on a ledge or cliff reads
 * hidden until the geometry between them is clear at the looker's height.
 */
export class TargetSight {
  readonly lines = new LineOfSightCache();
  private readonly debounce: SightDebounce;
  private paused = true;
  private skippedFrames = false;
  private frameSeconds = 0;
  private lastTickAt: number | null = null;

  constructor(options: TargetSightOptions) {
    this.lines.worldOnly = true;
    this.lines.checkInterval = options.checkInterval;
    this.lines.eyeHeight = options.eyeHeight;
    this.lines.targetAimHeight = options.aimHeight;
    this.debounce = new SightDebounce(options.switchSeconds);
  }

  /** The debounced answer; false while paused. */
  get inSight(): boolean {
    return !this.paused && this.debounce.inSight;
  }

  /** Advances the clocks one frame (`nowSeconds` is world time); call before `check` or `pause`. */
  tick(deltaTime: number, nowSeconds: number): void {
    if (this.lastTickAt != null && nowSeconds - this.lastTickAt > MAX_TICK_GAP_SECONDS) {
      this.skippedFrames = true;
    }
    this.lastTickAt = nowSeconds;
    this.frameSeconds = Number.isFinite(deltaTime) && deltaTime > 0 ? deltaTime : 0;
    this.lines.tick(this.frameSeconds);
  }

  /** This frame does not check. */
  pause(): void {
    this.paused = true;
  }

  /** This frame checks `target`; returns the debounced answer. */
  check(looker: Entity, lookerPos: Vec3, target: Entity, targetPos: Vec3): boolean {
    if (this.skippedFrames) {
      this.lines.forget(target);
      this.debounce.reset(target);
    } else if (this.paused && !this.lines.hasAnswer(target)) {
      this.debounce.reset(target);
    }
    this.skippedFrames = false;
    this.paused = false;
    const aimPos = new Vec3(targetPos.x, lookerPos.y, targetPos.z);
    return this.debounce.update(target, this.lines.isClear(looker, lookerPos, target, aimPos), this.frameSeconds);
  }
}

/**
 * `faceTargetInSight` facing: `toTarget` when `facesTarget` (settled, or the
 * target in sight), else the travel heading. A null choice (inside the arrival
 * tolerance, or no travel heading yet) keeps `previous`, so the behavior never
 * drops its body-direction bid mid-follow.
 */
export function faceTargetInSightDirection(
  facesTarget: boolean,
  toTarget: Vec3 | null,
  travel: Vec3 | null,
  previous: Vec3 | null,
): Vec3 | null {
  return (facesTarget ? toTarget : travel) ?? previous;
}
