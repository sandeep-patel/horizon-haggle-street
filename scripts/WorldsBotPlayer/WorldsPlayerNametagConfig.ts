/**
 * (c) Meta Platforms, Inc. and affiliates. Confidential and proprietary.
 */

// Bot Player Scripts v8

import {
  BasePlayerComponent,
  CameraService,
  Component,
  CustomUiComponent,
  ExecuteOn,
  NetworkingService,
  OnEntityDestroyEvent,
  OnEntityStartEvent,
  OnLateWorldUpdateEvent,
  PlayerService,
  TransformComponent,
  UiViewModel,
  Vec3,
  component,
  editor,
  property,
  subscribe,
  uiViewModel,
  type Entity,
  type Maybe,
} from 'meta/worlds';
import {WorldsBotPlayerIdentity} from './WorldsBotPlayerIdentity';

const DESIGN_WIDTH = 2340;
const DESIGN_HEIGHT = 1080;

export function nametagCanvasSize(aspect: number): {width: number; height: number} {
  if (!Number.isFinite(aspect) || aspect <= 0) {
    return {width: DESIGN_WIDTH, height: DESIGN_HEIGHT};
  }
  return aspect < DESIGN_WIDTH / DESIGN_HEIGHT
    ? {width: DESIGN_WIDTH, height: DESIGN_WIDTH / aspect}
    : {width: DESIGN_HEIGHT * aspect, height: DESIGN_HEIGHT};
}

export function nametagName(displayName: string, entityName: string): string {
  const name = displayName || (entityName === 'PlayerCharacter' ? 'Player' : entityName) || 'Player';
  return Array.from(name).slice(0, 24).join('');
}

export function nametagInView(forwardDistance: number, x: number, y: number): boolean {
  return (
    Number.isFinite(forwardDistance) && forwardDistance > 0.5 &&
    Number.isFinite(x) && Number.isFinite(y) &&
    x >= -0.05 && x <= 1.05 && y >= -0.05 && y <= 1.05
  );
}

@uiViewModel()
export class PlayerNametagViewModel extends UiViewModel {
  left: number = 0;
  top: number = 0;
  name: string = '';
  botPrefixVisible: boolean = false;
}

@uiViewModel()
export class PlayerNametagsViewModel extends UiViewModel {
  tags: readonly PlayerNametagViewModel[] = [];
}

/** Screen-space labels projected above players; place beside the matching CustomUiComponent. */
@component({description: 'Player nametags, with a separately styled marker for bot players.'})
export class WorldsPlayerNametagConfig extends Component {
  @property({isNetworked: true})
  @editor({label: 'Show player nametags', description: 'Show names above other players. Changes apply immediately.'})
  enabled: boolean = true;

  @property({isNetworked: true})
  @editor({label: 'Show bot prefix', description: 'Add a gold [bot] badge before bot player names. Changes apply immediately.'})
  showBotPrefix: boolean = true;

  @property()
  @editor({label: 'Maximum tag distance', description: 'Maximum distance in meters from the local player.'})
  maxDistance: number = 250;

  @property()
  @editor({label: 'Tag height', description: 'Height in meters above the player root.'})
  headHeight: number = 2.2;

  private ui: Maybe<CustomUiComponent> = null;
  private readonly viewModel = new PlayerNametagsViewModel();
  private readonly tags = new Map<Entity, PlayerNametagViewModel>();
  private readonly visibleTags: PlayerNametagViewModel[] = [];
  private readonly retainedPlayers = new Set<Entity>();
  private headOffset = new Vec3(0, 2.2, 0);
  private canvasAspect = 0;
  private canvasSize = nametagCanvasSize(0);

  @subscribe(OnEntityStartEvent, {execution: ExecuteOn.Everywhere})
  onStart(): void {
    if (!NetworkingService.get().isPlayerContext()) {
      return;
    }
    this.ui = this.entity.getComponent(CustomUiComponent);
    if (this.ui != null) {
      this.ui.dataContext = this.viewModel;
    }
  }

  @subscribe(OnLateWorldUpdateEvent, {execution: ExecuteOn.Everywhere})
  onUpdate(): void {
    if (this.ui == null) {
      return;
    }
    const players = PlayerService.get();
    const me = players.getLocalPlayer();
    const here = me?.getComponent(TransformComponent)?.worldPosition;
    if (!this.enabled || me == null || here == null) {
      this.clearTags();
      return;
    }
    const camera = CameraService.get();
    if (camera.aspectRatio !== this.canvasAspect) {
      this.canvasAspect = camera.aspectRatio;
      this.canvasSize = nametagCanvasSize(this.canvasAspect);
    }
    const canvas = this.canvasSize;
    const visible = this.visibleTags;
    const retained = this.retainedPlayers;
    visible.length = 0;
    retained.clear();
    if (this.headOffset.y !== this.headHeight) {
      // eslint-disable-next-line mhs-linter/no-allocation-in-update-loop -- Immutable SDK vector, replaced only when the configured height changes.
      this.headOffset = new Vec3(0, this.headHeight, 0);
    }
    for (const player of players.getAllPlayers()) {
      if (player === me || !player.valid || player.isDestroyed()) {
        continue;
      }
      const at = player.getComponent(TransformComponent)?.worldPosition;
      if (at == null || at.sub(here).magnitude() > this.maxDistance) {
        continue;
      }
      const head = at.add(this.headOffset);
      const toward = head.sub(camera.position).dot(camera.forward);
      if (toward <= 0.5) {
        continue;
      }
      const point = camera.worldToScreenPoint(head);
      if (!nametagInView(toward, point.x, point.y)) {
        continue;
      }
      let tag = this.tags.get(player);
      if (tag == null) {
        tag = new PlayerNametagViewModel();
        this.tags.set(player, tag);
      }
      const name = nametagName(player.getComponent(BasePlayerComponent)?.displayName ?? '', player.name);
      const botPrefixVisible = this.showBotPrefix && player.getComponent(WorldsBotPlayerIdentity)?.isBot === true;
      const left = Math.round(point.x * canvas.width);
      const top = Math.round(point.y * canvas.height);
      if (tag.left !== left) tag.left = left;
      if (tag.top !== top) tag.top = top;
      if (tag.name !== name) tag.name = name;
      if (tag.botPrefixVisible !== botPrefixVisible) tag.botPrefixVisible = botPrefixVisible;
      visible.push(tag);
      retained.add(player);
    }
    for (const player of this.tags.keys()) {
      if (!retained.has(player)) this.tags.delete(player);
    }
    if (visible.length !== this.viewModel.tags.length || visible.some((tag, i) => tag !== this.viewModel.tags[i])) {
      this.viewModel.tags = visible.slice();
    }
  }

  @subscribe(OnEntityDestroyEvent, {execution: ExecuteOn.Everywhere})
  onDestroy(): void {
    this.clearTags();
    if (this.ui != null) {
      this.ui.dataContext = null;
      this.ui = null;
    }
  }

  private clearTags(): void {
    this.tags.clear();
    if (this.viewModel.tags.length > 0) this.viewModel.tags = [];
  }
}
