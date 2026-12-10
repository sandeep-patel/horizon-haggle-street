# Feedback

Haptics: phone vibration and Quest controller rumble.

- `Haptics.ts` plays them. It is a service, so nothing needs placing in a scene.
- `HapticLibrary.ts` holds the game's named haptics as data.

## Play a haptic

```typescript
import {Haptics} from '../Feedback/Haptics';

Haptics.play('HeavyLanding');               // one-shot
Haptics.play('Tap', {strength: 0.5});       // 0..1, softer
const engine = Haptics.startLoop('EngineIdle');
engine.setDrive(speed / maxSpeed);          // 0..1: faster and stronger
engine.stop();
```

- **Call it on the player's client.** Haptics play on the player's own device;
  on the server every call does nothing. Input handlers and local feedback
  already run on the client. For something the server decides (a hit, a
  pickup), send that player an event and play the haptic in its handler.
- **One motor.** A new clip cuts off the one playing. One loop plays at a time;
  starting a loop stops the previous one. A one-shot plays over a loop, which
  picks up again at its next cycle.
- **Never the only feedback.** Some players have no motor or turn haptics off.
  Pair every haptic with a sound or a visual.
- **A settings toggle** calls `Haptics.setEnabled(false)`.
- **An on-screen button** plays a haptic when pressed: add `haptic: '<Name>'` to
  its `BUTTON_CONFIGS` row in `scripts/Input/TouchControlsHud.ts`.

## Starter haptics

| Name | Kind | Feels like |
|---|---|---|
| `Tap` | one-shot | A light, sharp click: UI taps, button presses |
| `DoubleTap` | one-shot | Two quick clicks |
| `Confirm` | one-shot | A click that brightens: accept, select |
| `Deny` | one-shot | Three dull pulses: locked, not allowed |
| `ImpactLight` / `ImpactMedium` / `ImpactHeavy` | one-shot | A hit, from a tap to a heavy thud with rumble |
| `HeavyLanding` | one-shot | A dull thud and a short rumble: landing from height |
| `CoinPickup` | one-shot | Two bright clicks: collecting |
| `Success` | one-shot | Three rising pulses: win, level up |
| `Failure` | one-shot | A long buzz that dulls: lose, game over |
| `Explosion` | one-shot | A hard hit and a long rough rumble |
| `ChargeUp` | one-shot | A rising buzz with quickening clicks |
| `Heartbeat` | loop | Lub-dub; drive it with tension or low health |
| `EngineIdle` | loop | A rough engine rumble; drive it with speed |
| `Rain` | loop | Scattered light clicks |
| `Warning` | loop | Two sharp pulses; drive it with urgency |

## Add or change a haptic

Add an entry to `HAPTIC_LIBRARY` in `HapticLibrary.ts`, under a PascalCase name.
The object is plain JSON: quoted keys, no comments, no trailing commas. Copy the
closest starter and change its numbers.

- One clip of at most 2 s. A longer feel is a `loop`.
- Times in ms, values 0..1, at most 500 points per list. The strength envelope
  starts at 0 ms, and its last point's time is the clip's length.
- `frequencyEnvelope` is sharpness: 0 is soft (a thud, a rumble), 1 is sharp (a
  click, a buzz).
- `transients` are clicks, in strictly increasing time.
- **Phones silently drop a whole clip** when a click sits 1-2 ms off a strength
  point, or is weaker than the strength envelope under it. Put each click exactly
  on a point or at least 3 ms from one, and keep it above the envelope.
- A loop's `drive` says what the game value does: at 1 the loop plays
  `rateAtFull` times faster, and at 0 it plays at `strengthAtZero` of full
  strength.

Do not call `HapticsService` with a clip built in a script: a named haptic in the
library can be found, tuned and checked in one place.
