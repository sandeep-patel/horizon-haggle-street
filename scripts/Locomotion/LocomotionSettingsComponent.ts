/**
 * (c) Meta Platforms, Inc. and affiliates. Confidential and proprietary.
 */

// Locomotion Scripts v8

/**
 * LocomotionSettingsComponent
 *
 * Component Attachment: a scene service entity (`PlayerInputServices` in space.hstf),
 *   beside the controllers it gates
 * Component Networking: Everywhere — the mode is a per-client setting
 *
 * Exposes a single editor-tunable enum dropdown to select the locomotion
 * mode: Joystick, ClickToMove (tap-to-move) or HoldToMove. At runtime the
 * component reads the value once on start, sets the touch movement scheme so
 * the touch controls switch together (see `scripts/Input/TouchMovementScheme.ts`),
 * and enables click-to-move for ClickToMove.
 */

import {
  Component,
  component,
  property,
  subscribe,
  OnEntityStartEvent,
  ExecuteOn,
  NetworkingService,
} from 'meta/worlds';
import {ClickToMoveController} from './ClickToMoveController';
import {InputActionsManager} from '../Input/InputActionsManager';
import {
  setTouchMovementScheme,
  TouchMovementScheme,
} from '../Input/TouchMovementScheme';

/** Locomotion input mode exposed as a dropdown in the Properties panel. */
export enum LocomotionMode {
  /** The touch joystick moves; a drag in the other half turns the camera. */
  Joystick = 0,
  /** A tap on the world walks there; a drag anywhere turns the camera. */
  ClickToMove = 1,
  /** The player runs towards a finger held on screen; nothing turns the camera. */
  HoldToMove = 2,
}

const TOUCH_SCHEME_FOR_MODE: Record<LocomotionMode, TouchMovementScheme> = {
  [LocomotionMode.Joystick]: TouchMovementScheme.Joystick,
  [LocomotionMode.ClickToMove]: TouchMovementScheme.TapToMove,
  [LocomotionMode.HoldToMove]: TouchMovementScheme.HoldToMove,
};

@component({
  description:
    'Editor-configurable locomotion settings. Exposes a LocomotionMode dropdown in the Properties panel.',
})
export class LocomotionSettingsComponent extends Component {
  /** Select which locomotion input method is active. */
  @property()
  locomotionMode: LocomotionMode = LocomotionMode.Joystick;

  // Attached to the scene's PlayerInputServices entity alongside the controllers
  // it gates. Runs on every client, which is where input services live and where
  // the mode has to apply.
  @subscribe(OnEntityStartEvent, {execution: ExecuteOn.Everywhere})
  onStart(): void {
    // PlayerInputService.setJoystickVisible() is client-only; skip on server.
    if (NetworkingService.get().isServerContext()) {
      return;
    }

    const enableJoystick =
      this.locomotionMode === LocomotionMode.Joystick;
    const enableClickToMove =
      this.locomotionMode === LocomotionMode.ClickToMove;

    console.log(
      `[LocomotionSettingsComponent] Applying mode=${LocomotionMode[this.locomotionMode]}` +
        ` — joystick=${String(enableJoystick)}, clickToMove=${String(enableClickToMove)}`,
    );

    setTouchMovementScheme(
      TOUCH_SCHEME_FOR_MODE[this.locomotionMode] ?? TouchMovementScheme.Joystick,
    );

    // Recompute both template policies; locomotion and the action manager may start in either order.
    if (NetworkingService.get().isPlayerContext()) {
      const showEngineJoystick = InputActionsManager.applyBuiltInJoystickPolicy();
      if (enableJoystick && !showEngineJoystick) {
        console.log(
          '[LocomotionSettingsComponent] Custom touch controls active — hiding engine joystick',
        );
      } else if (showEngineJoystick) {
        console.log('[LocomotionSettingsComponent] Joystick ENABLED');
      } else {
        console.log('[LocomotionSettingsComponent] Joystick DISABLED');
      }
    }

    // --- Click-to-Move ---
    // ClickToMoveController.initReferences() runs on the same OnEntityStartEvent
    // but may execute before or after this handler. setClickToMoveEnabled is
    // safe to call at any time — it sets a flag that initReferences also reads.
    const clickToMove = this.entity.getComponent(ClickToMoveController);
    if (clickToMove) {
      clickToMove.setClickToMoveEnabled(enableClickToMove);
      if (!enableClickToMove) {
        console.log('[LocomotionSettingsComponent] Click-to-move DISABLED');
      }
    } else {
      console.warn(
        '[LocomotionSettingsComponent] ClickToMoveController not found on entity ' +
          this.entity.name,
      );
    }
  }
}
