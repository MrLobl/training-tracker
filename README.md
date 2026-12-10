# Training Tracker (stage 1)

Offline-first phone web app (PWA) for Reginald's 12-week training plan. No build step, no framework.

## Files
- `index.html`, `styles.css`, `app.js`: the app.
- `plan.json`: **the workouts.** Bots update this file to change loads, sets, EMOMs, etc. The app never needs code changes for plan updates.
- `manifest.webmanifest`, `sw.js`, `icons/`: install to home screen + offline cache (network-first, so plan updates appear when online).
- `test/`: Playwright headless checks and screenshots.

## plan.json structure
- `weekdays`: which workout id each weekday shows (`sun: null` = rest day).
- `scheduleOverrides`: date ranges (`from`/`to`, inclusive, YYYY-MM-DD) that swap a weekday's workout, e.g. the deadlift programme from 4 Jan 2027.
- `sessionCapSec` and `warnBeforeCapSec`: no longer used. Cap warnings were removed on 10 Dec 2026; the clock just shows elapsed time.
- Block `type`s:
  - `strength`: one exercise. `sets[]` items: `weightKg`, `reps`, optional `repsMax` (rep range), `durationSec` (timed holds, with `"metric": "time"` on the exercise), `warmup: true`, `note`. `restSec` starts the rest timer after each ticked set. `bodyweight: true` shows BW.
  - `superset`: `exercises[]` (same shape as strength). Rest starts after both moves of a round are ticked.
  - `emom`: `minutes`, `slots[]` cycled minute by minute (slot `metric`: `distance` or `cal`).
  - `interval`: `rounds`, `workSec`, `restSec` (rest between rounds only), optional `prep[]` build-ups (played back to back before round 1; the plan gives no rest between them).
  - `amrap`: `durationSec`, `moves[]`, score = rounds + reps.
  - `steady`: countdown of `durationSec`.
  - `fortime`: stopwatch (e.g. 2000 m row), optional `log[]` fields (avg HR, peak HR, ...).

## Logs
Stored in `localStorage` key `tt.v1`: `{ sessions: [finished...], current: unfinished|null, settings }`.
Each session has `startedAt`/`endedAt` and every logged set has `doneAt` (ISO with +11:00/+10:00 offset) so logs can be lined up with Apple Health heart-rate samples.
Export (menu ⋯): JSON (full sessions + flat `rows`) and CSV (flat rows, one per set/conditioning item).

## Stage 2 hooks (not built)
- `Storage.save()` in `app.js`: wrap to push sessions to a backend.
- `ImportFitbod.parse()` in `app.js`: Fitbod CSV import (Fitbod columns: Date, Exercise, Reps, Weight(kg), Duration(s), Distance(m), ..., isWarmup).

## Run locally
`python3 -m http.server 8765` in this folder, open http://localhost:8765/

## Reorder exercises (added 9 Dec 2026)
Menu (⋯) → **Reorder exercises** shows ↑ Up / ↓ Down at the top of each card (a superset moves as one card). **Done** leaves reorder mode. Menu → **Reset order** restores the plan order for the workout on screen.
The custom order is saved in `localStorage` key `tt.order.v1` as `{ [workoutId]: [blockId, ...] }`, applied on top of plan.json (plan.json is not edited). Logs (`tt.v1`) and the export are untouched; `doneAt` timestamps record the order sets were actually done.

## Service worker updates
From tt-v2 the service worker does not call `skipWaiting()` or `clients.claim()`, so a new version waits until the app is fully closed and applies on the next open. The app never reloads itself.
