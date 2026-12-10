/**
 * (c) Meta Platforms, Inc. and affiliates. Confidential and proprietary.
 */

// Actor Framework Scripts v43

import {ActorMoveParams, Vec3, type Entity} from 'meta/worlds';
import {planLinkJump, sampleLinkTrajectory, type NavMeshLinkTrajectory} from '../../Utilities/NavMeshLinkTrajectory';

export interface ActorJumpLink {
  readonly start: Vec3;
  readonly end: Vec3;
  readonly endIndex: number;
}

/**
 * An intent passed through the existing Movement arbitration bucket. Take-off
 * needs the feet within `tolerance` (m, XZ) and `verticalTolerance` (m) of
 * `link.start`.
 */
export class ActorJumpLinkMoveParams extends ActorMoveParams {
  constructor(
    readonly requester: object,
    readonly link: ActorJumpLink,
    speed: number,
    readonly tolerance: number,
    readonly verticalTolerance: number = 0.3,
  ) {
    super(link.start, speed, null);
  }
}

/** The default Jump crossing for a path-following actor, without any crowd state. */
export class ActorNavMeshJumpTraversal {
  private static readonly traversals = new WeakMap<Entity, ActorNavMeshJumpTraversal>();

  static forEntity(entity: Entity): ActorNavMeshJumpTraversal {
    let traversal = this.traversals.get(entity);
    if (traversal == null) {
      traversal = new ActorNavMeshJumpTraversal(entity);
      this.traversals.set(entity, traversal);
    }
    return traversal;
  }

  private constructor(private readonly entity: Entity) {}
  private requester: object | null = null;
  private link: ActorJumpLink | null = null;
  private trajectory: NavMeshLinkTrajectory | null = null;
  private elapsed = 0;
  private ticksSinceCommand = 0;
  private completed = false;
  private jumpPending = false;

  linkFor(requester: object): ActorJumpLink | null {
    return this.entity.valid && this.entity.isOwned() && this.requester === requester ? this.link : null;
  }

  get target(): Vec3 | null {
    return this.trajectory != null ? sampleLinkTrajectory(this.trajectory, this.elapsed) : null;
  }

  begin(params: ActorJumpLinkMoveParams, position: Vec3, originOffset: number): boolean {
    // Renewing the arc in flight needs no speed: the trajectory was fixed at take-off.
    if (this.link != null && this.link === params.link && this.requester === params.requester &&
      this.entity.valid && this.entity.isOwned()) {
      this.ticksSinceCommand = 0;
      return true;
    }
    if (!this.entity.valid || !this.entity.isOwned() || !Number.isFinite(originOffset) ||
      !Number.isFinite(params.desiredSpeed) || (params.desiredSpeed ?? 0) <= 0 ||
      !Number.isFinite(params.tolerance) || params.tolerance < 0 ||
      !Number.isFinite(params.verticalTolerance) || params.verticalTolerance < 0 ||
      ![position, params.link.start, params.link.end].every(point =>
        Number.isFinite(point.x) && Number.isFinite(point.y) && Number.isFinite(point.z))) {
      return false;
    }
    if (this.link != null && (this.link !== params.link || this.requester !== params.requester)) {
      this.stop();
    }
    const delta = params.link.start.sub(position).add(new Vec3(0, originOffset, 0));
    if (Math.hypot(delta.x, delta.z) > params.tolerance || Math.abs(delta.y) > params.verticalTolerance) {
      return false;
    }
    this.link = params.link;
    this.requester = params.requester;
    this.trajectory = planLinkJump(position, params.link.end.add(new Vec3(0, originOffset, 0)));
    this.elapsed = 0;
    this.ticksSinceCommand = 0;
    this.completed = false;
    this.jumpPending = true;
    return true;
  }

  update(deltaTime: number): void {
    if (!this.entity.valid || !this.entity.isOwned()) {
      this.stop();
      return;
    }
    if (this.trajectory == null) {
      return;
    }
    this.ticksSinceCommand++;
    if (this.elapsed < this.trajectory.duration) {
      if (Number.isFinite(deltaTime) && deltaTime > 0) {
        this.elapsed += deltaTime;
      }
    } else {
      // The serving adapter placed the exact endpoint on the preceding tick.
      this.completed = true;
      if (this.ticksSinceCommand > 2) {
        this.trajectory = null;
      }
    }
  }

  takeJump(requester: object): boolean {
    if (this.linkFor(requester) == null || !this.jumpPending) {
      return false;
    }
    this.jumpPending = false;
    return true;
  }

  takeCompleted(requester: object): ActorJumpLink | null {
    const link = this.linkFor(requester);
    if (link == null || !this.completed) {
      return null;
    }
    this.stop();
    return link;
  }

  stop(): void {
    this.link = null;
    this.requester = null;
    this.trajectory = null;
    this.completed = false;
    this.jumpPending = false;
  }
}
