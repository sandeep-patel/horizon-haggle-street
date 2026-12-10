/**
 * (c) Meta Platforms, Inc. and affiliates. Confidential and proprietary.
 */

// Camera Scripts v13

/**
 * Camera collision avoidance, shared by every orbiting camera mode.
 *
 * Physics casts resolve asynchronously. A completed result is therefore applied
 * to the exact pivot and direction that produced it instead of being
 * transplanted onto a newer camera ray.
 */

import {
  CastMode,
  CollisionLayer,
  PhysicsBodyComponent,
  PhysicsBodyType,
  PhysicsService,
  Vec3,
} from 'meta/worlds';
import type {
  Entity,
  Maybe,
  Quaternion,
  SceneHitData,
} from 'meta/worlds';

export interface CameraCollisionPose {
  position: Vec3;
  rotation: Quaternion;
}

export interface CameraCollisionQuery {
  pivotPosition: Vec3;
  desiredCameraPosition: Vec3;
  desiredCameraRotation: Quaternion;
  /** Target's largest world-scale axis; scales the camera probe radius. */
  scale: number;
  /**
   * Interpolation factor used only when a validated ray permits moving out;
   * 1 snaps straight back out.
   */
  releaseSmoothingFactor: number;
  /**
   * Excluded from hits, along with its descendants, so the player's own body
   * and anything it carries (a held weapon, a hat) never push the camera in.
   */
  targetEntity: Entity | null;
}

export interface CameraCastRequest {
  origin: Vec3;
  direction: Vec3;
  distance: number;
  radius: number;
  collisionLayerMask: number;
  maxHits: number;
  targetEntity: Entity | null;
}

export interface CameraCastResult {
  hasCollision: boolean;
  hitDistance: number;
  /**
   * False when the hit buffer filled with hits that were then ignored, so an
   * obstruction may have been dropped. The camera may then move in to a hit it
   * did see but never moves outward. Absent means complete.
   */
  complete?: boolean;
}

/** A null result means the cast failed and carries no obstruction data. */
export type CameraCaster = (
  request: CameraCastRequest,
  deliver: (result: CameraCastResult | null) => void,
) => void;

const CAMERA_PROBE_RADIUS = 0.1;
const MIN_CAST_DISTANCE = 0.001;
const PARENT_WALK_MAX_DEPTH = 32;
/** Buffer for the one retry of a cast whose buffer filled with ignored hits. */
const SATURATED_RETRY_MAX_HITS = 64;

export class CameraCollision {
  private collisionLayerMask: number = 0;
  private resolvedCameraPose: CameraCollisionPose | null = null;
  private resolvedCameraDistance: number | null = null;
  private raycastGeneration: number = 0;
  private latestAppliedGeneration: number = 0;
  private epoch: number = 0;

  public numRaycastAttempts: number = 9;
  public collisionLayers: readonly CollisionLayer[] = [CollisionLayer.Layer2];

  constructor(private readonly caster: CameraCaster = castCamera) {
    this.rebuildLayerMask();
  }

  public rebuildLayerMask(): void {
    this.collisionLayerMask = 0;
    for (const layer of this.collisionLayers) {
      this.collisionLayerMask |= 1 << layer;
    }
  }

  public reset(): void {
    this.resolvedCameraPose = null;
    this.resolvedCameraDistance = null;
    this.latestAppliedGeneration = 0;
    this.epoch++;
  }

  /**
   * Returns the latest validated position and its matching requested rotation.
   * A null result leaves the entire rendered pose unchanged during startup.
   */
  public resolve(query: CameraCollisionQuery): CameraCollisionPose | null {
    const {pivotPosition, desiredCameraPosition, desiredCameraRotation} = query;
    if (this.collisionLayerMask === 0) {
      return {position: desiredCameraPosition, rotation: desiredCameraRotation};
    }

    const offset = desiredCameraPosition.sub(pivotPosition);
    const distance = offset.magnitude();
    if (distance < MIN_CAST_DISTANCE) {
      this.latestAppliedGeneration = ++this.raycastGeneration;
      this.resolvedCameraPose = {
        position: desiredCameraPosition,
        rotation: desiredCameraRotation,
      };
      this.resolvedCameraDistance = distance;
      return this.resolvedCameraPose;
    }

    const request: CameraCastRequest = {
      origin: pivotPosition,
      direction: offset.normalize(),
      distance,
      radius: CAMERA_PROBE_RADIUS * query.scale,
      collisionLayerMask: this.collisionLayerMask,
      maxHits: this.numRaycastAttempts,
      targetEntity: query.targetEntity,
    };
    const generation = ++this.raycastGeneration;
    const epoch = this.epoch;

    this.caster(request, result => {
      if (
        epoch !== this.epoch ||
        generation <= this.latestAppliedGeneration
      ) {
        return;
      }
      this.latestAppliedGeneration = generation;
      if (result === null) {
        return;
      }
      const complete = result.complete !== false;
      // An incomplete result cannot prove the ray is clear, and before the
      // first validated distance there is nothing to hold.
      if (!complete && this.resolvedCameraDistance === null) {
        return;
      }
      const priorDistance = this.resolvedCameraDistance ?? request.distance;
      const targetDistance = result.hasCollision
        ? result.hitDistance
        : request.distance;
      const previousDistance = Math.max(
        0,
        Math.min(priorDistance, request.distance),
      );
      const clampedTarget = Math.max(
        0,
        Math.min(
          targetDistance,
          request.distance,
          complete ? Infinity : previousDistance,
        ),
      );
      const smoothingFactor = Math.max(
        0,
        Math.min(1, query.releaseSmoothingFactor),
      );
      const resolvedDistance =
        clampedTarget > previousDistance
          ? previousDistance +
            (clampedTarget - previousDistance) * smoothingFactor
          : clampedTarget;
      this.resolvedCameraDistance = resolvedDistance;
      this.resolvedCameraPose = {
        position: request.origin.add(request.direction.mul(resolvedDistance)),
        rotation: desiredCameraRotation,
      };
    });

    return this.resolvedCameraPose;
  }
}

const castCamera: CameraCaster = (request, deliver) => {
  void (async () => {
    let scan = await sweep(request, request.maxHits);
    // Native exclusion drops only the target's own hits, not its descendants',
    // and an unsorted sweep keeps an arbitrary subset once its buffer fills.
    // When ignored hits filled the buffer, look again with room to spare.
    if (
      scan.saturatedWithIgnoredHits &&
      request.maxHits < SATURATED_RETRY_MAX_HITS
    ) {
      scan = await sweep(request, SATURATED_RETRY_MAX_HITS);
    }
    const closestHit = scan.closestHit;
    deliver({
      hasCollision: closestHit !== null,
      hitDistance: closestHit
        ? Math.min(closestHit.distance, request.distance)
        : 0,
      complete: !scan.saturatedWithIgnoredHits,
    });
  })().catch(error => {
    console.error('[CameraCollision] sphere cast failed:', error);
    deliver(null);
  });
};

interface SweepScan {
  closestHit: SceneHitData | null;
  /** The buffer filled and at least one of its hits was ignored. */
  saturatedWithIgnoredHits: boolean;
}

async function sweep(
  request: CameraCastRequest,
  maxHits: number,
): Promise<SweepScan> {
  const output = await PhysicsService.get().sphereCast({
    center: request.origin,
    radius: request.radius,
    dir: request.direction,
    distance: request.distance,
    mode: CastMode.UnsortedHits,
    maxUnsortedHits: maxHits,
    collisionLayerMask: request.collisionLayerMask,
    excludeEntities: request.targetEntity ? [request.targetEntity] : undefined,
  });
  const hits = output.hits ?? [];
  let closestHit: SceneHitData | null = null;
  let ignoredHits = 0;
  for (const hit of hits) {
    if (isIgnoredHit(hit, request.targetEntity)) {
      ignoredHits++;
      continue;
    }
    if (closestHit === null || hit.distance < closestHit.distance) {
      closestHit = hit;
    }
  }
  return {
    closestHit,
    saturatedWithIgnoredHits: hits.length >= maxHits && ignoredHits > 0,
  };
}

function isIgnoredHit(hit: SceneHitData, target: Entity | null): boolean {
  // A collider anywhere under the target is the player's own: a swinging held
  // weapon crossing the ray behind the shoulder must not snap the camera in.
  if (isOnTarget(hit.actorEntity, target) || isOnTarget(hit.shapeEntity, target)) {
    return true;
  }
  const physicsBody = hit.actorEntity?.getComponent(PhysicsBodyComponent);
  return (
    physicsBody != null && physicsBody.type !== PhysicsBodyType.StaticCollision
  );
}

/** Whether `entity` is `target` or sits anywhere below it. */
function isOnTarget(entity: Maybe<Entity>, target: Entity | null): boolean {
  if (target === null) {
    return false;
  }
  let current: Maybe<Entity> = entity;
  for (
    let depth = 0;
    current != null && depth < PARENT_WALK_MAX_DEPTH;
    depth++
  ) {
    if (current === target) {
      return true;
    }
    current = current.parent;
  }
  return false;
}
