/**
 * (c) Meta Platforms, Inc. and affiliates. Confidential and proprietary.
 */

// Input Scripts v23

import {
  component,
  Component,
  editor,
  NetworkingService,
  property,
  subscribe,
  ExecuteOn,
  OnEntityCreateEvent,
  OnEntityDestroyEvent,
  OnLateWorldUpdateEvent,
  PlayerInputService,
  Vec2,
} from 'meta/worlds';
import type {EventSubscription, Maybe} from 'meta/worlds';
import {
  getTouchMovementScheme,
  TouchMovementScheme,
} from './TouchMovementScheme';

// ============================================================================
// Inlined input-action types (self-contained — no experimental/provisional deps)
// ============================================================================

/** The data type of an input action. */
export enum ActionType {
  /** Boolean value: pressed or released. */
  Button = 0,
  /** Single float value (e.g. a trigger/throttle). */
  Axis = 1,
  /** Two-axis float value (e.g. a virtual joystick). */
  Axis2D = 2,
  /**
   * Two-axis relative delta (e.g. a look/drag). Accumulated within a frame and
   * auto-zeroed each frame.
   */
  Delta = 3,
}

/** The value type carried by an {@link InputActionChangeEvent}. */
export type InputActionValue = boolean | number | Vec2;

/** Rich payload delivered to subscribers when an action's state changes. */
export class InputActionChangeEvent {
  /** Name of the action that changed. */
  readonly actionName: string;
  /** Data type of the action. */
  readonly actionType: ActionType;
  /** Value before the change. */
  readonly oldValue: InputActionValue;
  /** Value after the change. */
  readonly newValue: InputActionValue;

  constructor(
    actionName: string,
    actionType: ActionType,
    oldValue: InputActionValue,
    newValue: InputActionValue,
  ) {
    this.actionName = actionName;
    this.actionType = actionType;
    this.oldValue = oldValue;
    this.newValue = newValue;
  }
}

/** Callback signature for input-action subscriptions. */
export type InputActionCallback = (event: InputActionChangeEvent) => void;

// ============================================================================
// Internal state types
// ============================================================================

type ActionRecord = {
  type: ActionType;
  currentValue: InputActionValue;
  // Button only. Touch input arrives after OnWorldUpdate, so each `*Accum` collects
  // it and `onLateWorldUpdate` publishes it for exactly one world update of polling.
  pressedEdgeAccum: boolean;
  releasedEdgeAccum: boolean;
  pressedEdge: boolean;
  releasedEdge: boolean;
  tappedAccum: boolean;
  tapped: boolean;
  // Button only: the sources holding it through `holdButton`.
  holders: Set<object>;
  // Delta only: this-frame accumulator. Delta input adds into `deltaAccum`;
  // `onLateWorldUpdate` publishes it into `currentValue` (what getActionDelta
  // returns) and clears it. Consumers therefore read the value published at the
  // previous late-update, which is stable for the whole frame, so a camera that
  // must poll `Look` in OnLateWorldUpdate (following a post-physics target) reads
  // a non-zero delta instead of racing the reset. Unused for non-Delta actions.
  deltaAccum: Vec2;
};

type InputActionSubscriberEntry = {
  id: number;
  callback: InputActionCallback;
};

function defaultValueForType(type: ActionType): InputActionValue {
  switch (type) {
    case ActionType.Button:
      return false;
    case ActionType.Axis:
      return 0;
    case ActionType.Axis2D:
      return new Vec2(0, 0);
    case ActionType.Delta:
      return new Vec2(0, 0);
    default:
      // Fail loud on an unhandled ActionType rather than returning undefined,
      // which would poison currentValue and every downstream cast.
      // `type` narrows to `never` here, so widen it for the template literal.
      console.error(`InputActionsManager: unknown ActionType ${type as number}`);
      return false;
  }
}

// ============================================================================
// InputActionsManager — mandatory singleton pub/sub input-action bus
// ============================================================================

/**
 * Pure-TypeScript pub/sub bus for custom, string-keyed input actions.
 *
 * The on-screen HUD (`TouchControlsHud`), the `TouchJoystick`, and the
 * `TouchCameraLook` drive this bus; game and camera code subscribe to named
 * actions to react. There is no gamepad or native binding here — actions are
 * driven programmatically (by the HUD, joystick, camera-look, AI, or tests) and
 * observed via {@link subscribeAction}.
 *
 * Access the singleton anywhere via `InputActionsManager.instance`.
 *
 * Read a button by what the action does:
 * - One-shot action (jump, dash, recenter): subscribe and act when `event.newValue === true`,
 *   as `PlayerActionController` does for Jump, or poll `wasPressed` once per world update.
 *   A HUD tap is a press and a release at touch-down: subscribers get both at once, and a
 *   poller sees `wasPressed` and `isPressed` true in the next world update. Code that polls
 *   `isPressed` for a one-shot action acts only when it changes to true.
 * - Held action (sprint, aim, charge): a hold button (`momentary: false`, like Use), polled
 *   with `isPressed` each update, or subscribed to by tracking `event.newValue`.
 * - Stick and camera drag: poll `getAxis2D('Move')` and `getActionDelta('Look')` each update.
 *
 * Keep each subscription handle and call `disconnect()` on it in `onDestroy`.
 */
@component()
export class InputActionsManager extends Component {
  /** Global access point to the single manager instance. */
  public static instance: Maybe<InputActionsManager> = null;

  @editor({
    description: `Hide the engine's built-in joystick and gameplay buttons while this manager is alive. On by default, because the custom HUD replaces them and showing both draws two sets of controls. Turn OFF in a scene that still declares its buttons the engine way, through an .inputconfig on a component — those buttons and the engine analog stick are exactly what this suppresses.`,
  })
  @property()
  public suppressBuiltInControls: boolean = true;

  private inputActions: Map<string, ActionRecord> = new Map();
  private inputActionSubscribers: Map<string, InputActionSubscriberEntry[]> =
    new Map();
  private nextInputActionSubscriptionId: number = 0;
  private suppressionApplied: boolean = false;

  /**
   * Apply the two template policies that use the engine's single joystick visibility bit. A live
   * manager hides the engine stick unless it opted out of suppression.
   */
  public static applyBuiltInJoystickPolicy(): boolean {
    const manager = InputActionsManager.instance;
    const visible =
      getTouchMovementScheme() === TouchMovementScheme.Joystick &&
      (manager == null || manager.suppressionApplied === false);
    PlayerInputService.get().setJoystickVisible(visible);
    return visible;
  }

  // --------------------------------------------------------------------------
  // Lifecycle
  // --------------------------------------------------------------------------

  @subscribe(OnEntityCreateEvent, {execution: ExecuteOn.Everywhere})
  onCreate(): void {
    if (!NetworkingService.get().isPlayerContext()) {
      return;
    }

    const inheritedSuppression =
      InputActionsManager.instance?.suppressionApplied === true;
    InputActionsManager.instance = this;
    this.defineActions();

    this.suppressionApplied = this.suppressBuiltInControls;
    if (inheritedSuppression !== this.suppressionApplied) {
      InputActionsManager.applyBuiltInJoystickPolicy();
      PlayerInputService.get().setGameplayControlsVisible(!this.suppressionApplied);
    }
  }

  @subscribe(OnEntityDestroyEvent, {execution: ExecuteOn.Everywhere})
  onDestroy(): void {
    if (!NetworkingService.get().isPlayerContext()) {
      return;
    }

    this.inputActionSubscribers.clear();
    this.inputActions.clear();
    if (InputActionsManager.instance !== this) {
      return;
    }
    InputActionsManager.instance = null;

    // Recompute the template policy without discarding the active locomotion mode.
    if (this.suppressionApplied) {
      this.suppressionApplied = false;
      InputActionsManager.applyBuiltInJoystickPolicy();
      PlayerInputService.get().setGameplayControlsVisible(true);
    }
  }

  @subscribe(OnLateWorldUpdateEvent, {execution: ExecuteOn.Everywhere})
  onLateWorldUpdate(): void {
    if (!NetworkingService.get().isPlayerContext()) {
      return;
    }

    // Publish each Delta action's this-frame accumulator into currentValue (what
    // getActionDelta returns) and clear the accumulator. Publishing here rather
    // than zeroing currentValue means a consumer polling getActionDelta reads the
    // value published at the PREVIOUS late-update, which stays stable for the
    // whole frame. So a consumer that must poll in OnLateWorldUpdate (e.g. a
    // camera orbiting a post-physics target) reads a non-zero delta regardless of
    // whether it runs before or after this handler, instead of racing a reset
    // that zeroed the value it was about to read. Subscribers are notified on each
    // add, not on this per-frame publish.
    for (const record of this.inputActions.values()) {
      record.pressedEdge = record.pressedEdgeAccum;
      record.releasedEdge = record.releasedEdgeAccum;
      record.tapped = record.tappedAccum;
      record.pressedEdgeAccum = false;
      record.releasedEdgeAccum = false;
      record.tappedAccum = false;
      if (record.type === ActionType.Delta) {
        record.currentValue = record.deltaAccum;
        // Fresh Vec2, not an in-place zero: currentValue now aliases the old
        // accumulator, so zeroing in place would wipe the just-published value.
        // WHY the lint suppression: the per-frame allocation is load-bearing —
        // reusing/pooling the instance would mutate the value consumers just
        // read from getActionDelta. It is one Vec2 per Delta action per frame.
        // eslint-disable-next-line mhs-linter/no-allocation-in-update-loop
        record.deltaAccum = new Vec2(0, 0);
      }
    }
  }

  // --------------------------------------------------------------------------
  // Action definitions — THE place to add a new game action
  // --------------------------------------------------------------------------

  /**
   * Every game action is declared here, one line each. Adding a new action is
   * as simple as adding another `this.defineAction(...)` line. The default set
   * below matches the controls shipped in this world: the TouchJoystick
   * (`Move`), the TouchCameraLook (`Look`), and the TouchControlsHud buttons.
   * The table of actions and their readers is in scripts/Input/README.md.
   */
  private defineActions(): void {
    // Movement vector driven by the TouchJoystick (floating analog stick).
    this.defineAction('Move', ActionType.Axis2D);

    // Per-frame look delta driven by the TouchCameraLook drag. Delta actions
    // accumulate within a frame and auto-zero each frame (see the
    // OnLateWorldUpdateEvent reset below).
    this.defineAction('Look', ActionType.Delta);

    // True while a finger is down on the TouchCameraLook drag, moving or not.
    // Tells the camera the player has taken the look before the first delta.
    this.defineAction('LookHold', ActionType.Button);

    // On-screen HUD buttons.
    this.defineAction('Jump', ActionType.Button);
    this.defineAction('Dash', ActionType.Button);
    this.defineAction('Use', ActionType.Button);
    this.defineAction('Reload', ActionType.Button);
    // Cycles the hand to the next equippable item; shown while more than one is carried.
    this.defineAction('SwitchWeapon', ActionType.Button);
    // Each press looks through a scoped weapon's sight, or back out; shown while one is in hand.
    this.defineAction('Aim', ActionType.Button);
    // Starts a dodge roll; DodgeRollAbility shows it while the local player can roll.
    this.defineAction('Dodge', ActionType.Button);

    // Contextual button shown by InteractionControlsBridge only while the
    // interactor has a WSDK candidate.
    this.defineAction('Interact', ActionType.Button);

    // Contextual button shown by PlayerItemInput only while the local player
    // holds an item.
    this.defineAction('Drop', ActionType.Button);

    // True while ClickToMoveController is actively steering the character along
    // a path, for scripts that need to know click-to-move is steering.
    this.defineAction('ClickToMove', ActionType.Button);

    // Add more actions here — one line per action:
    // this.defineAction('PrimaryAction', ActionType.Button);
    // this.defineAction('Sprint', ActionType.Button);
    // this.defineAction('Throttle', ActionType.Axis);
  }

  /** Create or update a named action, seeding its default value for the type. */
  public defineAction(name: string, type: ActionType): void {
    const existing = this.inputActions.get(name);
    if (existing != null) {
      const typeChanged = existing.type !== type;
      existing.type = type;
      if (typeChanged) {
        existing.currentValue = defaultValueForType(type);
        existing.pressedEdgeAccum = false;
        existing.releasedEdgeAccum = false;
        existing.pressedEdge = false;
        existing.releasedEdge = false;
        existing.tappedAccum = false;
        existing.tapped = false;
        existing.holders.clear();
        // Clear the accumulator too, or a stale delta from a prior Delta
        // lifetime would publish on the next late-update after a retype.
        existing.deltaAccum = new Vec2(0, 0);
      }
    } else {
      this.inputActions.set(name, {
        type,
        currentValue: defaultValueForType(type),
        pressedEdgeAccum: false,
        releasedEdgeAccum: false,
        pressedEdge: false,
        releasedEdge: false,
        tappedAccum: false,
        tapped: false,
        holders: new Set(),
        deltaAccum: new Vec2(0, 0),
      });
    }
  }

  // --------------------------------------------------------------------------
  // Subscribe
  // --------------------------------------------------------------------------

  /**
   * Register a callback fired whenever the named action's value changes.
   * @returns A handle with a `disconnect()` method — call it in `onDestroy()`.
   */
  public subscribeAction(
    name: string,
    callback: InputActionCallback,
  ): EventSubscription {
    const id = this.nextInputActionSubscriptionId;
    this.nextInputActionSubscriptionId += 1;

    let entries = this.inputActionSubscribers.get(name);
    if (entries == null) {
      entries = [];
      this.inputActionSubscribers.set(name, entries);
    }
    entries.push({id, callback});

    return {
      disconnect: () => {
        const list = this.inputActionSubscribers.get(name);
        if (list == null) {
          return;
        }
        for (let i = 0; i < list.length; i++) {
          if (list[i].id === id) {
            list.splice(i, 1);
            break;
          }
        }
      },
    };
  }

  // --------------------------------------------------------------------------
  // State setters
  // --------------------------------------------------------------------------

  /** Sets a button down or up. A release does nothing while a `holdButton` source still holds it. */
  public setButtonState(name: string, pressed: boolean): void {
    const record = this.validateInputAction(name, ActionType.Button);
    if (record == null || (!pressed && record.holders.size > 0)) {
      return;
    }
    const oldValue = record.currentValue;
    if (pressed && oldValue !== true) {
      record.pressedEdgeAccum = true;
    } else if (!pressed && oldValue === true) {
      record.releasedEdgeAccum = true;
    }
    record.currentValue = pressed;
    this.notifyInputActionSubscribers(name, record, oldValue, pressed);
  }

  /**
   * Hold or let go of a button for one source, such as a touch control or a key binding. The
   * button is down while any source holds it: a second source pressing it publishes nothing, and
   * neither another source letting go, a tap nor a `setButtonState` release ends the hold. Letting
   * go for a source that holds nothing does nothing, so a source lets go on the manager that got
   * its press, even one torn down since. Sources that share a button all hold it this way.
   */
  public holdButton(name: string, source: object, held: boolean): void {
    // A release can reach a manager torn down since the press: nothing to let go, nothing to warn.
    const record = held ? this.validateInputAction(name, ActionType.Button) : this.inputActions.get(name);
    if (record == null) {
      return;
    }
    if (held) {
      record.holders.add(source);
    } else if (!record.holders.delete(source)) {
      return;
    }
    const down = record.holders.size > 0;
    if (down !== record.currentValue) {
      this.setButtonState(name, down);
    }
  }

  public setAxisValue(name: string, value: number): void {
    const record = this.validateInputAction(name, ActionType.Axis);
    if (record == null) {
      return;
    }
    const oldValue = record.currentValue;
    record.currentValue = value;
    this.notifyInputActionSubscribers(name, record, oldValue, value);
  }

  public setAxis2DValue(name: string, value: Vec2): void {
    const record = this.validateInputAction(name, ActionType.Axis2D);
    if (record == null) {
      return;
    }
    const oldValue = record.currentValue;
    // Clone the incoming Vec2 so a caller reusing one Vec2 instance across
    // frames cannot retro-mutate the stored oldValue and defeat edge-triggers.
    const newValue = new Vec2(value.x, value.y);
    record.currentValue = newValue;
    this.notifyInputActionSubscribers(name, record, oldValue, newValue);
  }

  /**
   * Accumulate a relative delta onto a Delta action for the current frame. The
   * accumulator is published into currentValue and cleared in `onLateWorldUpdate`,
   * so getActionDelta returns a value stable for the whole frame (see that
   * handler). Subscribers are notified with the pre-add and post-add accumulated
   * values.
   */
  public addActionDelta(name: string, v: Vec2): void {
    const record = this.validateInputAction(name, ActionType.Delta);
    if (record == null) {
      return;
    }
    const oldAccum = record.deltaAccum;
    // Fresh Vec2 so subscribers get distinct old/new; mutating in place would
    // alias the two and defeat edge-trigger/smoothing logic.
    const newAccum = new Vec2(oldAccum.x + v.x, oldAccum.y + v.y);
    record.deltaAccum = newAccum;
    this.notifyInputActionSubscribers(name, record, oldAccum, newAccum);
  }

  /**
   * Press + release pulse for tap-style buttons. Subscribers get both events now; pollers
   * see `isPressed` and `wasPressed` true in the next world update.
   */
  public triggerInputAction(name: string): void {
    const record = this.validateInputAction(name, ActionType.Button);
    if (record == null) {
      return;
    }
    this.setButtonState(name, true);
    this.setButtonState(name, false);
    // A tap is a press even on a button that was already down.
    record.pressedEdgeAccum = true;
    record.tappedAccum = true;
  }

  // --------------------------------------------------------------------------
  // Queries
  // --------------------------------------------------------------------------

  /**
   * True while the button is down, and in the world update after a `triggerInputAction`
   * tap. A hold button tapped between two updates is never down; `wasPressed` sees it.
   */
  public isPressed(name: string): boolean {
    const record = this.validateInputAction(name, ActionType.Button);
    return record == null ? false : (record.currentValue as boolean) || record.tapped;
  }

  /**
   * True only while the button is down: unlike `isPressed`, false in the world update after a
   * tap that is already released. A late subscriber catching up on a held action reads this.
   */
  public isHeld(name: string): boolean {
    const record = this.validateInputAction(name, ActionType.Button);
    return record?.currentValue === true;
  }

  /**
   * True in the world update after the button went down, including a tap that is already
   * released. Poll it for one-shot actions such as Jump.
   */
  public wasPressed(name: string): boolean {
    const record = this.validateInputAction(name, ActionType.Button);
    return record?.pressedEdge ?? false;
  }

  /**
   * True in the world update after the button went up: on a hold button, after the finger
   * lifts, which ends a held action. For a tap it is the same update as `wasPressed`.
   */
  public wasReleased(name: string): boolean {
    const record = this.validateInputAction(name, ActionType.Button);
    return record?.releasedEdge ?? false;
  }

  public getAxis(name: string): number {
    const record = this.validateInputAction(name, ActionType.Axis);
    return record == null ? 0 : (record.currentValue as number);
  }

  public getAxis2D(name: string): Vec2 {
    const record = this.validateInputAction(name, ActionType.Axis2D);
    return record == null ? new Vec2(0, 0) : (record.currentValue as Vec2);
  }

  /** Read the delta accumulated so far this frame on a Delta action. */
  public getActionDelta(name: string): Vec2 {
    const record = this.validateInputAction(name, ActionType.Delta);
    return record == null ? new Vec2(0, 0) : (record.currentValue as Vec2);
  }

  // --------------------------------------------------------------------------
  // Internal
  // --------------------------------------------------------------------------

  // Actions already warned about, so a per-frame consumer polling a misnamed or
  // mistyped action logs once rather than 60x/second.
  private warnedActions: Set<string> = new Set();

  private warnOnce(key: string, message: string): void {
    if (this.warnedActions.has(key)) {
      return;
    }
    this.warnedActions.add(key);
    console.error(message);
  }

  private validateInputAction(
    name: string,
    expectedType: ActionType,
  ): ActionRecord | undefined {
    const record = this.inputActions.get(name);
    if (record == null) {
      this.warnOnce(
        `undef:${name}`,
        `InputActionsManager: action '${name}' has not been defined`,
      );
      return undefined;
    }
    if (record.type !== expectedType) {
      this.warnOnce(
        `type:${name}:${expectedType}`,
        `InputActionsManager: action '${name}' is type ${ActionType[record.type]}, expected ${ActionType[expectedType]}`,
      );
      return undefined;
    }
    return record;
  }

  private notifyInputActionSubscribers(
    name: string,
    record: ActionRecord,
    oldValue: InputActionValue,
    newValue: InputActionValue,
  ): void {
    const entries = this.inputActionSubscribers.get(name);
    if (entries == null || entries.length === 0) {
      return;
    }
    // Snapshot the subscriber list once so a callback that subscribes or
    // disconnects mid-dispatch cannot shift indices out from under the loop. For
    // each snapshotted entry, re-check the live list by id: an entry disconnected
    // earlier in this same dispatch is skipped (not invoked), and none are
    // skipped by a splice-induced index shift.
    const list = entries.slice();
    for (let i = 0; i < list.length; i++) {
      const entry = list[i];
      const live = this.inputActionSubscribers.get(name);
      if (live == null || !live.some(e => e.id === entry.id)) {
        continue;
      }
      entry.callback(
        new InputActionChangeEvent(name, record.type, oldValue, newValue),
      );
    }
  }
}
