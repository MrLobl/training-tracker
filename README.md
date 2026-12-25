# Training Tracker (stage 1)

Offline-first phone web app (PWA) for Reginald's 12-week training plan. No build step, no framework.

## Files
- `index.html`, `styles.css`, `app.js`: the app.
- `plan.json`: **the workouts.** Bots update this file to change loads, sets, EMOMs, etc. The app never needs code changes for plan updates.
- `exercises.json`: lean MoveKit catalog (CC BY 4.0 metadata only: names, aliases, muscles, equipment, movement patterns, unilateral flag). No preview videos or paid MP4s.
- `manifest.webmanifest`, `sw.js`, `icons/`: install to home screen + offline cache (network-first, so plan updates appear when online).
- `test/progression.e2e.mjs`: headless Chrome checks for work-set carry-forward and auto-nudge (`node test/progression.e2e.mjs`, needs `puppeteer-core` and Chrome).
- `test/warmup-movekit.e2e.mjs`: warm-up checklist persistence/history/export/sync payload, MoveKit swap/search, and upgrade from the previous cache with an active session intact.

## plan.json structure
- `weekdays`: which workout id each weekday shows (`sun: null` = rest day).
- `scheduleOverrides`: date ranges (`from`/`to`, inclusive, YYYY-MM-DD) that swap a weekday's workout, e.g. the deadlift programme from 4 Jan 2027.
- `estMin`: planned minutes for the session (shown on screen).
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


## Mobility warm-up and cool-down (added 13 Dec 2026)
Every gym workout in plan.json starts with a `mobility` block (`id: "mob-warmup"`, `phase: "warmup"`, ~8 min) and ends with one (`id: "mob-cooldown"`, `phase: "cooldown"`, ~9 min). They replace the Pliability app.
- Block shape: `{ type: "mobility", id, phase, name, estSec, items: [{ name, sec, sides?: 2, reps?: "10 reps", cue }] }`. `sec` is per side; `sides: 2` runs left then right.
- UI: a card with a **Start guided flow** button (bottom timer bar runs prep 5 s, then each move, left/right sides, Pause, Skip, Stop; each move is ticked automatically when its timer finishes), a ▶ on every move to time just that one, and a manual tick per move (plus Tick all).
- Pinned: the warm-up is always first and the cool-down always last; they are not part of Reorder exercises and are never saved in `tt.order.v1`.
- Storage: `session.blocks["mob-warmup"].items = { "<index>": { doneAt, via: "timer" | "manual" } }`. Nothing is written to `session.sets`, so set prefill/last-time logic is not involved.

## Auto-progression of work-set weights (added 20 Dec 2026)
On normal build weeks, work sets prefill from the last completed session for that exercise instead of falling back to the Week 1 `plan.json` baseline.
- If every last work set met or beat its planned weight and reps, the suggested weight goes up by one `weightStep` / grid jump (2.5 kg on barbells, machines and cables; 2 kg on dumbbells, with the smaller below-10 kg steps).
- If any last work set missed the target reps or weight, the last logged weight is carried forward with no nudge.
- Light / deload weeks (`week.light`) carry last week's weights onto the reduced set count and do not nudge up.
- Fixed / prescribed-load blocks (`block.fixed`, e.g. the January deadlift programme) keep the plan / week-patch loads.
- Warm-up sets, lead warm-ups, and bodyweight-only sets with no weight stay on the plan.
- Values already entered or ticked in the current session are never overwritten.
- The exercise card shows the existing `Last: …` summary plus a `+2.5 kg` / `Progressed` or `Carried forward` pill. Cache `tt-v22`. Cardio rowing (Monday intervals, Thursday AMRAP/EMOM, Friday threshold intervals and the 2000 m benchmark, now Assault Bike: 100 cal for time; block id `row-2000` kept) replaced with Assault Bike; cache `tt-v23`.

## Session warm-up tracking and MoveKit catalog (tt-v24)
Session warm-up checklist ticks still live in `session.blocks[blockId].warmupPrep` while the workout is open. Moves prescribed as sets/reps (`2 × 10`) log each set in `session.blocks[blockId].warmupSets` with weight, reps, and tick time. Timed stretches stay a 1-tap tick. Finishing snapshots names, details, sets, completion, and timestamps onto `session.warmupChecklist`.
- Set rows prefill weight and reps from the last time that warm-up move was logged; first use falls back to the prescribed reps and bodyweight/blank weight.
- History, Past sessions, and Progress → Warm-ups show the checklist, set loads, and consistency over time.
- Export / copy / cloud sync include `kind: "session-warmup"` rows (one per logged set when the move has sets) and the snapshot on the session record, including older finished sessions that only have `warmupPrep`.
- Swap, Add exercise, and Plan editor search the bundled MoveKit catalog by name, alias, muscle, and equipment. Swap chips are ranked by movement pattern, primary muscles, and equipment.
- Attribution: Exercise data by [MoveKit](https://movekit.com), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Cache `tt-v24`.
- Export rows: one row per ticked move, `kind` = `warmup-mobility` or `cooldown`, `block` = `mob-warmup`/`mob-cooldown`, `set` = move number, `duration_s` = planned seconds (both sides), `logged_at` = tick time, `note` = reps / each side / timed or ticked. The existing `warmup` kind still means the lifting warm-up sets.
- `estMin` (workout field, or per-week `patch.estMin`): planned door-to-door minutes (about 90), shown above the first card. Parking limit is 1 h 55 for the whole visit.

