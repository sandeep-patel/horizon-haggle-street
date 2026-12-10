/**
 * (c) Meta Platforms, Inc. and affiliates. Confidential and proprietary.
 */

// Input Scripts v23

import type {ControlSettings, Maybe} from 'meta/worlds';

type Subscription = {disconnect(): void};
type ReadSettings = () => Maybe<ControlSettings>;
type SubscribeChanges = (invalidate: () => void) => Subscription;

/** Local preference cache for raw touch look, not processed native axes. */
export class TouchLookSettings {
  private isTouchYInverted: boolean = false;
  private subscription: Subscription | null = null;
  private generation: number = 0;

  /**
   * Reads the settings, then re-reads them on each change event. Without
   * control settings (null on VR), keeps the default mapping and does not
   * subscribe. Read and subscription errors propagate.
   */
  public start(read: ReadSettings, subscribe: SubscribeChanges): void {
    this.stop();
    const settings = read();
    if (settings === null) {
      return;
    }
    this.isTouchYInverted = settings.isTouchYInverted;
    // Events are delivered between script turns, so reading first misses no change.
    const generation = this.generation;
    try {
      this.subscription = subscribe(() => {
        if (this.generation === generation) {
          this.refresh(read);
        }
      });
    } catch (error) {
      this.stop();
      throw error;
    }
  }

  /** Re-reads after a change event. A failed or empty read keeps the last value. */
  private refresh(read: ReadSettings): void {
    try {
      const settings = read();
      if (settings !== null) {
        this.isTouchYInverted = settings.isTouchYInverted;
      }
    } catch (error) {
      console.warn(
        `[TouchLookSettings] Could not read control settings; keeping the last value: ${String(error)}`,
      );
    }
  }

  /** Convert screen-down degrees to camera pitch, after the touch-look curve. */
  public toPitchDelta(screenDownDegrees: number): number {
    return this.isTouchYInverted ? screenDownDegrees : -screenDownDegrees;
  }

  public stop(): void {
    this.generation++;
    this.subscription?.disconnect();
    this.subscription = null;
    this.isTouchYInverted = false;
  }
}
