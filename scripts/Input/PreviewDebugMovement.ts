/**
 * (c) Meta Platforms, Inc. and affiliates. Confidential and proprietary.
 */

// Input Scripts v23

/**
 * PreviewDebugMovement
 *
 * Component Attachment: a scene service entity (`PlayerInputServices` in space.hstf)
 * Component Networking: Everywhere; only the player context acts.
 *
 * Drives the `Move` action, the action the touch joystick drives, from two
 * sources that never reach players:
 *
 * - W, A, S and D, so a creator testing in Horizon Studio web preview can walk
 *   the character with the keyboard. They are debug keys (`DebugInputService`),
 *   which fire only in preview, and they are key positions, so an AZERTY keyboard
 *   walks with Z, Q, S and D.
 * - {@link PreviewMoveEvent}, which automation tools send to walk the character
 *   the way the joystick would.
 *
 * A key press or a move event takes over `Move`. A key release, or a move event
 * running out, changes `Move` only while this component still owns it: once the
 * touch joystick or click-to-move writes `Move`, this component leaves it alone
 * until its next press or event.
 */

import {
  Component,
  component,
  subscribe,
  OnEntityStartEvent,
  OnEntityDestroyEvent,
  OnWorldUpdateEvent,
  LocalEvent,
  NetworkingService,
  ExecuteOn,
  DebugInputService,
  DebugKey,
  DebugKeyState,
  property,
  serializable,
  Vec2,
} from 'meta/worlds';
import type {
  DebugKeyCallbackPayload,
  EventSubscription,
  Maybe,
  OnWorldUpdateEventPayload,
} from 'meta/worlds';
import {InputActionsManager} from './InputActionsManager';

/** The longest hold one {@link PreviewMoveEvent} can ask for. */
export const PREVIEW_MOVE_MAX_MS = 15000;

/**
 * Payload for {@link PreviewMoveEvent}: a stick position and how long to hold it.
 * Serializable, because a tool's `SendScriptEvent` checks the payload against these
 * fields and refuses an event whose payload declares none.
 */
@serializable()
export class PreviewMovePayload {
  /** Right is positive, -1 to 1. */
  @property() readonly x: number = 0;
  /** Forward is positive, -1 to 1. */
  @property() readonly y: number = 0;
  /** Milliseconds of simulation time to hold the stick, at most 15000. 0 lets go. */
  @property() readonly durationMs: number = 0;

  constructor(x: number = 0, y: number = 0, durationMs: number = 0) {
    this.x = x;
    this.y = y;
    this.durationMs = durationMs;
  }
}

/**
 * Walks the local character as if the touch joystick were held at (`x`, `y`)
 * for `durationMs`, then lets go. Automation tools send it on the local route to
 * the entity that has `PreviewDebugMovement` (`PlayerInputServices`). Each event
 * replaces the one before it, so send another before the time runs out to keep
 * walking, and a zero vector or duration to stop.
 */
export const PreviewMoveEvent = new LocalEvent<PreviewMovePayload>(
  'PreviewDebugMovement-Move',
  PreviewMovePayload,
);

/** Each movement key, the direction it adds to `Move` (+y is forward) and its console label. */
const MOVE_KEYS: ReadonlyArray<readonly [DebugKey, number, number, string]> = [
  [DebugKey.KeyW, 0, 1, 'Move forward'],
  [DebugKey.KeyA, -1, 0, 'Move left'],
  [DebugKey.KeyS, 0, -1, 'Move back'],
  [DebugKey.KeyD, 1, 0, 'Move right'],
];

/**
 * The `Move` value for a set of held keys: unit length while any direction is
 * held, zero when none is or opposite keys cancel.
 */
export function moveFromHeldKeys(held: ReadonlySet<DebugKey>): Vec2 {
  let x = 0;
  let y = 0;
  for (const [key, dx, dy] of MOVE_KEYS) {
    if (held.has(key)) {
      x += dx;
      y += dy;
    }
  }
  const scale = x !== 0 && y !== 0 ? Math.SQRT1_2 : 1;
  return new Vec2(x * scale, y * scale);
}

/**
 * The stick a {@link PreviewMoveEvent} asks for. A vector longer than 1 keeps its
 * direction at full deflection, and a value that is not a finite number reads as 0.
 */
export function stickFromPreviewMove(payload: PreviewMovePayload): Vec2 {
  const x = Number.isFinite(payload.x) ? payload.x : 0;
  const y = Number.isFinite(payload.y) ? payload.y : 0;
  const length = Math.sqrt(x * x + y * y);
  return length > 1 ? new Vec2(x / length, y / length) : new Vec2(x, y);
}

/** The seconds a {@link PreviewMoveEvent} asks to hold for, at most 15. */
export function holdSecondsFromPreviewMove(payload: PreviewMovePayload): number {
  const ms = Number.isFinite(payload.durationMs) ? payload.durationMs : 0;
  return Math.max(0, Math.min(PREVIEW_MOVE_MAX_MS, ms)) / 1000;
}

@component({
  description:
    'Moves the local character with W, A, S and D in Horizon Studio web preview, and with PreviewMoveEvent from automation tools. Does nothing in published worlds.',
})
export class PreviewDebugMovement extends Component {
  private held: Set<DebugKey> = new Set();
  private eventStick: Vec2 = new Vec2(0, 0);
  /** Seconds left on the latest move event; 0 when none is running. */
  private eventSecondsLeft: number = 0;
  /** Whether `Move` still holds this component's last write. */
  private ownsMove: boolean = false;
  /** Set while this component writes `Move`, so its own change keeps its ownership. */
  private writing: boolean = false;
  /** A take-over waiting for the action bus to exist. */
  private takeOverPending: boolean = false;
  private watchedBus: Maybe<InputActionsManager> = null;
  private busSubscription: Maybe<EventSubscription> = null;
  private keySubscriptions: EventSubscription[] = [];

  /** Skipped in the server context, which has no local player to drive. */
  @subscribe(OnEntityStartEvent, {execution: ExecuteOn.Everywhere})
  onStart(): void {
    if (!NetworkingService.get().isPlayerContext()) {
      return;
    }
    const debugInput = DebugInputService.get();
    for (const [key, , , label] of MOVE_KEYS) {
      this.keySubscriptions.push(
        debugInput.subscribeDebugKey(
          this,
          key,
          label,
          (payload: DebugKeyCallbackPayload) => this.onMoveKey(payload),
        ),
      );
    }
  }

  /** Applies one movement key going down or up. Called by the key subscriptions. */
  onMoveKey(payload: DebugKeyCallbackPayload): void {
    if (payload.state === DebugKeyState.Pressed) {
      this.held.add(payload.key);
      this.takeOver();
    } else {
      this.held.delete(payload.key);
      this.adjust();
    }
  }

  /** Starts, replaces or stops the automation stick. */
  @subscribe(PreviewMoveEvent, {execution: ExecuteOn.Everywhere})
  onPreviewMove(payload: PreviewMovePayload): void {
    if (!NetworkingService.get().isPlayerContext()) {
      return;
    }
    const stick = stickFromPreviewMove(payload);
    const seconds = holdSecondsFromPreviewMove(payload);
    if (seconds === 0 || (stick.x === 0 && stick.y === 0)) {
      this.endEvent();
      return;
    }
    this.eventStick = stick;
    this.eventSecondsLeft = seconds;
    this.takeOver();
  }

  /** Writes a take-over once the action bus exists, and counts down the move event. */
  @subscribe(OnWorldUpdateEvent, {execution: ExecuteOn.Everywhere})
  onUpdate(payload: OnWorldUpdateEventPayload): void {
    if (this.takeOverPending) {
      this.takeOver();
    }
    if (this.eventSecondsLeft > 0) {
      this.eventSecondsLeft -= payload.deltaTime;
      if (this.eventSecondsLeft <= 0) {
        this.endEvent();
      }
    }
  }

  /**
   * The key subscriptions end with the entity and report no release for a held
   * key, so stop a walk this component started.
   */
  @subscribe(OnEntityDestroyEvent, {execution: ExecuteOn.Everywhere})
  onDestroy(): void {
    for (const subscription of this.keySubscriptions) {
      subscription.disconnect();
    }
    this.keySubscriptions = [];
    const walking = this.held.size > 0 || this.eventSecondsLeft > 0;
    this.held.clear();
    this.eventSecondsLeft = 0;
    if (walking) {
      this.adjust();
    }
    this.takeOverPending = false;
    this.busSubscription?.disconnect();
    this.busSubscription = null;
    this.watchedBus = null;
  }

  private endEvent(): void {
    this.eventSecondsLeft = 0;
    this.adjust();
  }

  /** The stick this component wants: a running move event, otherwise the held keys. */
  private wanted(): Vec2 {
    return this.eventSecondsLeft > 0
      ? this.eventStick
      : moveFromHeldKeys(this.held);
  }

  /** Writes the wanted stick, taking `Move` from whichever source wrote it last. */
  private takeOver(): void {
    this.takeOverPending = !this.write(this.wanted());
  }

  /** Writes the wanted stick only while `Move` still holds this component's last write. */
  private adjust(): void {
    if (this.takeOverPending) {
      // The pending take-over writes whatever is wanted when the bus appears;
      // nothing is wanted once every key is up and no event runs.
      const wanted = this.wanted();
      this.takeOverPending = wanted.x !== 0 || wanted.y !== 0;
      return;
    }
    if (this.ownsMove) {
      this.write(this.wanted());
    }
  }

  /** Writes `Move` and owns it. False when the action bus does not exist yet. */
  private write(stick: Vec2): boolean {
    const bus = InputActionsManager.instance;
    if (bus == null) {
      return false;
    }
    this.watch(bus);
    this.writing = true;
    try {
      bus.setAxis2DValue('Move', stick);
    } finally {
      this.writing = false;
    }
    this.ownsMove = true;
    return true;
  }

  /** Ends ownership whenever another source writes `Move`. */
  private watch(bus: InputActionsManager): void {
    if (this.watchedBus === bus) {
      return;
    }
    this.busSubscription?.disconnect();
    this.watchedBus = bus;
    this.ownsMove = false;
    this.busSubscription = bus.subscribeAction('Move', () => {
      if (!this.writing) {
        this.ownsMove = false;
      }
    });
  }
}
