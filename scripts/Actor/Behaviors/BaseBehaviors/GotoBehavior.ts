/**
 * (c) Meta Platforms, Inc. and affiliates. Confidential and proprietary.
 */

// Actor Framework Scripts v43

import {
  Vec3,
  TransformComponent,
  NavMeshComponent,
  CharacterControllerBase,
} from 'meta/worlds';
import { NavMeshLookup } from '../../../Navigation/NavMeshLookup';
import { logActorBehavior } from '../../Utilities/ActorBehaviorLog';
import {ActorNavMeshAgentDriver} from '../../Controllers/Implementations/ActorNavMeshAgentDriver';
import {ActorJumpLinkMoveParams, ActorNavMeshJumpTraversal, type ActorJumpLink} from '../../Controllers/Implementations/ActorNavMeshJumpTraversal';
import {NAV_MESH_LINK_AREA_JUMP} from '../../Utilities/NavMeshLinkTrajectory';
import {characterCapsuleOriginOffset} from '../../../Character/Physics/WorldsGroundInfoComponent';
import type {IActorJump} from '../../Controllers/Definitions/IActorJump';
import { ActorBehavior } from 'meta/worlds';
import type { ActorBehaviorManager } from 'meta/worlds';
import type { ActorController } from 'meta/worlds';
import {
  ActorMovementControllerTypeId,
  type ActorMovementController,
  ActorMoveParams,
  ActorPathSegment,
} from 'meta/worlds';
import {
  ActorBodyDirectionControllerTypeId,
  type ActorBodyDirectionController,
  ActorBodyDirectionParams,
} from 'meta/worlds';

/** Reusable XZ-plane mask (Y zeroed) for horizontal distance checks. */
const XZ_MASK = new Vec3(1, 0, 1);

/**
 * A destination gets an `is heading to` line only this far (XZ) from the actor
 * and from the last one logged: closer to the actor it is a stop, not a goal,
 * and closer to the last one it is the same goal nudged.
 */
const GOAL_LOG_MIN_M = 1.0;

/** Compact XZ formatter for the path-outcome observability logs. */
function fmtXZ(v: Vec3): string {
  return `(${v.x.toFixed(1)},${v.z.toFixed(1)})`;
}

/**
 * Higher-precision XZ formatter for the [GotoTrace] samples. Those are consumed
 * as measurements (distance to a goal, inside/outside an obstacle footprint),
 * where fmtXZ's 0.1 rounding is a tenth of a typical wall thickness.
 */
function fmtXZPrecise(v: Vec3): string {
  return `(${v.x.toFixed(3)},${v.z.toFixed(3)})`;
}

// Minimum update ticks between periodic repaths, gated together with
// repathInterval (a wall-clock floor). A low frame rate gives too few ticks
// per interval to advance past path[0] (which sits at the actor's own
// position), so without a frame floor the actor repaths itself back to the
// start every cycle and never leaves spawn.
const MIN_UPDATES_PER_REPATH = 10;

/** Cadence (seconds) between [GotoTrace] position samples while travelling. */
const TRACE_INTERVAL = 0.5;

/**
 * Minimum frame time (seconds) for [GotoTrace] to emit at all.
 *
 * The trace exists for the headless character-eval runtime, which ticks far
 * slower than any shipping build, so frame time doubles as the environment
 * discriminator: a live game stays silent without a build flag the eval
 * worlds have no way to set. Calibrated, not guessed: two
 * `navmesh_wall_detour` anvil runs (n=2882) measured min 0.181 / median 0.249 /
 * max 0.589s, so this value sits ~3.6x below the slowest eval frame and ~3x
 * above a 60Hz game (0.017).
 */
const TRACE_MIN_DELTA_S = 0.05;

/**
 * XZ magnitude below which a transform read is the unset (0,0,0) default rather
 * than a real position.
 */
const UNSET_TRANSFORM_EPSILON = 1e-4;

/**
 * Smoothing factor for the exponential mean frame time — a ~20-frame time
 * constant, so a lone hitch moves the mean by 1/20th of its excess.
 *
 * WHY 20 and not a longer window: the mean's only job is rejecting a lone
 * hitch, because {@link GotoBehavior.getRuntimeStopDistance}'s `min` already
 * collapses the band on any fast frame. A longer constant buys no extra
 * hitch rejection and costs recovery time when a host genuinely degrades.
 */
const DELTA_TIME_SMOOTHING = 1 / 20;

/**
 * `NavMeshPathStatus.Partial` and `NavMeshPathStatus.NotReady`, compared as
 * numbers so the script still loads on a runtime whose SDK has no such enum.
 */
const PATH_STATUS_PARTIAL = 1;
const PATH_STATUS_NOT_READY = 5;

/** Seconds until the next query after a NavMesh answers `NotReady`. */
const NOT_READY_RETRY_SECONDS = 0.5;

/**
 * How close (m, XZ) the feet must come to a Jump link's take-off before its
 * arc starts. Fixed, because `ActorNavMeshJumpTraversal.begin()` plans the arc
 * from the body: an owner's arrival radius (`distanceToStop`, up to 1 m) or the
 * frame-widened band would launch it early or beside the entry. Well above the
 * 0.05 m inside which `ActorLocomotionController` stops steering, so the mover
 * can always bring the body within it.
 */
const JUMP_TAKEOFF_TOLERANCE = 0.25;

/**
 * Seconds the body may stand still at a Jump take-off while this goto drives
 * Movement before the link is walked as ground instead. A mover that keeps
 * refusing the arc would otherwise hold the actor at the entry for good.
 */
const JUMP_TAKEOFF_STALL_SECONDS = 3;

/** Take-offs or cut ends closer than this (m) are the same point across repaths. */
const SAME_POINT_M = 0.1;

/**
 * A route and, parallel to it, each point's outgoing link area (-1 on the
 * surface; null when unknown). `cut` marks a route that ends short of the goal,
 * at the query's point limit or at the entrance of a link whose landing did not
 * fit; it is queried again from its end.
 */
interface QueriedPath {
  path: Vec3[];
  linkAreaTypes: ReadonlyArray<number> | null;
  cut: boolean;
}

/** A route, the NavMesh not ready to answer yet, or no route. */
type PathQueryResult = QueriedPath | 'notReady' | null;

function samePlace(a: Vec3, b: Vec3): boolean {
  return a.sub(b).magnitude() <= SAME_POINT_M;
}

/**
 * The route's default Jump links, keyed by the index of each take-off point,
 * leaving out one taken off from `skip`.
 */
function defaultJumpLinks(
  path: Vec3[],
  linkAreaTypes: ReadonlyArray<number>,
  skip: Vec3 | null,
): Map<number, ActorJumpLink> {
  const links = new Map<number, ActorJumpLink>();
  // A link on the last point lost its landing to the cut; the route ends there.
  for (let i = 0; i + 1 < path.length; i++) {
    if (linkAreaTypes[i] === NAV_MESH_LINK_AREA_JUMP && (skip == null || !samePlace(path[i], skip))) {
      links.set(i, {start: path[i], end: path[i + 1], endIndex: i + 1});
    }
  }
  return links;
}

/**
 * GotoBehavior — moves an actor to a target position.
 *
 * Uses the actor's server-simulated `NavMeshAgentComponent` when present, feeding
 * its avoidance position and speed through the movement controller. Path queries
 * on the agent's linked mesh are retained for remaining-route distance only.
 * Otherwise auto-detects a `NavMeshComponent` and follows its path, with a
 * straight-line fallback when no usable path is available. An owner-set
 * {@link approachPoint} the navmesh cannot reach routes to the nearest
 * reachable point instead.
 *
 * Set `forceStraightLine = true` to opt out of NavMesh use entirely (cutscene
 * puppets, tutorial actors, deliberately ground-confined entities).
 *
 * `findPath` is async (`Promise<Maybe<Vec3[]>>`); the synchronous `update()`
 * fires-and-forgets the repath and writes the result into `currentPath` when
 * it resolves. The `pathReady` guard suppresses movement until the first
 * resolution to avoid driving toward a stale or default target.
 */
export class GotoBehavior extends ActorBehavior {
  override name: string = 'GotoBehavior';
  private targetPositionValue!: Vec3;
  desiredSpeed: number = 1.0;

  /**
   * Configured arrival tolerance (meters, XZ), and the floor of
   * {@link getRuntimeStopDistance}.
   *
   * Two sites widen it on a slow host — waypoint advance and body-direction
   * release, both steering decisions. Three read it raw: the repath-change
   * test (compares two authored positions), stall detection (a diagnostic the
   * widening would blind), and the `[GotoTrace]` arrival latch (the eval's
   * pass criterion, which must not move with the mitigation it grades).
   */
  distanceToStop: number = 0.1;
  verticalThreshold: number = 0.3;
  // Repath with this interval so that the actor can respond to blocked path.
  // Fallback interval only; assigning targetPosition repaths immediately, so
  // this can be large. Tuned for a static destination; entity-following
  // behaviors pass through a smaller value to re-route as the target moves.
  repathInterval: number = 3.0;

  // Assigning targetPosition repaths immediately when true (discrete goto).
  // When false the target is only stored; repaths run on repathInterval, for
  // continuous trackers (Follow/Flee) that reassign the target every frame.
  repathOnTargetChange: boolean = true;

  // ── Body direction ─────────────────────────────────────────────────
  /**
   * When true (the default), a bare GotoBehavior rotates the actor to face its
   * travel direction — the XZ heading toward the path waypoint it is steering
   * toward — by driving the body-direction controller itself. This makes an
   * actor moved by a plain GotoBehavior turn to look where it walks without any
   * extra behavior (and without a hand-rolled per-frame rotation).
   *
   * Behaviors that compose a GotoBehavior and own body direction themselves
   * (FollowBehavior, FleeBehavior, IdleWanderBehavior, LeadBehavior,
   * SimpleFetchBehavior, UseItemBehavior) set this false on their nested goto
   * so it does not compete with them for the controller.
   */
  shouldFaceDirection: boolean = true;

  /** Angular speed (rad/s) for travel-direction rotation. 3.14 ≈ 180°/s. */
  bodyDirectionAngularSpeed: number = 3.14;

  // ── NavMesh integration ────────────────────────────────────────────
  /** Skip NavMesh discovery and pathfinding; always use straight-line. */
  forceStraightLine: boolean = false;
  /** Snap radius (m) passed to `findPath` for projecting off-mesh endpoints. */
  navMeshSnapDistance: number = 2;
  /** Cap on number of path points returned by `findPath`. */
  navMeshMaxPathSize: number = 50;
  /**
   * Search extent (m) for a reachable stand-in when `findPath` finds no route
   * to an {@link approachPoint}: the navmesh point closest to it at the
   * actor's height. `findClosestPoint` searches a box with this half-extent,
   * so a stand-in can sit up to this far out on each horizontal axis. An approach point sits just outside its target's near
   * wall, so the walkable edge is within agent-radius erosion of it; a point
   * farther away is not on that side, and arriving there would not put the
   * actor in range. Only an owner-set approach point is retried; a plain goal
   * keeps the straight-line fallback. 0 disables the retry.
   */
  navMeshApproachSearchDistance: number = 3;

  /**
   * Reachable point to route to in place of `targetPosition`, for a target
   * the navmesh cannot reach (a large prop whose pivot sits inside its own
   * collider). Routing, steering and the arrival and stall checks aim here;
   * {@link getRemainingPathLength} adds the leftover XZ distance to
   * `targetPosition`, so a caller's standoff is still measured to the target.
   * Null aims at `targetPosition`.
   *
   * Setting or withdrawing it after initialize repaths at once. A move repaths
   * at once only for a discrete goto (`repathOnTargetChange`), past the same
   * `distanceToStop` threshold as `targetPosition`; a continuous tracker's
   * approach point slides with the actor and is picked up by the periodic
   * repath.
   */
  get approachPoint(): Vec3 | null {
    return this.approachPointValue;
  }
  set approachPoint(value: Vec3 | null) {
    const previous = this.approachPointValue;
    this.approachPointValue = value;
    if (!this.initialized || previous === value) {
      return;
    }
    const toggled = (previous == null) !== (value == null);
    let moved = false;
    if (!toggled && this.repathOnTargetChange && previous != null && value != null) {
      const dx = value.x - previous.x;
      const dz = value.z - previous.z;
      moved = dx * dx + dz * dz > this.distanceToStop * this.distanceToStop;
    }
    if (!toggled && !moved) {
      return;
    }
    if (value == null) {
      // Withdrawn: the stand-in served it, so drop it here rather than let
      // update() expire it and repath a second time.
      this.fallbackGoal = null;
      this.fallbackFor = null;
    }
    this.repathTimer = 0;
    this.framesSincePath = 0;
    this.repathAfterJump = true;
    void this.updatePath();
  }
  private approachPointValue: Vec3 | null = null;

  /**
   * The navmesh point the last repath substituted for an unreachable goal, and
   * the `targetPosition` it was found for; null when the goal itself was
   * routable. Replaced by every resolved repath, and ignored once
   * `targetPosition` has moved more than {@link navMeshSnapDistance}. Keyed to
   * the target rather than to {@link approachPoint}, which an owner may
   * recompute every frame as the actor moves. Both are copies, so neither
   * moves with a Vec3 an owner keeps writing.
   */
  private fallbackGoal: Vec3 | null = null;
  private fallbackFor: Vec3 | null = null;

  protected transformComponent!: TransformComponent;

  /**
   * Character controller driving this actor, when one exists. Null for actors
   * moved by direct transform writes.
   */
  protected characterController: CharacterControllerBase | null = null;

  protected currentPath: Vec3[] = [];
  protected currentTargetIndex: number = 0;
  protected repathTimer: number = 0;

  /** Update ticks since the last repath; frame-floor half of the repath gate. */
  protected framesSincePath: number = 0;

  /**
   * False until the first repath has resolved. Suppresses movement during
   * the gap between `initialize()` and the first async findPath result.
   */
  protected pathReady: boolean = false;

  /** Token used to ignore stale findPath results when a newer repath fires. */
  private repathToken: number = 0;

  /** Set by abandonPath() until the next repath starts. */
  private pathAbandoned: boolean = false;

  private readonly navMeshLookup = new NavMeshLookup({owner: 'GotoBehavior'});
  private navMeshDriver: ActorNavMeshAgentDriver | null = null;
  private jumpTraversal: ActorNavMeshJumpTraversal | null = null;
  private jumpLinks = new Map<number, ActorJumpLink>();
  /** A repath was asked for while a query could not run or commit; landing replans. */
  private repathAfterJump: boolean = false;
  /** The arc this goto saw in flight on its last update; null on the ground. */
  private flightLink: ActorJumpLink | null = null;
  /** The current route ends short of the goal (see {@link QueriedPath}). */
  private routeCut: boolean = false;
  /** The cut route's end was reached and queried again, or a retry ended there again. */
  private cutRequeried: boolean = false;
  /** Where the current cut route ends; null when the route is not cut. */
  private lastCutEnd: Vec3 | null = null;
  private warnedRepeatedCut: boolean = false;
  /** The end of the last committed NavMesh route; null for a straight-line route. */
  private committedEnd: Vec3 | null = null;
  /** The NavMesh is not ready: keep the committed route's end until a new route arrives. */
  private holdingRoute: boolean = false;
  /**
   * A take-off the mover would not leave from, walked as ground until a route
   * no longer uses it or the goal moves from `skippedFor`.
   */
  private skippedTakeoff: Vec3 | null = null;
  private skippedFor: Vec3 | null = null;
  /** Seconds the feet have stood still at the take-off this goto steers to. */
  private takeoffStall: {start: Vec3; seconds: number} | null = null;
  /**
   * A Movement-bucket controller that can play a jump, and the update it was
   * handed to this goto on. The bucket may hold the mover and a separate jump
   * controller in either order; the jump plays on whichever is seen once the
   * mover has accepted take-off.
   */
  private frameJumper: {jumper: IActorJump; frame: number} | null = null;
  private warnedCapsuleOffset: boolean = false;

  /**
   * True once we've warned about an apparently-unbaked NavMesh for this actor,
   * to avoid spamming the log every repath cycle.
   */
  private warnedUnbaked: boolean = false;

  /**
   * Last path-outcome tag emitted by {@link logPathOutcome}, so observability
   * logs fire only when the outcome changes rather than every repath cycle.
   */
  private lastPathOutcome: string = '';

  /**
   * Observability: emit the navmesh path outcome (permanent, unconditional
   * `console.log`) whenever it changes for this actor. findPath success and the
   * "no NavMeshComponent → straight-line" branch are otherwise silent, so a
   * headless/eval run cannot tell a real detour path from a straight-line
   * fallback. Deduped on the outcome tag to avoid per-frame spam; transitions
   * (e.g. PATH_DETOUR → NO_PATH) still re-log because they are signal.
   */
  private logPathOutcome(outcome: string, detail: string): void {
    if (outcome === this.lastPathOutcome) {
      return;
    }
    this.lastPathOutcome = outcome;
    console.log(`[GotoFindPath] ${this.actorLabel()} ${outcome} ${detail}`);
  }

  /** Physical-stall observability: last XZ position, no-progress timer, latch. */
  private stuckLastPos: Vec3 | null = null;
  private stuckTimer: number = 0;
  private stuckLogged: boolean = false;
  /**
   * The waypoint a stall episode is sidestepping from, with its repeat count
   * and the frozen sidestep axis. The axis is captured from the first nudge
   * and reused: recomputing it from the live position each time would rotate
   * it as the body slides, and the alternating sides would stop mirroring the
   * original corridor. A fresh path, arrival, or detour consumption clears it;
   * plain progress does not, so the episode survives the post-nudge slide and
   * the next stall re-bases instead of steering off a dead waypoint.
   */
  private nudgeAnchor: {index: number; point: Vec3; perpX: number; perpZ: number; count: number; inserted: boolean} | null = null;

  /**
   * Seconds of no XZ progress after which a stalled actor nudges itself free.
   * The nudge sidesteps the current waypoint — inserting a temporary detour
   * ahead of a final one, never moving the goal — so a blocked corridor is
   * re-entered from a different angle while a reachable goal still completes.
   * 0 (default) keeps the log-only stall detection, as before.
   */
  stuckNudgeSeconds: number = 0;
  /** Sideways distance (m) of each stuck nudge. */
  stuckNudgeDistance: number = 1.0;

  /**
   * Movement-command observability. The STUCK detector proves the body is not
   * advancing, but not WHY: a zombie can be stuck because the movement
   * controller is still commanding it and physics/geometry pins it in place, or
   * because this behavior lost the controller to a competing behavior (e.g. an
   * EngageCombat that ties on priority) and is no longer being driven at all.
   * These counters make that fork observable — `useController` bumps them every
   * time the framework actually hands this behavior the movement controller, so
   * a stall line can report "still commanded N frames ago" vs "never / long
   * ago". `frameCount` is a monotonic tick counter to anchor the "how long ago".
   */
  private frameCount: number = 0;
  private moveCmdCount: number = 0;
  private lastMoveCmdFrame: number = -1;
  private firstMoveCmdLogged: boolean = false;

  /**
   * Observability: detect when the actor has a path and is not yet at the goal
   * but has physically stopped advancing (XZ speed ~0) for a sustained window —
   * i.e. findPath returned a route the mover cannot traverse (stuck on geometry,
   * corner it cannot round, gap narrower than its collision radius). Logs the
   * stall position once per stall (re-arms if it starts moving again). This is
   * the signal the navmesh/findPath logs cannot give: a valid path that the body
   * fails to follow. Permanent, unconditional console.log.
   */
  private updateStuckDetection(deltaTime: number): void {
    const pos = this.getPosition();
    const goalXZ = this.navGoal()
      .sub(pos)
      .componentMul(XZ_MASK)
      .magnitude();
    // WHY the raw value and not getRuntimeStopDistance(): this disarms the
    // stall diagnostic, it is not an arrival decision. Widening it would blind
    // the detector across a metre-scale radius on exactly the slow hosts the
    // detector was written for.
    if (!this.pathReady || goalXZ <= this.distanceToStop) {
      this.stuckTimer = 0;
      this.stuckLogged = false;
      this.clearNudgeAnchor();
      this.stuckLastPos = pos;
      return;
    }
    const moved =
      this.stuckLastPos != null
        ? pos.sub(this.stuckLastPos).componentMul(XZ_MASK).magnitude()
        : 0;
    this.stuckLastPos = pos;
    // Below ~0.05 m/s of XZ travel this frame = effectively not advancing.
    const stalled = moved < 0.05 * deltaTime + 1e-4;
    this.updateTakeoffStall(stalled, deltaTime);
    if (stalled) {
      this.stuckTimer += deltaTime;
    } else {
      // Progress resets the stall clock, but not the nudge anchor: the slide
      // toward a sidestep is movement, and dropping the episode here would
      // orphan the detour and restart alternation on the next stall. The
      // anchor lives until a fresh path, arrival, or detour consumption.
      this.stuckTimer = 0;
      this.stuckLogged = false;
    }
    if (this.stuckTimer >= 2.0 && !this.stuckLogged) {
      this.stuckLogged = true;
      const wp = this.getCurrentTargetPosition();
      // moveCmds/lastMoveCmdFrame are the fork: a stall while still being
      // commanded (lastMoveCmdFrame ≈ frameCount) is a physics/geometry pin; a
      // stall with 0 commands or a stale lastMoveCmdFrame means this behavior
      // never got, or lost, the movement controller (priority-tie starvation).
      console.log(
        `[GotoFindPath] ${this.actorLabel()} STUCK at ${fmtXZ(
          pos,
        )} dist_to_goal=${goalXZ.toFixed(1)} wp ${this.currentTargetIndex}/${this.currentPath.length
        } moveCmds=${this.moveCmdCount} lastCmdFrame=${this.lastMoveCmdFrame
        }/${this.frameCount}` + (wp ? ` steering->${fmtXZ(wp)}` : ''),
      );
    }
    if (this.stuckNudgeSeconds > 0 && this.stuckTimer >= this.stuckNudgeSeconds) {
      this.nudgeAroundWaypoint(pos);
    }
  }

  /**
   * Walks a Jump link as ground once the feet have stood still at its take-off,
   * within the band the movers accept, for {@link JUMP_TAKEOFF_STALL_SECONDS}
   * while this goto drives Movement: the mover is refusing the arc, and each
   * repath would only rebuild the same link. Being blocked on the approach does
   * not count, and leaving the take-off resets the seconds, except while this
   * goto's own stuck-nudge episode is anchored at it. Repaths keep them.
   */
  private updateTakeoffStall(stalled: boolean, deltaTime: number): void {
    const link = !this.forceStraightLine && this.navMeshDriver?.agent == null
      ? this.jumpLinks.get(this.currentTargetIndex)
      : undefined;
    if (link == null) {
      this.takeoffStall = null;
      return;
    }
    const delta = link.start.sub(this.getNavigationPosition());
    const atTakeoff = Math.hypot(delta.x, delta.z) <= JUMP_TAKEOFF_TOLERANCE &&
      Math.abs(delta.y) <= this.verticalThreshold;
    if (!atTakeoff) {
      // Walking out to a sidestep and back, which restores the take-off before
      // the feet are in the band again, is part of the same refusal.
      if (this.nudgeAnchor?.index !== this.currentTargetIndex) {
        this.takeoffStall = null;
      }
      return;
    }
    const commanded = this.desiredSpeed > 0 && this.lastMoveCmdFrame >= this.frameCount - 1;
    if (!stalled || !commanded) {
      return;
    }
    let stall = this.takeoffStall;
    if (stall == null || !samePlace(stall.start, link.start)) {
      stall = {start: link.start, seconds: 0};
      this.takeoffStall = stall;
    }
    stall.seconds += deltaTime;
    if (stall.seconds < JUMP_TAKEOFF_STALL_SECONDS) {
      return;
    }
    this.takeoffStall = null;
    this.skippedTakeoff = link.start;
    // A copy, so a goal an owner writes in place does not move it.
    const goal = this.navGoal();
    this.skippedFor = new Vec3(goal.x, goal.y, goal.z);
    this.jumpLinks.delete(this.currentTargetIndex);
    console.warn(
      `[GotoBehavior] ${this.actorLabel()} could not take off from the Jump link at ${fmtXZ(link.start)} ` +
      `in ${JUMP_TAKEOFF_STALL_SECONDS}s; walking the link as ground.`,
    );
    this.logPathOutcome('JUMP_TAKEOFF_REFUSED', `${fmtXZ(link.start)}->${fmtXZ(link.end)} walked as ground`);
  }

  /**
   * Recovery for a detected stall: steps the current waypoint sideways so the
   * next frames steer around whatever pins the body, then resets the stall
   * clock (but not the log latch, so the stall still reads as one stall). The
   * first nudge of an episode also grants the sidestep a full repath interval —
   * a periodic repath landing right after would otherwise rebuild the blocking
   * route and drop the nudge, as would an in-flight path result, which the
   * token bump discards. A
   * stalled final waypoint (straight-line and direct paths) inserts a
   * temporary sidestep ahead of the goal instead of moving the arrival test
   * off the authored destination; repeat nudges replace that sidestep rather
   * than stacking more. Repeated stalls alternate sides around the waypoint
   * the episode started from (left, right, then a larger left), so the target
   * zigzags out instead of spiraling one way into the blocker.
   */
  private nudgeAroundWaypoint(pos: Vec3): void {
    this.stuckTimer = 0;
    const index = this.currentTargetIndex;
    if (index < 0 || index >= this.currentPath.length) {
      return;
    }
    let anchor = this.nudgeAnchor;
    if (!anchor || anchor.index !== index) {
      const wp = this.currentPath[index];
      const bx = wp.x - pos.x;
      const bz = wp.z - pos.z;
      const blen = Math.sqrt(bx * bx + bz * bz);
      if (blen < 1e-4) {
        // Flush against the waypoint: nothing to sidestep around, and no
        // clock or token is touched, so a denied nudge never starves repaths.
        return;
      }
      anchor = {index, point: new Vec3(wp.x, wp.y, wp.z), perpX: -bz / blen, perpZ: bx / blen, count: 0, inserted: false};
      this.nudgeAnchor = anchor;
    }
    // The first nudge of an episode grants the sidestep a full repath interval,
    // and any in-flight path result predating it is stale: a periodic repath
    // landing right after would otherwise rebuild the blocking route and drop
    // the nudge. Once per episode, not per repeat nudge, or the resets and the
    // token bump would starve every repath while the body stays pinned.
    if (anchor.count === 0) {
      this.repathTimer = 0;
      this.framesSincePath = 0;
      this.repathToken++;
    }
    const side = anchor.count % 2 === 0 ? 1 : -1;
    // Widening pairs zigzag out (left, right, then larger), but the growth is
    // capped: a body that never moves would otherwise walk the waypoint
    // metres off.
    const pair = Math.min(Math.floor(anchor.count / 2), 3);
    const distance = Math.max(0.1, this.stuckNudgeDistance) * (1 + 0.5 * pair);
    const nudged = new Vec3(
      anchor.point.x + anchor.perpX * side * distance,
      anchor.point.y,
      anchor.point.z + anchor.perpZ * side * distance,
    );
    anchor.count++;
    if (index >= this.currentPath.length - 1 && !anchor.inserted) {
      this.currentPath.splice(index, 0, nudged);
      anchor.inserted = true;
    } else {
      this.currentPath[index] = nudged;
    }
  }

  /** [GotoTrace] cadence accumulator and one-shot arrival latch. */
  private traceTimer: number = 0;
  private traceArrivalLogged: boolean = false;

  /**
   * Observability: emit this actor's OWNER-side XZ position on a fixed cadence
   * while it is travelling, plus one line the moment it arrives.
   *
   * The [GotoFindPath] markers report which route the navmesh returned; they do
   * not report where the body actually went. A WebDriver reader cannot recover
   * that either: the entity endpoints resolve the CLIENT world
   * (TravelFramework::getWorldContext defaults to world::kClient), where a
   * server-simulated NPC is a replica whose transform is interpolated between
   * network snapshots. This trace runs on the owner, so it is the position the
   * simulation actually produced, before replication.
   *
   * Gated on isOwned() so a proxy copy on another endpoint cannot emit an
   * interpolated duplicate of the same actor, and on pathReady so an actor that
   * has not begun travelling stays silent.
   */
  private updateTrace(deltaTime: number): void {
    if (!this.pathReady || !this.getEntity().isOwned()) {
      return;
    }
    // Frame-time gate: silent in a live game, active in the slow headless eval
    // runtime. See TRACE_MIN_DELTA_S.
    if (deltaTime <= TRACE_MIN_DELTA_S) {
      return;
    }
    const pos = this.getPosition();
    // A freshly created actor reads the unset (0,0,0) transform for the ticks
    // between entity creation and the spawner writing its spawn position.
    // Dropping those reads stays safe in a world whose obstacle straddles the
    // origin: a real crossing spans the obstacle's whole thickness over several
    // samples, so losing the one that lands within epsilon of dead centre
    // cannot change a clip verdict, whereas keeping the unset reads would
    // manufacture one.
    if (
      Math.abs(pos.x) < UNSET_TRANSFORM_EPSILON &&
      Math.abs(pos.z) < UNSET_TRANSFORM_EPSILON
    ) {
      return;
    }
    const goalXZ = this.navGoal()
      .sub(pos)
      .componentMul(XZ_MASK)
      .magnitude();
    // WHY the raw value and not getRuntimeStopDistance(): this latch is the
    // eval's pass criterion, and the widened band is the mitigation under test.
    // Grading the mitigation with a threshold that moves with it lets a run go
    // green because the band grew rather than because the NPC arrived — at 5m/s
    // on a 0.5s host that is a 2.5m acceptance radius. The band the actor was
    // actually steering by is reported on the cadence line instead.
    if (goalXZ <= this.distanceToStop) {
      // Latched rather than rate-limited: a world that destroys an actor on
      // arrival can remove it on this very tick, so the arrival sample must not
      // wait for the next cadence slot.
      if (!this.traceArrivalLogged) {
        this.traceArrivalLogged = true;
        console.log(
          `[GotoTrace] ${this.actorLabel()} ARRIVED at ${fmtXZPrecise(pos)}`,
        );
      }
      return;
    }
    this.traceArrivalLogged = false;
    this.traceTimer += deltaTime;
    if (this.traceTimer < TRACE_INTERVAL) {
      return;
    }
    this.traceTimer = 0;
    // The trailing fields characterise the server tick the sample was taken on
    // (frame time, commanded speed, and how stale the current path is), which is
    // what separates "the mover is slow" from "the mover is starved of frames"
    // when a wave misses the goal. The eval's parser anchors on " at (x,z)" and
    // ignores anything after it, so these are additive.
    console.log(
      `[GotoTrace] ${this.actorLabel()} at ${fmtXZPrecise(pos)}` +
      ` deltaTime=${deltaTime.toFixed(3)}` +
      ` speed=${this.desiredSpeed}` +
      ` band=${this.getRuntimeStopDistance().toFixed(2)}` +
      ` repathTimer=${this.repathTimer.toFixed(2)}` +
      ` framesSincePath=${this.framesSincePath}`,
    );
  }

  /**
   * Unique per-instance actor label shared by every [GotoTrace] / [GotoFindPath]
   * marker: the entity name followed by the engine's unique debug id, e.g.
   * `Zombie(Id: 4294967297 NetId: 12)`.
   *
   * The bare name is NOT unique -- `spawnTemplate` gives every instance of a
   * wave the same one, so a ten-zombie wave emits ten interleaved streams that
   * all read `Zombie` and no reader (human or parser) can tell them apart.
   * `entity.toString()` supplies the unique part. Tagging the STUCK and
   * path-outcome markers with the same label is what lets a stall be tied to a
   * specific zombie and cross-referenced against that zombie's [GotoTrace]
   * position stream.
   *
   * The name is KEPT rather than replaced because `toString()` alone carries
   * no name (`NativeEntityManager::getEntityDebugString` formats exactly
   * `(Id: <id> NetId: <id>)`), and consumers select these markers by NPC-name
   * keyword -- see the pathfinding_obstacle eval's
   * `_root_name_is_zombie_distinctive`. An id-only label would match no
   * keyword, so every sample would be dropped and the eval would silently fall
   * back to the interpolated client-side positions this trace exists to avoid.
   */
  private actorLabel(): string {
    const entity = this.getEntity();
    if (!entity.valid) {
      return '<destroyed>';
    }
    return `${entity.name}${entity.toString()}`;
  }

  /**
   * Exponential mean of recent frame times; see {@link DELTA_TIME_SMOOTHING}.
   */
  private meanDeltaTime: number = 0;
  private meanDeltaTimeSeeded: boolean = false;

  /** This frame's raw frame time; sizes {@link getRuntimeStopDistance}. */
  private lastDeltaTime: number = 0;

  private recordDeltaTime(deltaTime: number): void {
    // WHY: the mean is absorbing — `mean += (NaN - mean) * k` stays NaN for
    // the actor's whole life. update() already sanitizes, so this only has to
    // reject the zero it substitutes for a bad frame, which must not seed the
    // mean or collapse the band to zero via `lastDeltaTime`.
    if (!Number.isFinite(deltaTime) || deltaTime <= 0) {
      return;
    }
    this.lastDeltaTime = deltaTime;
    // Seeding to the first sample rather than 0 keeps the mean at the true
    // frame time from frame one, instead of ramping up out of a cold start.
    if (!this.meanDeltaTimeSeeded) {
      this.meanDeltaTime = deltaTime;
      this.meanDeltaTimeSeeded = true;
      return;
    }
    this.meanDeltaTime +=
      (deltaTime - this.meanDeltaTime) * DELTA_TIME_SMOOTHING;
  }

  /**
   * Arrival tolerance to use this frame: the configured `distanceToStop`, or
   * one frame's travel if that is larger.
   *
   * WHY THIS EXISTS — and what is NOT claimed. NPCs steered by a kinematic
   * character controller fail to reach their navmesh waypoints in the headless
   * character-eval runtime (~0.5s frames). D116072221 identified one cause, the
   * root/child transform-sync wobble, and fixed it at the mover; the scenario
   * still fails, so a residual position error remains and its mechanism is not
   * yet established. This is therefore a MITIGATION, not a fix for a understood
   * failure: it makes waypoint advance tolerant of a position error on the
   * order of one frame's travel, whatever produces it. Do not read the formula
   * as a model of the underlying bug.
   *
   * The band is `deltaTime * desiredSpeed` — the distance the actor covers in a
   * frame — floored at the configured value. At 60Hz that term is below the
   * 0.1m default for any speed under 6 m/s, so shipping actors are unaffected.
   *
   * `min(mean, current)` sizes it, which is deliberately the conservative pick
   * on both sides: the mean alone would let a slow spawn frame hold a
   * metre-scale band open for ~20 frames on a healthy host, and the current
   * frame alone would let one hitch do the same for a frame. Taking the smaller
   * widens only while BOTH the recent average and this frame agree the host is
   * slow, and collapses on the first frame either disagrees. That over-reaction
   * guard is close to free here: replayed over the logged frames of three
   * `navmesh_wall_detour` runs, the `min` costs coverage on no frame of the
   * latest run and 0.4% of the two older ones.
   *
   * Known gap: a host that degrades from fast to slow after the actor spawns
   * leaves the mean low for ~10 frames, so the band lags the degradation.
   * Accepted — the eval runtime is slow from the actor's first frame, which
   * `recordDeltaTime` seeds from.
   */
  getRuntimeStopDistance(): number {
    const frameTravel =
      Math.min(this.meanDeltaTime, this.lastDeltaTime) * this.desiredSpeed;
    return Math.max(this.distanceToStop, frameTravel);
  }

  /** True once initialize() has run (transformComponent is available). */
  private initialized: boolean = false;

  /**
   * Destination the actor moves toward. Assigning a new target immediately
   * queries a fresh path, so `repathInterval` can be large without delaying
   * the actor's response to a new destination; the periodic repath is then
   * only a fallback for path invalidation.
   */
  get targetPosition(): Vec3 {
    return this.targetPositionValue;
  }
  set targetPosition(value: Vec3) {
    const previous = this.targetPositionValue;
    this.targetPositionValue = value;
    // Only discrete-goto callers repath on assignment. Continuous trackers
    // (repathOnTargetChange=false) reassign every frame and repath on the
    // interval, so skip the change-check allocation on their hot path. Pre-init
    // assignments are picked up by initialize()'s own updatePath().
    if (!this.initialized || !this.repathOnTargetChange) {
      return;
    }
    // distanceToStop (arrival tolerance) doubles as the repath-change
    // threshold: a reassignment within it is treated as the same target.
    //
    // WHY the raw value and not getRuntimeStopDistance(): this compares two
    // AUTHORED positions, not a sampled actor position against a target, so the
    // discrete-step overshoot the widening exists to absorb cannot occur here.
    // Widening it would swallow real retargets up to the widened band and
    // suppress the repath until the periodic fallback fires.
    const changed =
      this.pathAbandoned ||
      previous == null ||
      previous.sub(value).componentMul(XZ_MASK).magnitude() >
      this.distanceToStop;
    if (changed) {
      // Reset both halves of the repath gate so the periodic repath does not
      // fire right after this setter-triggered repath.
      this.repathTimer = 0;
      this.framesSincePath = 0;
      this.repathAfterJump = true;
      this.skippedTakeoff = null;
      this.skippedFor = null;
      this.takeoffStall = null;
      this.logGoal();
      void this.updatePath();
    }
  }

  /** Last destination an `is heading to` line named. */
  private loggedGoal: Vec3 | null = null;

  /**
   * `[ActorBehavior] <actor> GotoBehavior is heading to (x, y, z)` for a
   * discrete destination (see {@link GOAL_LOG_MIN_M}). Continuous trackers
   * (`repathOnTargetChange` false) reassign the target every frame and never
   * reach here; the behavior that drives them logs what they follow.
   */
  private logGoal(): void {
    const goal = this.targetPositionValue;
    const fromActor = goal.sub(this.getPosition()).componentMul(XZ_MASK).magnitude();
    const fromLogged = this.loggedGoal
      ? goal.sub(this.loggedGoal).componentMul(XZ_MASK).magnitude()
      : Infinity;
    if (fromActor < GOAL_LOG_MIN_M || fromLogged < GOAL_LOG_MIN_M) {
      return;
    }
    this.loggedGoal = goal;
    logActorBehavior(
      this,
      `is heading to (${goal.x.toFixed(2)}, ${goal.y.toFixed(2)}, ${goal.z.toFixed(2)})`,
    );
  }

  /**
   * Travel-direction facing computed this frame when `shouldFaceDirection` is
   * true. Null when facing is not being driven (flag off, no path yet, or the
   * actor has effectively arrived), which releases the body-direction
   * controller so the actor holds its facing at rest.
   */
  protected desiredBodyDirection: Vec3 | null = null;

  override initialize(
    behaviorManager: ActorBehaviorManager,
  ): void {
    super.initialize(behaviorManager);
    const entity = this.getEntity();
    this.transformComponent = entity.getComponent(TransformComponent)!;
    this.characterController =
      entity.getComponent(CharacterControllerBase) ??
      entity
        .getChildrenWithComponent(CharacterControllerBase, true)[0]
        ?.getComponent(CharacterControllerBase) ??
      null;
    this.navMeshDriver = ActorNavMeshAgentDriver.forEntity(entity);
    this.jumpTraversal = ActorNavMeshJumpTraversal.forEntity(entity);
    this.initialized = true;

    // A destination assigned before initialize() skipped the setter's line.
    if (this.repathOnTargetChange && this.targetPositionValue != null) {
      this.logGoal();
    }
    void this.updatePath();
  }

  /**
   * How far a no-agent body's origin sits above its feet: 0 without a character
   * controller (or with a crowd agent), null when its capsule cannot be read.
   */
  private capsuleOffset(): number | null {
    return !this.forceStraightLine && this.navMeshDriver?.agent == null
      ? characterCapsuleOriginOffset(this.characterController)
      : 0;
  }

  /** Once per actor. Without the offset the movers cannot plan an arc, so Jump links are walked. */
  private warnUnreadableCapsule(): void {
    if (!this.warnedCapsuleOffset) {
      this.warnedCapsuleOffset = true;
      console.warn(
        `[GotoBehavior] ${this.actorLabel()} cannot read its character capsule; ` +
        'navigating from the body origin and walking Jump links as ground.',
      );
    }
  }

  /** The body's feet position: getPosition() minus a no-agent KCC's capsule origin offset. */
  private getNavigationPosition(): Vec3 {
    const position = this.getPosition();
    const capsule = this.capsuleOffset();
    if (capsule == null) {
      this.warnUnreadableCapsule();
    }
    const offset = capsule ?? 0;
    return offset === 0 ? position : new Vec3(position.x, position.y - offset, position.z);
  }

  /**
   * The actor's authoritative position.
   *
   * A character controller integrates its capsule on its own entity during
   * kPrePhysics; this entity's transform only catches up on the next frame's
   * syncCharacterTransform, so it trails the body by a full frame — over a
   * metre per frame at the eval runtime's ~4Hz tick. Steering, repath start
   * points, and waypoint advance all have to read the body, not the trailing
   * transform. Falls back to the transform for actors with no controller.
   */
  protected getPosition(): Vec3 {
    return (
      this.characterController?.simulatedPosition ??
      this.transformComponent.worldPosition
    );
  }

  update(deltaTime: number): void {
    if (this.getEntity().isDestroyed()) {
      return;
    }
    this.frameCount++;

    // WHY: sanitize once here rather than per-consumer. Every accumulator
    // below is additive, and `repathTimer` has no path back from NaN — its
    // reset is gated on `repathTimer >= repathInterval`, false for NaN — so a
    // single bad frame would kill periodic repathing for the actor's life.
    // Zero is the natural "this frame did not happen" value: it advances no
    // timer, and recordDeltaTime discards it rather than storing it, so the
    // arrival band keeps the previous frame's value instead of collapsing.
    const frameDelta =
      Number.isFinite(deltaTime) && deltaTime > 0 ? deltaTime : 0;

    // Feeds getRuntimeStopDistance(); must precede every arrival check below.
    this.recordDeltaTime(frameDelta);

    const completed = this.jumpTraversal?.takeCompleted(this) ?? null;
    const inFlight = this.jumpTraversal?.linkFor(this) ?? null;
    // A query issued on one side of an arc must not resolve onto the other.
    if (inFlight !== this.flightLink || completed != null) {
      ++this.repathToken;
    }
    const cancelled = this.flightLink != null && inFlight == null && completed == null;
    this.flightLink = inFlight;
    if (completed != null) {
      // endIndex indexes the route that issued the jump; the link's identity in
      // jumpLinks proves that route is still current.
      if (!this.repathAfterJump && this.jumpLinks.get(completed.endIndex - 1) === completed) {
        this.currentTargetIndex = completed.endIndex;
      } else {
        this.abandonPath();
      }
    } else if (cancelled) {
      // Stopped mid-arc (movement takeover, freeze, stop): the route still
      // points at a take-off the body has left.
      this.abandonPath();
    }
    if (!this.forceStraightLine && inFlight != null) {
      this.takeoffStall = null;
      this.updateBodyDirection();
      return;
    }

    if (this.jumpLinks.size > 0 && this.capsuleOffset() == null) {
      this.warnUnreadableCapsule();
      this.jumpLinks.clear();
    }

    // A stand-in that stopped standing in leaves the route ending at a goal the
    // last query could not reach, so query again now rather than steer at it
    // until the periodic repath.
    const standInExpired = this.expireStaleStandIn();
    if (standInExpired && this.jumpLinks.size > 0) {
      this.abandonPath();
    }

    // Always update the final target position every frame so straight-line
    // tracking follows a moving target without waiting for the next repath.
    this.updateFinalTargetPosition();

    this.repathTimer += frameDelta;
    this.framesSincePath++;
    // Gate the periodic repath on BOTH the wall-clock interval and a minimum
    // tick count, so a low frame rate cannot repath before the actor has
    // advanced past path[0].
    if (
      this.pathAbandoned ||
      standInExpired ||
      (this.repathTimer >= this.repathInterval &&
        this.framesSincePath >= MIN_UPDATES_PER_REPATH)
    ) {
      this.repathTimer = 0;
      this.framesSincePath = 0;
      void this.updatePath();
    }

    this.updateTargetProgress();
    this.updateBodyDirection();
    this.updateStuckDetection(frameDelta);
    this.updateTrace(frameDelta);
  }

  /**
   * Computes the travel-direction facing for a bare GotoBehavior: the XZ
   * heading from the actor toward the path waypoint it is steering toward this
   * frame. Releases (null) once the actor is within
   * {@link getRuntimeStopDistance} of that waypoint so it holds its facing at
   * rest instead of spinning on a degenerate heading — so on a slow host it
   * releases from the same widened band the waypoint advance uses, not from
   * the configured `distanceToStop`. No-op (null) when `shouldFaceDirection`
   * is false — an owning behavior controls body direction — or before the
   * first path resolves.
   */
  protected updateBodyDirection(): void {
    if (!this.shouldFaceDirection) {
      this.desiredBodyDirection = null;
      return;
    }
    if (!this.forceStraightLine && this.navMeshDriver?.agent != null) {
      this.desiredBodyDirection = this.desiredSpeed > 0
        ? this.navMeshDriver.getTravelDirection(this)
        : null;
      return;
    }
    if (!this.pathReady) {
      this.desiredBodyDirection = null;
      return;
    }

    const waypoint = this.getCurrentWaypoint();
    if (!waypoint) {
      this.desiredBodyDirection = null;
      return;
    }

    const toWaypoint = waypoint.sub(this.getPosition());
    const headingXZ = new Vec3(toWaypoint.x, 0, toWaypoint.z);
    if (headingXZ.magnitude() > this.getRuntimeStopDistance()) {
      this.desiredBodyDirection = headingXZ.normalize();
    } else {
      this.desiredBodyDirection = null;
    }
  }

  /**
   * Updates the last point in the path to the current targetPosition.
   * This ensures the path endpoint is always up-to-date without expensive repathing.
   */
  protected updateFinalTargetPosition(): void {
    if (this.currentPath.length > 0) {
      // A cut route keeps its own end: past it may lie a gap the cut omitted. A
      // route held while the NavMesh is not ready keeps the end its query checked.
      if (!this.routeCut && !this.holdingRoute) {
        this.currentPath[this.currentPath.length - 1] = this.navGoal();
      }
    } else {
      this.currentPath = [this.navGoal()];
      this.currentTargetIndex = 0;
      this.nudgeAnchor = null;
    }
  }

  protected updateTargetProgress(): void {
    if (
      this.currentPath.length === 0 ||
      this.currentTargetIndex >= this.currentPath.length
    ) {
      return;
    }

    const position = this.getNavigationPosition();

    // Advance through intermediate points when close enough
    while (this.currentTargetIndex < this.currentPath.length - 1) {
      if (!this.forceStraightLine && this.navMeshDriver?.agent == null && this.jumpLinks.has(this.currentTargetIndex)) {
        // Reaching a take-off sidestep heads back to the take-off; the anchor
        // stays so a repeat stall alternates sides.
        const anchor = this.nudgeAnchor;
        if (anchor?.index === this.currentTargetIndex && this.currentPath[anchor.index] !== anchor.point &&
          this.currentPath[anchor.index].sub(position).componentMul(XZ_MASK).magnitude() < this.getRuntimeStopDistance()) {
          this.currentPath[anchor.index] = anchor.point;
        }
        return;
      }
      const targetPoint = this.currentPath[this.currentTargetIndex];
      const deltaPosition = targetPoint.sub(position);
      if (Math.abs(deltaPosition.y) >= this.verticalThreshold) {
        return;
      }
      const horizontalDistance = deltaPosition.componentMul(XZ_MASK).magnitude();
      if (horizontalDistance >= this.getRuntimeStopDistance()) {
        return;
      }

      this.currentTargetIndex++;
    }

    if (this.routeCut && !this.cutRequeried && this.currentTargetIndex === this.currentPath.length - 1) {
      const delta = this.currentPath[this.currentTargetIndex].sub(position);
      if (Math.abs(delta.y) < this.verticalThreshold &&
        delta.componentMul(XZ_MASK).magnitude() < this.getRuntimeStopDistance()) {
        // Continue from where the cut route ends.
        this.cutRequeried = true;
        this.repathTimer = 0;
        this.framesSincePath = 0;
        void this.updatePath();
      }
    }

    if (this.nudgeAnchor && this.currentTargetIndex > this.nudgeAnchor.index) {
      this.clearNudgeAnchor();
    }
  }

  /**
   * Rolls back the nudge episode's path edit — splicing out an inserted
   * sidestep or restoring a displaced waypoint — and drops the anchor.
   * Arrival and consume exit through here, so an actor that reaches the goal
   * with a detour still pending does not walk back out to it.
   */
  private clearNudgeAnchor(): void {
    const anchor = this.nudgeAnchor;
    this.nudgeAnchor = null;
    if (!anchor) {
      return;
    }
    if (anchor.inserted) {
      // The detour is gone either way: remove the inserted sidestep so the
      // path rejoins the authored waypoints instead of keeping a stale detour
      // (or a duplicated goal) ahead of the cursor.
      this.currentPath.splice(anchor.index, 1);
      if (this.currentTargetIndex > anchor.index) {
        this.currentTargetIndex--;
      }
    } else {
      // The route rejoins the authored waypoint instead of steering the rest
      // of the episode off the displaced coordinate.
      this.currentPath[anchor.index] = anchor.point;
    }
  }

  /**
   * Recomputes the path. If a NavMesh is available, queries it asynchronously
   * and writes the result back into `currentPath` when it resolves. An
   * {@link approachPoint} with no path is retried at the nearest reachable
   * point; straight-line is the fallback for no mesh, a query failure, or no
   * path.
   * Override in subclasses to implement custom pathfinding.
   */
  protected async updatePath(): Promise<void> {
    if (!this.forceStraightLine && this.jumpTraversal?.linkFor(this) != null) {
      // No query from the airborne body: the landing replans instead.
      this.repathAfterJump = true;
      return;
    }
    this.pathAbandoned = false;
    if (this.forceStraightLine) {
      this.useStraightLinePath();
      return;
    }

    const navMesh = this.resolveNavMeshComponent();
    if (!navMesh) {
      this.logPathOutcome(
        'NO_NAVMESH',
        `no usable NavMesh (none in the world, none fits this actor here, or several and its size is unknown); straight-line to ${fmtXZ(
          this.targetPosition,
        )}`,
      );
      this.useStraightLinePath();
      return;
    }

    const start = this.getNavigationPosition();
    const target = this.targetPosition;
    const end = this.approachPoint ?? target;
    const myToken = ++this.repathToken;

    let found: PathQueryResult;
    try {
      found = await this.queryPath(navMesh, start, end);
    } catch (e) {
      // A superseded or abandoned query must not replace the newer route.
      if (myToken !== this.repathToken || this.jumpTraversal?.linkFor(this) != null) {
        return;
      }
      console.warn(
        '[GotoBehavior] navmesh findPath threw; falling back to straight-line',
        e,
      );
      // Include the error message in the marker itself: a headless run greps only
      // the [GotoFindPath] line, so without this the native failure (e.g. the
      // "ErrorUnexpected ... NavMeshApi::findPath" that flags an unbaked navmesh)
      // is lost from the grep-able signal.
      this.logPathOutcome(
        'FINDPATH_THREW',
        `${fmtXZ(start)}->${fmtXZ(end)} error=${e instanceof Error ? e.message : String(e)
        }`,
      );
      this.useStraightLinePath();
      return;
    }

    // Discard stale results from a superseded repath.
    if (myToken !== this.repathToken || this.jumpTraversal?.linkFor(this) != null) {
      return;
    }

    if (found === 'notReady') {
      this.holdUntilNavMeshReady(start, end);
      return;
    }

    if (found == null) {
      // An owner-set approach point beside a large prop can still land just
      // off the navmesh. Route to the nearest reachable point instead of
      // walking straight into whatever stands between. An unbaked navmesh has
      // no point to offer, and a plain goal is never retried, so both keep the
      // straight-line fallback below.
      const approach = this.approachPoint != null
        ? await this.findApproachPath(navMesh, start, end)
        : null;
      if (myToken !== this.repathToken || this.jumpTraversal?.linkFor(this) != null) {
        return;
      }
      if (approach === 'notReady') {
        this.holdUntilNavMeshReady(start, end);
        return;
      }
      if (approach != null && 'error' in approach) {
        console.warn(
          '[GotoBehavior] navmesh approach retry threw; falling back to straight-line',
          approach.error,
        );
        this.logPathOutcome(
          'FINDPATH_THREW',
          `${fmtXZ(start)}->${fmtXZ(end)} approach retry error=${approach.error instanceof Error ? approach.error.message : String(approach.error)
          }`,
        );
        this.useStraightLinePath();
        return;
      }
      if (approach != null) {
        this.commitPath(approach);
        this.fallbackGoal = new Vec3(approach.goal.x, approach.goal.y, approach.goal.z);
        this.fallbackFor = new Vec3(target.x, target.y, target.z);
        this.logPathOutcome(
          approach.path.length > 2 ? 'PATH_DETOUR' : 'PATH_DIRECT',
          `${fmtXZ(start)}->${fmtXZ(end)} ${approach.path.length} waypoints ` +
          `end@${fmtXZ(approach.goal)} (goal off navmesh; nearest reachable point)`,
        );
        return;
      }
      // findPath returning null/empty in the presence of a NavMesh entity is
      // most commonly caused by the NavMesh being unbaked (no walkable
      // polygons exist). Distinguish this from "no NavMesh entity at all" so
      // authors can fix the underlying problem (run bake_nav_mesh) rather
      // than chase phantom pathfinding bugs. Warn once per actor.
      if (!this.warnedUnbaked) {
        this.warnedUnbaked = true;
        console.warn(
          '[GotoBehavior] NavMesh entity exists but findPath returned no path. ' +
          'Most likely cause: the NavMesh was not baked or not up to date. ' +
          'Run bake_nav_mesh on the NavMesh entity. ' +
          'Falling back to straight-line until a valid path is available.',
        );
      } else {
        console.debug(
          '[GotoBehavior] navmesh returned empty path; falling back to straight-line',
        );
      }
      this.logPathOutcome(
        'NO_PATH',
        `${fmtXZ(start)}->${fmtXZ(end)} (empty path; likely unbaked or ` +
        `disconnected navmesh — cannot route around obstacle)`,
      );
      this.useStraightLinePath();
      return;
    }

    this.fallbackGoal = null;
    this.fallbackFor = null;
    this.commitPath(found);
    const path = found.path;
    // A 2-point path is start->end with no intermediate routing (endpoint
    // snapped straight through) — the actor will clip a wall between them. A
    // >2-point path is a real detour around obstacles. Distinguishing these is
    // the core signal for navmesh-detour scenarios.
    this.logPathOutcome(
      path.length > 2 ? 'PATH_DETOUR' : 'PATH_DIRECT',
      `${fmtXZ(start)}->${fmtXZ(end)} ${path.length} waypoints ` +
      `end@${fmtXZ(path[path.length - 1])}`,
    );
  }

  /**
   * Keeps the current route, or keeps waiting for a first one, while the
   * NavMesh cannot answer: its assets are loading or reloading, or no query
   * lease is free while tiles rebuild. The next query runs soon.
   */
  private holdUntilNavMeshReady(start: Vec3, end: Vec3): void {
    // Both halves of the periodic-repath gate, so slow frames do not stretch the retry.
    this.repathTimer = Math.max(this.repathTimer, this.repathInterval - NOT_READY_RETRY_SECONDS);
    this.framesSincePath = Math.max(this.framesSincePath, MIN_UPDATES_PER_REPATH);
    const committedEnd = this.committedEnd;
    if (committedEnd != null && this.pathReady && this.currentPath.length > 0) {
      // A retarget does not move the held route's end to a goal no query has checked.
      this.holdingRoute = true;
      this.currentPath[this.currentPath.length - 1] = committedEnd;
    }
    this.logPathOutcome(
      'NOT_READY',
      `${fmtXZ(start)}->${fmtXZ(end)} (NavMesh loading or busy; keeping the current route)`,
    );
  }

  private commitPath({path, linkAreaTypes, cut}: QueriedPath): void {
    const skipped = this.skippedTakeoff;
    const skippedFor = this.skippedFor;
    if (skipped != null && (skippedFor == null ||
      this.navGoal().sub(skippedFor).componentMul(XZ_MASK).magnitude() > Math.max(this.distanceToStop, SAME_POINT_M) ||
      !path.some((point, i) => linkAreaTypes?.[i] === NAV_MESH_LINK_AREA_JUMP && samePlace(point, skipped)))) {
      this.skippedTakeoff = null;
      this.skippedFor = null;
    }
    // A crowd agent crosses links through its native link events instead.
    let jumps = this.navMeshDriver?.agent == null && linkAreaTypes != null;
    if (jumps && this.capsuleOffset() == null) {
      this.warnUnreadableCapsule();
      jumps = false;
    }
    this.jumpLinks = jumps && linkAreaTypes != null
      ? defaultJumpLinks(path, linkAreaTypes, this.skippedTakeoff)
      : new Map<number, ActorJumpLink>();
    const end = path[path.length - 1];
    // A retry from the cut end that ends there again cannot move on (the point
    // limit is too small): leave it to the periodic repath instead of asking
    // again every frame.
    const repeatedCut = cut && this.routeCut && this.cutRequeried &&
      this.lastCutEnd != null && samePlace(end, this.lastCutEnd);
    if (repeatedCut && !this.warnedRepeatedCut) {
      this.warnedRepeatedCut = true;
      console.warn(
        `[GotoBehavior] ${this.actorLabel()} route still ends short at ${fmtXZ(end)} after a retry; ` +
        'waiting for the periodic repath. Raise navMeshMaxPathSize if it stays there.',
      );
    }
    this.routeCut = cut;
    this.cutRequeried = repeatedCut;
    this.lastCutEnd = cut ? end : null;
    this.committedEnd = end;
    this.holdingRoute = false;
    this.currentPath = path;
    this.currentTargetIndex = 0;
    this.nudgeAnchor = null;
    this.repathAfterJump = false;
    this.pathReady = true;
  }

  /**
   * The route from `start` to `end`, with each point's outgoing link area;
   * `'notReady'` while the NavMesh cannot answer; null when there is no route.
   * Copies the query's read-only path, which this behavior edits. A NavMesh
   * without `findPathDetailed()`, on a runtime that predates it, reports no
   * links and no status.
   */
  private async queryPath(navMesh: NavMeshComponent, start: Vec3, end: Vec3): Promise<PathQueryResult> {
    const options = {maxPathSize: this.navMeshMaxPathSize, maxSearchDistance: this.navMeshSnapDistance};
    if (typeof navMesh.findPathDetailed !== 'function') {
      const path = await navMesh.findPath(start, end, options);
      return path != null && path.length > 0 ? {path, linkAreaTypes: null, cut: false} : null;
    }
    const result = await navMesh.findPathDetailed(start, end, options);
    const status: number = result.status;
    if (status === PATH_STATUS_NOT_READY) {
      return 'notReady';
    }
    const path = result.path;
    if (path == null || path.length === 0) {
      return null;
    }
    const lastLinkArea = result.linkAreaTypes?.[path.length - 1] ?? -1;
    return {
      path: [...path],
      linkAreaTypes: result.linkAreaTypes,
      cut: status === PATH_STATUS_PARTIAL || lastLinkArea >= 0,
    };
  }

  /**
   * Route to the navmesh point closest to `end` at the actor's height, for a
   * goal `findPath` could not reach. Probing at the actor's height keeps the
   * point on the ground beside a tall prop rather than on its roof. Null when
   * the retry is disabled, no point lies within
   * {@link navMeshApproachSearchDistance} (an unbaked navmesh has none), or
   * that point is unreachable too; `{error}` when a query threw.
   */
  private async findApproachPath(
    navMesh: NavMeshComponent,
    start: Vec3,
    end: Vec3,
  ): Promise<(QueriedPath & {goal: Vec3}) | 'notReady' | {error: unknown} | null> {
    if (!(this.navMeshApproachSearchDistance > 0) || typeof navMesh.findClosestPoint !== 'function') {
      return null;
    }
    try {
      const goal = await navMesh.findClosestPoint(new Vec3(end.x, start.y, end.z), {
        maxSearchDistance: this.navMeshApproachSearchDistance,
      });
      if (goal == null) {
        return null;
      }
      const found = await this.queryPath(navMesh, start, goal);
      if (found === 'notReady') {
        return found;
      }
      return found != null ? {...found, goal} : null;
    } catch (error) {
      return {error};
    }
  }

  /**
   * Where the route ends: `targetPosition` when no {@link approachPoint} is
   * set; otherwise the reachable stand-in the last repath found while
   * `targetPosition` stays within {@link navMeshSnapDistance} of where it was
   * and the approach point stays inside the box a repath searches around it
   * ({@link navMeshApproachSearchDistance} per horizontal axis, so a repath
   * could still pick it; not, e.g., once the actor is pushed to the prop's
   * far face), else the approach point.
   */
  protected navGoal(): Vec3 {
    const approach = this.approachPoint;
    if (approach == null) {
      return this.targetPosition;
    }
    const fallback = this.fallbackGoal;
    const fallbackFor = this.fallbackFor;
    if (fallback == null || fallbackFor == null) {
      return approach;
    }
    const dx = this.targetPosition.x - fallbackFor.x;
    const dz = this.targetPosition.z - fallbackFor.z;
    if (dx * dx + dz * dz > this.navMeshSnapDistance * this.navMeshSnapDistance) {
      return approach;
    }
    const reach = this.navMeshApproachSearchDistance;
    return Math.abs(approach.x - fallback.x) <= reach && Math.abs(approach.z - fallback.z) <= reach
      ? fallback
      : approach;
  }

  /** Drops a stand-in {@link navGoal} no longer returns; true when it did. */
  private expireStaleStandIn(): boolean {
    const fallback = this.fallbackGoal;
    if (fallback == null || this.navGoal() === fallback) {
      return false;
    }
    this.fallbackGoal = null;
    this.fallbackFor = null;
    return true;
  }

  /**
   * The navmesh this goto paths on right now (its crowd agent's, else the one
   * that fits the actor); null when none does. For callers that check a route
   * before handing it to this goto, so both read the same navmesh.
   */
  currentNavMesh(): NavMeshComponent | null {
    return this.resolveNavMeshComponent();
  }

  /** The navmesh that fits this actor's size and position; null when none does. */
  private resolveNavMeshComponent(): NavMeshComponent | null {
    if (!this.forceStraightLine && this.navMeshDriver?.agent != null) {
      const entity = this.navMeshDriver.agent.navMeshEntity;
      return entity?.valid ? entity.getComponent(NavMeshComponent) : null;
    }
    return this.navMeshLookup.resolveFor(this.behaviorManager?.actorEntity ?? null);
  }

  private useStraightLinePath(): void {
    this.repathAfterJump = false;
    this.routeCut = false;
    this.cutRequeried = false;
    this.lastCutEnd = null;
    this.committedEnd = null;
    this.holdingRoute = false;
    this.jumpLinks.clear();
    this.fallbackGoal = null;
    this.fallbackFor = null;
    this.currentPath = [this.navGoal()];
    this.currentTargetIndex = 0;
    this.nudgeAnchor = null;
    this.pathReady = true;
  }

  /**
   * Drops the current route and ignores any repath still in flight, so
   * movement waits until the next path resolves. The next `targetPosition`
   * assignment queries it even for an unchanged target, as does the next
   * update() if none comes first. For an owner resuming this goto after
   * something else moved the actor, when the old route starts somewhere else.
   */
  abandonPath(): void {
    this.repathAfterJump = false;
    this.routeCut = false;
    this.cutRequeried = false;
    this.lastCutEnd = null;
    this.committedEnd = null;
    this.holdingRoute = false;
    if (this.jumpTraversal?.linkFor(this) != null) {
      this.jumpTraversal.stop();
    }
    this.flightLink = null;
    this.jumpLinks.clear();
    ++this.repathToken;
    this.pathAbandoned = true;
    this.fallbackGoal = null;
    this.fallbackFor = null;
    this.currentPath = [];
    this.currentTargetIndex = 0;
    this.nudgeAnchor = null;
    this.pathReady = false;
    this.repathTimer = 0;
    this.framesSincePath = 0;
  }

  override getControllerUsePriority(controllerType: string): number {
    if (controllerType == ActorMovementControllerTypeId) {
      return this.basePriority;
    }

    if (
      controllerType === ActorBodyDirectionControllerTypeId &&
      this.shouldFaceDirection &&
      this.desiredBodyDirection
    ) {
      return this.basePriority;
    }

    return super.getControllerUsePriority(controllerType);
  }

  /**
   * Builds path segments with desiredSpeed for each point.
   */
  protected buildPathSegments(): ActorPathSegment[] | null {
    if (this.currentPath.length === 0) {
      return null;
    }

    const pathSegments: ActorPathSegment[] = [];

    for (let i = this.currentTargetIndex; i < this.currentPath.length; i++) {
      const targetPoint = this.currentPath[i];
      pathSegments.push(new ActorPathSegment(targetPoint, this.desiredSpeed));
    }

    return pathSegments;
  }

  protected getCurrentTargetPosition(): Vec3 | null {
    if (
      this.currentPath.length === 0 ||
      this.currentTargetIndex >= this.currentPath.length
    ) {
      return null;
    }
    return this.currentPath[this.currentTargetIndex];
  }

  /**
   * The path waypoint the actor is steering toward this frame — the next
   * un-reached point on the NavMesh route (or the straight-line target when
   * no NavMesh path is active). Owners that orient the actor to its travel
   * direction (e.g. FollowBehavior's `faceMovement` mode) should read this
   * rather than the ultimate destination, so facing tracks the actual route
   * around a corner instead of pointing at the destination through the wall.
   * Returns null when no path is active.
   */
  getCurrentWaypoint(): Vec3 | null {
    return this.jumpTraversal?.linkFor(this)?.end ?? this.getCurrentTargetPosition();
  }

  get usesNavMeshAgent(): boolean {
    return !this.forceStraightLine && this.navMeshDriver?.agent != null;
  }

  /** The current crowd heading; null before a usable sample or while stopped. */
  getTravelDirection(): Vec3 | null {
    return this.usesNavMeshAgent && this.desiredSpeed > 0
      ? this.navMeshDriver!.getTravelDirection(this)
      : null;
  }

  /**
   * Remaining travel distance (meters, XZ plane) along the current path:
   * actor position -> next waypoint -> ... -> endpoint, summed over all
   * not-yet-reached waypoints. Because the path is produced by NavMesh
   * pathfinding, this reflects the actual route around obstacles rather
   * than the straight-line distance to the target -- e.g. a target just
   * beyond a wall yields a large remaining length even though it is close
   * as the crow flies.
   *
   * Returns exactly 0 only when there is no path yet (`currentPath` empty,
   * before the first repath resolves). Otherwise it is the remaining
   * along-path distance to the endpoint, which shrinks toward 0 as the actor
   * reaches the destination (the final actor->last-waypoint segment tends to 0
   * on arrival). When running the straight-line fallback (no NavMesh) the path
   * is a single endpoint, so this reduces to the straight-line XZ distance to
   * the target.
   *
   * When the route ends short of `targetPosition` (an {@link approachPoint} or
   * a reachable stand-in for an off-navmesh goal), the XZ distance from the
   * route's end to `targetPosition` is added, so the result stays the distance
   * to the target rather than to the stand-in.
   */
  getRemainingPathLength(): number {
    if (this.currentPath.length === 0) {
      return 0;
    }
    const pos = this.getPosition();
    let total = 0;
    let prevX = pos.x;
    let prevZ = pos.z;
    for (let i = this.currentTargetIndex; i < this.currentPath.length; i++) {
      const pt = this.currentPath[i];
      const dx = pt.x - prevX;
      const dz = pt.z - prevZ;
      total += Math.sqrt(dx * dx + dz * dz);
      prevX = pt.x;
      prevZ = pt.z;
    }
    const goal = this.navGoal();
    if (this.routeCut) {
      const dx = goal.x - prevX;
      const dz = goal.z - prevZ;
      total += Math.sqrt(dx * dx + dz * dz);
    }
    if (goal !== this.targetPosition) {
      const dx = this.targetPosition.x - goal.x;
      const dz = this.targetPosition.z - goal.z;
      total += Math.sqrt(dx * dx + dz * dz);
    }
    return total;
  }

  override useController(
    controllerType: string,
    controller: ActorController,
  ): void {
    if (controllerType == ActorMovementControllerTypeId) {
      const ownJumper = controller as Partial<IActorJump>;
      if (typeof ownJumper.requestJump === 'function') {
        this.frameJumper = {jumper: ownJumper as IActorJump, frame: this.frameCount};
      }
      let moveParams: ActorMoveParams;
      if (!this.forceStraightLine && this.navMeshDriver?.agent != null) {
        moveParams = this.navMeshDriver.move(
          this, this.navGoal(), this.desiredSpeed, this.getPosition(),
        );
        // A jump link plays the body's jump; the driver moves it along the arc either way.
        const jumper = controller as Partial<IActorJump>;
        if (typeof jumper.requestJump === 'function' && this.navMeshDriver.takeLinkJump(this)) {
          jumper.requestJump();
        }
      } else {
        if (!this.pathReady) {
          return;
        }
        // A stuck nudge at a take-off point walks to the sidestep first.
        const anchor = this.nudgeAnchor;
        const nudgedTakeoff = anchor?.index === this.currentTargetIndex &&
          this.currentPath[anchor.index] !== anchor.point;
        const link = !this.forceStraightLine
          ? this.jumpTraversal?.linkFor(this) ??
            (nudgedTakeoff ? undefined : this.jumpLinks.get(this.currentTargetIndex))
          : null;
        // An arc already in flight keeps its command even at speed 0: any other
        // Movement intent would cancel it and leave the body over the gap.
        const inFlight = !this.forceStraightLine && this.jumpTraversal?.linkFor(this) != null;
        if (link != null && (inFlight || this.desiredSpeed > 0)) {
          moveParams = new ActorJumpLinkMoveParams(
            this, link, this.desiredSpeed, JUMP_TAKEOFF_TOLERANCE, this.verticalThreshold,
          );
        } else {
          this.navMeshDriver?.stop(this.getPosition());
          moveParams = new ActorMoveParams(
            this.getCurrentTargetPosition(), this.desiredSpeed, this.buildPathSegments(),
          );
        }
      }
      const currentTarget = moveParams.desiredPosition;
      const pathSegments = moveParams.desiredPath;

      // Movement-authority observability. The framework only calls this when
      // this behavior wins the movement-controller arbitration, so counting the
      // calls proves whether the intended march is actually driving the body —
      // the missing half of the commanded_but_stuck fork the STUCK detector
      // opens. FIRST_MOVE_CMD fires once per actor (a behavior that never wins
      // arbitration emits none, even though pathReady is true and [GotoTrace]
      // keeps sampling), so its absence is itself the signal.
      this.moveCmdCount++;
      this.lastMoveCmdFrame = this.frameCount;
      if (!this.firstMoveCmdLogged) {
        this.firstMoveCmdLogged = true;
        console.log(
          `[GotoFindPath] ${this.actorLabel()} FIRST_MOVE_CMD target=${currentTarget ? fmtXZ(currentTarget) : 'null'
          } speed=${this.desiredSpeed} segs=${pathSegments ? pathSegments.length : 0
          }`,
        );
      }

      (controller as ActorMovementController).moveToPosition(
        moveParams,
      );
      // The mover accepts take-off inside moveToPosition, so the jump plays on
      // that frame: on this controller, or on a jump controller handed over
      // earlier this frame. A jump controller handed over later finds it pending.
      if (moveParams instanceof ActorJumpLinkMoveParams) {
        const jumper = this.frameJumper?.frame === this.frameCount ? this.frameJumper.jumper : null;
        if (jumper != null && this.jumpTraversal?.takeJump(this)) {
          jumper.requestJump();
        }
      }
      return;
    }

    if (
      controllerType === ActorBodyDirectionControllerTypeId &&
      this.shouldFaceDirection &&
      this.desiredBodyDirection
    ) {
      (controller as ActorBodyDirectionController).rotateBodyTo(
        new ActorBodyDirectionParams(
          this.desiredBodyDirection,
          this.bodyDirectionAngularSpeed,
        ),
      );
    }
  }
}
