/**
 * (c) Meta Platforms, Inc. and affiliates. Confidential and proprietary.
 */

// Animation Scripts v13

import {
  AnimatorComponent,
  AnimStateRequestInfo,
  Component,
  component,
  editor,
  ExecuteOn,
  NetworkEvent,
  OnEntityDestroyEvent,
  OnEntityStartEvent,
  OnWorldUpdateEvent,
  property,
  serializable,
  subscribe,
  WorldService,
  type Maybe,
  type RemapPageAsset,
} from 'meta/worlds';
import {AnimKey, AnimVar} from './AnimationGraphContract';
import {CharacterAnimationController} from './CharacterAnimationController';
import {GASComponent} from '../gas/core/GASComponent';

const LAYER_NAME = 'Ability_Layer';
const ONE_SHOT_STATE = 'OneShot';
const DURATION_VARIABLE = 'abilityDuration';
const BLEND_EARLY_VARIABLE = 'AbilityBlendEarly';
/** An interrupting ability's page sits above the others, so its clip wins the slot while it plays. */
const BASE_PRIORITY = 100;
const INTERRUPT_PRIORITY = 150;
/** Ability_Layer's OneShot -> empty exit when the blend starts at the clip's end. */
const LATE_EXIT_BLEND_SEC = 0.15;
/** Without a SpeedMaskDriver, a By Speed mask is full at this speed (m/s). */
const BY_SPEED_FULL_MASK_SPEED = 1;
const BY_SPEED_FADE_SEC = 0.15;
const BY_SPEED_EPSILON = 0.01;

/** The part of the body an ability's clip drives. */
export enum AbilityMask {
  /** The whole body, standing or moving: a move that owns the legs, e.g. a dodge roll. */
  FullBody,
  /** The upper body only, so the legs keep locomotion even at rest: a gesture with no step, e.g. a wave. A strike here never steps into its hit. */
  UpperBody,
  /** The whole body standing still, the upper body moving: a strike, e.g. a punch, kick or combo hit, steps into its hit at rest and leaves the legs to walk and run on the move. Follows the character's `SpeedMaskDriver`, or the animator's `Speed` without one. */
  BySpeed,
}

/** Ramps a layer's mask from full body at rest to upper body on the move. */
export interface SpeedMaskDriver {
  registerLayer(layerName: string): void;
  unregisterLayer(layerName: string): void;
}

/** How one ability plays on Ability_Layer. */
@serializable()
export class AbilityAnimation {
  @editor({description: 'The name the ability plays under, e.g. dodge or combo.'})
  @property()
  public readonly ability: string = '';

  @editor({
    description:
      'Remap page with an AbilityClip row: an alias for one clip, a sequence for one clip per hit. Its clips must also be in the Animator\'s animations.',
  })
  @property()
  public readonly remapper: Maybe<RemapPageAsset> = null;

  @editor({description: 'The part of the body the clip drives. A strike (punch, kick, combo hit): By Speed.'})
  @property()
  public readonly mask: AbilityMask = AbilityMask.FullBody;

  @editor({description: 'Cuts off whatever is playing, and nothing without this cuts it off (dodge).'})
  @property()
  public readonly interrupts: boolean = false;

  @editor({
    description:
      'Blend out before the clip ends, so the layer is out when it finishes. Off: the blend starts at the end and holds the last frame.',
  })
  @property()
  public readonly blendOutEarly: boolean = false;

  @editor({
    description:
      'GAS tag that plays this ability when the character\'s owner gains it, e.g. state.dodging. Blank: only a script call plays it.',
  })
  @property()
  public readonly playOnTag: string = '';

  @editor({
    description:
      'Seconds the clip is retimed to when Play On Tag plays it. Match the ability\'s own length, e.g. Dodge Roll Ability\'s Roll Dodge Duration.',
  })
  @property()
  public readonly durationSec: number = 1;

  @editor({description: 'Seconds the layer blends in over when Play On Tag plays it.'})
  @property()
  public readonly blendInSec: number = 0.15;
}

@serializable()
class AbilityPlayPayload {
  @property()
  readonly ability: string = '';

  @property()
  readonly durationSec: number = 0;

  @property()
  readonly blendInSec: number = 0;

  @property()
  readonly restart: boolean = false;
}

/** Owner -> everyone: play an ability on Ability_Layer. */
const AbilityPlayEvent = new NetworkEvent<AbilityPlayPayload>('AbilityLayerPlayEvent', AbilityPlayPayload);

/**
 * One layer with one one-shot state for every listed ability. An ability's remap page points the
 * state's clip slot, `AbilityClip`, at its clip; its entry sets the body mask, whether it
 * interrupts and the GAS tag that plays it. A new ability is an entry and a page, not a new layer.
 *
 * An entry with Play On Tag plays when the owner's GAS gains that tag. Any other entry plays from
 * a script: `play` on the calling machine, `playEverywhere` on every client.
 *
 * Every clip a page names must also be in the Animator's `animations` list: a page added at
 * runtime registers only the clips already loaded when it goes live.
 *
 * Component Attachment: the character root, beside the abilities that play here.
 * Component Networking: the owner sends `AbilityPlayEvent` from `playEverywhere`.
 */
@component({
  description:
    'Plays one-shot abilities (dodge, melee combo) on one shared layer, Ability_Layer, each through its own remap page.',
})
export class AbilityLayer extends Component {
  @editor({description: 'One entry per ability that plays on Ability_Layer.'})
  @property()
  public abilities: ReadonlyArray<AbilityAnimation> = [];

  private animator: Maybe<AnimatorComponent> = null;
  private speedMask: SpeedMaskDriver | null = null;
  /** The By Speed mask weight this layer last set itself, while it has no driver; null otherwise. */
  private ownSpeedMask: number | null = null;
  private basePage: RemapPageAsset | null = null;
  private interruptPage: RemapPageAsset | null = null;
  private playing: AbilityAnimation | null = null;
  private playingEndsAtSec: number = 0;
  /** Past the playing clip's end by its exit blend, so the slot keeps its clip until the layer is out. */
  private interruptPageEndsAtSec: number = 0;
  private unsubscribeTags: (() => void) | null = null;
  private readonly warned = new Set<string>();

  @subscribe(OnEntityStartEvent, {execution: ExecuteOn.Everywhere})
  private onStart(): void {
    // The same lookup CharacterAnimationController uses: the animator sits on the Visuals child.
    const host = this.entity.getComponent(CharacterAnimationController)?.animatorEntity ?? this.entity;
    this.animator =
      host.getComponent(AnimatorComponent) ??
      this.entity.getChildrenWithComponent(AnimatorComponent, true)[0]?.getComponent(AnimatorComponent) ??
      null;
    const animator = this.animator;
    if (animator == null) {
      console.warn('[AbilityLayer] no AnimatorComponent on this character; abilities play no animation');
      return;
    }
    // Nothing else mounts the layer, and an unmounted layer stays at weight 0. It rests in an
    // empty state, so full weight shows nothing until an ability plays. An unweighted mask counts
    // as fully applied, so the mask starts at 0 (full body).
    try {
      animator.requestLayerFade(LAYER_NAME, 1, {fadeTimeSec: 0});
      animator.requestLayerMaskFade(LAYER_NAME, 0, {fadeTimeSec: 0});
    } catch (error: unknown) {
      console.warn(`[AbilityLayer] no layer '${LAYER_NAME}' on this animator:`, error);
      this.animator = null;
      return;
    }
    const gas = this.entity.getComponent(GASComponent);
    if (gas != null && this.abilities.some(entry => entry.playOnTag !== '')) {
      this.unsubscribeTags = gas.onTagAdded((tag: string): void => {
        // Proxies receive the replicated tag too; only the owner sends the play.
        if (!this.entity.isOwned()) {
          return;
        }
        // GAS reports a tag only when it goes from absent to present, and the dodge refuses a
        // second roll while `state.dodging` is up, so each call is a new roll: it starts the clip
        // from the beginning even if the last one is still blending out.
        const entry = this.abilities.find(candidate => candidate.playOnTag === tag);
        if (entry != null) {
          this.playEverywhere(entry.ability, entry.durationSec, entry.blendInSec);
        }
      });
    }
  }

  @subscribe(OnEntityDestroyEvent, {execution: ExecuteOn.Everywhere})
  private onDestroy(): void {
    this.unsubscribeTags?.();
    this.unsubscribeTags = null;
  }

  /**
   * Once an interrupting ability is out, its page goes, so the slot falls back to the others.
   * Whatever played is forgotten once it is over and its page is gone, and a By Speed one leaves
   * the speed ramp; the next By Speed ability puts the layer back on it. Without a
   * `SpeedMaskDriver`, a playing By Speed ability's mask follows the animator's `Speed` here.
   */
  @subscribe(OnWorldUpdateEvent, {execution: ExecuteOn.Everywhere})
  private onUpdate(): void {
    if (this.playing == null || this.animator == null) {
      return;
    }
    const now = WorldService.get().getWorldTime();
    if (this.interruptPage != null && now >= this.interruptPageEndsAtSec) {
      this.removeInterruptPage(this.animator);
    }
    if (this.interruptPage == null && now >= this.playingEndsAtSec) {
      if (this.playing.mask === AbilityMask.BySpeed) {
        this.speedMask?.unregisterLayer(LAYER_NAME);
      }
      this.ownSpeedMask = null;
      this.playing = null;
      return;
    }
    if (this.ownSpeedMask != null) {
      this.fadeBySpeed(this.animator, this.ownSpeedMask);
    }
  }

  /**
   * Hands `BySpeed` masks to `driver`; without one they follow the animator's `Speed`. A By Speed
   * ability that started before the driver did joins its ramp here.
   */
  public setSpeedMaskDriver(driver: SpeedMaskDriver | null): void {
    this.speedMask = driver;
    if (driver != null && this.playing?.mask === AbilityMask.BySpeed) {
      this.ownSpeedMask = null;
      driver.registerLayer(LAYER_NAME);
    }
  }

  /**
   * Plays `ability` on this machine: its page, mask and duration, then the one-shot state.
   * `restart` re-adds the page, which rewinds a sequence row to its first clip. False when the
   * ability is not listed, or an interrupting ability is still playing and this one does not
   * interrupt.
   */
  public play(ability: string, durationSec: number, blendInSec: number, restart: boolean = false): boolean {
    const animator = this.animator;
    if (animator == null) {
      return false;
    }
    const entry = this.abilities.find(candidate => candidate.ability === ability) ?? null;
    if (entry == null) {
      this.warnOnce(ability, `[AbilityLayer] '${ability}' is not in Abilities; it plays no animation`);
      return false;
    }
    const now = WorldService.get().getWorldTime();
    const playing = this.playing;
    if (playing != null && playing !== entry && playing.interrupts && !entry.interrupts && now < this.playingEndsAtSec) {
      return false;
    }
    this.applyPage(animator, entry, restart);
    animator.setGraphVariable(DURATION_VARIABLE, durationSec);
    animator.setGraphVariable(BLEND_EARLY_VARIABLE, entry.blendOutEarly);
    const request = new AnimStateRequestInfo();
    request.layerName = LAYER_NAME;
    request.stateName = ONE_SHOT_STATE;
    request.startPhase = 0.0;
    request.transitionTimeSec = blendInSec;
    try {
      animator.requestTransitionToState(request);
    } catch (error: unknown) {
      console.warn(`[AbilityLayer] cannot enter '${ONE_SHOT_STATE}' on '${LAYER_NAME}':`, error);
      return false;
    }
    // After the transition request, so the entry's mask is the last one the layer gets.
    this.applyMask(animator, entry.mask);
    this.playing = entry;
    this.playingEndsAtSec = now + durationSec;
    // A blend-out-early clip is out by its end; any other holds its last frame through the exit blend.
    this.interruptPageEndsAtSec = this.playingEndsAtSec + (entry.blendOutEarly ? 0 : LATE_EXIT_BLEND_SEC);
    return true;
  }

  /** Whether `ability` is one of the Abilities. */
  public has(ability: string): boolean {
    return this.abilities.some(entry => entry.ability === ability);
  }

  /** Owner: `play`s here and on every other client. */
  public playEverywhere(ability: string, durationSec: number, blendInSec: number, restart: boolean = false): boolean {
    if (!this.play(ability, durationSec, blendInSec, restart)) {
      return false;
    }
    this.entity.sendEventToEveryone(AbilityPlayEvent, {ability, durationSec, blendInSec, restart});
    return true;
  }

  // The owner plays before sending; only the others act here.
  @subscribe(AbilityPlayEvent, {execution: ExecuteOn.Everywhere})
  private onAbilityPlay(payload: AbilityPlayPayload): void {
    if (this.entity.isOwned()) {
      return;
    }
    this.play(payload.ability, payload.durationSec, payload.blendInSec, payload.restart);
  }

  /**
   * One page per kind: the playing interrupting ability's above, the last other ability's below.
   * The page below stays through an interruption, so a sequence keeps its place.
   */
  private applyPage(animator: AnimatorComponent, entry: AbilityAnimation, restart: boolean): void {
    const page = entry.remapper;
    if (entry.interrupts) {
      if (page !== this.interruptPage) {
        this.removeInterruptPage(animator);
        this.interruptPage = this.addPage(animator, page, INTERRUPT_PRIORITY);
      }
      return;
    }
    this.removeInterruptPage(animator);
    if (page === this.basePage && !restart) {
      return;
    }
    if (this.basePage != null) {
      animator.removeAnimRemapper(this.basePage);
    }
    this.basePage = this.addPage(animator, page, BASE_PRIORITY);
  }

  private addPage(animator: AnimatorComponent, page: Maybe<RemapPageAsset>, priority: number): RemapPageAsset | null {
    if (page == null) {
      return null;
    }
    try {
      animator.addAnimRemapper(page, priority);
    } catch (error: unknown) {
      console.warn('[AbilityLayer] remap page not added:', error);
      return null;
    }
    return page;
  }

  private removeInterruptPage(animator: AnimatorComponent): void {
    if (this.interruptPage != null) {
      animator.removeAnimRemapper(this.interruptPage);
      this.interruptPage = null;
    }
  }

  private applyMask(animator: AnimatorComponent, mask: AbilityMask): void {
    this.ownSpeedMask = null;
    if (mask === AbilityMask.BySpeed && this.speedMask != null) {
      this.speedMask.registerLayer(LAYER_NAME);
      return;
    }
    this.speedMask?.unregisterLayer(LAYER_NAME);
    if (mask === AbilityMask.BySpeed) {
      const weight = this.bySpeedWeight(animator);
      animator.requestLayerMaskFade(LAYER_NAME, weight, {fadeTimeSec: 0});
      this.ownSpeedMask = weight;
      return;
    }
    animator.requestLayerMaskFade(LAYER_NAME, mask === AbilityMask.UpperBody ? 1 : 0, {fadeTimeSec: 0});
  }

  /**
   * A By Speed mask without a driver: full body at rest, upper body from
   * `BY_SPEED_FULL_MASK_SPEED`, and upper body in the air, where the legs keep the jump.
   * A driver can also cap by stick input, so a clip's own root motion does not mask it.
   */
  private bySpeedWeight(animator: AnimatorComponent): number {
    if (animator.getGraphVariable(AnimKey.IS_GROUNDED) === false) {
      return 1;
    }
    const speed = animator.getGraphVariable(AnimVar.SPEED);
    if (typeof speed !== 'number') {
      this.warnOnce(
        `${AnimVar.SPEED} graph variable`,
        `[AbilityLayer] graph variable '${AnimVar.SPEED}' is not a float; By Speed abilities play on the whole body`,
      );
      return 0;
    }
    return Math.max(0, Math.min(1, speed / BY_SPEED_FULL_MASK_SPEED));
  }

  // Endpoints always apply, so a ramp never strands just short of full or none.
  private fadeBySpeed(animator: AnimatorComponent, last: number): void {
    const weight = this.bySpeedWeight(animator);
    const atEndpoint = weight <= 0 || weight >= 1;
    if (weight === last || (!atEndpoint && Math.abs(weight - last) < BY_SPEED_EPSILON)) {
      return;
    }
    animator.requestLayerMaskFade(LAYER_NAME, weight, {fadeTimeSec: BY_SPEED_FADE_SEC});
    this.ownSpeedMask = weight;
  }

  private warnOnce(key: string, message: string): void {
    if (!this.warned.has(key)) {
      this.warned.add(key);
      console.warn(message);
    }
  }
}
