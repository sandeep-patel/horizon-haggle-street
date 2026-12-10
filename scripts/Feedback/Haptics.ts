/**
 * (c) Meta Platforms, Inc. and affiliates. Confidential and proprietary.
 */

// Feedback Scripts v1

/**
 * Haptics - plays the game's named haptics (phone vibration, Quest controller
 * rumble) from `HapticLibrary.ts`.
 *
 *   Haptics.play('HeavyLanding');
 *   Haptics.play('Tap', {strength: 0.5});
 *   const engine = Haptics.startLoop('EngineIdle');
 *   engine.setDrive(speed / maxSpeed); // 0..1: faster and stronger
 *   engine.stop();
 *
 * - Client only. Haptics play on the player's own device, so on the server every
 *   call does nothing. Call them from code that runs on the player's client
 *   (input handlers, local feedback), or send that player an event first.
 * - One motor. A phone has a single actuator and a new clip cuts off the one
 *   playing. One loop plays at a time: starting a loop stops the previous one. A
 *   one-shot plays over a loop, and the loop picks up again at its next cycle.
 * - A clip lasts at most 2 s. Longer feels are loops.
 * - Never the only feedback. Some players have no motor or turn haptics off, so
 *   pair every haptic with a sound or a visual.
 * - `Haptics.setEnabled(false)` silences every haptic for the session; wire it to
 *   a settings toggle.
 *
 * Add or change a haptic in `HapticLibrary.ts`; see `README.md` in this folder.
 *
 * Component Attachment: none, a service.
 * Component Networking: local; does nothing on the server.
 */

import {
  HapticLocation,
  HapticsService,
  NetworkingService,
  OnWorldUpdateEvent,
  Service,
  service,
  subscribe,
  type HapticClip,
  type HapticPoint,
  type HapticTransient,
  type OnWorldUpdateEventPayload,
} from 'meta/worlds';

import {
  HAPTIC_LIBRARY,
  type HapticClipData,
  type HapticLibraryEntry,
  type HapticName,
} from './HapticLibrary';

export type HapticPlayOptions = {
  /** 0..1, scales the clip's strength. Default 1. */
  strength?: number;
  /** Which Quest controller. Phones always use their one motor. Default both hands. */
  location?: HapticLocation;
};

export type HapticLoopOptions = HapticPlayOptions & {
  /** The loop's drive to start at, 0..1. Default 0. */
  drive?: number;
};

/** A playing loop, from {@link Haptics.startLoop}. */
export interface HapticLoop {
  /**
   * 0..1, usually a game value such as speed over top speed. At 0 the loop plays
   * as drawn at its `strengthAtZero`; at 1 it plays `rateAtFull` times faster at
   * full strength.
   */
  setDrive(drive: number): void;
  /** 0..1, scales strength on top of the drive. */
  setStrength(strength: number): void;
  stop(): void;
  readonly isPlaying: boolean;
}

const LIBRARY: Readonly<Record<HapticName, HapticLibraryEntry>> = HAPTIC_LIBRARY;

/** A click this close to an envelope point makes phones drop the whole clip (ms). */
const PHONE_CLICK_GAP_MS = 2;

/** How far a click must stay above the envelope under it, or phones drop the clip. */
const PHONE_CLICK_HEADROOM = 0.02;

/** A silent clip: playing it cuts off the clip on the motor. */
const SILENCE: HapticClip = {
  amplitudeEnvelope: [
    {timeMs: 0, value: 0},
    {timeMs: 10, value: 0},
  ],
};

function clamp01(value: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}

function clipDurationMs(clip: HapticClipData): number {
  const points = clip.amplitudeEnvelope;
  return points.length > 0 ? points[points.length - 1].timeMs : 0;
}

function envelopeAt(points: readonly HapticPoint[], timeMs: number): number {
  if (points.length === 0) {
    return 0;
  }
  if (timeMs <= points[0].timeMs) {
    return points[0].value;
  }
  for (let i = 1; i < points.length; i++) {
    const next = points[i];
    if (timeMs <= next.timeMs) {
      const prev = points[i - 1];
      const span = next.timeMs - prev.timeMs;
      return span > 0 ? prev.value + ((next.value - prev.value) * (timeMs - prev.timeMs)) / span : next.value;
    }
  }
  return points[points.length - 1].value;
}

/**
 * Keeps a sped-up clip playable on phones, editing `points` in place and
 * returning the clicks to play:
 * - A click within {@link PHONE_CLICK_GAP_MS} of the clip's first or last point
 *   moves onto it, and one that close to the click before it is dropped: the two
 *   feel like one.
 * - Inner points that close to a click fold into one point at the click, at the
 *   strength the envelope had there.
 * - Each click stays above the envelope under it.
 */
function keepPhoneSafe(points: HapticPoint[], transients: readonly HapticTransient[]): HapticTransient[] {
  const original = points.slice();
  const endMs = points.length > 0 ? points[points.length - 1].timeMs : 0;
  const kept: HapticTransient[] = [];
  for (const click of transients) {
    if (click.timeMs <= PHONE_CLICK_GAP_MS) {
      click.timeMs = 0;
    } else if (endMs - click.timeMs <= PHONE_CLICK_GAP_MS) {
      click.timeMs = endMs;
    }
    const previous = kept[kept.length - 1];
    if (previous != null && click.timeMs - previous.timeMs <= PHONE_CLICK_GAP_MS) {
      continue;
    }
    const level = envelopeAt(original, click.timeMs);
    let folded = false;
    for (let i = points.length - 2; i >= 1; i--) {
      const gap = Math.abs(points[i].timeMs - click.timeMs);
      if (gap > 0 && gap <= PHONE_CLICK_GAP_MS) {
        points.splice(i, 1);
        folded = true;
      }
    }
    if (folded && !points.some(p => p.timeMs === click.timeMs)) {
      const at = points.findIndex(p => p.timeMs > click.timeMs);
      points.splice(at < 0 ? points.length : at, 0, {timeMs: click.timeMs, value: level});
    }
    const floor = Math.max(level, envelopeAt(points, click.timeMs)) + PHONE_CLICK_HEADROOM;
    if (click.amplitude < floor) {
      click.amplitude = clamp01(floor);
    }
    kept.push(click);
  }
  return kept;
}

/** The clip as the motor gets it: strength scaled, and sped up by `rate`. */
function scaledClip(clip: HapticClipData, strength: number, rate: number): HapticClip {
  const time = (ms: number) => ms / rate;
  const amplitudeEnvelope = clip.amplitudeEnvelope.map(p => ({timeMs: time(p.timeMs), value: p.value * strength}));
  const frequencyEnvelope = (clip.frequencyEnvelope ?? []).map(p => ({timeMs: time(p.timeMs), value: p.value}));
  const scaled = (clip.transients ?? []).map(t => ({
    timeMs: time(t.timeMs),
    amplitude: t.amplitude * strength,
    frequency: t.frequency,
  }));
  const transients = rate === 1 ? scaled : keepPhoneSafe(amplitudeEnvelope, scaled);
  return {amplitudeEnvelope, frequencyEnvelope, transients};
}

class LoopPlayback implements HapticLoop {
  readonly name: HapticName;
  readonly entry: HapticLibraryEntry;
  readonly location: HapticLocation;
  drive: number;
  strength: number;
  playing = true;
  /** World seconds until the next cycle starts. */
  secondsToNextCycle = 0;
  private readonly owner: Haptics;

  constructor(
    owner: Haptics,
    name: HapticName,
    entry: HapticLibraryEntry,
    location: HapticLocation,
    options: HapticLoopOptions,
  ) {
    this.owner = owner;
    this.name = name;
    this.entry = entry;
    this.location = location;
    this.drive = clamp01(options.drive ?? 0);
    this.strength = clamp01(options.strength ?? 1);
  }

  get isPlaying(): boolean {
    return this.playing;
  }

  setDrive(drive: number): void {
    this.drive = clamp01(drive);
  }

  setStrength(strength: number): void {
    this.strength = clamp01(strength);
  }

  stop(): void {
    this.owner.stopLoop(this);
  }
}

/** The handle a loop gets where nothing can play (the server, an unknown name). */
const ignore = (): void => undefined;
const STOPPED_LOOP: HapticLoop = {setDrive: ignore, setStrength: ignore, stop: ignore, isPlaying: false};

@service()
export class Haptics extends Service {
  private enabled = true;
  private loop: LoopPlayback | null = null;
  private readonly warned = new Set<string>();

  /** Plays a one-shot from the library. A loop's name plays one cycle. */
  static play(name: HapticName, options: HapticPlayOptions = {}): void {
    Haptics.get().playHaptic(name, options);
  }

  /** Starts a loop from the library, stopping the loop already playing. */
  static startLoop(name: HapticName, options: HapticLoopOptions = {}): HapticLoop {
    return Haptics.get().startHapticLoop(name, options);
  }

  /** Stops the loop and cuts off the clip on the motor. */
  static stopAll(): void {
    Haptics.get().stopAllHaptics();
  }

  /** Off silences every haptic for this session; loops keep their place. */
  static setEnabled(enabled: boolean): void {
    const haptics = Haptics.get();
    haptics.enabled = enabled;
    if (!enabled) {
      haptics.send(SILENCE, HapticLocation.BothHands, 'silence');
    }
  }

  static isEnabled(): boolean {
    return Haptics.get().enabled;
  }

  playHaptic(name: HapticName, options: HapticPlayOptions = {}): void {
    if (!this.enabled || !NetworkingService.get().isPlayerContext()) {
      return;
    }
    const entry = this.entryFor(name);
    const strength = clamp01(options.strength ?? 1);
    if (entry == null || strength <= 0) {
      return;
    }
    this.send(scaledClip(entry.clip, strength, 1), options.location ?? HapticLocation.BothHands, name);
  }

  startHapticLoop(name: HapticName, options: HapticLoopOptions = {}): HapticLoop {
    if (!NetworkingService.get().isPlayerContext()) {
      return STOPPED_LOOP;
    }
    const entry = this.entryFor(name);
    if (entry == null || clipDurationMs(entry.clip) <= 0) {
      return STOPPED_LOOP;
    }
    if (this.loop != null) {
      this.loop.playing = false;
    }
    this.loop = new LoopPlayback(this, name, entry, options.location ?? HapticLocation.BothHands, options);
    return this.loop;
  }

  stopAllHaptics(): void {
    if (this.loop != null) {
      this.loop.playing = false;
      this.loop = null;
    }
    this.send(SILENCE, HapticLocation.BothHands, 'silence');
  }

  /** @internal Called by a loop's own `stop()`. */
  stopLoop(loop: LoopPlayback): void {
    loop.playing = false;
    if (this.loop === loop) {
      this.loop = null;
      this.send(SILENCE, loop.location, 'silence');
    }
  }

  /**
   * Starts each loop cycle. A cycle due before the next frame starts now: a new
   * clip cuts the last few ms of the one playing, which feels smoother than a
   * gap.
   */
  @subscribe(OnWorldUpdateEvent)
  onWorldUpdate(payload: OnWorldUpdateEventPayload): void {
    const loop = this.loop;
    if (loop == null) {
      return;
    }
    loop.secondsToNextCycle -= payload.deltaTime;
    if (loop.secondsToNextCycle > payload.deltaTime / 2) {
      return;
    }
    const drive = loop.entry.drive;
    const rate = 1 + ((drive?.rateAtFull ?? 1) - 1) * loop.drive;
    const strengthAtZero = drive?.strengthAtZero ?? 1;
    const strength = (strengthAtZero + (1 - strengthAtZero) * loop.drive) * loop.strength;
    if (this.enabled && strength > 0) {
      this.send(scaledClip(loop.entry.clip, clamp01(strength), rate), loop.location, loop.name);
    }
    const cycleSeconds = clipDurationMs(loop.entry.clip) / 1000 / rate;
    loop.secondsToNextCycle = Math.max(loop.secondsToNextCycle + cycleSeconds, 0);
    if (loop.secondsToNextCycle === 0) {
      // A long hitch: start the next cycle on time from now rather than bunching.
      loop.secondsToNextCycle = cycleSeconds;
    }
  }

  private entryFor(name: HapticName): HapticLibraryEntry | null {
    const entry = LIBRARY[name];
    if (entry == null) {
      this.warnOnce(name, `[Haptics] No haptic named '${name}' in HapticLibrary.ts.`);
      return null;
    }
    return entry;
  }

  /** Plays a clip; a refused clip logs once per haptic rather than throwing into the caller. */
  private send(clip: HapticClip, location: HapticLocation, label: string): void {
    try {
      HapticsService.get().playOneShot(location, clip);
    } catch (error) {
      this.warnOnce(`refused:${label}`, `[Haptics] The motor refused '${label}'; check HapticLibrary.ts.`, error);
    }
  }

  private warnOnce(key: string, message: string, error?: unknown): void {
    if (this.warned.has(key)) {
      return;
    }
    this.warned.add(key);
    console.warn(message, error ?? '');
  }
}
