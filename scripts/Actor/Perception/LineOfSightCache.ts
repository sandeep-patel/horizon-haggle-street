/**
 * (c) Meta Platforms, Inc. and affiliates. Confidential and proprietary.
 */

// Actor Framework Scripts v43

import {Vec3, type Entity} from 'meta/worlds';
import {PhysicsSightQuery, type SightQuery} from './SightQuery';

// A cast sent this many check intervals ago (and at least this many seconds
// ago) no longer describes the scene.
const STALE_AFTER_INTERVALS = 3;
const MIN_STALE_SECONDS = 0.5;
// Most seconds one frame advances the clock, so one long frame (a hitch) ages
// answers no more than an ordinary frame does.
const MAX_STEP_SECONDS = 0.2;
// Seconds an entry nobody asks about is kept.
const FORGET_AFTER_SECONDS = 5;

interface Entry {
  clear: boolean;
  /** Clock time the cast that produced `clear` was sent; -Infinity before any. */
  answerSentAt: number;
  /** Clock time the latest cast was sent. */
  sentAt: number;
  /** Where the shooter and target stood when the latest cast was sent. */
  shooterAt: Vec3 | null;
  targetAt: Vec3 | null;
  pending: boolean;
  lastAskedAt: number;
}

/**
 * Whether a shooter's line of sight to each of its targets is open: the
 * `SightQuery.hasClearShot` answer (no triggers, the shooter skipped, the
 * target counts as reached, anything else blocks) from `eyeHeight` above the
 * shooter's root to `targetAimHeight` above the target's root, kept per
 * target so a caller can poll any number of targets every frame. With
 * `worldOnly` it asks `SightQuery.isWorldClear` instead: only world geometry
 * blocks, so the line is for looking rather than shooting.
 *
 * The cast is asynchronous, so `isClear` answers from the latest settled
 * cast and casts again once the last one was sent `checkInterval` ago (or
 * once it settles, if it took longer), or sooner once either end has moved
 * `recastMoveMeters`. A cast is stale once it was sent three intervals ago,
 * and at least half a second ago, on a clock that advances at most 0.2 s per
 * frame, so one long frame ages nothing. No answer yet or a failed cast reads
 * blocked. An answer stays
 * good while its cast is fresh, or while a successor sent before it went
 * stale is still out and fresh, so steady physics latency under the stale
 * window never flickers. A cast still out when stale gets a successor and
 * the answer reads blocked; an answer that lands after its cast went stale
 * never holds. One cache serves one shooter (answers are kept per target).
 * The caller owns the clock: `tick` once per frame.
 */
export class LineOfSightCache {
  /** Seconds between casts per target. */
  checkInterval: number = 0.15;
  /** Height (m) above the shooter's root the line leaves from. */
  eyeHeight: number = 1.0;
  /** Height (m) above the target's root the line ends at. */
  targetAimHeight: number = 1.0;
  /** Meters either end may move before the line is cast again early; 0 waits for the interval. */
  recastMoveMeters: number = 0;
  /**
   * When true, only world geometry blocks (`SightQuery.isWorldClear`, with the
   * shooter and the target skipped): a line for looking, not for shooting.
   */
  worldOnly: boolean = false;
  /** Line-of-sight oracle. Replaced in tests. */
  sightQuery: SightQuery = new PhysicsSightQuery();

  private readonly entries = new Map<Entity, Entry>();
  private clock = 0;
  private hasWarnedQueryThrew = false;

  /** Advances the clock one frame (at most `MAX_STEP_SECONDS`) and drops entries nobody asked about lately. */
  tick(dt: number): void {
    this.clock += Math.min(Math.max(dt, 0), MAX_STEP_SECONDS);
    if (this.entries.size === 0) {
      return;
    }
    for (const [target, entry] of this.entries) {
      if (target.valid === false || this.clock - entry.lastAskedAt > FORGET_AFTER_SECONDS) {
        this.entries.delete(target);
      }
    }
  }

  /** Whether the line from `shooter` at `shooterPos` to `target` at `targetPos` is open. Casts when due. */
  isClear(shooter: Entity, shooterPos: Vec3, target: Entity, targetPos: Vec3): boolean {
    let entry = this.entries.get(target);
    if (entry == null) {
      entry = {
        clear: false,
        answerSentAt: Number.NEGATIVE_INFINITY,
        sentAt: Number.NEGATIVE_INFINITY,
        shooterAt: null,
        targetAt: null,
        pending: false,
        lastAskedAt: this.clock,
      };
      this.entries.set(target, entry);
    }
    entry.lastAskedAt = this.clock;
    const due = entry.pending
      ? this.isStale(entry.sentAt)
      : this.clock - entry.sentAt >= this.checkInterval || this.moved(entry, shooterPos, targetPos);
    if (due) {
      this.cast(entry, shooter, target, {shooterPos, targetPos});
    }
    return entry.clear && this.answerHolds(entry);
  }

  /** Whether the held answer still describes the scene; see the class doc. */
  private answerHolds(entry: Entry): boolean {
    if (!this.isStale(entry.answerSentAt)) {
      return true;
    }
    // A successor sent while this answer was still fresh, and itself still fresh.
    return (
      entry.pending &&
      entry.sentAt > entry.answerSentAt &&
      entry.sentAt - entry.answerSentAt < this.staleAfter() &&
      !this.isStale(entry.sentAt)
    );
  }

  /**
   * Whether `isClear` for `target` answers from a settled cast that still
   * holds, rather than reading blocked for want of one (none yet, or stale).
   */
  hasAnswer(target: Entity): boolean {
    const entry = this.entries.get(target);
    return entry != null && this.answerHolds(entry);
  }

  /** Drops `target`'s answer: it reads blocked until a new cast lands, and a cast still out is ignored. */
  forget(target: Entity | null): void {
    if (target != null) {
      this.entries.delete(target);
    }
  }

  private staleAfter(): number {
    return Math.max(this.checkInterval * STALE_AFTER_INTERVALS, MIN_STALE_SECONDS);
  }

  private isStale(sentAt: number): boolean {
    return this.clock - sentAt >= this.staleAfter();
  }

  private moved(entry: Entry, shooterPos: Vec3, targetPos: Vec3): boolean {
    const limit = this.recastMoveMeters;
    if (limit <= 0 || entry.shooterAt == null || entry.targetAt == null) {
      return false;
    }
    const limitSq = limit * limit;
    return entry.shooterAt.distanceSquared(shooterPos) > limitSq || entry.targetAt.distanceSquared(targetPos) > limitSq;
  }

  private cast(entry: Entry, shooter: Entity, target: Entity, at: {shooterPos: Vec3; targetPos: Vec3}): void {
    const sentAt = this.clock;
    entry.pending = true;
    entry.sentAt = sentAt;
    // Vec3 is immutable, so holding the caller's positions cannot see them change.
    entry.shooterAt = at.shooterPos;
    entry.targetAt = at.targetPos;
    const settle = (clear: boolean): void => {
      if (sentAt === entry.sentAt) {
        entry.pending = false;
      }
      // An answer older than the one held describes an earlier scene. (One from
      // a cast gone stale is kept but never holds: see `answerHolds`.)
      if (sentAt < entry.answerSentAt) {
        return;
      }
      entry.answerSentAt = sentAt;
      entry.clear = clear;
    };
    const from = at.shooterPos.add(new Vec3(0, this.eyeHeight, 0));
    const to = at.targetPos.add(new Vec3(0, this.targetAimHeight, 0));
    let query: Promise<boolean>;
    try {
      query = this.worldOnly
        ? this.sightQuery.isWorldClear(from, to, [shooter, target])
        : this.sightQuery.hasClearShot(from, to, shooter, target);
    } catch (error) {
      if (!this.hasWarnedQueryThrew) {
        this.hasWarnedQueryThrew = true;
        console.warn(`[LineOfSightCache] sight query threw; treating the line as blocked: ${String(error)}`);
      }
      settle(false);
      return;
    }
    query.then(settle, () => settle(false));
  }
}
