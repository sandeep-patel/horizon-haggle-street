/**
 * (c) Meta Platforms, Inc. and affiliates. Confidential and proprietary.
 */

// Actor Framework Scripts v43

// Most seconds one frame counts toward the switch, so one long frame (a hitch)
// cannot skip the debounce.
const MAX_STEP_SECONDS = 0.2;

/**
 * Whether a target is in sight, debounced so a line grazing a wall corner does
 * not flip the answer on every cast. The answer belongs to one target: a new
 * target, or a `reset` (pursuit resuming after a pause), starts hidden until
 * that target's own line has read clear for `switchSeconds`. Raw answers change
 * only when a cast lands, so `switchSeconds` must exceed the cast interval for a
 * single odd cast to be ignored.
 */
export class SightDebounce {
  private answer = false;
  private disagreeSeconds = 0;
  private target: object | null = null;

  private readonly switchSeconds: number;

  constructor(switchSeconds: number) {
    this.switchSeconds = switchSeconds;
  }

  /** The debounced answer for the target last passed to `update`. */
  get inSight(): boolean {
    return this.answer;
  }

  /** Starts `target` hidden, dropping any partial switch. */
  reset(target: object | null): void {
    this.target = target;
    this.answer = false;
    this.disagreeSeconds = 0;
  }

  /** Feeds one frame's raw answer for `target` and returns the debounced one. */
  update(target: object | null, clear: boolean, deltaTime: number): boolean {
    if (target !== this.target) {
      this.reset(target);
    }
    if (clear === this.answer) {
      this.disagreeSeconds = 0;
      return this.answer;
    }
    const step = Number.isFinite(deltaTime) && deltaTime > 0 ? Math.min(deltaTime, MAX_STEP_SECONDS) : 0;
    this.disagreeSeconds += step;
    if (this.disagreeSeconds >= this.switchSeconds) {
      this.answer = clear;
      this.disagreeSeconds = 0;
    }
    return this.answer;
  }
}
