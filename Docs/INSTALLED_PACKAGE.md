# Installed Package

Installed systems, default wiring and reuse instructions. **Configured** means
attached and wired; **available** means installed but still needing
configuration or placement. Neither certifies ingestion, rendering or runtime
gameplay. Default state refers to `space.hstf` and
`Templates/PlayerCharacter.hstf`.

## Authoring

Start scene changes in `space.hstf`, and player changes in
`Templates/PlayerCharacter.hstf`.

Reuse the installed building blocks for the requested feature rather than
treating their presence as an already-authored game.

The floor, skybox and mannequin character are placeholders that must be replaced
for the game being authored. This does not require changing art for
unrelated incremental edits.

Configured or installed does not mean runtime-verified: these
docs do not certify ingestion, rendered poses, multiplayer behavior or gameplay.

## System catalog

| System                            | Default state                                             | Details                                         |
| --------------------------------- | --------------------------------------------------------- | ----------------------------------------------- |
| Movement and jump                 | Player scaffold configured; touch Jump hidden by default. | [Movement](#movement-and-jump)                  |
| Moving platforms                  | Player ride configured; rides any moving platform.        | [Platforms](#moving-platforms)                  |
| Input and touch controls          | Joystick/Move/Look follow the screen; Jump hidden.        | [Input](#input-and-touch-controls)              |
| Haptics                           | Runtime and starter library available; nothing plays one. | [Haptics](#haptics)                             |
| Camera                            | ThirdPerson configured; eleven modes; local body hiding. | [Camera](#camera)                               |
| Interaction                       | Player detection configured; no targets placed.           | [Interaction](#interaction)                     |
| Items and containers              | Catalog/services configured; player containers empty.     | [Items](#items-and-containers)                  |
| Weapons and deployables           | Drivers installed; player unarmed; presentation assets in inventory. | [Weapons](#weapons-and-deployables)             |
| Audio                             | Music/ambience helper unassigned and unplaced.             | [Playback choices](../scripts/GameContent/Audio/README.md) |
| Character and equipment animation | Base graph and four feature layers configured; archetype clip sets in the asset library. | [Animation](#character-and-equipment-animation) |
| GAS health and death              | Player health/death configured; hit stagger off.          | [Health](#gas-health-and-death)                 |
| Actors (NPC/Enemy) and spawning   | Base actor/library installed; no NPC placed.              | [Actors](#actors-and-spawning)                  |
| Bot players                       | Services placed; bot fill off.                            | [Bots](#bot-players)                            |
| Navigation                        | Baked assets configured; rebake after edits.              | [Navigation](#navigation)                       |
| Persistence                       | Saved-number example available; not placed.               | [Persistence](#persistence)                     |
| World Config                      | Single-key example available; not placed or enabled.      | [World Config](#world-config)                   |
| NUX                               | Saved tutorial example available; not placed.             | [NUX](#nux)                                    |
| Asset building blocks             | SDK primitives available; placeholder scene/character art installed. | [Assets](#asset-building-blocks)                |

## Asset inventory

No weapon ships: `ItemCatalog.ts` has commented samples, and their art is in
the asset library. If the user does not specify the weapon's look or type,
download the listed asset first, read its README and use its resources; don't
ask for a concept image or offer a look picker. Otherwise, search for or
generate assets that fit the request.

- Pistol: Pistol bundle (model, muzzle flash VFX, fire/reload SFX) — asset
  library listing ID `2034747880702731`.
- Rifle (also the sniper and shotgun samples): Rifle bundle (model, muzzle
  flash VFX, fire/reload SFX) — asset library listing ID `2336057297218919`.
- Sword: Sword bundle (model, swing SFX) — asset library listing ID
  `1167584265941840`.
- Grenade: Grenade bundle (model, VFX, SFX) — asset library listing ID
  `1108623388809310`.
- Molotov: Incendiary grenade bundle (model, impact/fire VFX, SFX) — asset
  library listing ID `1131420619287802`.

## Movement and jump

- **Provides:** Character movement, facing, simulation, ground detection and
  Jump, including coyote-time and buffering logic.
- **Default:** `StartingWorld` selects `PlayerCharacter`. Touch joystick
  movement, and W/A/S/D in Horizon Studio web preview, are camera-relative. Touch Jump reaches
  `CharacterStateMachine` and `JumpAbility`; the jumping state is registered.
  The on-screen Jump button starts hidden, so players cannot jump on touch
  devices until it is shown (see [Input](#input-and-touch-controls)). Do not
  tell the creator to try Jump unless the game shows the button.
- **Customize:** Tune movement/jump on `Templates/PlayerCharacter.hstf`. Select
  `Joystick`, `ClickToMove` or `HoldToMove` through
  `LocomotionSettingsComponent.locomotionMode`; these are alternatives.
  Click-to-move uses navigation; hold-to-move suits top-down/isometric views.
  A player character that is a creature, an animal, or an explicitly female or
  male human takes its clips from an
  [archetype set](#animation-archetype-sets) and moves at the speed its clips
  cover.
- **A game with its own hero:** the stock player is the hero by default, and the
  camera follows it. Choose one route:
  - Keep the stock player as the hero: change its body and tuning, and drive it
    through `MovementAbility.setInput` (camera-relative) or `setWorldInput`
    (world direction). The camera, the stick and Jump already work with it.
  - Move a hero entity of your own: remove `CameraManager` from the Camera
    entity, drive the camera from your script (see [Camera](#camera)) and map
    the stick to that camera. Stop the stock player with
    `MovementAbility.setMovementBlocked(true)`, or the stick still walks it
    while it is hidden.
- **Implementation:** `scripts/Character/`,
  `scripts/Character/Abilities/JumpAbility.ts`, `scripts/Locomotion/` and
  [movement schemes](../scripts/Input/README.md#movement-schemes).
- **Limits:** Keyboard and gamepad move nothing in published worlds, a gamepad
  stick moves nothing in preview either, and no native keyboard/gamepad Jump
  binding is assigned. Changed
  movement schemes and scenery need navigation/runtime checks; configured
  movement is not a completed game loop.

### Runtime movement-facing / camera-facing switch

`AutoFaceRotationAbility` on the player root controls where the body faces. Its
public `strafeMode` flag is read every frame: `false` faces travel and preserves
idle heading; `true` faces horizontal camera-forward during movement **and
idle**, so the animation blend plays strafe/backpedal clips. No respawn or
template swap is needed. `CameraManager` suppresses movement-follow
auto-rotation in camera-facing mode. Rotation blocks and explicit facing
overrides take priority.

**Third-person shooter contract.** The stock player starts in movement-facing
mode. For a camera-aimed shooter, wire
`strafeMode` to held/aimed weapon state. A gun keeps camera-facing during
idle/movement/reload, not only while firing; drop/melee/forward-aim switching
releases it. Do not replace the stock movement controller or add another writer
of player `worldRotation`. In the owner-side integration that resolves the
current player (re-resolve after respawn):

```ts
const facing = player.getComponent(AutoFaceRotationAbility);
const weapon = equippedWeaponOf(player);
if (facing != null) {
  facing.strafeMode =
    weapon != null && !weapon.isMelee && weapon.config.aimSource !== 'forward';
}
```

`equippedWeaponOf` is in `scripts/ItemSystem/features/Weapon.ts`. Firing
eligibility still belongs to the weapon's GAS abilities; the flag controls
facing only.

### First-person body facing

For a first-person shooter whose body should turn with look input, configure
**both** the scene `CameraManager.cameraMode = 1` (FirstPerson) and the player
root's `AutoFaceRotationAbility.strafeMode = true`.
Selecting the camera mode alone changes the view, not body facing. With the
stock `false` value, looking while stationary preserves the body's heading;
only movement turns it. A camera-aimed flashlight or weapon can therefore turn
while another player still sees a stationary body.

Keep camera-facing enabled while this first-person mode is active, including
idle, movement and reload; it must not depend solely on holding or firing a
weapon. If gameplay switches modes, resolve the owned player again after
respawn and restore the intended facing mode when leaving first person. Keep
movement-facing for ordinary third-person play or an explicitly requested
independent-look camera. Body facing is horizontal yaw, not camera pitch.

Reuse the existing owner-only rotation ability. Do not add another
`worldRotation` writer or rotation RPC to compensate for the missing setting.
Before calling multiplayer facing complete, verify that a stationary look turn
and a moving look turn change the same player's root heading on a second
client, that a late joiner sees the current heading, and that no competing
writer snaps it back. Compare quaternion orientations, not their signs: `q`
and `-q` are the same rotation. A turning camera or light alone is not body
replication evidence.

### Detecting the player in a trigger

`OnTriggerEnterEvent` fires for the stock player: its `KinematicCharacter` body
is a kinematic `DynamicCollider`. Handlers that never react usually filter the
event out:

- `actorEntity` is the `KinematicCharacter` child, not the player root. Walk up
  `parent` to the root and identify the player by `BasePlayerComponent` or
  `PlayerService.getAllPlayers()`. The stock player has no `PlayerComponent`,
  so a `getComponent(PlayerComponent)` check never matches.
- Ownership depends on where the handler runs. On the server, the owner of a
  networked scene trigger, the player is a remote copy: `isOwned()` and
  `PlayerService.isLocalPlayer()` are false there and true on the player's
  client. Gate on them only when the effect must run on one side.
- The default trigger collider layer already detects the player; changing
  layers is not the fix. A custom character is invisible to triggers until it
  has a `PhysicsBody` (`DynamicCollider`, `Kinematic` drive) and a collider;
  `KinematicCharacterPlatformComponent` alone creates no physics body.

## Moving platforms

- **Provides:** Players ride moving platforms: lifts, shuttles, spinners,
  Ferris wheel cars, vehicles and kinematic physics bodies.
- **Default:** `MovingPlatformRideComponent` on the player mounts any moving
  entity under the player's feet; no registration is needed. It parents the
  player root to the platform root, or carries the player by the platform's
  motion when it cannot. A standing rider idles; a jump leaves in the world
  frame.
- **Customize:** Move the platform any way: script its transform, or drive a
  kinematic physics body. Optionally extend `MovingPlatformMoverBase` on the
  platform root to mount without waiting for motion and to tune the
  detachment grace.
- **Implementation:** `scripts/Character/Physics/MovingPlatformRideComponent.ts`
  and `scripts/Character/Physics/MovingPlatformMoverBase.ts`.
- **Limits:** Do not add platform motion to the character's movement
  (`addMoveDelta`, velocity, `KinematicForceController` edits): the ride
  already carries the player, who would move twice and play the walk
  animation while standing. Make the platform root networked for a full
  multiplayer ride. Unnetworked roots, and roots whose scale would shear a
  parented rider (scaled unevenly across the floor, a mirrored axis, or
  scaled unevenly and tilted off upright; scale a child mesh and collider
  instead), carry the stock player without a parent link, so other
  players see the rider walk with the platform. Free-simulated dynamic
  bodies (props) are never ridden.

## Input and touch controls

- **Provides:** Native/custom action routing, touch HUD, floating joystick, look
  zone, tap target and optional hold-to-move controls.
- **Default:** `PlayerActionController` routes custom Move/Jump/Look; assigned
  `SecondaryRight` holds the `Use` action beside the
  touch Use button, and `PlayerItemInput` turns it into firing the weapon in hand. `PreviewDebugMovement` drives Move
  from W/A/S/D in Horizon Studio web preview and from automation tools'
  `PreviewMoveEvent`. Separate
  `TouchControl` children carry router/HUD/joystick/look/tap/hold controls.
  Joystick/HUD/look follow the screen's orientation; the HUD and joystick each
  place a portrait and a landscape panel and show the matching one. Built-in
  mobile controls are suppressed. Jump starts hidden: when the game needs
  jumping, show the existing button with
  `TouchControlsHud.instance?.showButton('Jump')` after the HUD starts, keeping
  its geometry. Interact is contextual. `PlayerItemInput` makes
  Use/Reload/Drop/SwitchWeapon follow the item in hand, with Aim only for
  scoped weapons. Scope/crosshair displays do not consume touches.
- **Customize:** Tune `TouchJoystick.mode` (Floating/Fixed/Follow) and
  `directions` (analog/four/eight-way). Follow the input README for new
  controls; keep native bindings, custom button geometry and all three HUD
  layouts in sync. The HUD and joystick follow the screen's orientation. A
  button row's optional `haptic` plays a [haptic](#haptics) on press.
- **Implementation:** `space.hstf`, `scripts/Input/`, `UI/`,
  `scripts/Input/PlayerActionController.ts`,
  `scripts/GameContent/PlayerItemInput.ts` and
  [controls](../scripts/Input/README.md).
- **Limits:** This controller has no right-stick or mouse-look subscription.
  Native action rows without an assigned input configuration are skipped.
  Held use needs the scene's `InputActionsManager`, as the touch buttons do.
  Disabling custom controls does not supply built-in touch fallbacks; do not
  assume a project-settings file exists at a guessed path.

## Haptics

- **Provides:** `Haptics`, a service that plays named phone and controller
  haptics from `HapticLibrary.ts`: one-shots, and loops a game value speeds up
  and strengthens. The library ships starter haptics (taps, impacts, landing,
  pickups, success and failure, engine, heartbeat, rain, warning).
- **Default:** Available; no button, ability or event plays one.
- **Customize:** Call `Haptics.play('<Name>')` or `Haptics.startLoop('<Name>')`
  from client code, or set `haptic` on a touch button row. Add a haptic as a
  `HapticLibrary.ts` entry.
- **Implementation:** `scripts/Feedback/Haptics.ts`,
  `scripts/Feedback/HapticLibrary.ts` and
  [haptics](../scripts/Feedback/README.md).
- **Limits:** Client only; a call on the server does nothing. One clip plays at a
  time and lasts at most 2 s. Phones drop a clip with a click 1-2 ms off a
  strength point or weaker than the envelope under it. Some players have no
  motor or turn haptics off, so pair every haptic with a sound or visual.

## Camera

- **Provides:** Eleven camera modes, look, auto-rotation, collision handling,
  scope zoom, recoil and reversible local first-person body hiding.
- **Default:** The scene's single `CameraManager` uses ThirdPerson
  (`cameraMode: 0`), with framing from `targetDistance`, `shoulderHeight` and
  `shoulderOffset`. Look, auto-rotate and collision are enabled. Look feeds
  `addLookDelta`; scopes use `setZoom`, while recoil uses unscaled `kick`.
  Collision snaps by default.
- **Customize:** Tune `targetDistance`, `shoulderHeight` and `shoulderOffset`
  for the default ThirdPerson view. `cameraMode: 10` selects the available
  close OverShoulder view, which instead uses `overShoulderDistance`,
  `overShoulderHeight` and `overShoulderOffset`; its `overShoulderPitch` applies
  on mode activation. The ThirdPerson framing properties do not tune
  OverShoulder. Both modes share look, FOV, zoom and collision controls.
  Switch through the scene property or `CameraManager.requestMode(mode)`, which
  works from any script at any point: before the manager starts, it applies at
  the manager's start.
  `collisionSmoothing` opts into hold/ease behavior;
  zoom and recoil remain independent of zoom-scaled look input. FirstPerson and
  scope zoom with `fromEyes: true` hide the owned, non-networked body mesh bound
  through `CharacterAnimationController.animatorEntity`. Leaving the eye view
  restores its previous visibility; late/replaced meshes and pending restores
  are retried.
- **Setting the facing from a script:** `CameraManager.get()?.setLook(yaw, pitch)`
  faces the camera from the next frame (degrees; yaw 0 looks along -Z, 90 along
  -X; negative pitch looks down), and `lookAt(point)` faces a world point. Both
  jump with no easing in FirstPerson, ThirdPerson, OverShoulder and Orbit, so on
  a restart or a level entry call one to face what the player should see first;
  called while the player respawns, they apply once it is framed. In Follow the
  facing holds until auto-rotate resumes (`autoRotateDelay` without look input
  while the player moves). AutoFollow always faces the way the player faces, so
  rotate the player there instead. TopDown, Isometric, SideScroll, Chase and
  Static ignore both.
- **One owner for the camera:** keep `CameraManager` only if one of its modes
  moves like the game's camera. Every mode frames the local player.
  FirstPerson, ThirdPerson, OverShoulder, Follow and Orbit turn with the look
  drag. ThirdPerson, OverShoulder and Follow turn back behind the player only
  after `autoRotateDelay` seconds without look input (ThirdPerson and
  OverShoulder only once the player heads more than `autoRotateDeadZone`
  degrees off the view), so they lag in turns. AutoFollow stays behind the
  player's facing every frame and ignores the look drag. TopDown, Isometric,
  SideScroll and Chase (always looking along +Z) hold a fixed angle. Static
  stays where the Camera is placed and by default turns to look at the player.
  If you keep it, select the mode with `requestMode`, tune its properties and
  never write the Camera from a game script. Otherwise remove the
  `CameraManager` component from the Camera entity and own the camera: set
  `CameraMode.Custom` with the Camera at start and
  again when the local player spawns (a spawn resets the camera mode), write
  its pose every frame and map the stick to it. Without `CameraManager` the
  look drag and scope zoom do nothing, so look and zoom are the game's job.
  While `CameraManager` is in the scene it writes the Camera every late update,
  so a pose another script sets is overwritten, and it logs that once.
- **Implementation:** `space.hstf` and `scripts/Camera/`, including
  `FirstPersonBodyVisibility.ts`; see
  [controls](../scripts/Input/README.md) for the look-input route.
- **Limits:** Networked body meshes are not hidden; they need a client-local
  visibility API. Installed modes and collision wiring are not runtime
  validation of a changed scene or camera setup.

## Interaction

- **Provides:** Nearby detection, camera-facing selection, tap/contextual
  interaction, example toggles and ItemSystem pickup interaction.
- **Default:** The player's `Interactor` has a Layer3 sensor, Layer2
  line-of-sight mask and contextual Interact bridge. No interactable target is
  placed. Lever/door examples use `SimpleInteractableToggle`; loot uses
  ItemSystem `Interactable`.
- **Customize:** Reuse `Templates/Interaction/InteractableLever.hstf` or
  `Templates/Interaction/InteractableDoor.hstf` for a toggle, or the matching
  loot template for pickup. Preserve networked roots and interaction sensors.
- **Implementation:** `Templates/PlayerCharacter.hstf`,
  `Templates/Interaction/`, `scripts/Interaction/` and
  [interaction instructions](../scripts/Interaction/README.md).
- **Limits:** Player-side wiring does not place targets. Layer1 is for
  characters, Layer2 for world collision and Layer3 for interaction detection;
  preserve this wiring when customizing.

## Items and containers

- **Provides:** Catalog definitions, server-owned containers, equipment
  requests, pickup/chest templates, dropping and death bags.
- **Default:** Scene `ItemCatalogLoader` and `PlayerContainersSpawner` create
  each player's empty three-slot Loadout and 20-slot Backpack from
  `Templates/GameContent/PlayerContainers.hstf`. No pickup/chest is placed.
  Registered by default is the NPC bare-hands weapon `fists`; other weapons,
  ammo and consumables are commented samples in `ItemCatalog.ts`. A player's
  death drops nothing; ordinary drop uses `Templates/ItemSystem/DroppedItem.hstf`.
- **Customize:** Define requested items in `ItemCatalog.ts` using the installed
  ItemSystem fragments and commented samples. Reuse its pickup, storage,
  equipment and use paths; add game-specific visuals or input glue without
  duplicating those systems. Set Loadout/Backpack `initialItems` for the kit; see
  [weapons](#weapons-and-deployables) for item/ammo examples. For ground loot,
  place `Templates/GameContent/LootItem.hstf` and set its container's
  `initialItems`; it shows the first item's `WorldModel`. `Chest.hstf` starts
  empty and opens on interaction. Only when the user asks for searchable loot on
  death, add `DropOnDeath` to the `PlayerContainers.hstf` root with `bagTemplate`
  `Templates/GameContent/DeathBag.hstf`: it spawns the bag (interaction action
  `search`) under the dead character, which stays down with no respawn.
- **Implementation:** `scripts/ItemSystem/`,
  `scripts/GameContent/ItemCatalog.ts`,
  `Templates/GameContent/PlayerContainers.hstf`,
  `Templates/GameContent/DeathBag.hstf`,
  `scripts/ItemSystem/features/DropOnDeath.ts` and
  [ItemSystem](../scripts/ItemSystem/README.md).
- **Limits:** Definitions do not place items or enemies. Death bags are not
  preplaced pickups, a complete inventory UI or unconditional take-all actions.
  A consumable uses `Stackable` and `Usable({effect})`; author input that calls
  `ItemCommands.useItem` to consume it and apply the effect.

## Weapons and deployables

- **Provides:** Held-item GAS abilities, hitscan/melee/projectile/throw
  delivery, magazines/automatic reload, crosshair triggering, scope/shot feel,
  networked physics deployables and pacing of NPC hits on players.
- **Default:** No player weapon is registered; NPCs start with bare-hands
  `fists`. `ItemCatalog.ts` carries commented samples: `pistol`, `rifle`,
  `sniper`, `shotgun`, `sword`, `fireball`, `grenade`, `molotov` and their ammo.
  A registered weapon is equipped by `EquipmentBinder`, which grants its
  abilities: Use fires, Reload refills a `Magazine`, and Drop/SwitchWeapon
  depend on carried items. A weapon with `aimMode: 'auto'` fires when the
  crosshair ray first meets an eligible target (`CrosshairTrigger`, falling
  back to tag `enemy` and blocking `state.dead`); `scoped` fires only from Use
  and Aim zooms to `scopeFov`. `CrosshairTrigger` also drives recoil, bloom and
  the spread ring. `AutoTargetWeaponController` is present with
  `autoTargetEnabled` and `autoAttackEnabled` false and `requiredTargetTag`
  empty.

  A `Throw` weapon spawns a `GASDeployable` body (fuse or impact, blast,
  optional pulsing area); `Expendable` spends one stack item per throw. Hand aim
  clears the body and falls back to a muzzle offset; release/ready animation
  events drive launch and hand-model visibility, with a timed fallback.

  NPC hits on players are paced by shooting tickets, on by default: per
  player, two NPCs at a time may fire shots that can hit, each for a 0.5 s
  turn; turns start at least 0.25 s apart, and each is followed by a 1 s rest.
  The others fire near misses about 1 m beside the player (wider for a blast
  or a spread cone) that damage nothing. A turn goes to an NPC in the
  player's view first, then to whoever has waited longest. Player shots and
  melee swings are not paced.

- **Customize:** A weapon is one catalog `defineItem` (start from a sample).
  Its `Weapon` holds the numbers, a `Hitscan`, `Melee`, `Projectile` or `Throw`
  delivery, the clips (`animKey` and a `remapper` page; pistol, rifle, sword
  and grenade pages ship) and `visual`, the template shown on a hand socket.
  `WorldModel` is what loot and drops show. A visual template is presentation
  only: the model on a `Visual` child, an optional `AnchorPoint` grip and
  `Muzzle` (muzzle-flash VFX), and a root `GameplayCuePresentation` whose
  bindings play the holder's `cue.weapon.fire` / `cue.weapon.reload`. A thrown
  body or projectile is a gameplay template (`GASDeployable` or `GASProjectile`
  with collider and physics). Guns add `Magazine` with an `ammoTag` some ammo
  item carries; spent stacks add `Expendable`. The Loadout accepts `weapon.*`
  tags: put the item in `Templates/GameContent/PlayerContainers.hstf`'s Loadout
  `initialItems` and its ammo in Backpack (e.g. `pistol` with `ammo_9mm*60`),
  within three Loadout slots. To arm an NPC, override its `ItemSystem` loadout
  and acquisition tags. To tune NPC hit pacing or turn it off, place one
  `ShootingTicketSettingsComponent` in the world (a knob left at 0 keeps its
  default); to pace NPC hits on a non-player too (an escort, a dummy), add
  `ShootingTicketTargetComponent` to it.
- **Implementation:** `scripts/GameContent/ItemCatalog.ts`,
  `scripts/gas_abilities/deployables/`, `scripts/ItemSystem/features/Weapon.ts`,
  `scripts/ItemSystem/features/Magazine.ts`,
  `scripts/ItemSystem/features/WeaponFeel.ts`,
  `scripts/gas_abilities/weapons/targeting/CrosshairTrigger.ts`,
  `scripts/gas_abilities/weapons/targeting/AutoTargetWeaponController.ts`,
  `scripts/gas_abilities/weapons/targeting/ShootingTickets.ts` (with its
  settings and target components), [weapons](../Templates/Weapons/README.md) and
  [ItemSystem](../scripts/ItemSystem/README.md). Weapon art comes from the
  [asset inventory](#asset-inventory).
- **Limits:** Automatic crosshair triggering needs an armed player and eligible
  tagged targets; enabling the optional auto-target controller may introduce a
  competing aim driver. Servers receive no animation events, hence the throw
  fallback. Supplied NPC loadouts reject `weapon.thrown`. Shooting tickets are
  counted on the machine that fires the shots (the server for spawned NPCs).
  Presentation assets and bindings need rendering/runtime verification.
  Example weapon art is not finished game art.

## Character and equipment animation

- **Provides:** Base-graph locomotion/jump driving, feature modules, equipment
  remapping and authored hand/back/head socket entities.
- **Default:** Player and `BaseActor` inherit `Templates/CharacterVisuals.hstf`,
  the shared mesh, material, animator and socket hierarchy. Its base graph is
  `Assets/AnimationGraphs/Main_Layer.animgraph` (locomotion only; jumps play on
  `Airborne_Layer`). `CharacterAnimationController` hosts airborne, damage,
  death, dodge and equipment modules. Mounted layers are `Airborne_Layer`,
  `InteractionItem_Layer`, `Take_Damage_Layer` and `Death_Layer`. Equipment uses
  one shared item layer and fists/fireball/pistol/rifle/sword/grenade remap
  pages, not separate actor-attack or weapon layers.
- **Customize:** Edit shared visual defaults in `Templates/CharacterVisuals.hstf`;
  keep the actor and player instances free of visual overrides. A character
  variant can override its inherited mesh or clips without changing those
  defaults. Reuse the shared equipment layer and registered page selected by
  the held item's `animKey`. `CharacterItemRemappers` supplies optional
  per-character pages, with controller add/remove-remapper operations. Load
  required item clips in the shared animator as well. Dodge needs its layer
  and gameplay/input wiring.
- **Implementation:** `Templates/PlayerCharacter.hstf`, `scripts/animation/`,
  `scripts/animation/modules/`, `Assets/AnimationGraphs/`,
  `Assets/AnimationProfiles/Equipment/`,
  `scripts/ItemSystem/equipment/EquipmentRemappers.ts`,
  `scripts/Character/Abilities/DodgeRollAbility.ts` and
  [actor sources](../Templates/Actors/actorTemplatesRegistry.md).
- **Limits:** Installed module code does not mount its layer. The default player
  has no `DodgeRollAbility`, `Dodge_Roll_Layer` or Dodge input. A remap page
  alone is not an animation-retargeting workflow. Pose quality on the chosen
  character still needs runtime verification.

### Animation archetype sets

The installed graphs play default human mannequin clips. The asset library also
has archetype sets: clips authored together for one body type, which share an
idle and blend into each other. **Favor an archetype set over the default clips
whenever one fits the character**, player or NPC, and give the character one
set for its whole loop rather than mixing sets. Explicit prompt intent wins
over appearance. Keep the defaults for a human whose gender the request leaves
open, or when no set fits.

Each set already moves in its body type's character:

- **Monster** (goblins, imps, gremlins and other small or hunched creatures):
  hunched and crouched, knees bent, clawed hands held forward; a scrambling run
  and a leaping claw swipe.
- **Brute** (ogres, trolls, golems and other heavy creatures): wide stance,
  arms held out from the body, fists clenched; a heavy, rolling walk, a
  bounding run and a one-handed hook swing.
- **Giant** (giants, even one generated as a huge human, and the largest heavy
  creatures): Brute's build, slower and heavier,
  with long lumbering strides (its walk cycle is about three times Brute's) and
  a wide, sweeping two-arm swing.
- **Robot** (robots, androids and mechs): upright and rigid, arms close to the
  body, stiff, even steps.
- **Zombie** (zombies, ghouls and other shambling undead): hunched with a
  tilted head; `Walk Forward` is an uneven, shuffling lurch, `Walk Slow
  Forward` a slow shamble with the arms bent in front, the run an erratic
  flailing lurch; it attacks with a left-hand lunge strike, a two-handed lunging
  grab or an overhead swipe.
- **Archer:** a character fighting with a bow. The item catalog has no bow, so
  this set is how one is held, drawn and shot; use `Attack Ranged` as the
  weapon remap page's `useItem` clip.
- **Shooter** (pistol or rifle): a person fighting with a pistol or a rifle,
  holding it ready while walking, running and jumping. Each set also draws,
  aims, fires, reloads and strikes with its gun, and crouches and crouch-walks
  behind cover.
- **Female** and **Male:** the default clips are gender-neutral
  (`human_*_neutral`). A human the request or its art direction explicitly
  makes a woman or a man (a female knight, a male soldier, a grandmother) takes
  the matching set for idle, walk, jog, in-air and landing; its other layers
  keep the defaults, since these sets have no attack, hit or death clips.
- **Canine** and **Feline:** four-legged animals, wired as `QUADRUPED`.

A prompt describing the type's usual movement is describing these clips: a
zombie's stiff, limping shamble with arms reaching, a brute's heavy, stomping
walk, a robot's mechanical gait or a goblin's hunched scurry. Bind the set's
clip for it rather than generating one, and keep the set's clips in its slots.
A motion the set has no clip for is often still in the asset library, which
also holds work and chores, fishing and gathering, spell casting, melee and
boxing, hit reactions and knockdowns, acrobatics and flips, parkour, climbing
and crawling, swimming, throws, dances, emotes and conversation gestures
(`remix animation search`). Generation suits a motion no library clip fits
(drawing a sword from its sheath, kneeling in prayer) or one the prompt sets
apart from the type (a zombie that sprints like an athlete).

Import every clip the set lists, its run clip included even when the character
only walks, and bind each to the slot its row names: the set's walk clip to
`Walk` and `Walk Fwd`, its run clip to `Run` and `Run Fwd`. Never put the walk
clip in a run slot or leave one of these slots on its default: either plays the
wrong legs once the character speeds up. A slot the set has no clip for keeps
its default.
Attack clips go in the weapon remap page's `useItem` slot for both player and
NPC; preload them on the visual animator.

Move the character at the speed its clips cover, or its feet slide. Clips play
at their own pace and the locomotion blend picks them by speed: the installed
graphs put `Walk` at 1.5 m/s and `Run` at 5 m/s, which suit the default clips
but few sets, and retargeting changes how far a clip's feet travel on each
character. So after binding (`character wire` or `character swap-mesh`), run
`remix animation clips --file-path <clip>` on both the `Walk Fwd` and the
`Run Fwd` clip its receipt lists (the retargeted copies it wrote, not the
imported originals), and take each clip's `groundSpeedMps` times the
character's scale (when `reliable` is false, its `diagnostics` say why):

- In the animgraph the receipt names (`animgraph`), set the 1D blend space's
  `xs` to `[0, walk, run]` and the 2D blend space's `ys` to match. Both come
  from those measurements; never derive the run point from the walk speed. Leave
  `Assets/AnimationGraphs/Main_Layer.animgraph`, which other characters share,
  unchanged.
- Set the character's top speed to exactly the walk speed when the request has
  it walk, or exactly the run speed when it runs: the player's
  `MovementAbility.moveSpeed`, or the speed of each NPC behavior that moves it
  (`followSpeed`, `fleeSpeed`, `wanderSpeed`, `moveSpeed`). Never a speed
  between the two: there the walk and run poses blend, which covers far less
  ground than that speed, so the feet slide.

When those speeds are slower than the game wants, keep the set's clips (never
swap in another set's walk to go faster) and take the first of these that suits
the request:

1. Move slower: use the measured walk speed as it is. A slower or heavier feel
   needs nothing more.
2. Play the clips faster, by a rate `k` of at most 1.5: add a `constFloat` node
   holding `k` to the Locomotion graph, link its `outputValue` to each blend
   space's `inputRate` (`1D Blend Space:inputRate`, `Blend Space 2D:inputRate`),
   and multiply both blend points and the top speed by `k`. Every step then
   comes `k` times as often, and above 1.5 a heavy walk looks hurried. When the
   game needs more than 1.5 times the measured speed, scale the character
   instead.
3. Scale the character up: a scale multiplies its speeds and keeps its stride
   timing, the right look for a giant. Multiply the blend points and top speed
   by the scale as above. Shrinking the world around the character does not
   change how fast its feet travel.

Creature sets (asset library listing IDs; — means the set has no such clip):

| Slot | Monster | Brute | Giant | Robot | Zombie | Archer | Shooter (pistol) | Shooter (rifle) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `Idle` | `1119426597330852` | `987362147735026` | `29655801904021432` | `945194938576224` | `777014032144766` | `1464247139185626` | `2197529361643038` | `2062860971083313` |
| `Walk Fwd` (and `Walk`) | `1013802151119957` | `2039782640062201` | `1616505859914273` | `1795305518467055` | `946109864440099` | `1792064935371700` | `2031275790866096` | `1451339566465580` |
| `Walk Back` | `4689516991373009` | `1516113970340491` | `1608584527614373` | `1632087798598126` | — | `1453463666703706` | `1048376184918908` | `1482477760709127` |
| `Walk Left` | `1293198562888106` | — | `1643025173860400` | `1102786372478585` | — | `1638465834554050` | `1743857106721696` | `2410393923065047` |
| `Walk Right` | `1081368997868811` | `2381665679330892` | `2226067978125149` | `1392061879801098` | — | `1060004880248727` | `1143764745051023` | `1454409456106846` |
| `Run Fwd` (and `Run`) | `2780717722322290` | `2009333653078323` | `2035380877174035` | `1766059447987840` | `1359615569265348` | `1403641348503852` | `1423677213216653` | `1205386628626312` |
| `Run Back` | `1965189527775016` | `1752775140191836` | `1116579344156356` | `4526884367640953` | — | `2255020665041407` | `1402341802956775` | `29144125065245472` |
| `Run Left` | `2073204759995602` | `1435587982044693` | `1826266935057978` | `1779349456655363` | — | `1793553445264266` | `2489138944829379` | `4617837718494125` |
| `Run Right` | `1851763476276116` | `2164945464903479` | `2663070300793586` | `1287899994417815` | — | `1439665801447102` | `1018347711267035` | `2213987812853257` |
| `Airborne_Layer/jump` | `1292660192989288` | `1649145706820845` | `1570501101071914` | `1663804285375553` | — | `1131754109791460` | `2871205273247622` | `1202904729049438` |
| `Airborne_Layer/inAir` | `1651478236571879` | `1249566234033179` | `29805405622380194` | `2207896773121525` | — | `28553630620953563` | `1248128467514099` | `1182636121288646` |
| `Airborne_Layer/land` | `970678455477229` | `1443926221204287` | `2563141960830093` | `3017700761925032` | — | `1076289478737519` | `2335031820589381` | `2617351828771210` |
| `InteractionItem_Layer/useItem` (melee page) | `853150114525529` | `1456377106346341` | `1426462866270201` | `1830878831664378` | `911000665132794` | `4423279234648941` | `2006761719991706` | `2998869433780851` |
| `InteractionItem_Layer/useItem` (ranged page) | — | — | — | — | — | `1838340110953138` | `1103720672629857` | `1685686299822131` |
| `Take_Damage_Layer/TakeDamage` | `2204781977048006` | `1129515976254294` | `2120921038551496` | `1403573341452204` | `4378387482480718` | — | — | — |
| `Death_Layer/Death Anim` | `1408445577746957` | `1810489190155294` | `1398508115600284` | `1385375043674984` | `1190086619633517` | — | — | — |
| Combat or aiming idle (no slot) | `1874661587227180` | `3191739517687846` | `1672641304204937` | `4680902882147547` | — | `1703105471384827` | `2400286967443060` | `1600587935083919` |

Zombie also has a slow walk (`1329240825676919`), a left-hand lunge
(`1106232694969947`) and swipe (`2093405658213158`), a forward death to the
knees (`4417422548527272`) and a roar (`778724571521109`).

Archer also has a draw (`977644728759465`), a reach back over the shoulder for
a new arrow (`3868056386669029`), an aim (`1433462272278430`) and a combat idle
(`1140210758554207`). Its melee clip is a strike with the bow in the right hand.

Each Shooter set also has a draw (pistol `4526359530964336`, rifle
`1451830530487245`), a reload for the gun page's `reloadItem`
(`2462459214572091`, `1557951156365337`), a combat idle (`997463036190782`,
`1935060697814193`), a crouch idle (`1028384156940903`, `1460232522257852`), a
crouched combat idle (`3104010146608275`, `1116066007728504`) and crouch-walks
in four directions (forward: `1727227079412970`, `2465885784245816`). Its melee
clip is a strike with the gun. The installed pistol and rifle pages play the
template's own aim, fire and reload clips; the set's versions match its walk
and run.

Human sets:

| Slot | Female | Male |
| --- | --- | --- |
| `Idle` | `919938674202152` | `1648453139696494` |
| `Walk Fwd` (and `Walk`) | `892345197157859` | `1266094972399258` |
| `Walk Back` | `986943557123984` | `983319177592309` |
| `Walk Left` | `26888784317476194` | `1663081498224923` |
| `Walk Right` | `807093868818040` | `4365291203798908` |
| `Run Fwd` (and `Run`), a jog | `1363761198925315` | `996459466278241` |
| `Run Back`, a jog | `1857435681614269` | `1652347962678067` |
| `Run Left`, a jog | `1498072765155301` | `1480407850411544` |
| `Run Right`, a jog | `1756144448684689` | `1580572783634415` |
| `Airborne_Layer/inAir` | `3012135788989401` | `2140282526538278` |
| `Airborne_Layer/land` | `1445707296805754` | `1300929591430745` |

Both sets also have sprints, stops, sitting and super jumps in the asset
library.

Quadruped sets (a `QUADRUPED` character needs a clip for every slot):

| Motion | Canine | Feline |
| --- | --- | --- |
| Idle | `2080181412636861` | `1129750286102265` |
| Walk forward | `1105157365505048` | `2246724402909368` |
| Walk backward | `1537094205123667` | — |
| Jog forward | `1629508405234400` | `4224982357633931` |
| Sprint forward | `1584622859969765` | — |
| Jump up | `3747624858709065` | `1714935736901102` |
| Jump loop | `1807888110383010` | — |
| Land | `918324214270762` | `1501909515084701` |
| Attack (swipe) | `28069209816067446` | `1440430874701096` |
| Take damage | `916842884839606` | — |
| Stand to sit | `1773149623884007` | — |

## GAS health and death

- **Provides:** Health/max-health attributes, damage events, death state and
  survivable-hit stagger/cooldown effects consumed by state/animation wiring.
- **Default:** Player `CharacterGASComponent` is configured; `staggerOnHit` is
  off. `initialMaxHealth` is the spawn seed; `maxHealth`/`setMaxHealth` use the
  live ceiling. No encounter damages the player by default.
- **Customize:** Change the live ceiling through
  `CharacterGASComponent.setMaxHealth`. On NPCs,
  `StarterHealthAndDeathComponent` owns stagger opt-in based on `disableStagger`
  and logic availability; `disableStagger` wins over authored `staggerOnHit`.
  Hold/recovery tunables are on GAS, with zero falling back to 0.3/0.5 seconds.
  See [actors](#actors-and-spawning) for regeneration and movement/facing
  arbitration.
- **Implementation:** `scripts/gas/`,
  `scripts/Character/gas/CharacterGASComponent.ts`,
  [GAS](../scripts/gas/using-gas-system.md) and
  [actor health integration](../Assistant/skills/implementing-actor-behaviors/integrating-actor-health-system/integrating-actor-health-system.md).
- **Limits:** No automatic player respawn is configured.
  `CharacterGASComponent.revive()` brings a dead player or NPC back where it
  fell, at full health, out of the death pose and able to move; healing alone
  does not revive. A stagger tag alone does not freeze the player's body.

## Actors and spawning

**Actor means NPC/Enemy** in this project; the Actor Framework is the NPC
system, not the player controller.

- **Provides:** Reusable actor simulation, animation, attacks, health/death,
  behavior starters and spawning. `ActorSpawner` plus interval/proximity
  triggers use shared `SpawnService` for the live set and cap. Shooter actors
  can remember accepted server gunshot/explosion reports without treating
  sound as visual line of sight.
- **Default:** Library/services are installed but no NPC is placed.
  `Templates/Actors/BaseActorTemplate/BaseActor.hstf` is a neutral authoring
  source, not a finished character type: it carries `fists` and health/death
  wiring, but no patrol/combat gameplay starter or `ActorSdkTagComponent`.
  `ActorGASHealthComponent` adds SDK health control, telemetry and owned
  regeneration effects. Shooter behavior paces regeneration through this
  adapter. `StaggerBehavior` interrupts attacks and arbitrates movement/facing
  and knockback; it does not write GAS state. The physical controller applies
  knockback. `StarterShooterCombatComponent` enables hearing by default:
  gunshots within 30 m, explosions within 60 m, or shots passing within 3 m
  of the first 100 m of the reported ray at range scale 1 and delivery
  loudness 1. Hearing uses horizontal distance, not wall occlusion or acoustic propagation.
- **Customize:** Duplicate `BaseActor` under `Templates/Actors/`, rename the
  root, add the requested starter (for example `StarterCombatComponent`), then
  place/spawn that type. Do not duplicate its existing health/death starter.
  Bake required components/settings into the spawned template. Give targets
  their required acquisition tags, including `enemy` for the player crosshair
  fallback; override the NPC `ItemSystem` loadout for its requested kit. When an
  [archetype set](#animation-archetype-sets) fits the NPC's body, bind its clips
  in place of the default human clips and move it at the speed its clips
  cover.
  Follow `implementing-actor-behaviors` then `spawning-npc-actors` for
  authoring.
  On a shooter starter, `disableHearing` (Ignore gunfire and blasts) turns
  hearing off; `hearingRangeScale` (Hearing range, default 1.0) changes hearing
  distances/radius but not the ray's 100 m reach. Both controls apply live.
- **Implementation:** `scripts/Actor/`, `scripts/Actor/Behaviors/`,
  `scripts/Actor/Perception/` (hearing, noise service and weapon-noise adapter),
  `scripts/Actor/Utilities/ActorGASHealthComponent.ts`,
  `Assistant/skills/implementing-actor-behaviors/`,
  [actor sources](../Templates/Actors/actorTemplatesRegistry.md) and
  [health integration](../Assistant/skills/implementing-actor-behaviors/integrating-actor-health-system/integrating-actor-health-system.md).
- **Limits:** A base template is not an authored encounter. Plain
  `CharacterGASComponent` does not provide the shooter regeneration route.
  Supplied actor loadouts reject grenade/molotov; stagger opt-in follows the
  [GAS health rules](#gas-health-and-death). Spawned behavior and multiplayer
  operation remain subject to runtime verification.

## Bot players

- **Provides:** Optional bot-player fill controller and services. The
  `BotBehaviorInstaller` accepts `follow`, `shooter-combat`, `wander` or a
  comma-separated combination; movement priority is shooter, then follow,
  then wander. A shooter needs an equipped gun; wander yields to other brains.
- **Default:** Services are placed; `StartingWorld` names the player template
  for bots. `WorldsBotFillController.enabled` is false.
- **Player nametags:** The `PlayerNametags` scene entity labels other players
  above their heads. `WorldsPlayerNametagConfig.enabled` and `showBotPrefix`
  default to true. Set `showBotPrefix` false to hide only the gold `[bot]` badge,
  or `enabled` false to hide every nametag; both changes apply immediately.
  Player names remain plain text, separate from the badge. The bot spawn service
  sets the player template's replicated `WorldsBotPlayerIdentity.isBot` marker;
  a player choosing a name that contains `[bot]` does not create that badge.
- **Customize:** Configure the desired brain/headcount and check world player
  capacity, then enable the controller. Set `BotBehaviorInstaller.brainId`
  before the behavior starts; changing brains requires a restart.
- **Implementation:** `space.hstf` and `scripts/WorldsBotPlayer/`.
- **Limits:** Placed services do not mean bots are enabled or runtime-verified.

## Navigation

- **Provides:** Baked navmesh/profile/area-type assets and NPC-size/position-aware
  navigation lookup. `NpcSize.ts` reads the authored character controller size,
  otherwise the largest enabled upright non-trigger capsule with collider scale;
  `FindNavMesh.ts` selects an enabled mesh covering the NPC and baked for at
  least its radius and height, preferring the closest size match.
- **Default:** `space.hstf` references the baked assets. Authored half-extents
  are `(100, 10, 100)` at `y = 5`; the placeholder floor spans x/z ±100 m.
  There is no automatic startup rebake: NPCs use the NavMesh as last baked in
  the editor.
- **Customize:** Expand floor collision and navigation bounds when building
  beyond the floor. Provision a NavMesh for each NPC size (`remix nav provision
  --agent <npc>`, or `provision_nav_mesh`) and bake after any change to walls,
  floors, props or bounds (`remix nav bake`, or `bake_nav_mesh`), then verify
  navigation, including click-to-move routes. Use
  `NavMeshLookup.resolveFor(actor)` for NPCs or `resolveAny()` for callers
  without an actor, such as click-to-move and pre-spawn lookup. Use one lookup
  per NPC.
- **Implementation:** `space.hstf`, `NavMesh/`, `scripts/Navigation/` and
  [movement schemes](../scripts/Input/README.md#movement-schemes).
- **Limits:** A scene edited after its last bake keeps the old NavMesh until it
  is baked again. Crowd steering uses an existing `NavMeshAgentComponent` on
  an owned NPC in server context; no-agent and straight-line movement use the
  regular path. Installing the driver does not add agents or NPCs to a scene.
  A sole non-fitting mesh is used with a warning; with multiple
  meshes and no fit or unknown NPC size, lookup returns null. Older runtimes
  without NavMesh size/bounds getters fall back to the first mesh.

## Persistence

- **Provides:** `SavedPlayerNumber`, an example storing one number in a PVar.
- **Default:** Available but not placed. If saving is unavailable in preview, it
  uses a session default without writing.
- **Customize:** Add one networked scene entity per number (a new entity is
  local-only unless made with `remix scene add-entity --networkable`), set
  `variableName`, and call its server mutation API after loading.
- **Implementation:** `scripts/Persistence/SavedPlayerNumber.ts`; follow its
  file-header instructions.
- **Client code:** `set` and `add` work only on the server. Code that runs on
  a client saves the local player's value with
  `SavedPlayerNumber.find(name)?.requestSet(value)`, which sends it to the
  component on the server, so the game needs no network event of its own. The server saves what the client sends, so compute
  a value players could cheat on (currency) in server code. The editor preview
  cannot save, so a reload in preview proves nothing.
- **Limits:** An installed example is not an authored persistence feature;
  preview fallback does not certify persistent saves.

## World Config

- **Provides:** `WorldConfigValue`, an example reading one World Config key
  on the server and replicating its live value to clients.
- **Default:** Available but not placed. A key that has not been created
  reads as undefined.
- **Customize:** Add one scene entity per key, set `configName`, and create
  and publish the key first, as the script's file header describes.
- **Implementation:** `scripts/WorldConfig/WorldConfigValue.ts`; follow its
  file-header instructions.
- **Limits:** An installed example is not an authored live-ops feature; the
  server owns the value, and clients hold a replicated copy of it.

## NUX

- **Provides:** `NuxTutorial`, an example of a NUX (new user experience): a
  once-in-a-lifetime tutorial shown once per player, with the seen status
  saved as 1 in a PVar. Listener-only: it renders nothing itself.
- **Default:** Available but not placed. If saving is unavailable in preview,
  the tutorial shows for the session without writing.
- **Customize:** Add one scene entity per tutorial, set `variableName`, render
  the panel from its `addListener` callback, and call `dismiss()` from the
  panel's Dismiss control. If a tutorial is requested without saying whether
  it returns, ask the user whether it is a single occurrence or not: use
  `NuxTutorial` for a once-in-a-lifetime NUX, and build a simple tutorial
  panel without seen-state persistence otherwise.
- **Implementation:** `scripts/GameContent/NuxTutorial.ts`; follow its
  file-header instructions.
- **Limits:** An installed example is not an authored tutorial feature;
  preview fallback does not certify persistent saves.

## Asset building blocks

- **Provides:** SDK primitive templates (cone, cube, cylinder, disc, plane,
  prism, pyramid, sphere, torus, wedge) from the `meta/editor_kit_primitives`
  dependency's `menu/Shapes/`, plus installed reusable templates and presentation
  assets. Discover these through the editor's dependency asset listing; they
  are not project-local templates.
- **Default:** **EMPTY GAME TEMPLATE, not a completed game.** The floor, skybox
  and mannequin character are placeholders that must be replaced.
  `SurfaceObjects` is empty; no walls, buildings, props, NPCs, pickups,
  objective or game loop are authored in `space.hstf`. The floor is a 200×200 m
  collision plane.
- **Customize:** Reuse `Templates/` and `Assets/` for the requested content. For
  a complete-game/demo request, author the requested playable loop and replace
  the placeholder floor, skybox and mannequin character; unrelated incremental
  requests do not require redesigning art.
- **Implementation:** `space.hstf`, `Templates/` and `Assets/`.
  `Templates/Primitives/` contains only
  `bb_default.material` and its metadata, reused by existing objects. Weapon
  art wiring is documented under
  [weapons and deployables](#weapons-and-deployables).
- **Limits:** Installed assets are building blocks, not finished gameplay.
  Version headers identify each script's last synced revision, not gameplay
  certification. These scripts remain editable source.
