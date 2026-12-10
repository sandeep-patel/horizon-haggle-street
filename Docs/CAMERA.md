# Haggle Street camera

Each player has their own custom camera over their own stall, looking down the one straight street toward the Haggle Street gate (portrait).

- Follows: the player's own stall (focus smoothed with 1-exp(-7·dt)).
- Focus point: stall x × 0.5, y 0.7, 6 m down the street toward the gate.
- Position: stall x × 0.32, height 6.4 m, 8.6 m behind the focus (toward the open end of the street).
- Field of view: horizontal 62° held for any aspect (vertical FOV computed from CameraService.aspectRatio, clamped 45-100°).
- Never rotates with play; far clip 2500 m.
- Tuning lives at the top of scripts/Market/MarketClient.ts (CAM_HEIGHT, CAM_BACK, CAM_SIDE, LOOK_AHEAD, LOOK_SIDE, LOOK_Y, H_FOV).
