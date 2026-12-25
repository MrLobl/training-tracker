/* Training Tracker — stage 1 (offline PWA, localStorage).
 * Stage 2 hooks: Storage (swap/extend for backend sync) and ImportFitbod (CSV import). */
'use strict';

// ---------- Storage (stage 2: wrap save() to also push to a backend) ----------
const Storage = {
  KEY: 'tt.v1',
  load() {
    try { return JSON.parse(localStorage.getItem(this.KEY)) || {}; } catch { return {}; }
  },
  save(data) { localStorage.setItem(this.KEY, JSON.stringify(data)); },
};

const db = Object.assign({ sessions: [], current: null, settings: { sound: true } }, Storage.load());
// Never hang or crash on odd stored data (14 Dec 2026): keep whatever is stored, just make sure the in-memory list is a list.
if (!Array.isArray(db.sessions)) db.sessions = [];
const save = () => Storage.save(db);

// Custom exercise order per workout, stored separately from logs (key tt.order.v1).
// Shape: { [workoutId]: [blockId, ...] }. Applied on top of plan.json for display only.
const OrderStore = {
  KEY: 'tt.order.v1',
  load() { try { return JSON.parse(localStorage.getItem(this.KEY)) || {}; } catch { return {}; } },
  save(o) { localStorage.setItem(this.KEY, JSON.stringify(o)); },
};
let reorderMode = false;
const REPLACED_BLOCKS = { hlr: 'fl-neg' }; // Hanging Leg Raise -> Inverted hang → front lever negative (9 Dec 2026)

// Blocks of a workout in the user's custom order (unknown/new blocks keep plan order at the end).
// Mobility warm-up is pinned first and the cool-down last: they are not reorderable and never stored in tt.order.v1.
function isMob(b) { return !!b && b.type === 'mobility'; }
function orderedBlocks(w) {
  const head = w.blocks.filter((b) => isMob(b) && b.phase !== 'cooldown');
  const tail = w.blocks.filter((b) => isMob(b) && b.phase === 'cooldown');
  return head.concat(orderedMiddle(w, w.blocks.filter((b) => !isMob(b))), tail);
}
function movableBlocks(w) { return orderedBlocks(w).filter((b) => !isMob(b)); }
function orderedMiddle(w, blocks) {
  const saved = OrderStore.load()[w.id];
  if (!Array.isArray(saved) || !saved.length) return blocks;
  const byId = new Map(blocks.map((b) => [b.id, b]));
  const out = [];
  // A replaced exercise keeps its old spot in a saved order (old block id -> new block id).
  for (const raw of saved) { const id = REPLACED_BLOCKS[raw] || raw; if (byId.has(id)) { out.push(byId.get(id)); byId.delete(id); } }
  for (const b of blocks) if (byId.has(b.id)) out.push(b);
  return out;
}
function moveBlock(blockId, dir) {
  const w = activeWorkout(viewWorkoutId, currentFor(viewWorkoutId)); if (!w) return;
  const ids = movableBlocks(w).map((b) => b.id);
  const i = ids.indexOf(blockId), j = i + dir;
  if (i < 0 || j < 0 || j >= ids.length) return;
  [ids[i], ids[j]] = [ids[j], ids[i]];
  const all = OrderStore.load(); all[w.id] = ids; OrderStore.save(all);
  render();
  const el = document.querySelector(`section.card[data-block="${CSS.escape(blockId)}"]`);
  if (el) el.scrollIntoView({ block: 'nearest' });
}
function reorderBar(blockId, w) {
  if (!reorderMode) return '';
  const ids = movableBlocks(w).map((b) => b.id);
  const i = ids.indexOf(blockId);
  if (i < 0) return ''; // pinned mobility blocks
  return `<div class="reorder"><span class="muted small">${i + 1} of ${ids.length}</span>
    <button data-act="move" data-block="${esc(blockId)}" data-dir="-1" ${i <= 0 ? 'disabled' : ''} aria-label="Move up">↑ Up</button>
    <button data-act="move" data-block="${esc(blockId)}" data-dir="1" ${i >= ids.length - 1 ? 'disabled' : ''} aria-label="Move down">↓ Down</button></div>`;
}

let plan = null;
let viewWorkoutId = null;   // workout currently displayed
let viewDate = null;        // date (local) of the day chip selected

// ---------- helpers ----------
const $ = (s, el = document) => el.querySelector(s);
const pad = (n) => String(n).padStart(2, '0');
const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function localDateStr(d = new Date()) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function isoLocal(ms) {
  if (ms == null) return '';
  const d = new Date(ms), off = -d.getTimezoneOffset(), sign = off >= 0 ? '+' : '-';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${sign}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
}
function fmtClock(sec) { sec = Math.max(0, Math.floor(sec)); return `${Math.floor(sec / 60)}:${pad(sec % 60)}`; }
function fmtKg(w) { return w == null ? '' : (Math.round(w * 100) / 100).toString(); }
function esc(s) { return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }

// ---------- weekly plan: plan.json "workouts" hold Week 1; plan.weeks[n].patch lists what differs in later weeks ----------
let viewWeekRef = null; // a date inside the week being viewed (null = this week)
function weekNumFor(d) {
  const n = plan.weeks ? Math.floor((new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12) - new Date(plan.blockStart + 'T12:00:00')) / 604800000) + 1 : 0;
  return n >= 1 && n <= plan.weeks.length ? n : 0;
}
function weekInfo(n) { return n ? plan.weeks[n - 1] : null; }
function applyWeekPatch(base, patch) {
  if (!patch) return base;
  const w = JSON.parse(JSON.stringify(base));
  if (patch.subtitle) w.subtitle = patch.subtitle;
  if (patch.estMin) w.estMin = patch.estMin;
  for (const [key, p] of Object.entries(patch.blocks || {})) {
    const [bid, exid] = key.split('/');
    const bi = w.blocks.findIndex((b) => b.id === bid); if (bi < 0) continue;
    if (p === null) { w.blocks.splice(bi, 1); continue; }
    const b = w.blocks[bi];
    if (p.$replace) { const { $replace, ...rest } = p; w.blocks[bi] = rest; continue; }
    const tgt = exid ? (b.exercises || []).find((e) => e.id === exid) : b;
    if (tgt) Object.assign(tgt, p);
  }
  return w;
}
const weekWorkoutCache = new Map();
function workoutById(id, n) {
  const base = plan.workouts.find((w) => w.id === id); if (!base) return null;
  if (n == null) n = weekNumFor(viewDate || new Date());
  const patch = n ? weekInfo(n).patch[id] : null;
  if (!patch) return base;
  const k = id + '|' + n;
  if (!weekWorkoutCache.has(k)) weekWorkoutCache.set(k, applyWeekPatch(base, patch));
  return weekWorkoutCache.get(k);
}
function weekMonday(n) { const d = new Date(weekInfo(n).start + 'T12:00:00'); return d; }
function fmtWeekRange(wk) {
  const a = new Date(wk.start + 'T12:00:00'), b = new Date(wk.end + 'T12:00:00');
  const f = (d) => d.toLocaleDateString('en-AU', { day: 'numeric', month: 'short' });
  return `${f(a)}–${f(b)}`;
}
function gotoWeek(refDate, keepDow) {
  viewWeekRef = localDateStr(dateOfWeekdayInWeek(refDate, 1)) === localDateStr(dateOfWeekdayInWeek(new Date(), 1)) ? null : refDate;
  const dow = keepDow != null ? keepDow : (viewDate || new Date()).getDay();
  viewDate = dateOfWeekdayInWeek(refDate, dow);
  viewWorkoutId = scheduledWorkoutId(viewDate);
  render(); window.scrollTo(0, 0);
}
function weekBarHtml() {
  const ref = viewWeekRef || new Date();
  const n = weekNumFor(ref), wk = weekInfo(n), total = plan.weeks ? plan.weeks.length : 0;
  const before = !n && ref < new Date(plan.blockStart + 'T12:00:00');
  const label = wk ? `Week ${n} of ${total} · ${fmtWeekRange(wk)} · ${esc(wk.theme)}` : (before ? 'Before the 12-week block' : 'After Week 12 · re-plan due');
  const prevOk = wk ? n > 1 : !before, nextOk = wk ? n < total : before;
  return `<button class="wkarrow" data-wk="-1" aria-label="Previous week" ${prevOk ? '' : 'disabled'}>‹</button>
    <button class="wklabel ${wk && wk.light ? 'light' : ''}" data-wk="list">${label}</button>
    <button class="wkarrow" data-wk="1" aria-label="Next week" ${nextOk ? '' : 'disabled'}>›</button>
    ${viewWeekRef ? '<button class="wkthis" data-wk="today">Today</button>' : ''}`;
}
function weeksListHtml() {
  const thisN = weekNumFor(new Date()), curN = weekNumFor(viewWeekRef || new Date());
  return plan.weeks.map((wk) => `<button class="hitem ${wk.n === curN ? 'cur' : ''}" data-wk="${wk.n}"><div><b>Week ${wk.n}</b> <span class="muted small">${fmtWeekRange(wk)} · ${esc(wk.theme)}${wk.n === thisN ? ' · this week' : ''}</span></div>
    <div class="muted small">${esc(wk.note)}</div></button>`).join('');
}

// Which workout is scheduled on a date: weekday map + date-range overrides.
function scheduledWorkoutId(d) {
  const key = DAY_KEYS[d.getDay()];
  let id = plan.weekdays[key] ?? null;
  const ds = localDateStr(d);
  for (const o of plan.scheduleOverrides || []) {
    if (ds >= o.from && ds <= o.to && o.days && key in o.days) id = o.days[key];
  }
  return id;
}
// Date of a weekday in the same Mon–Sun week as `ref`.
function dateOfWeekdayInWeek(ref, dow) {
  const d = new Date(ref); d.setHours(12, 0, 0, 0);
  const mondayOffset = (d.getDay() + 6) % 7;
  const target = (dow + 6) % 7;
  d.setDate(d.getDate() - mondayOffset + target);
  return d;
}

// ---------- session ----------
function newSession(workout, dateStr) {
  return {
    id: uid(), workoutId: workout.id, workoutTitle: workout.title, date: dateStr,
    createdAt: isoLocal(Date.now()), startedAt: null, endedAt: null,
    planSnapshot: JSON.parse(JSON.stringify(workout)), sets: {}, blocks: {},
  };
}
function currentFor(workoutId) {
  if (!db.current || db.current.workoutId !== workoutId) return null;
  return db.current.date === localDateStr(viewDate || new Date()) ? db.current : null;
}
function ensureSession(workoutId) {
  let s = currentFor(workoutId);
  if (!s) {
    if (db.current && !confirmDiscardOther()) return null;
    s = db.current = newSession(workoutById(workoutId), localDateStr(viewDate || new Date()));
  }
  return s;
}
function confirmDiscardOther() {
  const c = db.current;
  const hasData = Object.keys(c.sets).length || Object.keys(c.blocks).length || c.startedAt;
  if (!hasData) { db.current = null; return true; }
  return confirm(`You have an unfinished ${c.workoutTitle} (${c.date}). Discard it and start this one?`);
}
function startClock(s) { if (s && !s.startedAt) { s.startedAt = isoLocal(Date.now()); s._startMs = Date.now(); } }
function sessionStartMs(s) { return s.startedAt ? new Date(s.startedAt).getTime() : null; }
function sessionElapsedSec(s) {
  const st = sessionStartMs(s); if (st == null) return 0;
  const end = s.endedAt ? new Date(s.endedAt).getTime() : Date.now();
  return (end - st) / 1000;
}

// All logged strength sets for an exercise across finished sessions, newest first.

// Exercises inside a block (strength block = one exercise; superset = several).
function blockExercises(block) {
  if (block.type === 'strength') return [block];
  if (block.type === 'superset') return block.exercises;
  return [];
}
function setKey(blockId, exId, idx) { return `${blockId}|${exId}|${idx}`; }

// Prefill for a set: current session value > carried/nudged last work-set weight > plan.
// Work-set weights on normal and light weeks follow the last completed session (20 Dec 2026).
// Warm-ups, bodyweight-only sets, and fixed/prescribed-load blocks still use the plan.
function prefill(sess, block, ex, idx) {
  const lead = typeof idx === 'string' && idx.startsWith('L');
  const key = lead ? leadKey(block, ex, idx.slice(1)) : setKey(block.id, ex.id, idx);
  if (sess && sess.sets[key]) return sess.sets[key];
  const p = (lead ? (block.leadWarmups || [])[+idx.slice(1)] : ex.sets[idx]) || {};
  const v = { weightKg: p.weightKg ?? null, reps: p.reps ?? null, durationSec: p.durationSec ?? null };
  if (!lead && !p.warmup && p.weightKg != null && ex.metric !== 'time' && !ex.bodyweight) {
    const prog = exerciseProgression(block, ex);
    if (prog.apply) {
      const w = prog.weights[workSetOrdinal(ex, idx)];
      if (w != null) { v.weightKg = w; return v; }
    }
  }
  fillEmptyFromLast(v, block, ex, idx, p, lead);
  return v;
}
function workSetOrdinal(ex, idx) {
  return (ex.sets || []).slice(0, idx).filter((s) => !s.warmup).length;
}
function prescribedLoads(block, ex) {
  return !!(block && block.fixed) || !!(ex && ex.fixed);
}
function viewedWeekIsLight() {
  const wk = weekInfo(weekNumFor(viewDate || new Date()));
  return !!(wk && wk.light);
}
function lastWorkSetsFor(exerciseName) {
  const last = lastLoggedSets(exerciseName);
  if (!last) return null;
  const work = last.sets.filter((x) => !x.warmup);
  work.sort((a, b) => {
    const ai = typeof a.idx === 'number' ? a.idx : 1e9;
    const bi = typeof b.idx === 'number' ? b.idx : 1e9;
    return ai - bi || (a.t || 0) - (b.t || 0);
  });
  return work.length ? work : null;
}
function planWorkSets(ex) { return (ex.sets || []).filter((s) => !s.warmup); }
function loggedSetHitTarget(logged, planSet) {
  const tw = logged?.target?.weightKg ?? planSet?.weightKg ?? null;
  const tr = logged?.target?.reps ?? planSet?.reps ?? null;
  if (tw != null && !(logged.weightKg != null && logged.weightKg + 1e-9 >= tw)) return false;
  if (tr != null && !(logged.reps != null && logged.reps >= tr)) return false;
  return logged.weightKg != null || logged.reps != null;
}
function allWorkSetsHitTarget(lastWork, planWork) {
  if (!lastWork || !lastWork.length) return false;
  return lastWork.every((s, i) => loggedSetHitTarget(s, planWork[Math.min(i, Math.max(planWork.length - 1, 0))] || null));
}
function carriedWorkWeight(lastWork, ordinal) {
  const src = lastWork[ordinal] || lastWork[lastWork.length - 1];
  return src && src.weightKg != null ? src.weightKg : null;
}
// Carry last session work-set weights; on a normal build week, nudge up one grid step when every last work set hit its target.
function exerciseProgression(block, ex) {
  const none = { apply: false, nudged: false, light: false, weights: [], uniformDelta: null };
  if (!ex || prescribedLoads(block, ex) || ex.metric === 'time' || ex.bodyweight) return none;
  const planWork = planWorkSets(ex);
  if (!planWork.some((s) => s.weightKg != null)) return none;
  const lastWork = lastWorkSetsFor(ex.name);
  if (!lastWork || !lastWork.some((s) => s.weightKg != null)) return none;
  const light = viewedWeekIsLight();
  const hit = allWorkSetsHitTarget(lastWork, planWork);
  const nudged = !light && hit;
  const weights = planWork.map((p, ordinal) => {
    if (p.weightKg == null) return null;
    const lastW = carriedWorkWeight(lastWork, ordinal);
    if (lastW == null) return p.weightKg;
    return nudged ? snapWeight(lastW, 1, weightGrid(ex, lastW)) : lastW;
  });
  const deltas = [];
  weights.forEach((w, i) => {
    const lastW = carriedWorkWeight(lastWork, i);
    if (w != null && lastW != null) deltas.push(Math.round((w - lastW) * 100) / 100);
  });
  const uniformDelta = deltas.length && deltas.every((d) => d === deltas[0]) ? deltas[0] : null;
  return { apply: true, nudged, light, hit, weights, uniformDelta, lastWork };
}
function fillEmptyFromLast(v, block, ex, idx, p, lead) {
  // Last logged values fill a field the plan leaves empty (bodyweight / timed / missing plan load).
  const last = prescribedLoads(block, ex) || lead ? null : lastLoggedSets(ex.name);
  if (!last) return;
  const same = last.sets.filter((x) => !!x.warmup === !!p.warmup);
  const warmBefore = (ex.sets || []).slice(0, typeof idx === 'number' ? idx : 0).filter((s) => s.warmup).length;
  const ordinal = p.warmup ? warmBefore : (typeof idx === 'number' ? idx - warmBefore : 0);
  const m = same[ordinal];
  if (!m) return;
  if (p.weightKg == null && m.weightKg != null) v.weightKg = m.weightKg;
  if (p.reps == null && m.reps != null && ex.metric !== 'time') v.reps = m.reps;
  if (p.durationSec == null && m.durationSec != null) v.durationSec = m.durationSec;
}
function progressionHintHtml(block, ex) {
  const prog = exerciseProgression(block, ex);
  if (!prog.apply) return '';
  if (prog.nudged) {
    const pill = prog.uniformDelta != null && prog.uniformDelta > 0 ? `+${fmtKg(prog.uniformDelta)} kg` : 'Progressed';
    return `<div class="last progline"><span class="progpill up">${esc(pill)}</span> Progressed from last session</div>`;
  }
  const why = prog.light ? 'Light week · last session weights' : 'from last session';
  return `<div class="last progline"><span class="progpill">Carried forward</span> ${esc(why)}</div>`;
}

// ---------- audio / haptics ----------
let audioCtx = null;
function unlockAudio() {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
  } catch {}
}
function beep(freq = 880, ms = 150, delay = 0) {
  if (!db.settings.sound || !audioCtx) return;
  try {
    const t = audioCtx.currentTime + delay;
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.frequency.value = freq; o.type = 'sine';
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.6, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + ms / 1000);
    o.connect(g).connect(audioCtx.destination); o.start(t); o.stop(t + ms / 1000 + 0.02);
  } catch {}
}
function buzz(pattern) { try { navigator.vibrate && navigator.vibrate(pattern); } catch {} }
function cue(kind) {
  if (kind === 'tick') { beep(660, 90); buzz(60); }
  else if (kind === 'go') { beep(990, 250); buzz([150, 60, 150]); }
  else if (kind === 'end') { beep(990, 200); beep(1320, 400, 0.25); buzz([300, 100, 300, 100, 300]); }
  else if (kind === 'rest-end') { beep(880, 180); beep(880, 180, 0.25); buzz([200, 80, 200]); }
}
let wakeLock = null;
async function keepAwake(on) {
  try {
    if (on && 'wakeLock' in navigator && !wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); }
    if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch {}
}


// ---------- Apple Watch workout cues (tt-v21) ----------
// Phases: mobility warm-up -> Stretching; strength/weights/abs/core/calves -> Traditional Strength Training;
// conditioning -> matched to the block; cool-down -> Stretching. Banners show the cue at the start of each phase;
// a short nudge fires when one phase is completed and the next begins. Nudges can be muted with ⋯ → Watch cues.
const COND_TYPES = new Set(['interval', 'emom', 'amrap', 'fortime', 'steady']);
function isCond(b) { return !!b && COND_TYPES.has(b.type); }
function watchPhaseOf(b) {
  if (isMob(b)) return b.phase === 'cooldown' ? 'cooldown' : 'warmup';
  return isCond(b) ? 'cond' : 'strength';
}
function watchWorkoutFor(b) {
  if (!b) return 'Traditional Strength Training';
  if (typeof b.watchWorkout === 'string' && b.watchWorkout.trim()) return b.watchWorkout.trim();
  const ph = watchPhaseOf(b);
  if (ph === 'warmup' || ph === 'cooldown') return 'Stretching';
  if (ph === 'strength') return 'Traditional Strength Training';
  const name = String(b.name || '');
  if (/treadmill|\brun(ning)?\b|indoor run/i.test(name)) return 'Indoor Run';
  if (/sled|emom|amrap|carry|carries|hiit/i.test(name) || ((b.type === 'emom' || b.type === 'amrap') && !/row/i.test(name))) return 'HIIT';
  if (/row/i.test(name)) return 'Rowing';
  if (/cycl|bike|spin/i.test(name)) return 'Indoor Cycle';
  const text = [b.detail || '', ...(Array.isArray(b.moves) ? b.moves : [])].join(' ');
  if (/row/i.test(text)) return 'Rowing';
  return 'HIIT';
}
function watchCuesOn() { return db.settings.watchCues !== false; }
// Banner HTML shown before block b when it starts a new phase (in the displayed order).
function watchBannerHtml(b, prev, sess) {
  const ph = watchPhaseOf(b);
  if (prev && watchPhaseOf(prev) === ph) return '';
  const name = watchWorkoutFor(b);
  const verb = ph === 'warmup' ? 'Start' : 'Switch to';
  const extra = ph === 'cooldown' ? ' (cool-down)' : '';
  const key = ph + ':' + b.id;
  const acked = !!(sess && sess.watchAck && sess.watchAck[key]);
  return `<div class="watchcue ${acked ? 'acked' : ''}" data-watchphase="${ph}"><span class="watchtxt">⌚ Apple Watch: ${verb} ${esc(name)}${extra}</span>${sess && sess.startedAt ? `<button type="button" class="watchok" data-watchack="${esc(key)}" aria-label="Watch cue done">✓</button>` : ''}</div>`;
}
function strengthBlockDone(b, s) {
  for (const ex of blockExercises(b)) {
    for (let idx = 0; idx < ex.sets.length; idx++) {
      if (ex.sets[idx].warmup) continue;
      if (!s.sets[setKey(b.id, ex.id, idx)]?.doneAt) return false;
    }
  }
  return true;
}
function mobBlockDone(b, s) {
  const items = s.blocks[b.id]?.items || {};
  return b.items.every((_, i) => items[i]?.doneAt);
}
function watchPhaseState(s, w) {
  const ob = orderedBlocks(w);
  const warm = ob.filter((b) => watchPhaseOf(b) === 'warmup');
  const str = ob.filter((b) => watchPhaseOf(b) === 'strength');
  const cond = ob.filter((b) => watchPhaseOf(b) === 'cond');
  return {
    warmup: warm.length > 0 && warm.every((b) => mobBlockDone(b, s)),
    strength: str.length > 0 && str.every((b) => strengthBlockDone(b, s)),
    cond: cond.length > 0 && cond.every((b) => blockStatus(b, s.blocks[b.id]).done),
    hasStr: str.length > 0, hasCond: cond.length > 0,
    firstCond: cond[0] || null, hasCool: ob.some((b) => watchPhaseOf(b) === 'cooldown'),
  };
}
let watchNudgeTimer = null;
function watchNudge(msg, say) {
  if (!watchCuesOn()) return;
  const el = $('#watchnudge'); if (!el) return;
  el.textContent = msg; el.classList.remove('hidden');
  clearTimeout(watchNudgeTimer); watchNudgeTimer = setTimeout(() => el.classList.add('hidden'), 6000);
  if (db.settings.sound || db.settings.voice) { unlockAudio(); beep(784, 140); beep(1046, 220, 0.18); }
  buzz([120, 60, 120]);
  if (db.settings.voice && say) speak(say);
}
// Call after any tick/untick/done action: nudges when a phase has just become complete.
function watchCheck(s) {
  try {
    if (!s || !s.startedAt || s.endedAt) return;
    const w = activeWorkout(s.workoutId, s); if (!w) return;
    const now = watchPhaseState(s, w);
    const prev = s.watchSeen || { warmup: false, strength: false, cond: false };
    const msgs = [];
    if (now.warmup && !prev.warmup) {
      if (now.hasStr && !now.strength) msgs.push('⌚ Switch Apple Watch to Traditional Strength Training');
      else if (now.hasCond && !now.cond) msgs.push(`⌚ Switch Apple Watch to ${watchWorkoutFor(now.firstCond)}`);
    }
    if (now.strength && !prev.strength) {
      if (now.hasCond && !now.cond) msgs.push(`⌚ Switch Apple Watch to ${watchWorkoutFor(now.firstCond)}`);
      else if (!now.hasCond && now.hasCool) msgs.push('⌚ Switch Apple Watch to Stretching (cool-down)');
    }
    if (now.cond && !prev.cond && now.hasCool) msgs.push('⌚ Switch Apple Watch to Stretching (cool-down)');
    s.watchSeen = { warmup: now.warmup, strength: now.strength, cond: now.cond };
    save();
    if (msgs.length) { const m = msgs[msgs.length - 1]; watchNudge(m, m.replace('⌚ ', '').replace(' (cool-down)', ' for the cool down')); }
  } catch (e) { console.error(e); }
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-watchack]'); if (!b) return;
  const s = currentFor(viewWorkoutId); if (!s) return;
  s.watchAck = s.watchAck || {};
  const k = b.dataset.watchack;
  if (s.watchAck[k]) delete s.watchAck[k]; else s.watchAck[k] = true;
  save(); render();
});

// ---------- rendering ----------
function renderDays() {
  const today = new Date();
  const order = [1, 2, 3, 4, 5, 6, 0];
  $('#weekbar').innerHTML = weekBarHtml();
  $('#days').innerHTML = order.map((dow) => {
    const d = dateOfWeekdayInWeek(viewWeekRef || today, dow);
    const sel = viewDate && localDateStr(d) === localDateStr(viewDate);
    const isToday = localDateStr(d) === localDateStr(today);
    return `<button data-dow="${dow}" class="${sel ? 'sel' : ''} ${isToday ? 'today' : ''}">${DAY_LABELS[dow]}</button>`;
  }).join('');
}

function render() {
  renderDays();
  const baseW = viewWorkoutId ? workoutById(viewWorkoutId) : null;
  const main = $('#main');
  if (!baseW) {
    $('#wtitle').textContent = 'Rest day';
    $('#wsub').textContent = 'Sunday: rest, optional walk';
    main.innerHTML = `<div class="rest-day card"><div class="big-num">Rest day</div><p class="muted">Pick a day above to see its workout.</p></div>`;
    updateClock();
    return;
  }
  const sess = currentFor(baseW.id);
  const w = activeWorkout(baseW.id, sess);
  const finishedToday = !sess && db.sessions.filter((s) => s.workoutId === w.id && s.date === localDateStr(viewDate)).pop();
  $('#wtitle').textContent = w.title;
  $('#wsub').textContent = w.subtitle || '';

  let html = '';
  const wk = weekInfo(weekNumFor(viewDate));
  if (wk && wk.note && !sess) html += `<div class="weeknote ${wk.light ? 'light' : ''}"><b>Week ${wk.n} · ${esc(wk.theme)}</b> ${esc(wk.note)}</div>`;
  if (w.estMin && !(sess && sess.startedAt)) html += planTimeHtml(w);
  if (db.current && !currentFor(w.id)) {
    html += `<div class="banner">Unfinished ${esc(db.current.workoutTitle)} (${esc(db.current.date)}) is still open. Use ⋯ → Discard to clear it.</div>`;
  }
  if (finishedToday) {
    html += summaryHtml(finishedToday);
    html += `<div class="startbar"><button class="big secondary" data-act="restart">Train this again</button></div>`;
  } else if (!sess || !sess.startedAt) {
    html += `<div class="startbar"><button class="big" data-act="start">Start workout</button></div>`;
  }

  if (reorderMode) html += `<div class="banner reorder-banner">Reorder mode: use ↑ Up / ↓ Down on each card. <button data-act="reorder-done">Done</button></div>`;
  { let prevB = null; for (const b of orderedBlocks(w)) { if (!reorderMode && !finishedToday) html += watchBannerHtml(b, prevB, sess); prevB = b; html += renderBlock(b, sess).replace('>', '>' + reorderBar(b.id, w)); } } // reorder controls sit inside their own card; Watch cue banner at each phase start (tt-v21)
  if (!reorderMode && !finishedToday) html += `<button class="addexbtn" data-act="add-ex">+ Add exercise</button>`;
  if (sess && sess.startedAt && !reorderMode) html += `<button class="finish" data-act="finish">Finish workout</button>`;
  main.innerHTML = html;
  updateClock();
}

// ---------- mobility blocks (guided warm-up / cool-down flows) ----------
// plan.json block: { type:'mobility', id:'mob-warmup'|'mob-cooldown', phase:'warmup'|'cooldown', name, estSec, items:[{name, sec, sides?, reps?, cue}] }.
// Progress lives in sess.blocks[blockId].items = { "<index>": { doneAt, via:'timer'|'manual' } } (separate from sess.sets, so set prefill/export logic is untouched).
function mobMin(b) { return b ? Math.round((b.estSec || 0) / 60) : 0; }
function planTimeHtml(w) {
  const wu = w.blocks.find((b) => isMob(b) && b.phase !== 'cooldown'), cd = w.blocks.find((b) => isMob(b) && b.phase === 'cooldown');
  const a = mobMin(wu), c = mobMin(cd);
  return `<div class="plantime">Plan: about ${w.estMin} min door to door = ${a} min mobility warm-up + ${Math.max(0, w.estMin - a - c)} min lifting and conditioning + ${c} min cool-down. Parking limit 1 h 55.</div>`;
}
function mobDetail(it) { return (it.reps ? it.reps + ' · ' : '') + (it.sides === 2 ? `${it.sec} s each side` : it.sec + ' s'); }
function mobilityHtml(b, sess) {
  const done = (sess?.blocks[b.id] || {}).items || {};
  const n = b.items.length, nd = b.items.filter((_, i) => done[i]?.doneAt).length;
  const cool = b.phase === 'cooldown';
  const running = !!(timer && timer.kind === 'flow' && timer.blockId === b.id && !timer.endedAt);
  const rows = b.items.map((it, i) => {
    const d = done[i]?.doneAt;
    return `<div class="mobitem ${d ? 'isdone' : ''}"><button class="mobplay" data-act="mob-item" data-block="${b.id}" data-i="${i}" aria-label="Time ${esc(it.name)}">▶</button>
      <div class="mobtxt"><b>${esc(it.name)}</b><div class="mobdet">${esc(mobDetail(it))}</div><div class="mobcue">${esc(it.cue || '')}</div></div>
      <button class="done" data-act="mob-tick" data-block="${b.id}" data-i="${i}" aria-label="Mark ${esc(it.name)} done">${d ? '✓' : ''}</button></div>`;
  }).join('');
  return `<section class="card mob ${cool ? 'cooldown' : 'warmup'} ${nd === n ? 'complete' : ''}" data-block="${b.id}"><div class="ss-label mobl">${cool ? 'Cool-down · stretch + breathe' : 'Warm-up · mobility'}</div><h3>${esc(b.name)}</h3>
    <div class="meta">${n} moves · about ${mobMin(b)} min · ${nd}/${n} done</div>
    <button class="condbtn" data-act="mob-flow" data-block="${b.id}">${running ? 'Flow running' : nd === n ? '↻ Run the flow again' : nd ? '▶ Continue guided flow' : '▶ Start guided flow'}</button>
    <div class="mobitems">${rows}</div>
    <div class="mobfoot"><button data-act="mob-all" data-block="${b.id}">Tick all</button></div></section>`;
}
function mobPhases(b, indices) {
  const ph = [];
  for (const i of indices) {
    const it = b.items[i], sides = it.sides || 1;
    ph.push({ kind: 'prep', item: i, sec: 5 });
    for (let s = 0; s < sides; s++) ph.push({ kind: 'work', item: i, side: sides === 2 ? (s === 0 ? 'L' : 'R') : null, sec: it.sec || 30, last: s === sides - 1 });
  }
  return ph;
}
function startMobFlow(blockId, only) {
  const b = findBlock(blockId); if (!isMob(b)) return;
  const sess = ensureSession(viewWorkoutId); if (!sess) return;
  const done = blockResult(sess, b.id).items || {};
  let idx = only != null ? [only] : b.items.map((_, i) => i).filter((i) => !done[i]?.doneAt);
  if (!idx.length) idx = b.items.map((_, i) => i);
  startClock(sess); save();
  timer = { kind: 'flow', blockId, start: Date.now(), phases: mobPhases(b, idx), lastPhase: -1, marked: {}, skipped: {}, pausedAt: null };
  keepAwake(true); render(); renderTimer();
}
function mobTick(blockId, i) {
  const s = ensureSession(viewWorkoutId); if (!s) return;
  const items = (blockResult(s, blockId).items ||= {});
  if (items[i]?.doneAt) delete items[i]; else items[i] = { doneAt: isoLocal(Date.now()), via: 'manual' };
  startClock(s); save(); watchCheck(s); render();
}
function mobTickAll(blockId) {
  const b = findBlock(blockId); if (!isMob(b)) return;
  const s = ensureSession(viewWorkoutId); if (!s) return;
  const items = (blockResult(s, blockId).items ||= {});
  b.items.forEach((_, i) => { if (!items[i]?.doneAt) items[i] = { doneAt: isoLocal(Date.now()), via: 'manual' }; });
  startClock(s); save(); watchCheck(s); render();
}

function summaryHtml(s) {
  const dur = sessionElapsedSec(s);
  const n = Object.values(s.sets).filter((x) => x.doneAt && !x.warmup).length;
  const wu = warmupSummaryText(s);
  return `<div class="card summary"><div class="muted">Finished ${esc(s.date)}</div><div class="big-num">${fmtClock(dur)}</div><div class="muted">${n} work sets logged · started ${esc((s.startedAt || '').slice(11, 16))} · ended ${esc((s.endedAt || '').slice(11, 16))}${wu ? ' · ' + esc(wu) : ''}</div>${checkinHtml(s.checkin, 'small')}</div>` + summaryEditHtml(s);
}

// Session warm-up (dynamic prep for the day's joints + extra warm-up sets). Lives INSIDE the first exercise's card and uses
// string set keys "<block>|<ex>|L<n>", so existing numeric set keys never shift.
function leadKey(block, ex, n) { return `${block.id}|${ex.id}|L${n}`; }
function warmupStrip(b, sess) {
  const sw = b.sessionWarmup;
  const lead = b.leadWarmups || [];
  if (!sw && !lead.length) return '';
  const r = sess?.blocks[b.id] || {};
  const doneP = r.warmupPrep || {};
  const prep = sw && sw.items.length ? `<div class="wuprep"><div class="wulabel">${esc(sw.title || 'Session warm-up')}</div>
    ${sw.items.map((it, i) => warmupItemHtml(b, it, i, sess, doneP)).join('')}</div>` : '';
  const rows = lead.map((p, n) => {
    const key = leadKey(b, b, n);
    const st = sess?.sets[key];
    const v = st || p;
    const isBW = v.weightKg == null;
    const label = p.label || 'W' + (n + 1);
    const noteRow = st?.userNote ? `<div class="setnoterow"><div></div><div class="usernote" data-act="set-note" data-key="${key}">📝 ${esc(st.userNote)}</div></div>` : '';
    return `<div class="set ${st?.doneAt ? 'isdone' : ''}"><div class="n w">${esc(label)}</div>${stepper(key, 'weightKg', v.weightKg ?? null, isBW ? '' : 'kg', weightStep(v.weightKg, b), isBW ? 'BW' : fmtKg(v.weightKg))}${stepper(key, 'reps', v.reps ?? null, 'reps', 1)}
      <button class="notebtn ${st?.userNote ? 'hasnote' : ''}" data-act="set-note" data-key="${key}" aria-label="Note for warm-up ${esc(label)}">✎</button>
      <button class="done" data-act="toggle" data-key="${key}" aria-label="Mark warm-up ${n + 1} done">${st?.doneAt ? '✓' : ''}</button></div>${noteRow}`;
  }).join('');
  return `<div class="warmup">${prep}${rows ? `<div class="sets wuramps">${rows}</div>` : ''}</div>`;
}
function renderBlock(b, sess) {
  if (b.type === 'mobility') return mobilityHtml(b, sess);
  if (b.type === 'strength') return `<section class="card ${blockComplete(b, sess) ? 'complete' : ''}" data-block="${b.id}">${warmupStrip(b, sess)}${exerciseHtml(b, b, sess)}</section>`;
  if (b.type === 'superset') {
    return `<section class="card ${blockComplete(b, sess) ? 'complete' : ''}" data-block="${b.id}"><div class="ss-label">${esc(b.name)}${b.restSec ? ` · rest ${fmtClock(b.restSec)} after each round` : ''}</div>${b.exercises.map((ex) => `<div class="ss-ex">${exerciseHtml(b, ex, sess)}</div>`).join('')}</section>`;
  }
  return conditioningHtml(b, sess);
}

function blockComplete(b, sess) {
  if (!sess) return false;
  return blockExercises(b).every((ex) => ex.sets.every((_, i) => sess.sets[setKey(b.id, ex.id, i)]?.doneAt));
}

function exerciseHtml(block, ex, sess) {
  const metric = ex.metric || 'reps';
  const last = lastLoggedSets(ex.name);
  let work = 0, warm = 0;
  const nextKey = nextSetKey(sess);
  const rows = ex.sets.map((p, idx) => {
    const key = setKey(block.id, ex.id, idx);
    const st = sess?.sets[key];
    const v = prefill(sess, block, ex, idx);
    const label = p.warmup ? `W${++warm}` : `${++work}`;
    const done = !!st?.doneAt;
    const notes = [p.note, p.repsMax ? `target ${p.reps}–${p.repsMax}` : ''].filter(Boolean).join(' · ');
    let mid;
    if (metric === 'time') {
      mid = stepper(key, 'durationSec', v.durationSec, 'sec', 5);
    } else {
      const isBW = v.weightKg == null || (ex.bodyweight && !v.weightKg);
      const wTxt = isBW ? 'BW' : fmtKg(v.weightKg);
      mid = stepper(key, 'weightKg', v.weightKg, isBW ? '' : 'kg', weightStep(v.weightKg, ex), wTxt) + stepper(key, 'reps', v.reps, 'reps', 1);
    }
    const timed = metric === 'time';
    const eachSide = timed && /each side/i.test(p.note || '');
    const sides = st?.sides;
    const timeBtn = timed ? `<button class="timebtn" data-act="hold-start" data-key="${key}" aria-label="Time set ${label}">▶ Time</button>` : '';
    const sideNote = sides && (sides.L != null || sides.R != null) ? `<div class="set"><div></div><div class="note">Held: L ${sides.L ?? '–'} s · R ${sides.R ?? '–'} s</div></div>` : '';
    return `<div class="set ${timed ? 'timed' : ''}${eachSide ? ' sides' : ''} ${done ? 'isdone' : ''} ${key === nextKey ? 'setnext' : ''}">
      <div class="n ${p.warmup ? 'w' : ''}">${label}</div>${mid}${timeBtn}
      <button class="notebtn ${st?.userNote ? 'hasnote' : ''}" data-act="set-note" data-key="${key}" aria-label="Note for set ${label}">✎</button>
      <button class="done" data-act="toggle" data-key="${key}" aria-label="Mark set ${label} done">${done ? '✓' : ''}</button></div>
      ${st?.userNote ? `<div class="setnoterow"><div></div><div class="usernote" data-act="set-note" data-key="${key}">📝 ${esc(st.userNote)}</div></div>` : ''}
      ${notes ? `<div class="set"><div></div><div class="note">${esc(notes)}</div></div>` : ''}${sideNote}`;
  }).join('');
  const rSec = exerciseRestSec(block, ex);
  const isCustomRest = RestStore.load()[ex.name] != null;
  const restPill = `<button class="restpill ${isCustomRest ? 'custom' : ''}" data-act="rest-preset" data-block="${esc(block.id)}" data-ex="${esc(ex.id)}" data-exname="${esc(ex.name)}" aria-label="Rest preset for ${esc(ex.name)}">⏱ ${rSec ? fmtClock(rSec) : 'off'}</button>`;
  const swapBadge = ex.swappedFrom ? `<div class="swapbadge">⇄ Swapped from ${esc(ex.swappedFrom)} <button data-act="revert-swap" data-block="${esc(block.id)}" data-ex="${esc(ex.id)}">Revert</button></div>` : '';
  const swapBtn = !block.sessionAdded ? `<button class="swapbtn" data-act="swap-ex" data-block="${esc(block.id)}" data-ex="${esc(ex.id)}">⇄ Swap</button>` : '';
  const rmBtn = block.sessionAdded ? `<button class="rmexbtn" data-act="remove-added" data-block="${esc(block.id)}">✕ Remove</button>` : '';
  const addedTag = block.sessionAdded ? '<span class="addedbadge">Added</span>' : '';
  const lastTxt = last ? `Last: ${last.sets.map(fmtSetShort).join(', ')}` : '';
  const lastNotes = last ? last.sets.filter((x) => x.userNote).map((x) => `${x.warmup ? 'warm-up' : 'set'} “${x.userNote}”`) : [];
  return `<div class="exhead"><h3>${esc(ex.name)}${addedTag}</h3><div class="exacts">${swapBtn}${rmBtn}</div></div>${swapBadge}<div class="meta">${ex.sets.filter((s) => !s.warmup).length} work sets${restPill}${ex.note ? ' · ' + esc(ex.note) : ''}${matchAllPill(block, ex, sess, metric)}</div>
    ${lastTxt ? `<div class="last">${esc(lastTxt)}</div>` : ''}${progressionHintHtml(block, ex)}${lastNotes.length ? `<div class="last">Last notes: ${esc(lastNotes.join('; '))}</div>` : ''}<div class="sets">${rows}</div>`;
}
function fmtShortDate(ds) { const [y, m, d] = ds.split('-'); return `${+d}/${+m}`; }
function fmtSetShort(s) {
  if (s.durationSec != null && s.reps == null) return `${s.durationSec}s`;
  const w = s.weightKg ? `${fmtKg(s.weightKg)}×` : '';
  return `${w}${s.reps ?? ''}${s.warmup ? 'w' : ''}`;
}
// Dumbbells come in 2 kg jumps (1 kg below 10 kg); barbells, machines and cables use 2.5 kg (1.25 kg below 10 kg).
function isDumbbellExercise(ex) { return /dumbbell|\bdb\b|hammer curl|spider curl/i.test(ex?.name || ''); }
function weightGrid(ex, w) { return isDumbbellExercise(ex) ? (w != null && w < 10 ? 1 : 2) : (w != null && w < 10 ? 1.25 : 2.5); }
function weightStep(w, ex) { return weightGrid(ex, w); }
// Next grid value strictly above (dir +1) or below (dir -1) the current weight, so off-grid values snap onto the grid.
function snapWeight(cur, dir, step) {
  const q = (cur || 0) / step, eps = 1e-6;
  const n = dir > 0 ? Math.floor(q + eps) + 1 : Math.ceil(q - eps) - 1;
  return Math.max(0, Math.round(n * step * 100) / 100);
}
function stepper(key, field, value, unit, step, text) {
  const shown = text ?? (value == null ? '–' : (field === 'weightKg' ? fmtKg(value) : String(value)));
  return `<div class="step"><button data-act="adj" data-key="${key}" data-field="${field}" data-d="${-step}" aria-label="decrease ${unit}">−</button>
    <div class="val" data-edit="${field}" data-key="${esc(key)}" role="button"><b>${esc(shown)}</b><small>${unit}</small></div>
    <button data-act="adj" data-key="${key}" data-field="${field}" data-d="${step}" aria-label="increase ${unit}">+</button></div>`;
}

// The first not-done strength set in plan order (supersets go round by round).
function nextSetKey(sess) {
  const w = activeWorkout(viewWorkoutId, sess); if (!w) return null;
  for (const b of orderedBlocks(w)) {
    const exs = blockExercises(b);
    if (!exs.length) { for (let n = 0; n < (b.leadWarmups || []).length; n++) { const k = leadKey(b, b, n); if (!sess?.sets[k]?.doneAt) return k; } continue; }
    const maxSets = Math.max(...exs.map((x) => x.sets.length));
    const order = b.type === 'superset'
      ? Array.from({ length: maxSets }, (_, i) => exs.filter((x) => i < x.sets.length).map((x) => [x, i])).flat()
      : exs.flatMap((x) => x.sets.map((_, i) => [x, i]));
    const leadN = (b.leadWarmups || []).length;
    const leadOrder = leadN && b.type === 'strength' ? Array.from({ length: leadN }, (_, n) => [b, 'L' + n]) : [];
    for (const [ex, i] of leadOrder.concat(order)) {
      const k = typeof i === 'string' ? leadKey(b, ex, i.slice(1)) : setKey(b, ex, i);
      if (!sess?.sets[k]?.doneAt) return k;
    }
  }
  return null;
}

function findSet(key) {
  const [blockId, exId, idx] = key.split('|');
  const w = activeWorkout(viewWorkoutId, currentFor(viewWorkoutId));
  const b = w.blocks.find((x) => x.id === blockId) || [...plan.workouts.flatMap((x) => x.blocks)].find((x) => x.id === blockId);
  const ex = blockExercises(b).find((x) => x.id === exId);
  if (/^L\d+$/.test(idx)) { const n = +idx.slice(1); return { b, ex, idx: 'L' + n, p: Object.assign({ warmup: true }, (b.leadWarmups || [])[n] || {}) }; }
  return { b, ex, idx: +idx, p: ex.sets[+idx] };
}

// ---------- conditioning blocks ----------
function conditioningHtml(b, sess) {
  const r = sess?.blocks[b.id] || {};
  const run = timer && timer.kind === 'run' && timer.blockId === b.id && !timer.endedAt;
  const st = blockStatus(b, r);
  const startLbl = { interval: 'Start intervals', emom: `Start EMOM ${b.minutes}`, amrap: `Start AMRAP ${fmtClock(b.durationSec || 0)}`, steady: `Start ${fmtClock(b.durationSec || 0)} timer`, fortime: 'Start stopwatch' }[b.type] || 'Start';
  let info = '';
  if (b.type === 'emom') info = esc(b.note || '');
  else if (b.type === 'amrap') info = `<ol class="ammoves">${(b.moves || []).map((m) => `<li>${esc(m)}</li>`).join('')}</ol>`;
  else if (b.type === 'steady') info = `${esc(b.detail || '')} · ${fmtClock(b.durationSec || 0)}`;
  else info = esc(b.detail || '');
  const fld = (field, label, unit, val, act = 'blk-total') => `<label class="blkf"><span>${label}</span><input type="number" inputmode="decimal" step="any" min="0" data-act="${act}" data-block="${b.id}" data-field="${field}" value="${val ?? ''}" placeholder="–"><small>${unit}</small></label>`;
  let fields = '';
  const tot = r.totals || {};
  if (b.type === 'amrap') fields = fld('rounds', 'Rounds', 'rounds', r.rounds) + fld('reps', 'Extra reps', 'reps', r.reps);
  else if (b.type === 'fortime') fields = `<label class="blkf"><span>Time</span><input type="text" inputmode="numeric" data-act="blk-time" data-block="${b.id}" value="${r.timeSec != null ? fmtClock(r.timeSec) : ''}" placeholder="m:ss"><small>auto from timer</small></label>`
    + (b.log || []).map((l) => `<label class="blkf"><span>${esc(l.label)}</span><input type="number" inputmode="numeric" data-act="score" data-block="${b.id}" data-field="${l.key}" value="${r[l.key] ?? ''}" placeholder="–"></label>`).join('');
  else fields = fld('cal', 'Total calories', 'cal', tot.cal) + fld('distanceM', 'Total distance', 'm', tot.distanceM);
  let per = '';
  if (b.type === 'interval') {
    const rounds = r.rounds && typeof r.rounds === 'object' ? r.rounds : {};
    per = Array.from({ length: b.rounds }, (_, i) => {
      const x = rounds[i + 1] || {};
      return `<div class="rnd ${x.doneAt ? 'isdone' : ''}"><div class="lbl">Rd ${i + 1}</div>
        <label class="blkf slim"><input type="number" inputmode="decimal" step="any" min="0" data-act="rnd-cal" data-block="${b.id}" data-rnd="${i + 1}" value="${x.cal ?? ''}" placeholder="cal"><small>cal</small></label>
        <button class="done" data-act="rnd-done" data-block="${b.id}" data-rnd="${i + 1}" aria-label="Round ${i + 1} done">${x.doneAt ? '✓' : ''}</button></div>`;
    }).join('');
  } else if (b.type === 'emom') {
    const mins = r.minutes || {};
    per = Array.from({ length: b.minutes }, (_, i) => {
      const slot = b.slots[i % b.slots.length], m = mins[i + 1] || {};
      return `<div class="rnd ${m.doneAt ? 'isdone' : ''}"><div class="lbl">Min ${i + 1}</div>
        <div><b>${esc(slot.name)}</b><div class="muted small">${esc(slot.detail || '')}</div></div>
        <button class="done" data-act="emom-min" data-block="${b.id}" data-min="${i + 1}" aria-label="Minute ${i + 1} done">${m.doneAt ? '✓' : ''}</button></div>`;
    }).join('');
  }
  const stat = st.done ? `<div class="blkstat">✓ Done${r.doneAt ? ' · ' + esc(r.doneAt.slice(11, 16)) : ''}${r.via === 'timer' ? ' · timed automatically' : r.via === 'manual' ? ' · marked done' : ''}</div>`
    : st.partial ? `<div class="blkstat part">${esc(st.partial)}</div>` : '';
  const body = `<div class="detail muted">${info}</div>
    <button class="condbtn" data-act="timer-start" data-block="${b.id}">${run ? 'Timer running · tap to open' : (st.done ? '↻ Run again' : '▶ ' + startLbl)}</button>
    <div class="muted small blkhint">One tap runs the whole block hands-free${b.type === 'fortime' ? ' (tap Stop when you finish)' : ''}. Nothing to enter.</div>
    ${stat}${!st.done && !run ? `<button class="blkmanual" data-act="blk-done" data-block="${b.id}">Mark done without the timer</button>` : ''}
    <details class="blklog" ${st.done ? 'open' : ''}><summary>Result (optional)</summary><div class="blkfields">${fields}</div>
      ${per ? `<details class="blkper"><summary>Per round (optional)</summary><div class="rounds">${per}</div></details>` : ''}</details>`;
  return `<section class="card cond" data-block="${b.id}"><div class="ss-label">Conditioning</div><h3>${esc(b.name)}</h3>${body}${blockNoteHtml(b, sess)}</section>`;
}
// Done state of a conditioning block, from both the old shapes (rounds/minutes ticks, rounds+reps, timeSec) and the new doneAt.
function blockStatus(b, r) {
  r = r || {};
  if (r.doneAt || r.finished) return { done: true };
  if (b.type === 'interval') {
    const n = Object.values(r.rounds && typeof r.rounds === 'object' ? r.rounds : {}).filter((x) => x.doneAt).length;
    if (n >= b.rounds) return { done: true };
    if (n) return { done: false, partial: `${n} of ${b.rounds} rounds done` };
  } else if (b.type === 'emom') {
    const n = Object.values(r.minutes || {}).filter((x) => x.doneAt).length;
    if (n >= b.minutes) return { done: true };
    if (n) return { done: false, partial: `${n} of ${b.minutes} minutes done` };
  } else if (b.type === 'amrap') { if (r.rounds != null || r.reps != null) return { done: true }; }
  else if (b.type === 'fortime') { if (r.timeSec != null) return { done: true }; }
  return { done: false };
}

// ---------- session clock ----------
// Quiet elapsed workout clock. Cap warnings (50/60 min) removed 10 Dec 2026 at Reginald's request.
function updateClock() {
  const el = $('#clock'), val = $('#clockval'), hint = $('#clockhint'), banner = $('#banner');
  const w = viewWorkoutId ? workoutById(viewWorkoutId) : null;
  const sess = w && (currentFor(w.id) || db.sessions.filter((s) => s.workoutId === w.id && s.date === localDateStr(viewDate)).pop());
  el.classList.remove('warn', 'over', 'done');
  banner.classList.add('hidden');
  if (!sess || !sess.startedAt) { val.textContent = '0:00'; hint.textContent = 'tap to start'; return; }
  val.textContent = fmtClock(sessionElapsedSec(sess));
  hint.textContent = sess.endedAt ? 'finished' : 'elapsed';
}

// ---------- timers (rest / EMOM / intervals / AMRAP / steady / stopwatch) ----------
let timer = null;
const WARMUP_REST_SEC = 60;
function startRest(sec, label) {
  if (timer && timer.kind !== 'rest' && !timer.endedAt) return; // don't interrupt a running conditioning timer
  timer = { kind: 'rest', start: Date.now(), dur: sec, label };
  renderTimer();
}
// ---------- hands-free conditioning runner (14 Dec 2026) ----------
// One Start tap runs a whole interval / EMOM / AMRAP / steady / for-time block with no input. The timeline is wall-clock based
// (survives backgrounding). Cues: a pre-rendered WAV (all beeps for the block) is played through one <audio> element, which is the
// only thing iOS keeps playing with the screen locked; vibration, flash and optional speech are foreground extras.
const RUN_SR = 8000, READY_SEC = 5;
let runAudioEl = null, runAudioUrl = null, runStored = false;
const RunStore = {
  KEY: 'tt.run.v1',
  load() { try { return JSON.parse(localStorage.getItem(this.KEY)) || null; } catch { return null; } },
  save(o) { try { localStorage.setItem(this.KEY, JSON.stringify(o)); runStored = true; } catch {} },
  clear() { try { localStorage.removeItem(this.KEY); } catch {} runStored = false; },
};
function buildRun(b, sess) {
  const ph = [{ kind: 'ready', label: 'Get ready', step: 'Starting', sec: READY_SEC, say: 'Get ready' }];
  const marks = [];
  const nr = b.rounds;
  if (b.type === 'interval') {
    (b.prep || []).forEach((p, i) => {
      ph.push({ kind: 'prep', label: p.label, step: 'Build-up', sec: p.sec });
      if (b.prepRestSec && i < b.prep.length - 1) ph.push({ kind: 'rest', label: 'Rest · next build-up', step: 'Build-up', sec: b.prepRestSec, say: 'Rest' });
    });
    for (let i = 1; i <= nr; i++) {
      ph.push({ kind: 'work', label: b.name, step: `Round ${i} of ${nr}`, sec: b.workSec, rnd: i, say: `Round ${i}, go` });
      if (b.restSec && i < nr) ph.push({ kind: 'rest', label: `Next: round ${i + 1}`, step: `After round ${i} of ${nr}`, sec: b.restSec, say: 'Rest' });
    }
  } else if (b.type === 'emom') {
    for (let m = 1; m <= b.minutes; m++) {
      const slot = b.slots[(m - 1) % b.slots.length], isRest = slot.metric === 'rest';
      ph.push({ kind: isRest ? 'rest' : 'work', label: slot.name, sub: slot.detail || '', step: `Minute ${m} of ${b.minutes}`, sec: 60, min: m, say: isRest ? 'Rest' : `Minute ${m}, ${slot.name}` });
    }
  } else if (b.type === 'amrap' || b.type === 'steady') {
    ph.push({ kind: 'work', label: b.name, step: b.type === 'amrap' ? 'AMRAP' : 'Steady', sec: b.durationSec, say: 'Go' });
    if (b.durationSec >= 240) { marks.push({ at: READY_SEC + Math.round(b.durationSec / 2), n: 2, say: 'Halfway' }); marks.push({ at: READY_SEC + b.durationSec - 60, n: 3, say: 'One minute left' }); }
  } else if (b.type === 'fortime') {
    ph.push({ kind: 'work', label: b.name, step: 'For time', sec: b.capSec || 1800, up: true, say: 'Go' });
  }
  let at = 0; ph.forEach((p) => { p.at = at; at += p.sec; });
  return { kind: 'run', type: b.type, blockId: b.id, workoutId: sess.workoutId, sessionId: sess.id, date: sess.date, phases: ph, marks, total: at,
    countUp: b.type === 'fortime', start: Date.now(), pausedAt: null, skipped: {}, lastPhase: -1, lastSec: null, firedMarks: {}, audioOk: null, min: false, endedAt: null };
}
function runLoc(t, now) {
  const el = ((t.pausedAt || now) - t.start) / 1000;
  let idx = -1, into = 0;
  for (let i = 0; i < t.phases.length; i++) { const p = t.phases[i]; if (el < p.at + p.sec) { idx = i; into = el - p.at; break; } }
  return { el, idx, into };
}
function runEvents(t, from) {
  const ev = [];
  const add = (at, f, d, v = 0.85) => { const x = at - from; if (x >= 0) ev.push({ t: x, f, d, v }); };
  t.phases.forEach((p) => {
    if (p.kind === 'work') add(p.at, 1320, 0.5);                  // WORK: one long high tone
    else if (p.kind === 'rest') { add(p.at, 520, 0.18); add(p.at + 0.28, 520, 0.18); } // REST: two short low tones
    else if (p.kind === 'prep') add(p.at, 988, 0.22);
    else add(p.at, 700, 0.2);
    if (!p.up && p.sec >= 6) for (let k = 3; k >= 1; k--) add(p.at + p.sec - k, 880, 0.09); // 3-2-1
  });
  t.marks.forEach((m) => { for (let k = 0; k < m.n; k++) add(m.at + k * 0.3, 1100, 0.12); });
  if (!t.countUp) { add(t.total, 988, 0.18); add(t.total + 0.26, 1320, 0.18); add(t.total + 0.52, 1760, 0.35); } // finish
  return ev;
}
function makeWav(events, totalSec) {
  const n = Math.ceil((totalSec + 1.5) * RUN_SR), pcm = new Uint8Array(44 + n);
  pcm.fill(128, 44);
  const dv = new DataView(pcm.buffer), wr = (o, str) => { for (let i = 0; i < str.length; i++) pcm[o + i] = str.charCodeAt(i); };
  wr(0, 'RIFF'); dv.setUint32(4, 36 + n, true); wr(8, 'WAVE'); wr(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, RUN_SR, true); dv.setUint32(28, RUN_SR, true); dv.setUint16(32, 1, true); dv.setUint16(34, 8, true); wr(36, 'data'); dv.setUint32(40, n, true);
  const ramp = Math.floor(0.006 * RUN_SR);
  for (const e of events) {
    const s0 = Math.floor(e.t * RUN_SR), len = Math.floor(e.d * RUN_SR), a = 2 * Math.PI * e.f / RUN_SR;
    for (let i = 0; i < len && s0 + i < n; i++) pcm[44 + s0 + i] = 128 + Math.round(118 * e.v * Math.min(1, i / ramp, (len - i) / ramp) * Math.sin(a * i));
  }
  return new Blob([pcm], { type: 'audio/wav' });
}
// Must be called from a tap (Start / Resume / Skip / "turn sound on"): that tap unlocks audio on iOS.
function startRunAudio(t, from) {
  stopRunAudio();
  t.audioOk = null;
  if (!db.settings.sound) return;
  try {
    runAudioEl = runAudioEl || new Audio();
    runAudioEl.setAttribute('playsinline', ''); runAudioEl.preload = 'auto';
    runAudioUrl = URL.createObjectURL(makeWav(runEvents(t, from), t.total - from));
    runAudioEl.src = runAudioUrl;
    const p = runAudioEl.play();
    if (p && p.then) p.then(() => { t.audioOk = true; }, () => { t.audioOk = false; }); else t.audioOk = true;
    try {
      if ('mediaSession' in navigator) {
        const b = findBlock(t.blockId);
        navigator.mediaSession.metadata = new MediaMetadata({ title: b ? b.name : 'Workout block', artist: 'Training Tracker' });
        navigator.mediaSession.setActionHandler('pause', () => onRunAction('pause'));
        navigator.mediaSession.setActionHandler('play', () => onRunAction('pause'));
      }
    } catch {}
  } catch { t.audioOk = false; }
}
function stopRunAudio() {
  try { if (runAudioEl) runAudioEl.pause(); } catch {}
  try { if (runAudioUrl) { URL.revokeObjectURL(runAudioUrl); runAudioUrl = null; } } catch {}
}
function speak(txt) {
  if (!db.settings.voice || !txt || document.visibilityState !== 'visible') return;
  try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(txt); u.rate = 1.05; speechSynthesis.speak(u); } catch {}
}
function persistRun(t) { RunStore.save({ blockId: t.blockId, workoutId: t.workoutId, sessionId: t.sessionId, date: t.date, start: t.start, pausedAt: t.pausedAt, skipped: t.skipped }); }
function startRun(b) {
  if (!b) return;
  if (timer && timer.kind === 'run' && !timer.endedAt) {
    if (timer.blockId === b.id) { timer.min = false; renderTimer(); } else toast('Another block is still running');
    return;
  }
  const sess = ensureSession(viewWorkoutId); if (!sess) return;
  startClock(sess);
  const t = buildRun(b, sess), now = Date.now();
  t.start = now;
  const r = blockResult(sess, b.id); r.startedAt = isoLocal(now);
  save(); keepAwake(true);
  unlockAudio(); startRunAudio(t, 0);
  timer = t; persistRun(t);
  render(); renderTimer();
}
function restoreRun() {
  const st = RunStore.load(); if (!st) return;
  try {
    const sess = db.current;
    if (!sess || sess.id !== st.sessionId || sess.workoutId !== viewWorkoutId) throw new Error('stale');
    const b = findBlock(st.blockId); if (!b) throw new Error('no block');
    const t = buildRun(b, sess);
    t.start = st.start; t.pausedAt = st.pausedAt || null; t.skipped = st.skipped || {}; t.audioOk = false; t.restored = true;
    const L = runLoc(t, Date.now());
    if (!t.countUp && L.idx === -1 && Date.now() - (t.start + t.total * 1000) > 10 * 60000) throw new Error('long over');
    timer = t; runStored = true; keepAwake(true);
  } catch { RunStore.clear(); }
}
function runAutoMark(t, el) {
  const s = db.current && db.current.id === t.sessionId ? db.current : null; if (!s) return;
  const r = blockResult(s, t.blockId); let ch = false;
  t.phases.forEach((p, i) => {
    if (t.skipped[i] || !(p.rnd || p.min) || el < p.at + p.sec) return;
    const iso = isoLocal(t.start + (p.at + p.sec) * 1000);
    const x = p.rnd ? ((r.rounds ||= {})[p.rnd] ||= {}) : ((r.minutes ||= {})[p.min] ||= {});
    if (!x.doneAt) { x.doneAt = iso; x.via = 'timer'; ch = true; }
  });
  if (ch) save();
}
function finishRun(t, now) {
  t.endedAt = now;
  const s = db.current && db.current.id === t.sessionId ? db.current : null;
  if (s) {
    const r = blockResult(s, t.blockId), endMs = t.countUp ? now : t.start + t.total * 1000;
    r.endedAt = isoLocal(endMs); r.doneAt = isoLocal(endMs); r.via = 'timer';
    r.timerSec = Math.max(0, Math.round((endMs - t.start) / 1000 - READY_SEC));
    if (t.type === 'amrap') r.finished = true;
    if (t.type === 'fortime') r.timeSec = r.timerSec;
    save();
  }
  RunStore.clear();
  if (s) watchCheck(s);
  if (t.audioOk === false) cue('end');
  buzz([300, 100, 300, 100, 300]); speak('Done');
  render();
}
function runTick(t, now) {
  const L = runLoc(t, now);
  runAutoMark(t, L.el);
  if (!t.countUp && L.idx === -1 && !t.endedAt) finishRun(t, now);
  else if (t.countUp && L.idx === -1 && !t.endedAt) finishRun(t, now);
  if (t.endedAt || t.pausedAt) return L;
  const p = t.phases[L.idx];
  if (t.lastPhase !== L.idx) {
    t.lastPhase = L.idx; t.lastSec = null;
    if (L.into < 2.5) { // only announce fresh phase changes (catching up after backgrounding stays quiet)
      flash(); buzz(p.kind === 'rest' ? [120, 80, 120] : [250]);
      if (t.audioOk === false) cue(p.kind === 'rest' ? 'rest-end' : 'go');
      speak(p.say);
    }
  } else if (!p.up && p.sec >= 6) {
    const left = Math.ceil(p.sec - L.into);
    if (left >= 1 && left <= 3 && t.lastSec !== left) { t.lastSec = left; buzz(40); if (t.audioOk === false) cue('tick'); }
  }
  t.marks.forEach((m, i) => { if (!t.firedMarks[i] && L.el >= m.at && L.el < m.at + 3) { t.firedMarks[i] = true; buzz([100, 60, 100]); speak(m.say); } });
  return L;
}
function renderRun(t, now) {
  const L = runTick(t, now);
  if (!timer || timer !== t) return; // finished and replaced while ticking
  const b = findBlock(t.blockId) || { name: '' };
  const rn = $('#runner'), bar = $('#timer');
  const ended = !!t.endedAt, p = L.idx >= 0 ? t.phases[L.idx] : t.phases[t.phases.length - 1];
  if (ended && now - t.endedAt > 60000) { closeRun(); return; }
  const kindName = { ready: 'GET READY', prep: 'BUILD-UP', work: 'WORK', rest: 'REST' }[p.kind];
  const stateTxt = ended ? 'DONE ✓' : t.pausedAt ? 'PAUSED' : kindName;
  let clock;
  if (ended) clock = t.type === 'fortime' ? fmtClock(blockResult(db.current || { blocks: {} }, t.blockId).timeSec || 0) : '✓';
  else if (p.up) clock = fmtClock(Math.max(0, L.into));
  else clock = fmtClock(Math.ceil(p.sec - L.into));
  const nx = !ended && !p.up ? t.phases[L.idx + 1] : null;
  const nextTxt = ended ? 'Block complete. Totals are optional on the card.' : p.up ? 'Tap Stop & save time when you finish' : nx ? `Next: ${nx.kind === 'rest' ? 'Rest' : nx.kind === 'work' ? (nx.step || nx.label) : nx.label} · ${fmtClock(nx.sec)}` : (t.type === 'amrap' || t.type === 'steady' ? 'Last stretch' : 'Last effort');
  rn.className = 'runner ' + (ended ? 'done' : t.pausedAt ? 'paused' : p.kind);
  rn.dataset.type = t.type;
  $('#rn-block').textContent = b.name;
  $('#rn-step').textContent = ended ? '' : p.step || '';
  $('#rn-state').textContent = stateTxt;
  $('#rn-clock').textContent = clock;
  $('#rn-label').textContent = ended ? b.name : (p.kind === 'work' && p.rnd ? 'Go!' : p.label) || '';
  $('#rn-sub').textContent = ended ? '' : p.sub || '';
  $('#rn-next').textContent = nextTxt;
  $('#rn-pbar').style.width = (ended ? 100 : p.up ? 0 : Math.min(100, (L.into / p.sec) * 100)) + '%';
  $('#rn-obar').style.width = (ended ? 100 : t.countUp ? 0 : Math.min(100, (L.el / t.total) * 100)) + '%';
  $('#rn-pause').textContent = t.pausedAt ? '▶ Resume' : '❚❚ Pause';
  $('#rn-stop').textContent = ended ? 'Close' : t.type === 'fortime' ? 'Stop & save time' : 'Stop';
  $('#rn-stop').classList.toggle('primary', ended || t.type === 'fortime');
  $('#rn-audio').classList.toggle('hidden', !(t.audioOk === false && !ended && db.settings.sound));
  if (t.min && !ended) {
    rn.classList.add('hidden');
    bar.className = 'timer ' + (t.pausedAt ? 'rest' : p.kind === 'work' ? 'work' : 'rest');
    bar.innerHTML = `<div class="trow"><div><div class="tlabel">${stateTxt} · ${esc(p.step || '')}</div><div class="tmain">${esc(p.kind === 'work' && p.rnd ? b.name : p.label)}</div></div><div class="tclock">${clock}</div></div>
      <div class="tbtns"><button data-ract="open" class="primary">Open</button><button data-ract="pause">${t.pausedAt ? '▶ Resume' : '❚❚ Pause'}</button></div>`;
  } else { rn.classList.remove('hidden'); bar.className = 'timer hidden'; bar.innerHTML = ''; }
}
function closeRun() {
  timer = null; RunStore.clear(); stopRunAudio();
  $('#runner').classList.add('hidden'); $('#timer').className = 'timer hidden'; $('#timer').innerHTML = '';
  render();
}
function onRunAction(a) {
  const t = timer; if (!t || t.kind !== 'run') return;
  const now = Date.now();
  if (a === 'pause') {
    if (t.endedAt) return;
    if (t.pausedAt) { t.start += now - t.pausedAt; t.pausedAt = null; startRunAudio(t, runLoc(t, now).el); keepAwake(true); }
    else { t.pausedAt = now; stopRunAudio(); }
    persistRun(t);
  } else if (a === 'skip') {
    if (t.endedAt || t.countUp) return;
    const L = runLoc(t, now); if (L.idx < 0) return;
    const p = t.phases[L.idx], endEl = p.at + p.sec;
    t.skipped[L.idx] = true; t.start = (t.pausedAt || now) - endEl * 1000; t.lastPhase = -1;
    if (!t.pausedAt) startRunAudio(t, endEl);
    persistRun(t);
  } else if (a === 'min') { t.min = true; }
  else if (a === 'open') { t.min = false; }
  else if (a === 'audio') { startRunAudio(t, runLoc(t, now).el); }
  else if (a === 'stop') {
    if (t.endedAt) { closeRun(); return; }
    if (t.countUp) { finishRun(t, now); renderTimer(); return; }
    if (!confirm('Stop this block? Anything it has already logged is kept.')) return;
    closeRun(); return;
  }
  renderTimer();
}
function blockResult(sess, blockId) { return (sess.blocks[blockId] ||= {}); }

function renderTimer() {
  amrapTick();
  const el = $('#timer');
  if (!timer || timer.kind !== 'run') { // no hands-free run: make sure its overlay, audio and saved state are gone
    const rn = $('#runner'); if (!rn.classList.contains('hidden')) rn.classList.add('hidden');
    if (runAudioUrl) stopRunAudio();
    if (runStored) RunStore.clear();
  }
  if (!timer || timer.kind === 'amrap') { el.className = 'timer hidden'; el.innerHTML = ''; return; }
  if (timer.kind === 'run') return renderRun(timer, Date.now());
  if (timer.kind === 'hold') return renderHold(timer, Date.now());
  const now = Date.now();
  const t = timer;
  let cls = 'timer', label = '', main = '', sub = '', clock = '', btns = '', prog = 0;
  if (t.kind === 'rest') {
    const left = t.dur - (now - t.start) / 1000;
    cls += ' rest'; label = 'Rest'; main = esc(t.label || ''); clock = fmtClock(Math.max(0, left));
    prog = Math.min(1, (now - t.start) / 1000 / t.dur);
    btns = `<button data-tact="plus">+30 s</button><button data-tact="skip" class="primary">Skip rest</button>`;
    if (left <= 0) { // finished: brief "Go" then hide
      if (!t.endedAt) { t.endedAt = now; cue('rest-end'); }
      label = 'Rest done'; clock = 'GO';
      if (now - t.endedAt > 4000) { timer = null; return renderTimer(); }
    } else if (left <= 3 && t.lastTick !== Math.ceil(left)) { t.lastTick = Math.ceil(left); cue('tick'); }
  } else if (t.kind === 'flow') {
    const fb = findBlock(t.blockId);
    const nowE = t.pausedAt || now, el_ = (nowE - t.start) / 1000;
    const ends = []; let acc = 0, idx = -1, into = 0;
    t.phases.forEach((p, i) => { acc += p.sec; ends.push(acc); if (idx === -1 && el_ < acc) { idx = i; into = el_ - (acc - p.sec); } });
    const fs = currentFor(viewWorkoutId); let changed = false;
    t.phases.forEach((p, i) => { // a move is ticked automatically when its last timed phase completes
      if (p.kind === 'work' && p.last && el_ >= ends[i] && !t.marked[p.item]) {
        t.marked[p.item] = true;
        if (fs && !t.skipped[p.item]) { const items = (blockResult(fs, t.blockId).items ||= {}); if (!items[p.item]?.doneAt) { items[p.item] = { doneAt: isoLocal(t.start + ends[i] * 1000), via: 'timer' }; changed = true; } }
      }
    });
    if (changed) { save(); watchCheck(fs); render(); }
    const order = [...new Set(t.phases.map((p) => p.item))];
    if (idx === -1) {
      if (!t.endedAt) { t.endedAt = now; cue('end'); }
      cls += ' work'; label = fb?.phase === 'cooldown' ? 'Cool-down done' : 'Warm-up done'; main = 'Flow complete'; clock = '✓'; prog = 1;
      btns = `<button data-tact="skip" class="primary">Close</button>`;
    } else {
      const p = t.phases[idx], it = fb.items[p.item];
      const nx = p.kind === 'prep' ? null : t.phases.slice(idx + 1).find((q) => q.kind === 'work' && (q.item !== p.item || q.side !== p.side));
      const nxName = nx ? fb.items[nx.item].name + (nx.item === p.item && nx.side ? ' · right side' : '') : '';
      const pos = `${fb.phase === 'cooldown' ? 'Cool-down' : 'Warm-up'} · move ${order.indexOf(p.item) + 1} of ${order.length}`;
      if (p.kind === 'prep') { cls += ' prep'; label = pos + ' · get ready'; main = esc(it.name); sub = esc(mobDetail(it)); }
      else { cls += ' work'; label = pos; main = esc(it.name) + (p.side ? ' · ' + (p.side === 'L' ? 'LEFT' : 'RIGHT') + ' side' : ''); sub = esc((it.reps ? it.reps + ' · ' : '') + (it.cue || '')); }
      if (p.kind !== 'prep') { if (nxName) sub += (sub ? ' · ' : '') + 'next: ' + esc(nxName); else sub += (sub ? ' · ' : '') + 'last move'; }
      if (t.pausedAt) label += ' · paused';
      clock = fmtClock(Math.ceil(p.sec - into)); prog = into / p.sec;
      btns = `<button data-tact="flow-pause">${t.pausedAt ? '▶ Resume' : '❚❚ Pause'}</button><button data-tact="flow-skip">Skip ›</button><button data-tact="skip">Stop</button>`;
      if (!t.pausedAt) {
        if (t.lastPhase !== idx) { t.lastPhase = idx; cue(p.kind === 'prep' ? 'tick' : 'go'); flash(); }
        else if (p.sec - into <= 3 && p.sec >= 10 && t.lastSec !== Math.ceil(p.sec - into)) { t.lastSec = Math.ceil(p.sec - into); cue('tick'); }
      }
    }
  }
  el.className = cls;
  el.innerHTML = `<div class="trow"><div><div class="tlabel">${label}</div><div class="tmain">${main}</div>${sub ? `<div class="tsub">${sub}</div>` : ''}</div><div class="tclock">${clock}</div></div>
    <div class="prog"><i style="width:${(prog * 100).toFixed(1)}%"></i></div><div class="tbtns">${btns}</div>`;
}
function flash() { const el = $('#timer'); el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); }
function findBlock(id) { for (const w of [activeWorkout(viewWorkoutId, currentFor(viewWorkoutId)), workoutById(viewWorkoutId), ...plan.workouts]) { if (!w) continue; const b = w.blocks.find((x) => x.id === id); if (b) return b; } return null; }


// The AMRAP clock has its own state so rest timers / hold timers in the shared bottom bar never wipe it.
let amrapTimer = null;

// ---------- hold timer for timed sets (Plank, Side Bridge) ----------
// Uses the bottom timer bar. Phases: 'getset' (3-2-1, Skip / Start now) -> 'hold' (counts down the target) -> 'done' / 'stopped'.
const GETSET_SEC = 3;
function holdInfo(key) {
  const { b, ex, idx, p } = findSet(key);
  const sess = currentFor(viewWorkoutId);
  const st = sess?.sets[key];
  const v = prefill(sess, b, ex, idx);
  const target = Math.max(1, Math.round(st?.target?.durationSec ?? p.durationSec ?? v.durationSec ?? 30));
  return { b, ex, idx, p, target, eachSide: /each side/i.test(p.note || '') };
}
function startHold(key, side) {
  const s = ensureSession(viewWorkoutId); if (!s) return;
  const info = holdInfo(key);
  if (!side && info.eachSide) side = (s.sets[key]?.sides?.L == null) ? 'L' : (s.sets[key]?.sides?.R == null ? 'R' : 'L');
  const now = Date.now();
  timer = { kind: 'hold', key, blockId: info.b.id, side: side || null, target: info.target, phase: 'getset', getsetStart: now, start: null, lastTick: -1 };
  keepAwake(true);
  renderTimer();
}
function holdElapsed(t, now = Date.now()) { return t.start == null ? 0 : Math.max(0, (now - t.start) / 1000); }
// Log `sec` seconds held for this set (and side). Marks the set done. Each-side: durationSec = best of the two sides.
function logHold(key, sec, side) {
  const s = ensureSession(viewWorkoutId); if (!s) return;
  const info = holdInfo(key);
  const v = prefill(s, info.b, info.ex, info.idx);
  const st = s.sets[key] || (s.sets[key] = Object.assign({}, v, {
    blockId: info.b.id, exerciseId: info.ex.id, exercise: info.ex.name, idx: info.idx, warmup: !!info.p.warmup, note: info.p.note || '',
    target: { weightKg: info.p.weightKg ?? null, reps: info.p.reps ?? null, repsMax: info.p.repsMax ?? null, durationSec: info.p.durationSec ?? null },
  }));
  if (side) { st.sides = st.sides || {}; st.sides[side] = sec; st.durationSec = Math.max(st.sides.L ?? 0, st.sides.R ?? 0); }
  else st.durationSec = sec;
  st.doneAt = isoLocal(Date.now());
  startClock(s); save();
}
function renderHold(t, now) {
  const info = holdInfo(t.key);
  const name = info.ex.name + (t.side ? ` · ${t.side === 'L' ? 'LEFT' : 'RIGHT'} side` : '');
  let cls = 'timer hold', label = '', main = esc(name), sub = '', clock = '', btns = '', prog = 0;
  if (t.phase === 'getset') {
    const left = GETSET_SEC - (now - t.getsetStart) / 1000;
    if (left <= 0) { t.phase = 'hold'; t.start = t.getsetStart + GETSET_SEC * 1000; cue('go'); return renderHold(t, now); }
    const n = Math.ceil(left);
    if (t.lastTick !== n) { t.lastTick = n; cue('tick'); }
    label = 'Get set'; clock = String(n);
    btns = `<button data-tact="hold-now" class="primary">Start now</button><button data-tact="hold-cancel">Cancel</button>`;
  } else if (t.phase === 'hold') {
    const el = holdElapsed(t, now), left = t.target - el;
    if (left <= 0) {
      t.phase = 'done'; t.held = t.target; cue('end');
      logHold(t.key, t.target, t.side); render();
      return renderHold(t, now);
    }
    label = `Hold · target ${t.target} s`; clock = fmtClock(Math.ceil(left)); prog = el / t.target;
    btns = `<button data-tact="hold-stop" class="primary">Stop</button>`;
    if (left <= 3 && t.lastTick !== Math.ceil(left)) { t.lastTick = Math.ceil(left); cue('tick'); }
  } else { // done or stopped
    const held = t.held ?? 0;
    const sess = currentFor(viewWorkoutId); const st = sess?.sets[t.key];
    const logged = !!st?.doneAt && (t.side ? st.sides?.[t.side] === held : st.durationSec === held);
    label = t.phase === 'done' ? 'Time!' : 'Stopped';
    clock = `${held} s`;
    sub = logged ? '✓ Logged' : 'Not logged';
    const nextSide = t.side === 'L' ? 'R' : t.side === 'R' ? null : null;
    const other = t.side ? (st?.sides?.[nextSide]) : null;
    btns = (logged ? '' : `<button data-tact="hold-log" class="primary">Log ${held} s</button>`)
      + (nextSide && other == null ? `<button data-tact="hold-next" class="${logged ? 'primary' : ''}">▶ ${nextSide === 'R' ? 'Right' : 'Left'} side</button>` : '')
      + (t.phase === 'stopped' || !nextSide ? `<button data-tact="hold-again">↻ Again</button>` : '')
      + `<button data-tact="skip">Close</button>`;
  }
  const el = $('#timer');
  el.className = cls;
  el.innerHTML = `<div class="trow"><div><div class="tlabel">${label}</div><div class="tmain">${main}</div>${sub ? `<div class="tsub">${sub}</div>` : ''}</div><div class="tclock">${clock}</div></div>
    <div class="prog"><i style="width:${(prog * 100).toFixed(1)}%"></i></div><div class="tbtns">${btns}</div>`;
}

// ---------- AMRAP (simple): big clock, Start/Pause, Reset, +1 Round, extra reps; saved as you tap ----------
function amrapTimerFor(blockId) { return amrapTimer && amrapTimer.blockId === blockId ? amrapTimer : null; }
function amrapElapsed(t, now = Date.now()) {
  if (!t) return 0;
  return (t.acc || 0) + (t.runFrom ? (now - t.runFrom) / 1000 : 0);
}
function amrapBody(b, sess) {
  const r = sess?.blocks[b.id] || {};
  const t = amrapTimerFor(b.id);
  const rounds = r.rounds || 0, extra = r.reps || 0;
  const mins = Math.round(b.durationSec / 60);
  const moves = (b.moves || []).map((m) => `<li>${esc(m)}</li>`).join('');
  const running = !!(t && t.runFrom), finished = !!(t && t.finished) || !!r.finished;
  const started = !!(t && (t.runFrom || t.acc));
  const clockBtns = running
    ? `<button data-act="amrap-pause" data-block="${b.id}">❚❚ Pause</button>`
    : `<button data-act="amrap-start" data-block="${b.id}" class="primary">${started && !finished ? '▶ Resume' : finished ? '▶ Again' : `▶ Start ${mins}:00`}</button>`;
  return `<div class="amround"><div class="amlabel">1 round</div><ol class="ammoves">${moves}</ol></div>
    <div class="amclock" data-amclock="${b.id}">${fmtClock(Math.max(0, b.durationSec - amrapElapsed(t)))}</div>
    <div class="ambtns">${clockBtns}<button data-act="amrap-reset" data-block="${b.id}">↺ Reset</button></div>
    <div class="amcount"><button class="amminus" data-act="amrap-round" data-block="${b.id}" data-d="-1" aria-label="Undo a round" ${rounds ? '' : 'disabled'}>−</button>
      <div class="amnum"><b>${rounds}</b><small>rounds</small></div>
      <button class="amplus" data-act="amrap-round" data-block="${b.id}" data-d="1">+1 Round</button></div>
    <div class="amextra"><span>Extra reps</span><button data-act="amrap-extra" data-block="${b.id}" data-d="-1" ${extra ? '' : 'disabled'}>−</button><b>${extra}</b><button data-act="amrap-extra" data-block="${b.id}" data-d="1">+</button></div>
    <div class="amsaved muted small" data-amsaved="${b.id}">${r.rounds != null || r.reps != null ? `Saved: ${rounds} rounds + ${extra} reps` : 'Saved automatically as you tap'}</div>`;
}
function amrapTick() {
  document.querySelectorAll('[data-amclock]').forEach((el) => {
    const b = findBlock(el.dataset.amclock); if (!b) return;
    const t = amrapTimerFor(b.id);
    const left = b.durationSec - amrapElapsed(t);
    if (t && t.runFrom && left <= 0 && !t.finished) {
      t.finished = true; t.runFrom = null; t.acc = b.durationSec; cue('end');
      const s = currentFor(viewWorkoutId); if (s) { blockResult(s, b.id).finished = true; save(); watchCheck(s); }
      render(); return;
    }
    el.textContent = t && t.finished ? 'Time!' : fmtClock(Math.max(0, left));
    el.classList.toggle('done', !!(t && t.finished));
  });
}

// ---------- tap-to-type values + "Set all to X kg" ----------
const lastEditedWeight = {}; // "blockId|exerciseId" -> most recently edited working-set weight (memory only)
function exKeyOf(b, ex) { return `${b.id}|${ex.id}`; }
function ensureSetRecord(s, key) {
  const { b, ex, idx, p } = findSet(key);
  const st = s.sets[key] || (s.sets[key] = Object.assign({}, prefill(s, b, ex, idx), {
    blockId: b.id, exerciseId: ex.id, exercise: ex.name, idx, warmup: !!p.warmup, note: p.note || '',
    target: { weightKg: p.weightKg ?? null, reps: p.reps ?? null, repsMax: p.repsMax ?? null, durationSec: p.durationSec ?? null },
  }, ex.swappedFrom ? { swappedFrom: ex.swappedFrom } : {}, b.sessionAdded ? { sessionAdded: true } : {}));
  return { st, b, ex, idx, p };
}
function parseTyped(str) {
  const v = parseFloat(String(str).replace(',', '.').replace(/[^0-9.\-]/g, ''));
  if (!Number.isFinite(v) || v < 0) return null;
  return Math.round(v * 100) / 100;
}
function startEdit(valEl) {
  if (valEl.querySelector('input')) return;
  const key = valEl.dataset.key, field = valEl.dataset.edit;
  const s = currentFor(viewWorkoutId);
  const { b, ex, idx } = findSet(key);
  const cur = (s?.sets[key] || prefill(s, b, ex, idx))[field];
  const inp = document.createElement('input');
  inp.type = 'text';
  inp.inputMode = field === 'weightKg' ? 'decimal' : 'numeric';
  inp.className = 'valinput';
  inp.value = cur == null ? '' : (field === 'weightKg' ? fmtKg(cur) : String(cur));
  inp.dataset.key = key; inp.dataset.field = field;
  valEl.querySelector('b').style.display = 'none';
  valEl.appendChild(inp);
  inp.focus(); inp.select();
}
function commitEdit(inp) {
  if (inp.dataset.done) return;
  inp.dataset.done = '1';
  const v = parseTyped(inp.value);
  if (v == null) { render(); return; }
  const s = ensureSession(viewWorkoutId); if (!s) return;
  const { st, b, ex, p } = ensureSetRecord(s, inp.dataset.key);
  st[inp.dataset.field] = v;
  if (inp.dataset.field === 'weightKg' && !p.warmup) lastEditedWeight[exKeyOf(b, ex)] = v;
  save(); render();
}
function workSetWeights(block, ex, sess) {
  return ex.sets.map((p, idx) => ({ p, idx })).filter((x) => !x.p.warmup).map(({ idx }) => {
    const key = setKey(block.id, ex.id, idx);
    const st = sess?.sets[key];
    const v = prefill(sess, block, ex, idx);
    return { key, weightKg: v.weightKg ?? null, done: !!st?.doneAt };
  });
}
function matchAllPill(block, ex, sess, metric) {
  if (metric === 'time') return '';
  const ws = workSetWeights(block, ex, sess).filter((x) => x.weightKg != null);
  if (ws.length < 2) return '';
  if (new Set(ws.map((x) => x.weightKg)).size < 2) return '';
  const recent = lastEditedWeight[exKeyOf(block, ex)];
  const target = recent != null ? recent : ws[0].weightKg;
  if (!ws.some((x) => !x.done && x.weightKg !== target)) return '';
  return ` <button class="matchpill" data-act="match-all" data-block="${esc(block.id)}" data-ex="${esc(ex.id)}" data-w="${target}">Set all to ${fmtKg(target)} kg</button>`;
}
function matchAll(blockId, exId, w) {
  const s = ensureSession(viewWorkoutId); if (!s) return;
  const wk = activeWorkout(viewWorkoutId, s);
  const b = wk.blocks.find((x) => x.id === blockId); if (!b) return;
  const ex = blockExercises(b).find((x) => x.id === exId); if (!ex) return;
  for (const x of workSetWeights(b, ex, s)) {
    if (x.done) continue;
    ensureSetRecord(s, x.key).st.weightKg = w;
  }
  lastEditedWeight[exKeyOf(b, ex)] = w;
  save(); render();
}
document.addEventListener('click', (e) => {
  const v = e.target.closest('.step .val[data-edit]');
  if (v) startEdit(v);
});
document.addEventListener('focusout', (e) => { if (e.target.classList?.contains('valinput') && !e.target.classList.contains('wuvalinput')) commitEdit(e.target); });
document.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.classList?.contains('valinput')) e.target.blur(); });

// ---------- actions ----------
document.addEventListener('click', (e) => {
  const wkBtn = e.target.closest('[data-wk]');
  if (wkBtn) {
    const v = wkBtn.dataset.wk;
    if (v === 'list') { $('#weeklist').innerHTML = weeksListHtml(); $('#weeks').showModal(); }
    else if (v === 'today') { viewWeekRef = null; viewDate = new Date(); viewWorkoutId = scheduledWorkoutId(viewDate); render(); window.scrollTo(0, 0); }
    else if (v === '-1' || v === '1') {
      const cur = weekNumFor(viewWeekRef || new Date()), total = plan.weeks.length;
      const target = cur ? cur + +v : (+v === 1 ? 1 : total);
      if (target >= 1 && target <= total) gotoWeek(weekMonday(target));
    }
    else { $('#weeks').close(); gotoWeek(weekMonday(+v)); }
    return;
  }
  if (e.target.closest('[data-menu="close-weeks"]')) { $('#weeks').close(); return; }
  const dayBtn = e.target.closest('#days button');
  if (dayBtn) {
    viewDate = dateOfWeekdayInWeek(viewWeekRef || new Date(), +dayBtn.dataset.dow);
    viewWorkoutId = scheduledWorkoutId(viewDate);
    render(); window.scrollTo(0, 0); return;
  }
  const tb = e.target.closest('[data-tact]');
  if (tb) { unlockAudio(); onTimerAction(tb.dataset.tact); return; }
  const mb = e.target.closest('[data-menu]');
  if (mb) { onMenu(mb.dataset.menu); return; }
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  unlockAudio();
  const act = btn.dataset.act;
  if (act === 'match-all') { matchAll(btn.dataset.block, btn.dataset.ex, +btn.dataset.w); return; }
  if (act === 'rest-preset') { openRestDialog(btn.dataset.block, btn.dataset.ex, btn.dataset.exname); return; }
  if (act === 'swap-ex') { openSwapDialog(btn.dataset.block, btn.dataset.ex); return; }
  if (act === 'revert-swap') { revertSwap(btn.dataset.block, btn.dataset.ex); return; }
  if (act === 'add-ex') { openAddExDialog(); return; }
  if (act === 'remove-added') { removeAddedEx(btn.dataset.block); return; }
  if (act === 'move') { moveBlock(btn.dataset.block, +btn.dataset.dir); return; }
  if (act === 'reorder-done') { reorderMode = false; render(); return; }
  if (act === 'start') {
    const s = ensureSession(viewWorkoutId); if (!s) return;
    startClock(s); save(); keepAwake(true); render();
  } else if (act === 'toggle') {
    toggleSet(btn.dataset.key);
  } else if (act === 'wu-prep') {
    const s = ensureSession(viewWorkoutId); if (!s) return;
    const doneP = (blockResult(s, btn.dataset.block).warmupPrep ||= {});
    const i = btn.dataset.i;
    if (doneP[i]) delete doneP[i]; else doneP[i] = isoLocal(Date.now());
    save(); render();
  } else if (act === 'wu-adj') {
    adjustWarmupSet(btn.dataset.block, +btn.dataset.i, +btn.dataset.n, btn.dataset.field, +btn.dataset.d);
  } else if (act === 'wu-tick') {
    tickWarmupSet(btn.dataset.block, +btn.dataset.i, +btn.dataset.n);
  } else if (act === 'mob-flow') {
    startMobFlow(btn.dataset.block); return;
  } else if (act === 'mob-item') {
    startMobFlow(btn.dataset.block, +btn.dataset.i); return;
  } else if (act === 'mob-tick') {
    mobTick(btn.dataset.block, btn.dataset.i);
  } else if (act === 'mob-all') {
    mobTickAll(btn.dataset.block);
  } else if (act === 'adj') {
    adjustSet(btn.dataset.key, btn.dataset.field, +btn.dataset.d);
  } else if (act === 'finish') {
    finishSession();
  } else if (act === 'restart') {
    db.current = newSession(workoutById(viewWorkoutId), localDateStr(viewDate)); save(); render();
  } else if (act === 'hold-start') {
    startHold(btn.dataset.key); return;
  } else if (act === 'amrap-start' || act === 'amrap-pause' || act === 'amrap-reset' || act === 'amrap-round' || act === 'amrap-extra') {
    const bid = btn.dataset.block;
    const s = ensureSession(viewWorkoutId); if (!s) return;
    const r = blockResult(s, bid);
    if (act === 'amrap-start') {
      startClock(s);
      if (!amrapTimerFor(bid) || amrapTimer.finished) amrapTimer = { kind: 'amrap', blockId: bid, acc: 0, runFrom: null, finished: false };
      if (!amrapTimer.runFrom) amrapTimer.runFrom = Date.now();
      delete r.finished;
      keepAwake(true);
    } else if (act === 'amrap-pause') {
      const t = amrapTimerFor(bid); if (t && t.runFrom) { t.acc = amrapElapsed(t); t.runFrom = null; }
    } else if (act === 'amrap-reset') {
      if (amrapTimerFor(bid)) amrapTimer = null;
      delete r.finished;
    } else if (act === 'amrap-round') {
      r.rounds = Math.max(0, (r.rounds || 0) + (+btn.dataset.d));
    } else if (act === 'amrap-extra') {
      r.reps = Math.max(0, (r.reps || 0) + (+btn.dataset.d));
    }
    save(); watchCheck(s); render(); renderTimer(); return;
  } else if (act === 'timer-start') {
    startRun(findBlock(btn.dataset.block)); return;
  } else if (act === 'blk-done') {
    const s = ensureSession(viewWorkoutId); if (!s) return;
    const r = blockResult(s, btn.dataset.block); r.doneAt = isoLocal(Date.now()); r.via = 'manual';
    startClock(s); save(); watchCheck(s); render();
  } else if (act === 'emom-min') {
    const s = ensureSession(viewWorkoutId); if (!s) return;
    const mins = (blockResult(s, btn.dataset.block).minutes ||= {});
    const m = (mins[btn.dataset.min] ||= {});
    if (m.doneAt) delete m.doneAt; else m.doneAt = isoLocal(Date.now());
    save(); watchCheck(s); render();
  } else if (act === 'rnd-done') {
    const s = ensureSession(viewWorkoutId); if (!s) return;
    const x = ((blockResult(s, btn.dataset.block).rounds ||= {})[btn.dataset.rnd] ||= {});
    if (x.doneAt) delete x.doneAt; else x.doneAt = isoLocal(Date.now());
    save(); watchCheck(s); render();
  } else if (act === 'rnd-adj') {
    const s = ensureSession(viewWorkoutId); if (!s) return;
    const x = ((blockResult(s, btn.dataset.block).rounds ||= {})[btn.dataset.rnd] ||= {});
    x.cal = Math.max(0, (x.cal || 0) + (+btn.dataset.d));
    save(); render();
  }
});

document.addEventListener('change', (e) => { // optional end-of-block results (no re-render, so the keyboard stays up)
  const inp = e.target.closest('[data-act="blk-total"], [data-act="rnd-cal"], [data-act="blk-time"]'); if (!inp) return;
  const s = ensureSession(viewWorkoutId); if (!s) return;
  const r = blockResult(s, inp.dataset.block), act = inp.dataset.act;
  if (act === 'blk-time') {
    const m = inp.value.trim().match(/^(\d+):(\d{1,2})$/), sec = m ? +m[1] * 60 + +m[2] : (inp.value.trim() === '' ? null : Math.round(+inp.value));
    if (sec == null || !Number.isFinite(sec)) delete r.timeSec; else r.timeSec = sec;
  } else {
    const v = inp.value === '' || !Number.isFinite(+inp.value) ? null : Math.max(0, Math.round(+inp.value * 100) / 100);
    if (act === 'rnd-cal') {
      const rounds = (r.rounds && typeof r.rounds === 'object' ? r.rounds : (r.rounds = {}));
      const x = (rounds[inp.dataset.rnd] ||= {});
      if (v == null) delete x.cal; else x.cal = v;
      if (!Object.keys(x).length) delete rounds[inp.dataset.rnd];
    } else if (inp.dataset.field === 'rounds' || inp.dataset.field === 'reps') {
      if (v == null) delete r[inp.dataset.field]; else r[inp.dataset.field] = v;
    } else {
      const tot = (r.totals ||= {});
      if (v == null) delete tot[inp.dataset.field]; else tot[inp.dataset.field] = v;
      if (!Object.keys(tot).length) delete r.totals;
    }
  }
  startClock(s); save(); watchCheck(s);
});
document.addEventListener('input', (e) => {
  const inp = e.target.closest('[data-act="score"]'); if (!inp) return;
  const s = ensureSession(viewWorkoutId); if (!s) return;
  const v = inp.value === '' ? null : +inp.value;
  blockResult(s, inp.dataset.block)[inp.dataset.field] = v;
  save();
});

$('#runner').addEventListener('click', (e) => { const b = e.target.closest('[data-ract]'); if (b) { unlockAudio(); onRunAction(b.dataset.ract); } });
$('#timer').addEventListener('click', (e) => { const b = e.target.closest('[data-ract]'); if (b) { unlockAudio(); onRunAction(b.dataset.ract); } });
$('#clock').addEventListener('click', () => {
  if (!viewWorkoutId) return;
  unlockAudio();
  const s = ensureSession(viewWorkoutId); if (!s) return;
  startClock(s); save(); keepAwake(true); render();
});
$('#menubtn').addEventListener('click', () => { $('#soundstate').textContent = db.settings.sound ? 'on' : 'off'; $('#voicestate').textContent = db.settings.voice ? 'on' : 'off'; $('#autoreststate').textContent = db.settings.autoRest !== false ? 'on' : 'off'; $('#watchstate').textContent = watchCuesOn() ? 'on' : 'off'; $('#menu').showModal(); });

function toggleSet(key) {
  const s = ensureSession(viewWorkoutId); if (!s) return;
  const { b, ex, idx, p } = findSet(key);
  const st = s.sets[key];
  if (st?.doneAt) { delete st.doneAt; save(); watchCheck(s); render(); return; }
  const v = prefill(s, b, ex, idx);
  s.sets[key] = Object.assign({}, v, st || {}, {
    blockId: b.id, exerciseId: ex.id, exercise: ex.name, idx, warmup: !!p.warmup,
    target: { weightKg: p.weightKg ?? null, reps: p.reps ?? null, repsMax: p.repsMax ?? null, durationSec: p.durationSec ?? null },
    note: p.note || '', doneAt: isoLocal(Date.now()),
  }, ex.swappedFrom ? { swappedFrom: ex.swappedFrom } : {}, b.sessionAdded ? { sessionAdded: true } : {});
  startClock(s);
  save(); keepAwake(true);
  // Rest (v18): per-exercise preset + auto-start toggle; skip last set before cool-down and active conditioning runs.
  // Warm-up sets (v20): auto-start a 60 s rest, unless the exercise's rest is Off (0) or auto-start is off.
  const isWarmup = !!p.warmup || (typeof idx === 'string' && idx.startsWith('L'));
  const rSec = exerciseRestSec(b, ex);
  if (db.settings.autoRest !== false && rSec > 0 && isWarmup) {
    startRest(WARMUP_REST_SEC, `After ${ex.name} warm-up`);
  } else if (db.settings.autoRest !== false && rSec > 0 && !isWarmup) {
    let go = true;
    if (b.type === 'superset') {
      go = b.exercises.every((x) => idx >= x.sets.length || s.sets[setKey(b.id, x.id, idx)]?.doneAt);
    }
    if (go && hasLaterWork(b, idx)) startRest(rSec, b.type === 'superset' ? `After ${b.name}` : `After ${ex.name}`);
  }
  watchCheck(s);
  render();
}
function hasLaterWork(b, idx) {
  const w = activeWorkout(viewWorkoutId, currentFor(viewWorkoutId));
  const ob = orderedBlocks(w);
  const bi = ob.indexOf(b);
  const moreInBlock = blockExercises(b).some((x) => x.sets.length > idx + 1);
  return moreInBlock || ob.slice(bi + 1).some((x) => !(isMob(x) && x.phase === 'cooldown')); // no rest timer after the last work set before the cool-down
}
function adjustSet(key, field, d) {
  const s = ensureSession(viewWorkoutId); if (!s) return;
  const { b, ex, idx, p } = findSet(key);
  const st = s.sets[key] || (s.sets[key] = Object.assign({}, prefill(s, b, ex, idx), {
    blockId: b.id, exerciseId: ex.id, exercise: ex.name, idx, warmup: !!p.warmup, note: p.note || '',
    target: { weightKg: p.weightKg ?? null, reps: p.reps ?? null, repsMax: p.repsMax ?? null, durationSec: p.durationSec ?? null },
  }, ex.swappedFrom ? { swappedFrom: ex.swappedFrom } : {}, b.sessionAdded ? { sessionAdded: true } : {}));
  const cur = st[field] ?? 0;
  let nv;
  if (field === 'weightKg') {
    nv = snapWeight(cur, d > 0 ? 1 : -1, weightGrid(ex, cur || null));
    if (!p.warmup) lastEditedWeight[exKeyOf(b, ex)] = nv;
  } else {
    nv = Math.round((cur + d) * 100) / 100;
  }
  if (nv < 0) nv = 0;
  st[field] = nv;
  save(); render();
}

// What is still unticked when Finish is tapped (14 Dec 2026). Work sets and conditioning blocks are listed one by one;
// warm-up sets and mobility moves are grouped into one line each at the end.
function missingItems(s, w) {
  const out = []; let warm = 0, warmKey = null; const mob = [];
  for (const b of orderedBlocks(w)) {
    if (isMob(b)) {
      const done = Object.values(s.blocks[b.id]?.items || {}).filter((x) => x.doneAt).length;
      if (done < b.items.length) mob.push({ text: `${b.phase === 'cooldown' ? 'Cool-down' : 'Mobility warm-up'}: ${done} of ${b.items.length} moves`, block: b.id });
      continue;
    }
    if (b.type === 'strength' || b.type === 'superset') {
      for (const ex of blockExercises(b)) {
        if (ex === b) (b.leadWarmups || []).forEach((_, n) => { const k = leadKey(b, b, n); if (!s.sets[k]?.doneAt) { warm++; warmKey ||= k; } });
        let n = 0;
        ex.sets.forEach((p, idx) => {
          const key = setKey(b.id, ex.id, idx), done = !!s.sets[key]?.doneAt;
          if (p.warmup) { if (!done) { warm++; warmKey ||= key; } return; }
          n++;
          if (!done) out.push({ text: `${ex.name} set ${n} not ticked`, key });
        });
      }
    } else if (!blockStatus(b, s.blocks[b.id]).done) {
      const st = blockStatus(b, s.blocks[b.id]);
      out.push({ text: `${b.name}: ${st.partial || 'not done'}`, block: b.id });
    }
  }
  if (warm) out.push({ text: `${warm} warm-up set${warm > 1 ? 's' : ''} not ticked`, key: warmKey, low: true });
  const wu = liveWarmupChecklist(s);
  if (wu && wu.done < wu.total) out.push({ text: `Session warm-up: ${wu.done} of ${wu.total} moves`, block: wu.blockId, low: true });
  mob.forEach((m) => out.push(Object.assign(m, { low: true })));
  return out;
}
// Optional 1-tap finish check-in (tt-v19): how it felt, joints, quick note. Stored as session.checkin only when something was entered.
const CHECKIN_FEEL = ['Easy', 'Solid', 'Hard', 'Cooked'];
const CHECKIN_JOINTS = ['All good', 'Elbow', 'Shoulder', 'Knee', 'Lower back'];
function checkinClean(c) {
  if (!c || typeof c !== 'object') return null;
  const out = {};
  if (CHECKIN_FEEL.includes(c.feel)) out.feel = c.feel;
  const j = Array.isArray(c.joints) ? CHECKIN_JOINTS.filter((x) => c.joints.includes(x)) : [];
  const joints = j.includes('All good') ? ['All good'] : j;
  if (joints.length) out.joints = joints;
  const note = typeof c.note === 'string' ? c.note.trim().slice(0, 200) : '';
  if (note) out.note = note;
  return Object.keys(out).length ? out : null;
}
function checkinText(c) {
  c = checkinClean(c); if (!c) return '';
  const bits = [];
  if (c.feel) bits.push(`Felt: ${c.feel}`);
  if (c.joints) bits.push(`Joints: ${c.joints.join(', ')}`);
  if (c.note) bits.push(`“${c.note}”`);
  return bits.join(' · ');
}
function checkinHtml(c, where) {
  const t = checkinText(c); if (!t) return '';
  return `<div class="cicheckin ${where || ''}"><span class="cibadge">✅ Check-in</span> ${esc(t)}</div>`;
}
function checkinFormHtml(c, scope) {
  c = c || {};
  const joints = Array.isArray(c.joints) ? c.joints : [];
  return `<div class="cilabel">How it felt <small class="muted">(optional)</small></div>
    <div class="cichips" role="group" aria-label="How it felt">${CHECKIN_FEEL.map((f) => `<button type="button" class="cichip ${c.feel === f ? 'sel' : ''}" data-ci="${scope}" data-cikind="feel" data-cival="${f}" aria-pressed="${c.feel === f}">${f}</button>`).join('')}</div>
    <div class="cilabel">Joints</div>
    <div class="cichips" role="group" aria-label="Joints">${CHECKIN_JOINTS.map((j) => `<button type="button" class="cichip ${joints.includes(j) ? 'sel' : ''}" data-ci="${scope}" data-cikind="joint" data-cival="${j}" aria-pressed="${joints.includes(j)}">${j}</button>`).join('')}</div>
    <input class="cinote" type="text" maxlength="200" data-cinote="${scope}" value="${esc(c.note || '')}" placeholder="Quick note (optional) — sleep, parking, energy..." aria-label="Quick note (optional)">`;
}
// Apply one chip tap to a check-in object (mutates and returns it). Feel: tapping the active chip deselects it.
// Joints: "All good" clears the specific joints; any specific joint clears "All good".
function checkinTap(c, kind, val) {
  c = c || {};
  if (kind === 'feel') { if (c.feel === val) delete c.feel; else c.feel = val; return c; }
  let j = Array.isArray(c.joints) ? c.joints.slice() : [];
  if (val === 'All good') j = j.includes('All good') ? [] : ['All good'];
  else if (j.includes(val)) j = j.filter((x) => x !== val);
  else j = [...j.filter((x) => x !== 'All good'), val];
  j = CHECKIN_JOINTS.filter((x) => j.includes(x));
  if (j.length) c.joints = j; else delete c.joints;
  return c;
}

let finishMissing = [];
let finishDraft = {}; // check-in being entered in the Finish dialog; reset every time the dialog opens
function finishSession() {
  const s = currentFor(viewWorkoutId); if (!s) return;
  const miss = missingItems(s, activeWorkout(viewWorkoutId, s));
  finishMissing = miss;
  finishDraft = {};
  const allDone = !miss.length;
  $('#finishtitle').textContent = allDone ? 'Finish workout?' : 'Not everything is ticked';
  $('#finishintro').textContent = allDone ? 'Finish this workout and save it to history?' : 'Still open in this workout:';
  $('#finishlist').classList.toggle('hidden', allDone);
  $('#finishlist').innerHTML = allDone ? '' : miss.slice(0, 12).map((m) => `<li class="${m.low ? 'low' : ''}">${esc(m.text)}</li>`).join('') + (miss.length > 12 ? `<li class="low">and ${miss.length - 12} more</li>` : '');
  const fin = $('#finishdlg [data-fin="anyway"]');
  fin.textContent = allDone ? 'Finish' : 'Finish anyway';
  fin.classList.toggle('danger', !allDone); fin.classList.toggle('primary', allDone);
  $('#finishdlg [data-fin="back"]').textContent = allDone ? 'Cancel' : 'Go back';
  $('#finishcheckin').innerHTML = checkinFormHtml(finishDraft, 'finish');
  $('#finishdlg').showModal();
}
$('#finishdlg').addEventListener('input', (e) => { if (e.target.matches('[data-cinote="finish"]')) finishDraft.note = e.target.value; });
$('#finishdlg').addEventListener('cancel', () => { finishDraft = {}; });
function doFinish(s, checkin) {
  startClock(s);
  s.endedAt = isoLocal(Date.now());
  const ci = checkinClean(checkin);
  if (ci) s.checkin = ci; else delete s.checkin;
  snapshotWarmupChecklist(s);
  db.sessions.push(s); db.current = null;
  timer = null; amrapTimer = null;
  save(); keepAwake(false); render(); renderTimer();
  window.scrollTo(0, 0);
  if (typeof syncRun === 'function') syncRun(false);
}
$('#finishdlg').addEventListener('click', (e) => {
  const chip = e.target.closest('[data-ci="finish"]');
  if (chip) { finishDraft = checkinTap(finishDraft, chip.dataset.cikind, chip.dataset.cival); $('#finishcheckin').innerHTML = checkinFormHtml(finishDraft, 'finish'); return; }
  const b = e.target.closest('[data-fin]'); if (!b) return;
  $('#finishdlg').close();
  if (b.dataset.fin === 'anyway') {
    const s = currentFor(viewWorkoutId);
    if (s) { const noteEl = $('#finishcheckin [data-cinote="finish"]'); if (noteEl) finishDraft.note = noteEl.value; doFinish(s, finishDraft); }
    finishDraft = {}; return;
  }
  finishDraft = {};
  const first = finishMissing[0]; if (!first) return;
  const el = first.key ? document.querySelector(`[data-act="toggle"][data-key="${first.key}"]`)?.closest('.set') : document.querySelector(`section[data-block="${first.block}"]`);
  if (el) { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); el.classList.add('missflash'); setTimeout(() => el.classList.remove('missflash'), 3500); }
});

function onTimerAction(a) {
  if (!timer) return;
  if (timer.kind === 'hold') {
    const t = timer;
    if (a === 'hold-now') { t.phase = 'hold'; t.start = Date.now(); t.lastTick = -1; cue('go'); }
    else if (a === 'hold-cancel') { timer = null; }
    else if (a === 'hold-stop') { t.held = Math.max(0, Math.floor(holdElapsed(t))); t.phase = 'stopped'; }
    else if (a === 'hold-log') { logHold(t.key, t.held ?? 0, t.side); render(); }
    else if (a === 'hold-next') { startHold(t.key, t.side === 'L' ? 'R' : 'L'); return; }
    else if (a === 'hold-again') { startHold(t.key, t.side); return; }
    else if (a === 'skip') { timer = null; }
    renderTimer(); return;
  }
  if (timer.kind === 'flow') {
    const t = timer;
    if (a === 'flow-pause') { if (t.pausedAt) { t.start += Date.now() - t.pausedAt; t.pausedAt = null; } else t.pausedAt = Date.now(); renderTimer(); return; }
    if (a === 'flow-skip') { // jump to the end of the current move; it is not ticked
      const nowE = t.pausedAt || Date.now(), el_ = (nowE - t.start) / 1000;
      let acc = 0, cur = -1, endAt = 0;
      t.phases.forEach((p) => { acc += p.sec; if (cur === -1 && el_ < acc) cur = p; });
      if (cur !== -1) {
        const item = cur.item; acc = 0;
        t.phases.forEach((p) => { acc += p.sec; if (p.item === item) endAt = acc; });
        t.skipped[item] = true; t.start = nowE - endAt * 1000; t.lastPhase = -1;
      }
      renderTimer(); return;
    }
  }
  if (a === 'plus') { timer.dur += 30; }
  else if (a === 'skip') { timer = null; if (!db.current) keepAwake(false); }
  renderTimer();
}

// ---------- menu / export ----------
function onMenu(a) {
  if (a === 'close') $('#menu').close();
  else if (a === 'close-history') $('#history').close();
  else if (a === 'sound') { db.settings.sound = !db.settings.sound; save(); $('#soundstate').textContent = db.settings.sound ? 'on' : 'off'; unlockAudio(); beep(880, 120); }
  else if (a === 'voice') { db.settings.voice = !db.settings.voice; save(); $('#voicestate').textContent = db.settings.voice ? 'on' : 'off'; speak('Voice cues on'); }
  else if (a === 'export-json') exportLog('json');
  else if (a === 'copy-session') copyLog('session');
  else if (a === 'copy-all') copyLog('all');
  else if (a === 'copy-log') copyLog('export');
  else if (a === 'export-csv') exportLog('csv');
  else if (a === 'history') { showHistory(); }
  else if (a === 'plan-editor') { openPlanEditor(); }
  else if (a === 'watch-cues') { db.settings.watchCues = db.settings.watchCues === false; save(); $('#watchstate').textContent = watchCuesOn() ? 'on' : 'off'; toast('Watch cues ' + (watchCuesOn() ? 'on' : 'off')); }
  else if (a === 'auto-rest') { db.settings.autoRest = db.settings.autoRest === false; save(); $('#autoreststate').textContent = db.settings.autoRest !== false ? 'on' : 'off'; toast('Auto-start rest ' + (db.settings.autoRest !== false ? 'on' : 'off')); }
  else if (a === 'sync') { openSync(); }
  else if (a === 'load-fitbod') { loadPrebuiltFitbod(); }
  else if (a === 'import-fitbod') { $('#menu').close(); $('#fitbodfile').value = ''; $('#fitbodfile').click(); }
  else if (a === 'reorder') { reorderMode = true; $('#menu').close(); render(); window.scrollTo(0, 0); }
  else if (a === 'reset-order') {
    const all = OrderStore.load();
    if (viewWorkoutId && all[viewWorkoutId]) { delete all[viewWorkoutId]; OrderStore.save(all); render(); }
    $('#menu').close();
  }
  else if (a === 'discard') {
    if (db.current && confirm('Discard the current unfinished workout?')) { db.current = null; timer = null; amrapTimer = null; save(); render(); renderTimer(); }
    $('#menu').close();
  }
}

function allSessions() { return db.current ? [...db.sessions, Object.assign({ unfinished: true }, db.current)] : [...db.sessions]; }

const joinNote = (planNote, userNote) => [planNote, userNote ? 'Note: ' + userNote : ''].filter(Boolean).join(' · ');
// Flat rows: one per logged set / conditioning item, with session start/end for HR matching.
function exportRows() {
  const rows = [];
  for (const s of allSessions()) {
    const base = { session_id: s.id, date: s.date, workout: s.workoutTitle, session_start: s.startedAt || '', session_end: s.endedAt || '', unfinished: !!s.unfinished };
    for (const st of Object.values(s.sets)) {
      if (!st.doneAt && st.weightKg == null && st.reps == null && st.durationSec == null && !st.userNote) continue;
      rows.push(Object.assign({}, base, {
        block: st.blockId, item: st.exercise, kind: st.warmup ? 'warmup' : 'work', set: setLabelFor(s, st),
        weight_kg: st.weightKg ?? '', reps: st.reps ?? '', duration_s: st.durationSec ?? '', distance_m: '', calories: '',
        logged_at: st.doneAt || '', done: !!st.doneAt, note: [st.note, st.swappedFrom ? 'swapped from ' + st.swappedFrom : '', st.sessionAdded ? 'added to session' : '', st.userNote ? 'Note: ' + st.userNote : ''].filter(Boolean).join(' · '),
      }));
    }
    const w = s.planSnapshot || workoutById(s.workoutId);
    for (const [bid, r] of Object.entries(s.blocks || {})) {
      const rowsBefore = rows.length;
      const b = w?.blocks.find((x) => x.id === bid) || (workoutById(s.workoutId)?.blocks || []).find((x) => x.id === bid) || { name: bid };
      if (b.type === 'mobility' && r.items) { // guided mobility warm-up / cool-down: one row per ticked move
        for (const [i, x] of Object.entries(r.items)) {
          if (!x.doneAt) continue;
          const it = (b.items || [])[+i] || {};
          rows.push(Object.assign({}, base, { block: bid, item: it.name || ('move ' + (+i + 1)), kind: b.phase === 'cooldown' ? 'cooldown' : 'warmup-mobility', set: +i + 1, weight_kg: '', reps: '', duration_s: it.sec ? it.sec * (it.sides || 1) : '', distance_m: '', calories: '', logged_at: x.doneAt, done: true, note: [it.reps, it.sides === 2 && !/per side|each/.test(it.reps || '') ? 'each side' : '', x.via === 'timer' ? 'timed' : 'ticked'].filter(Boolean).join(' · ') }));
        }
        continue;
      }
      if (r.minutes) for (const [m, x] of Object.entries(r.minutes)) {
        if (!x.doneAt) continue;
        const slot = b.slots ? b.slots[(+m - 1) % b.slots.length] : {};
        rows.push(Object.assign({}, base, { block: bid, item: slot.name || b.name, kind: 'emom', set: +m, weight_kg: slot.weightKg ?? '', reps: '', duration_s: '', distance_m: slot.distanceM ?? '', calories: slot.cal ?? '', logged_at: x.doneAt, done: true, note: slot.detail || '' }));
      }
      if (r.rounds && typeof r.rounds === 'object') for (const [n, x] of Object.entries(r.rounds)) {
        rows.push(Object.assign({}, base, { block: bid, item: b.name, kind: 'interval', set: +n, weight_kg: '', reps: '', duration_s: b.workSec ?? '', distance_m: '', calories: x.cal ?? '', logged_at: x.doneAt || '', done: !!x.doneAt, note: '' }));
      }
      const tot = r.totals || {};
      if (b.type === 'amrap' && (r.rounds != null || r.reps != null || r.doneAt || r.finished)) {
        rows.push(Object.assign({}, base, { block: bid, item: b.name, kind: 'amrap', set: '', weight_kg: '', reps: r.reps ?? '', duration_s: b.durationSec ?? '', distance_m: tot.distanceM ?? '', calories: tot.cal ?? '', logged_at: r.doneAt || '', done: true, note: r.rounds != null || r.reps != null ? `score ${r.rounds ?? 0} rounds + ${r.reps ?? 0} reps` : 'completed, no score entered' }));
      }
      if (b.type === 'steady' && r.doneAt) {
        rows.push(Object.assign({}, base, { block: bid, item: b.name, kind: 'steady', set: 1, weight_kg: '', reps: '', duration_s: b.durationSec ?? '', distance_m: tot.distanceM ?? '', calories: tot.cal ?? '', logged_at: r.doneAt, done: true, note: b.detail || '' }));
      }
      if (b.type === 'fortime' && (r.timeSec != null || r.doneAt)) {
        const extra = (b.log || []).map((l) => (r[l.key] != null ? `${l.label} ${r[l.key]}` : '')).filter(Boolean).join('; ');
        rows.push(Object.assign({}, base, { block: bid, item: b.name, kind: 'for_time', set: 1, weight_kg: '', reps: '', duration_s: r.timeSec ?? '', distance_m: b.distanceM ?? '', calories: '', logged_at: r.endedAt || r.doneAt || '', done: true, note: extra }));
      }
      if ((b.type === 'interval' || b.type === 'emom') && (r.doneAt || r.totals)) { // block summary (14 Dec 2026): done flag + optional totals, even if nothing else was entered
        const perCal = r.rounds && typeof r.rounds === 'object' ? Object.values(r.rounds).reduce((a, x) => a + (x.cal || 0), 0) : 0;
        rows.push(Object.assign({}, base, { block: bid, item: b.name, kind: 'block_total', set: '', weight_kg: '', reps: '', duration_s: r.timerSec ?? '', distance_m: tot.distanceM ?? '', calories: tot.cal ?? (perCal || ''), logged_at: r.doneAt || '', done: !!r.doneAt, note: [r.via === 'timer' ? 'completed by timer' : r.via === 'manual' ? 'marked done' : '', tot.cal != null ? 'total entered' : perCal ? 'calories = sum of per-round entries' : 'no calories entered'].filter(Boolean).join(' · ') }));
      }
      if (r.note) { // conditioning block note (14 Dec 2026): added to this block's rows, or its own row if nothing was logged
        if (rows.length > rowsBefore) { for (let q = rowsBefore; q < rows.length; q++) rows[q].note = joinNote(rows[q].note, r.note); }
        else rows.push(Object.assign({}, base, { block: bid, item: b.name || bid, kind: 'block-note', set: '', weight_kg: '', reps: '', duration_s: '', distance_m: '', calories: '', logged_at: '', done: false, note: 'Note: ' + r.note }));
      }
    }
    const wu = collectWarmupChecklist(s);
    if (wu) for (const it of wu.items) {
      rows.push(Object.assign({}, base, {
        block: it.blockId || wu.blockId || '', item: it.name, kind: 'session-warmup', set: (it.index ?? 0) + 1,
        weight_kg: '', reps: '', duration_s: '', distance_m: '', calories: '',
        logged_at: it.doneAt || '', done: !!it.done, note: [it.detail, it.done ? 'ticked' : 'not ticked'].filter(Boolean).join(' · '),
      }));
      if (Array.isArray(it.sets) && it.sets.length) {
        rows.pop();
        for (const st of it.sets) {
          rows.push(Object.assign({}, base, {
            block: it.blockId || wu.blockId || '', item: it.name, kind: 'session-warmup', set: st.set,
            weight_kg: st.weightKg ?? '', reps: st.reps ?? '', duration_s: '', distance_m: '', calories: '',
            logged_at: st.doneAt || '', done: !!st.done, note: [it.detail, st.done ? 'logged' : 'not logged'].filter(Boolean).join(' · '),
          }));
        }
      }
    }
  }
  return rows;
}
// "W1"/"W2" for warm-ups, 1/2/3 for work sets, as shown on screen.
function setLabelFor(sess, st) {
  const w = sess.planSnapshot || workoutById(sess.workoutId);
  const b = w?.blocks.find((x) => x.id === st.blockId);
  const ex = b && blockExercises(b).find((x) => x.id === st.exerciseId);
  if (typeof st.idx === 'string' && st.idx.startsWith('L')) return 'W' + (+st.idx.slice(1) + 1);
  if (!ex) return st.idx + 1;
  const leadN = ex === b && b.leadWarmups ? b.leadWarmups.length : 0;
  const before = ex.sets.slice(0, st.idx);
  return st.warmup ? `W${leadN + before.filter((x) => x.warmup).length + 1}` : before.filter((x) => !x.warmup).length + 1;
}
function csvEscape(v) { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }
function toCSV(rows) {
  const cols = ['session_id', 'date', 'workout', 'session_start', 'session_end', 'unfinished', 'block', 'item', 'kind', 'set', 'weight_kg', 'reps', 'duration_s', 'distance_m', 'calories', 'logged_at', 'done', 'note'];
  return [cols.join(',')].concat(rows.map((r) => cols.map((c) => csvEscape(r[c])).join(','))).join('\n') + '\n';
}
async function exportLog(fmt) {
  const stamp = localDateStr();
  let text, type, name;
  if (fmt === 'json') {
    const data = { app: 'training-tracker', schemaVersion: 1, exportedAt: isoLocal(Date.now()), sessions: allSessions(), rows: exportRows() };
    // .txt + text/plain so iOS chat apps accept the attachment; content is the same JSON.
    text = JSON.stringify(data, null, 2); type = 'text/plain'; name = `training-log-${stamp}.txt`;
  } else {
    text = toCSV(exportRows()); type = 'text/csv'; name = `training-log-${stamp}.csv`;
  }
  const file = new File([text], name, { type });
  $('#menu').close();
  // Share the file only: no title/text, because some receiving apps take that text (the file name) instead of the file (15 Dec 2026).
  try {
    if (navigator.share && navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file] }); return; }
  } catch (err) { if (err && err.name === 'AbortError') return; }
  // File sharing unsupported or failed: share the full log as text.
  try {
    if (navigator.share) { await navigator.share({ text }); return; }
  } catch (err) { if (err && err.name === 'AbortError') return; }
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

// ---------- clipboard copy (compact JSON) ----------
function fullLogData() {
  return { app: 'training-tracker', schemaVersion: 1, exportedAt: isoLocal(Date.now()), sessions: allSessions(), rows: exportRows() };
}
// Open session if there is one, otherwise the most recent finished session.
function latestSession() {
  if (db.current) return Object.assign({ unfinished: true }, db.current);
  return db.sessions.length ? db.sessions[db.sessions.length - 1] : null;
}
function sessionLogData() {
  const s = latestSession();
  const rows = s ? exportRows().filter((r) => r.session_id === s.id) : [];
  return { app: 'training-tracker', schemaVersion: 1, exportedAt: isoLocal(Date.now()), sessions: s ? [s] : [], rows };
}
async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; }
  } catch {}
  // iOS Safari fallback: select a hidden textarea and copy.
  try {
    const ta = document.createElement('textarea');
    ta.value = text; ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;font-size:16px;';
    document.body.appendChild(ta);
    const sel = document.getSelection(); const range = document.createRange();
    range.selectNodeContents(ta); sel.removeAllRanges(); sel.addRange(range);
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    sel.removeAllRanges(); ta.remove();
    return ok;
  } catch { return false; }
}
let toastTimer = null;
function toast(msg) {
  const el = $('#toast'); el.textContent = msg; el.classList.remove('hidden');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.add('hidden'), 2600);
}
async function copyLog(which) {
  $('#menu').close();
  const data = which === 'session' ? sessionLogData() : fullLogData();
  if (which === 'session' && !data.sessions.length) { toast('No session to copy yet'); return; }
  // 'export' = "Copy log": the same text as the exported .txt file.
  const ok = await copyText(which === 'export' ? JSON.stringify(data, null, 2) : JSON.stringify(data));
  if (which === 'export') { toast(ok ? 'Copied' : 'Copy failed. Use Export log instead'); return; }
  toast(ok ? 'Copied, paste it into the chat' : 'Copy failed. Use Export log instead');
}

let historyTab = 'sessions';
let historyDetail = null; // { type: 'session'|'exercise', id }
const HISTORY_PAGE = 40;
let historyLimit = HISTORY_PAGE;

function fmtDayLabel(ds) {
  const [y, m, d] = ds.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}
function hhmm(iso) { return iso ? iso.slice(11, 16) : ''; }
function fmtHistSet(x) {
  const parts = [];
  if (x.weightKg) parts.push(`${fmtKg(x.weightKg)} kg`);
  if (x.reps) parts.push(`${x.reps} reps`);
  if (x.durationSec) parts.push(fmtClock(x.durationSec));
  if (x.distanceM) parts.push(`${x.distanceM >= 1000 ? (x.distanceM / 1000).toFixed(2) + ' km' : x.distanceM + ' m'}`);
  return (parts.join(' × ') || '–') + (x.warmup ? ' (warm-up)' : '') + (x.note ? ` · ${x.note}` : '');
}
// Epley estimated 1RM.
function e1rm(kg, reps) { return kg && reps ? kg * (1 + reps / 30) : 0; }

function showHistory() {
  $('#menu').close();
  historyDetail = null; historyLimit = HISTORY_PAGE;
  renderHistory();
  $('#history').showModal();
}
function renderHistory() {
  const list = $('#historylist');
  const tabs = $('#historytabs');
  if (historyDetail) { tabs.classList.add('hidden'); list.innerHTML = historyDetail.type === 'session' ? sessionDetailHtml(historyDetail.id) : exerciseDetailHtml(historyDetail.id); return; }
  tabs.classList.remove('hidden');
  tabs.querySelectorAll('button').forEach((b) => b.classList.toggle('sel', b.dataset.htab === historyTab));
  list.innerHTML = historyTab === 'sessions' ? sessionsListHtml() : historyTab === 'warmups' ? historyWarmupsHtml() : exercisesListHtml();
}
function sessionsListHtml() {
  const all = combinedHistory().reverse();
  if (!all.length) return '<p class="muted">No history yet. Use ⋯ → Load my Fitbod history.</p>';
  const fb = fitbodSessions();
  const head = `<p class="muted small">${all.length} sessions${fb.length ? ` · ${fb.length} from Fitbod` : ''}</p>`;
  const items = all.slice(0, historyLimit).map((s) => {
    const work = s.sets.filter((x) => !x.warmup).length;
    const exs = [...new Set(s.sets.map((x) => x.exercise))];
    const title = s.source === 'app' ? s.title + (s.unfinished ? ' (open)' : '') : 'Fitbod';
    return `<button class="hitem" data-hsession="${esc(s.id)}"><div><b>${esc(fmtDayLabel(s.date))}</b> <span class="muted small">${esc(title)} · ${hhmm(s.start)}${s.end && s.end !== s.start ? '–' + hhmm(s.end) : ''}</span></div>
      <div class="muted small">${work} sets · ${esc(exs.slice(0, 4).join(', '))}${exs.length > 4 ? ` +${exs.length - 4}` : ''}</div></button>`;
  }).join('');
  return head + items + (all.length > historyLimit ? '<button class="hitem more" data-hmore>Show more</button>' : '');
}
function sessionDetailHtml(id) {
  const s = combinedHistory().find((x) => x.id === id);
  if (!s) return '';
  const groups = [];
  for (const x of s.sets) {
    const g = groups[groups.length - 1];
    if (g && g.name === x.exercise) g.sets.push(x); else groups.push({ name: x.exercise, sets: [x] });
  }
  const wu = s.source === 'app' && s.session ? warmupChecklistHtml(s.session) : '';
  return `<button class="back" data-hback>‹ All sessions</button>
    <h3>${esc(fmtDayLabel(s.date))}</h3><div class="muted small">${s.source === 'app' ? esc(s.title) : 'Fitbod'} · ${hhmm(s.start)}${s.end && s.end !== s.start ? '–' + hhmm(s.end) : ''}${s.warmupChecklist ? ` · warm-up ${s.warmupChecklist.done}/${s.warmupChecklist.total}` : ''}</div>
    ${wu}
    ${groups.map((g) => `<div class="hgroup"><button class="hname" data-hexercise="${esc(planNameForFitbod(g.name))}">${esc(g.name)}</button>
      ${g.sets.map((x) => `<div class="hset ${x.warmup ? 'wu' : ''}">${esc(fmtHistSet(x))}</div>`).join('')}</div>`).join('')}`;
}
// Per-exercise summary across combined history.
function exerciseSummaries() {
  const map = new Map();
  for (const s of combinedHistory()) {
    for (const x of s.sets) {
      const name = planNameForFitbod(x.exercise);
      let e = map.get(name);
      if (!e) { e = { name, sessions: new Map(), best: null, bestE: 0 }; map.set(name, e); }
      if (!e.sessions.has(s.id)) e.sessions.set(s.id, { date: s.date, sets: [] });
      e.sessions.get(s.id).sets.push(x);
      if (!x.warmup && x.weightKg && x.reps) {
        const e1 = e1rm(x.weightKg, x.reps);
        if (e1 > e.bestE) { e.bestE = e1; e.best = x; }
      }
    }
  }
  return map;
}
function exercisesListHtml() {
  const map = exerciseSummaries();
  const planNames = new Set();
  if (plan) for (const w of plan.workouts) for (const b of w.blocks) for (const ex of blockExercises(b)) planNames.add(ex.name);
  const arr = [...map.values()].sort((a, b) => (planNames.has(b.name) - planNames.has(a.name)) || b.sessions.size - a.sessions.size || a.name.localeCompare(b.name));
  if (!arr.length) return '<p class="muted">No exercises logged yet.</p>';
  return arr.map((e) => {
    const last = [...e.sessions.values()].pop();
    return `<button class="hitem" data-hexercise="${esc(e.name)}"><div><b>${esc(e.name)}</b>${planNames.has(e.name) ? ' <span class="plantag">plan</span>' : ''}</div>
      <div class="muted small">${e.sessions.size} sessions · last ${esc(fmtShortDate(last.date))}${e.best ? ` · best ${fmtKg(e.best.weightKg)}×${e.best.reps} (e1RM ${Math.round(e.bestE)})` : ''}</div></button>`;
  }).join('');
}
function exerciseDetailHtml(name) {
  const e = exerciseSummaries().get(name);
  if (!e) return '';
  const sess = [...e.sessions.values()].reverse();
  return `<button class="back" data-hback>‹ All exercises</button><h3>${esc(name)}</h3>
    <div class="muted small">${sess.length} sessions${e.best ? ` · best set ${fmtKg(e.best.weightKg)} kg × ${e.best.reps} · estimated 1RM ${Math.round(e.bestE)} kg` : ''}</div>
    ${sess.slice(0, historyLimit).map((x) => `<div class="hgroup"><div class="hdate">${esc(fmtDayLabel(x.date))}</div>
      ${x.sets.map((st) => `<div class="hset ${st.warmup ? 'wu' : ''}">${esc(fmtHistSet(st))}</div>`).join('')}</div>`).join('')}
    ${sess.length > historyLimit ? '<button class="hitem more" data-hmore>Show more</button>' : ''}`;
}

// History dialog navigation
document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-htab],[data-hsession],[data-hexercise],[data-hback],[data-hmore]');
  if (!t || !t.closest('#history')) return;
  const d = t.dataset;
  if ('htab' in d) { historyTab = d.htab; historyLimit = HISTORY_PAGE; }
  else if ('hsession' in d) historyDetail = { type: 'session', id: d.hsession };
  else if ('hexercise' in d) { historyDetail = { type: 'exercise', id: d.hexercise }; historyLimit = HISTORY_PAGE; }
  else if ('hback' in d) historyDetail = null;
  else if ('hmore' in d) historyLimit += HISTORY_PAGE * 2;
  renderHistory();
  $('#historylist').scrollTop = 0;
});
$('#fitbodfile').addEventListener('change', (e) => { const f = e.target.files && e.target.files[0]; if (f) importFitbodFile(f); });

// ---------- Fitbod history import (separate key tt.fitbod.v1; tt.v1 app logs untouched) ----------
// Compact format (same as fitbod-history.json):
//   exercises[], notes[], sessions[{ id: first UTC instant, start/end: Sydney ISO,
//   sets: [exerciseIdx, reps, weightKg, durationS, distanceM, warmup, noteIdx(-1), dupIdx, tOffsetS(null = same as previous set)] }]
// Idempotent: sets are keyed by (UTC time, exercise, values, dupIdx), so re-importing the same or a newer export adds only new sets.
const FitbodStore = {
  KEY: 'tt.fitbod.v1',
  load() { try { return JSON.parse(localStorage.getItem(this.KEY)) || null; } catch { return null; } },
  save(d) { localStorage.setItem(this.KEY, JSON.stringify(d)); },
};
// Fitbod exercise name -> plan exercise name, only where they clearly match. Edit here to add/remove mappings.
const FITBOD_NAME_MAP = {
  // 'Fitbod name': 'Plan name',
};
const FITBOD_GAP_H = 3; // new session when consecutive sets are more than 3 h apart

function sydParts(ms) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Sydney', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZoneName: 'longOffset' });
  const p = {}; for (const x of f.formatToParts(new Date(ms))) p[x.type] = x.value;
  const off = (p.timeZoneName || 'GMT+10').replace('GMT', '') || '+10:00';
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}${off.length === 3 ? off + ':00' : off}`;
}

// Expand compact sessions into flat set records with absolute UTC ms.
function fitbodExpand(data) {
  const out = [];
  if (!data || !Array.isArray(data.sessions)) return out;
  for (const s of data.sessions) {
    const t0 = Date.parse(s.id);
    let prev = t0;
    for (const x of s.sets) {
      const t = x[8] == null ? prev : t0 + x[8] * 1000;
      prev = t;
      out.push({ t, ex: data.exercises[x[0]], reps: x[1], kg: x[2], dur: x[3], dist: x[4], wu: x[5] ? 1 : 0,
        note: x[6] >= 0 ? data.notes[x[6]] : '', dup: x[7] || 0 });
    }
  }
  return out;
}
function fitbodKey(r) { return [r.t, r.ex, r.reps, r.kg, r.dur, r.dist, r.wu, r.note, r.dup].join('|'); }

// Minimal CSV parser (handles quoted fields).
function parseCSV(text) {
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cur); cur = '';
      if (row.some((v) => v !== '')) rows.push(row);
      row = [];
    } else cur += c;
  }
  if (cur !== '' || row.length) { row.push(cur); if (row.some((v) => v !== '')) rows.push(row); }
  return rows;
}
function parseFitbodDate(s) {
  // "2026-12-04 02:33:52 +0000"
  const m = s.trim().match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})\s*([+-]\d{2}):?(\d{2})$/);
  if (!m) return NaN;
  return Date.parse(`${m[1]}T${m[2]}${m[3]}:${m[4]}`);
}
const numOr0 = (s) => { const v = parseFloat(String(s).trim()); return Number.isFinite(v) ? Math.round(v * 100) / 100 : 0; };

// Parse a Fitbod CSV export into flat set records (dupIdx = occurrence among identical rows at the same timestamp).
function parseFitbodCSV(text) {
  const rows = parseCSV(text.replace(/^\uFEFF/, ''));
  if (!rows.length) throw new Error('Empty file');
  const head = rows[0].map((h) => h.trim());
  const col = (n) => head.indexOf(n);
  const cD = col('Date'), cE = col('Exercise');
  if (cD < 0 || cE < 0) throw new Error('Not a Fitbod export (no Date/Exercise columns)');
  const cR = col('Reps'), cW = col('Weight(kg)'), cDu = col('Duration(s)'), cDi = col('Distance(m)'), cWu = col('isWarmup'), cN = col('Note');
  const recs = [];
  rows.slice(1).forEach((r, i) => {
    const t = parseFitbodDate(r[cD] || '');
    if (!Number.isFinite(t)) return;
    recs.push({ t, order: i, ex: (r[cE] || '').trim(), reps: cR >= 0 ? numOr0(r[cR]) : 0, kg: cW >= 0 ? numOr0(r[cW]) : 0,
      dur: cDu >= 0 ? numOr0(r[cDu]) : 0, dist: cDi >= 0 ? numOr0(r[cDi]) : 0,
      wu: cWu >= 0 && (r[cWu] || '').trim().toLowerCase() === 'true' ? 1 : 0, note: cN >= 0 ? (r[cN] || '').trim() : '' });
  });
  recs.sort((a, b) => a.t - b.t || a.order - b.order);
  const seen = new Map();
  for (const r of recs) {
    const k = [r.t, r.ex, r.reps, r.kg, r.dur, r.dist, r.wu, r.note].join('|');
    r.dup = seen.get(k) || 0; seen.set(k, r.dup + 1);
  }
  return recs;
}

// Merge new records into stored Fitbod history; regroup sessions by the 3 h gap. Returns counts.
function mergeFitbod(newRecs) {
  const stored = FitbodStore.load();
  const have = new Map();
  for (const r of fitbodExpand(stored)) have.set(fitbodKey(r), r);
  let added = 0;
  for (const r of newRecs) { const k = fitbodKey(r); if (!have.has(k)) { have.set(k, r); added++; } }
  const all = [...have.values()].sort((a, b) => a.t - b.t);
  const exercises = [], notes = [];
  const idx = (lst, v) => { let i = lst.indexOf(v); if (i < 0) { lst.push(v); i = lst.length - 1; } return i; };
  const sessions = []; let cur = null, prevT = null;
  for (const r of all) {
    if (!cur || r.t - cur._last > FITBOD_GAP_H * 3600e3) {
      cur = { _t0: r.t, _last: r.t, sets: [] }; sessions.push(cur); prevT = null;
    }
    cur._last = r.t;
    const off = r.t === prevT ? null : Math.round((r.t - cur._t0) / 1000);
    prevT = r.t;
    cur.sets.push([idx(exercises, r.ex), r.reps, r.kg, r.dur, r.dist, r.wu, r.note ? idx(notes, r.note) : -1, r.dup, off]);
  }
  const data = {
    format: 'fitbod-history', version: 1, timezone: 'Australia/Sydney', sessionGapHours: FITBOD_GAP_H,
    exercises, notes,
    sessions: sessions.map((s) => ({ id: new Date(s._t0).toISOString().replace('.000Z', 'Z'), start: sydParts(s._t0), end: sydParts(s._last), sets: s.sets })),
  };
  FitbodStore.save(data);
  fitbodCache = null;
  return { added, total: all.length, sessions: sessions.length };
}

// Decoded view of stored Fitbod history (cached).
let fitbodCache = null;
function fitbodSessions() {
  if (fitbodCache) return fitbodCache;
  const data = FitbodStore.load();
  const out = [];
  if (data && Array.isArray(data.sessions) && Array.isArray(data.exercises)) for (const s of data.sessions) {
    const t0 = Date.parse(s.id); let prev = t0;
    const sets = s.sets.map((x) => {
      const t = x[8] == null ? prev : t0 + x[8] * 1000; prev = t;
      return { t, exercise: data.exercises[x[0]], reps: x[1] || null, weightKg: x[2] || null, durationSec: x[3] || null,
        distanceM: x[4] || null, warmup: !!x[5], note: x[6] >= 0 ? data.notes[x[6]] : '' };
    });
    out.push({ source: 'fitbod', id: 'fitbod:' + s.id, date: s.start.slice(0, 10), start: s.start, end: s.end, sets });
  }
  fitbodCache = out;
  return out;
}

async function loadPrebuiltFitbod() {
  $('#menu').close();
  try {
    const res = await fetch('fitbod-history.json');
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    const r = mergeFitbod(fitbodExpand(data));
    toast(r.added ? `Loaded ${r.added} Fitbod sets (${r.sessions} sessions)` : `Fitbod history already loaded (${r.sessions} sessions)`);
    render();
  } catch (e) { toast('Could not load Fitbod history (offline?)'); }
}
async function importFitbodFile(file) {
  try {
    const text = await file.text();
    const recs = parseFitbodCSV(text);
    const r = mergeFitbod(recs);
    toast(r.added ? `Imported ${r.added} new Fitbod sets (${r.sessions} sessions)` : `No new sets. Already imported (${r.sessions} sessions)`);
    render();
  } catch (e) { toast('Import failed: ' + e.message); }
}

// ---------- combined history (app sessions + Fitbod) ----------
function appHistorySessions() {
  return allSessions().map((s) => {
    const sets = Object.values(s.sets).filter((x) => x.doneAt).map((x) => ({
      t: Date.parse(x.doneAt), exercise: x.exercise, reps: x.reps ?? null, weightKg: x.weightKg ?? null,
      durationSec: x.durationSec ?? null, distanceM: null, warmup: !!x.warmup, note: x.note || '', userNote: x.userNote || '', idx: x.idx, target: x.target || null }));
    sets.sort((a, b) => a.t - b.t);
    return { source: 'app', id: 'app:' + s.id, rawId: s.id, title: s.workoutTitle, date: s.date, start: s.startedAt, end: s.endedAt, unfinished: !!s.unfinished, sets, warmupChecklist: collectWarmupChecklist(s), session: s };
  });
}
function combinedHistory() {
  return [...appHistorySessions(), ...fitbodSessions()].sort((a, b) => (a.start || a.date).localeCompare(b.start || b.date));
}
// Fitbod names that count as this plan exercise (identity + mapping).
function fitbodNamesFor(planName) {
  const names = [planName];
  for (const [f, p] of Object.entries(FITBOD_NAME_MAP)) if (p === planName) names.push(f);
  return names;
}
function planNameForFitbod(fitbodName) { return FITBOD_NAME_MAP[fitbodName] || fitbodName; }

// Override: include Fitbod history in "Last (...)" and prefill.
function lastLoggedSets(exerciseName) {
  const cands = [];
  const appS = appHistorySessions().filter((x) => !x.unfinished).reverse();
  for (const sess of appS) {
    const sets = sess.sets.filter((x) => x.exercise === exerciseName).sort((a, b) => (typeof a.idx === 'number' ? a.idx : 1e9) - (typeof b.idx === 'number' ? b.idx : 1e9) || (a.t || 0) - (b.t || 0));
    if (sets.length) { cands.push({ date: sess.date, sets, t: Date.parse(sess.start || sess.date) }); break; }
  }
  const names = fitbodNamesFor(exerciseName);
  const fs = fitbodSessions();
  for (let i = fs.length - 1; i >= 0; i--) {
    const sets = fs[i].sets.filter((x) => names.includes(x.exercise));
    if (sets.length) { cands.push({ date: fs[i].date, sets, t: Date.parse(fs[i].start), fitbod: true }); break; }
  }
  if (!cands.length) return null;
  cands.sort((a, b) => b.t - a.t);
  return cands[0];
}

// ---------- notes on sets and conditioning blocks (14 Dec 2026) ----------
// A set note is stored as sess.sets[key].userNote (st.note stays the plan note, e.g. "per leg"); a conditioning note as
// sess.blocks[bid].note. Both autosave to tt.v1 and go out with the session on sync and in the export.
function blockNoteHtml(b, sess) {
  const n = sess?.blocks?.[b.id]?.note;
  return `<div class="blocknote"><button class="notebtn wide ${n ? 'hasnote' : ''}" data-act="block-note" data-block="${b.id}">✎ ${n ? 'Edit note' : 'Add note'}</button>${n ? `<div class="usernote" data-act="block-note" data-block="${b.id}">📝 ${esc(n)}</div>` : ''}</div>`;
}
let noteTarget = null;
function noteSessionRead() {
  if (currentFor(viewWorkoutId)) return db.current;
  return db.sessions.filter((x) => x.workoutId === viewWorkoutId && x.date === localDateStr(viewDate || new Date())).pop() || null;
}
// Where a note is written: the open session, else today's finished session for this workout, else a new session.
function noteSessionWrite() {
  if (currentFor(viewWorkoutId)) return db.current;
  const fin = db.sessions.filter((x) => x.workoutId === viewWorkoutId && x.date === localDateStr(viewDate || new Date())).pop();
  if (fin && !db.current) return fin;
  return ensureSession(viewWorkoutId);
}
function openNoteDialog(target) {
  const w = workoutById(viewWorkoutId);
  const sess = noteSessionRead();
  let title = 'Note', cur = '';
  if (target.kind === 'set') {
    const { ex, idx, p } = findSet(target.key);
    const lead = typeof idx === 'string';
    const label = lead ? (p.label || 'W' + (+idx.slice(1) + 1)) : (p.warmup ? 'warm-up' : 'set');
    title = `${ex.name} · ${label}`;
    cur = sess?.sets[target.key]?.userNote || '';
  } else {
    const b = w.blocks.find((x) => x.id === target.bid);
    title = b ? b.name : 'Conditioning';
    cur = sess?.blocks?.[target.bid]?.note || '';
  }
  noteTarget = target;
  $('#notetitle').textContent = title;
  $('#notetext').value = cur;
  $('#notedlg').showModal();
  setTimeout(() => $('#notetext').focus(), 50);
}
function saveNote(text) {
  if (!noteTarget) return;
  const t = (text || '').trim();
  const sess = noteSessionWrite();
  if (!sess) return;
  if (noteTarget.kind === 'set') {
    const key = noteTarget.key;
    if (sess.sets[key]) {
      if (t) sess.sets[key].userNote = t; else delete sess.sets[key].userNote;
    } else if (t && sess === db.current) {
      const { b, ex, idx, p } = findSet(key);
      sess.sets[key] = Object.assign({}, prefill(sess, b, ex, idx), {
        blockId: b.id, exerciseId: ex.id, exercise: ex.name, idx, warmup: !!p.warmup, note: p.note || '',
        target: { weightKg: p.weightKg ?? null, reps: p.reps ?? null, repsMax: p.repsMax ?? null, durationSec: p.durationSec ?? null },
        userNote: t,
      });
      startClock(sess);
    }
  } else {
    const r = (sess.blocks[noteTarget.bid] ||= {});
    if (t) r.note = t; else delete r.note;
    if (sess === db.current && t) startClock(sess);
  }
  save();
}
$('#main').addEventListener('click', (e) => {
  const el = e.target.closest('[data-act="set-note"], [data-act="block-note"]'); if (!el) return;
  e.stopPropagation();
  if (el.dataset.act === 'set-note') openNoteDialog({ kind: 'set', key: el.dataset.key });
  else openNoteDialog({ kind: 'block', bid: el.dataset.block });
}, true);
$('#notedlg').addEventListener('click', (e) => {
  const b = e.target.closest('[data-note]'); if (!b) return;
  if (b.dataset.note === 'save') saveNote($('#notetext').value);
  else if (b.dataset.note === 'clear') saveNote('');
  $('#notedlg').close(); noteTarget = null; render();
});

// ---------- Cloud sync: finished sessions -> private GitHub repo (token stays in this phone's localStorage: tt.sync.v1) ----------
// One new file per finished session (sessions/<date>_<workout>_<id>.json), created via the GitHub contents API. Never overwrites.
// Offline-safe: anything not yet sent stays queued (derived from db.sessions minus the "sent" list) and is retried when the app
// opens, when the phone comes back online, and every minute while the app is open.
const SYNC_REPO = 'MrLobl/training-logs';
const SyncStore = {
  KEY: 'tt.sync.v1',
  load() { try { return JSON.parse(localStorage.getItem(this.KEY)) || {}; } catch { return {}; } },
  save(o) { localStorage.setItem(this.KEY, JSON.stringify(o)); },
};
let syncBusy = false;
function syncPending() { const sent = SyncStore.load().sent || {}; return db.sessions.filter((s) => s.endedAt && !sent[s.id]); }
function syncPath(s) { return `sessions/${s.date}_${String(s.workoutId || 'workout').replace(/[^\w-]/g, '')}_${s.id}.json`; }
function toB64(str) {
  const bytes = new TextEncoder().encode(str); let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
function syncPayload(s, rows) {
  const session = Object.assign({}, s);
  if (!session.warmupChecklist) {
    const c = collectWarmupChecklist(s);
    if (c) session.warmupChecklist = c;
  }
  return { app: 'training-tracker', schemaVersion: 1, exportedAt: isoLocal(Date.now()), sessions: [session], rows };
}
function syncStatusText() {
  const st = SyncStore.load();
  if (!st.token) return { text: 'Not set up. Nothing is sent until you add a token.', err: false, short: '' };
  const n = syncPending().length;
  const sent = Object.keys(st.sent || {}).length;
  if (st.lastErr) return { text: `${st.lastErr} (${n} waiting, ${sent} sent)`, err: true, short: '⚠ ' + n + ' waiting' };
  const last = st.lastOk ? ` · last sent ${st.lastOk.slice(0, 16).replace('T', ' ')}` : '';
  return { text: `On · ${sent} sent · ${n} waiting${last}`, err: false, short: n ? `${n} waiting` : 'on' };
}
function renderSyncUI() {
  const t = syncStatusText();
  const el = $('#syncstatus'); if (el) { el.textContent = t.text; el.classList.toggle('err', t.err); }
  const m = $('#syncstate'); if (m) m.textContent = t.short;
}
async function syncRun(manual) {
  const st0 = SyncStore.load();
  if (!st0.token || syncBusy) return;
  if (st0.blocked && !manual) return;
  syncBusy = true;
  try {
    const pending = syncPending();
    if (!pending.length) { if (manual) toast('Nothing waiting. All sent'); return; }
    const byId = {}; for (const r of exportRows()) (byId[r.session_id] ||= []).push(r);
    let ok = 0;
    for (const s of pending) {
      const st = SyncStore.load();
      const repo = st.repo || SYNC_REPO;
      const path = syncPath(s);
      let res;
      try {
        res = await fetch(`https://api.github.com/repos/${repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}`, {
          method: 'PUT',
          headers: { Authorization: `Bearer ${st.token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'Content-Type': 'application/json' },
          body: JSON.stringify({ message: `session ${s.date} ${s.workoutTitle || s.workoutId}`, content: toB64(JSON.stringify(syncPayload(s, byId[s.id] || []))) }),
        });
      } catch { break; } // offline: keep the queue, retry later (no error shown)
      const cur = SyncStore.load();
      if (res.status === 200 || res.status === 201 || res.status === 422) { // 422 = file already exists = already sent
        cur.sent = cur.sent || {}; cur.sent[s.id] = isoLocal(Date.now()); cur.lastOk = isoLocal(Date.now()); cur.lastErr = ''; cur.blocked = false; SyncStore.save(cur); ok++;
      } else if (res.status === 401) { cur.lastErr = 'GitHub rejected the token (wrong or expired). Make a new one.'; cur.blocked = true; SyncStore.save(cur); break; }
      else if (res.status === 403 || res.status === 404) { cur.lastErr = res.status === 404 ? 'Repo not found, or the token has no access to it.' : 'GitHub refused it: the token needs Contents: read and write on training-logs (or it is rate-limited).'; cur.blocked = true; SyncStore.save(cur); break; }
      else { break; } // 409/5xx etc: transient, retry later
    }
    if (manual) { const left = syncPending().length; toast(ok ? `Sent ${ok} workout${ok > 1 ? 's' : ''}${left ? `, ${left} waiting` : ''}` : (SyncStore.load().lastErr ? 'Sync problem, see Cloud sync' : 'Could not reach GitHub, will retry')); }
  } finally { syncBusy = false; renderSyncUI(); }
}
function openSync() {
  const st = SyncStore.load();
  $('#menu').close();
  $('#synctoken').value = ''; $('#synctoken').placeholder = st.token ? 'Token saved (hidden). Paste a new one to replace it.' : 'github_pat_…';
  $('#syncrepo').value = st.repo || SYNC_REPO;
  renderSyncUI();
  $('#sync').showModal();
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-sync]'); if (!b) return;
  const a = b.dataset.sync;
  if (a === 'close') $('#sync').close();
  else if (a === 'remove') { const st = SyncStore.load(); delete st.token; st.blocked = false; st.lastErr = ''; SyncStore.save(st); renderSyncUI(); toast('Token removed from this phone'); }
  else if (a === 'save' || a === 'now') {
    const st = SyncStore.load();
    const tok = $('#synctoken').value.trim(), repo = $('#syncrepo').value.trim();
    if (a === 'save') {
      if (tok) st.token = tok;
      if (repo) st.repo = repo;
      if (!st.token) { toast('Paste the token first'); return; }
      st.blocked = false; st.lastErr = ''; SyncStore.save(st); $('#synctoken').value = '';
    } else { st.blocked = false; SyncStore.save(st); }
    syncRun(true);
  }
});
window.addEventListener('online', () => { syncRun(false); syncEdits(false); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { syncRun(false); syncEdits(false); } });


// ---------- Progress & PRs, Past Sessions, editing finished sessions (19 Dec 2026, tt-v17) ----------
// Read-only views over db.sessions (finished app sessions) and the Fitbod history (tt.fitbod.v1). Editing works on a draft
// copy; nothing is written until Save, which records session.editedAt and queues a cloud update of that session's own file.
let pgTab = 'prs';
let pgExercise = null;
let pgSession = null;   // app session id shown in Past Sessions detail
let pgSearch = '';
let pgFitbod = false;

function pgFinished() { return db.sessions.filter((s) => s && s.endedAt); }
function pgFindSession(id) { return db.sessions.find((s) => s.id === id) || null; }
function pgDayName(ds) { const [y, m, d] = ds.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-AU', { weekday: 'short', timeZone: 'UTC' }); }
function pgDur(s) { const sec = sessionElapsedSec(s); return s.startedAt && s.endedAt ? `${Math.round(sec / 60)} min` : '–'; }
function pgWorkSets(s) { return Object.values(s.sets || {}).filter((x) => x && x.doneAt && !x.warmup).length; }
function pgNoteCount(s) {
  let n = Object.values(s.sets || {}).filter((x) => x && x.userNote).length;
  for (const r of Object.values(s.blocks || {})) if (r && r.note) n++;
  return n;
}
function pgCondBlocks(s) {
  const w = s.planSnapshot || {};
  const out = [];
  for (const [bid, r] of Object.entries(s.blocks || {})) {
    if (!r || r.items) continue;
    const b = (w.blocks || []).find((x) => x.id === bid) || { id: bid, name: bid };
    if (b.type === 'mobility' || (r.warmupPrep && Object.keys(r).length === 1)) continue;
    out.push({ bid, b, r });
  }
  return out;
}
function pgBlockSummary(b, r) {
  const bits = [];
  const tot = r.totals || {};
  if (b.type === 'interval' && r.rounds && typeof r.rounds === 'object') {
    const ks = Object.keys(r.rounds).sort((a, c) => a - c);
    bits.push(`${ks.filter((k) => r.rounds[k].doneAt).length} of ${b.rounds || ks.length} rounds`);
    const cal = ks.map((k) => r.rounds[k].cal).filter((c) => c != null);
    if (cal.length) bits.push('per round cal ' + cal.join('/'));
  } else if (b.type === 'emom' && r.minutes) {
    bits.push(`${Object.values(r.minutes).filter((x) => x && x.doneAt).length} of ${b.minutes || '?'} min`);
  } else if (b.type === 'amrap') {
    bits.push(r.rounds != null || r.reps != null ? `${r.rounds || 0} rounds + ${r.reps || 0} reps` : 'no score');
  } else if (b.type === 'fortime' && r.timeSec != null) bits.push(`time ${fmtClock(r.timeSec)}`);
  if (r.doneAt) bits.push('done');
  if (tot.cal != null) bits.push(`total ${tot.cal} cal`);
  if (tot.distanceM != null) bits.push(`${tot.distanceM} m`);
  return bits.join(' · ') || 'logged';
}

// All logged sets of one exercise name, grouped by session, oldest first. Warm-ups are kept for display but flagged.
function pgLiftSessions(name, includeFitbod) {
  const out = [];
  for (const s of pgFinished()) {
    const sets = Object.entries(s.sets || {}).filter(([, x]) => x && x.exercise === name && (x.doneAt || x.weightKg != null || x.reps != null || x.durationSec != null))
      .map(([k, x]) => Object.assign({ key: k }, x));
    if (sets.length) out.push({ source: 'app', id: s.id, date: s.date, t: s.startedAt || s.date, sets: pgSortSets(sets) });
  }
  if (includeFitbod) {
    const names = fitbodNamesFor(name);
    for (const s of fitbodSessions()) {
      const sets = s.sets.filter((x) => names.includes(x.exercise));
      if (sets.length) out.push({ source: 'fitbod', id: s.id, date: s.date, t: s.start || s.date, sets });
    }
  }
  return out.sort((a, b) => String(a.t).localeCompare(String(b.t)));
}
function pgIdxOrder(k) { const i = String(k).split('|')[2] || ''; return i.startsWith('L') ? -100 + +i.slice(1) : +i; }
function pgSortSets(sets) { return sets.slice().sort((a, b) => pgIdxOrder(a.key) - pgIdxOrder(b.key)); }

function pgLiftNames(includeFitbod) {
  const m = new Map();
  const add = (name, warm) => { if (!name) return; const e = m.get(name) || { name, work: 0 }; if (!warm) e.work++; m.set(name, e); };
  for (const s of pgFinished()) for (const x of Object.values(s.sets || {})) if (x) add(x.exercise, x.warmup);
  if (includeFitbod) for (const s of fitbodSessions()) for (const x of s.sets) add(planNameForFitbod(x.exercise), x.warmup);
  return [...m.values()].sort((a, b) => b.work - a.work || a.name.localeCompare(b.name));
}
const PG_MAIN = ['Deadlift', 'Barbell Bench Press', 'Back Squat', 'Zercher Squat', 'Bent Over Barbell Row', 'Dumbbell Incline Bench Press', 'Behind the Neck Push Press'];

// PR stats for one lift. Warm-ups excluded. e1RM (Epley) only for sets of 12 reps or fewer.
function pgStats(sessions) {
  const st = { heaviest: null, e1: null, vol: null, reps: null, time: null, anyWeight: false, n: 0 };
  for (const ss of sessions) for (const x of ss.sets) {
    if (x.warmup || (ss.source === 'app' && !x.doneAt)) continue;
    st.n++;
    const w = +x.weightKg || 0, r = +x.reps || 0;
    if (w > 0) {
      st.anyWeight = true;
      if (!st.heaviest || w > st.heaviest.w) st.heaviest = { w, r, date: ss.date };
      if (r && r <= 12) { const e = w * (1 + r / 30); if (!st.e1 || e > st.e1.e) st.e1 = { e, w, r, date: ss.date }; }
      if (r) { const v = w * r; if (!st.vol || v > st.vol.v) st.vol = { v, w, r, date: ss.date }; }
    } else if (r && (!st.reps || r > st.reps.r)) st.reps = { r, date: ss.date };
    if (x.durationSec && (!st.time || x.durationSec > st.time.d)) st.time = { d: x.durationSec, date: ss.date };
  }
  return st;
}
function pgFmtD(ds) { const [, m, d] = ds.split('-'); return `${+d}/${+m}`; }

function pgChartSvg(sessions) {
  const pts = [];
  for (const ss of sessions) {
    let top = null, e1 = null, reps = null;
    for (const x of ss.sets) {
      if (x.warmup || (ss.source === 'app' && !x.doneAt)) continue;
      const w = +x.weightKg || 0, r = +x.reps || 0;
      if (w > 0) { if (top == null || w > top) top = w; if (r && r <= 12) { const e = w * (1 + r / 30); if (e1 == null || e > e1) e1 = e; } }
      else if (r && (reps == null || r > reps)) reps = r;
      else if (!r && x.durationSec && (reps == null)) reps = null;
      if (!w && !r && x.durationSec && (top == null)) { /* timed below */ }
    }
    let timed = null;
    for (const x of ss.sets) if (!x.warmup && x.durationSec && (timed == null || x.durationSec > timed)) timed = x.durationSec;
    pts.push({ date: ss.date, top, e1, reps, timed, src: ss.source });
  }
  const weighted = pts.some((p) => p.top != null);
  const series = weighted ? [{ key: 'top', label: 'Top set (kg)', cls: 'c1' }, { key: 'e1', label: 'Est. 1RM (kg)', cls: 'c2' }]
    : pts.some((p) => p.reps != null) ? [{ key: 'reps', label: 'Best set (reps)', cls: 'c1' }] : [{ key: 'timed', label: 'Best hold (s)', cls: 'c1' }];
  const use = pts.filter((p) => series.some((se) => p[se.key] != null));
  if (!use.length) return '<p class="muted small">No chart yet: no completed work sets for this lift.</p>';
  const W = 340, H = 190, L = 36, R = 10, T = 12, B = 28;
  const vals = use.flatMap((p) => series.map((se) => p[se.key]).filter((v) => v != null));
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (hi === lo) { lo -= 1; hi += 1; }
  const pad = (hi - lo) * 0.12; lo = Math.max(0, lo - pad); hi += pad;
  const xs = use.map((p) => Date.parse(p.date + 'T12:00:00'));
  const x0 = Math.min(...xs), x1 = Math.max(...xs);
  const X = (t) => x1 === x0 ? (L + (W - L - R) / 2) : L + (t - x0) / (x1 - x0) * (W - L - R);
  const Y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  let g = '';
  for (let i = 0; i <= 3; i++) { const v = lo + (hi - lo) * i / 3, y = Y(v); g += `<line x1="${L}" x2="${W - R}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" class="grid"/><text x="${L - 4}" y="${(y + 4).toFixed(1)}" text-anchor="end" class="ax">${Math.round(v * 10) / 10}</text>`; }
  for (const se of series) {
    const pp = use.map((p, i) => p[se.key] != null ? [X(xs[i]), Y(p[se.key])] : null).filter(Boolean);
    if (pp.length > 1) g += `<polyline class="ln ${se.cls}" points="${pp.map((q) => q.map((n) => n.toFixed(1)).join(',')).join(' ')}"/>`;
    g += pp.map((q) => `<circle class="pt ${se.cls}" cx="${q[0].toFixed(1)}" cy="${q[1].toFixed(1)}" r="3.5"/>`).join('');
  }
  const lab = (i) => `<text x="${X(xs[i]).toFixed(1)}" y="${H - 8}" text-anchor="${i === 0 ? 'start' : i === use.length - 1 ? 'end' : 'middle'}" class="ax">${pgFmtD(use[i].date)}</text>`;
  g += lab(0); if (use.length > 2) g += lab(Math.floor((use.length - 1) / 2)); if (use.length > 1) g += lab(use.length - 1);
  const legend = series.map((se) => `<span class="lg ${se.cls}">● ${se.label}</span>`).join(' ');
  return `<svg class="pgchart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Trend chart">${g}</svg><div class="pglegend">${legend}</div>`;
}

function pgSetText(x) {
  const parts = [];
  if (x.durationSec != null && x.reps == null) parts.push(`${x.durationSec} s`);
  else { parts.push(x.weightKg ? `${fmtKg(x.weightKg)} kg` : 'BW'); if (x.reps != null) parts.push(`${x.reps}`); }
  return parts.join(' × ');
}

function pgWeeksHtml() {
  const weeks = new Map();
  const monday = (ds) => { const d = new Date(ds + 'T12:00:00'); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return localDateStr(d); };
  for (const s of pgFinished()) { const k = monday(s.date); const w = weeks.get(k) || { n: 0, sets: 0 }; w.n++; w.sets += pgWorkSets(s); weeks.set(k, w); }
  const keys = [...weeks.keys()].sort().reverse().slice(0, 6);
  if (!keys.length) return '';
  return `<div class="pgcard"><h3>Recent weeks</h3><table class="pgweeks"><tr><th>Week of</th><th>Sessions</th><th>Work sets</th></tr>
    ${keys.map((k) => `<tr><td>${esc(fmtDayLabel(k).replace(/,? \d{4}$/, ''))}</td><td>${weeks.get(k).n}</td><td>${weeks.get(k).sets}</td></tr>`).join('')}</table></div>`;
}

function pgPrsHtml() {
  const incFb = pgFitbod;
  const names = pgLiftNames(incFb);
  if (!names.length) return '<p class="muted">No logged sets yet.</p>';
  if (!pgExercise || !names.some((n) => n.name === pgExercise)) pgExercise = (PG_MAIN.find((m) => names.some((n) => n.name === m)) || names[0].name);
  const q = pgSearch.trim().toLowerCase();
  const shown = q ? names.filter((n) => n.name.toLowerCase().includes(q)) : names;
  const chips = [...new Set([...PG_MAIN.filter((m) => names.some((n) => n.name === m)), ...names.slice(0, 8).map((n) => n.name)])];
  const sess = pgLiftSessions(pgExercise, incFb);
  const st = pgStats(sess);
  const pr = (label, val, sub) => `<div class="pr"><div class="muted small">${label}</div><div class="prv">${val}</div><div class="muted small">${sub || ''}</div></div>`;
  let prs = '';
  if (st.anyWeight) {
    prs = pr('Heaviest', st.heaviest ? `${fmtKg(st.heaviest.w)} kg` : '–', st.heaviest ? `${st.heaviest.r ? '× ' + st.heaviest.r + ' · ' : ''}${pgFmtD(st.heaviest.date)}` : '')
      + pr('Best est. 1RM', st.e1 ? `${Math.round(st.e1.e * 10) / 10} kg` : '–', st.e1 ? `${fmtKg(st.e1.w)}×${st.e1.r} · ${pgFmtD(st.e1.date)}` : 'needs ≤ 12 reps')
      + pr('Best set volume', st.vol ? `${Math.round(st.vol.v)} kg` : '–', st.vol ? `${fmtKg(st.vol.w)}×${st.vol.r} · ${pgFmtD(st.vol.date)}` : '');
  } else if (st.reps) {
    prs = pr('Best set', `${st.reps.r} reps`, `bodyweight · ${pgFmtD(st.reps.date)}`);
  } else if (st.time) {
    prs = pr('Longest hold', `${st.time.d} s`, pgFmtD(st.time.date));
  } else prs = '<p class="muted small">No completed work sets yet.</p>';
  const list = sess.slice().reverse().map((ss) => `<div class="hgroup"><div class="hdate">${esc(fmtDayLabel(ss.date))}${ss.source === 'fitbod' ? ' <span class="muted small">Fitbod</span>' : ''}</div>
      ${ss.sets.map((x) => `<div class="hset ${x.warmup ? 'wu' : ''}">${esc(pgSetText(x))}${x.warmup ? ' (warm-up)' : ''}${ss.source === 'app' && !x.doneAt ? ' <span class="muted small">not ticked</span>' : ''}${x.userNote ? ` <span class="pgnote">📝 ${esc(x.userNote)}</span>` : ''}${x.note && ss.source === 'fitbod' ? ` <span class="muted small">· ${esc(x.note)}</span>` : ''}</div>`).join('')}</div>`).join('');
  return `<div class="pgcard">
      <input id="pgsearch" class="pgsearch" type="search" placeholder="Search exercises" value="${esc(pgSearch)}" autocomplete="off">
      <div class="pgchips">${(q ? shown.map((n) => n.name) : chips).map((n) => `<button class="pgchip ${n === pgExercise ? 'sel' : ''}" data-pg="lift" data-name="${esc(n)}">${esc(n)}</button>`).join('') || '<span class="muted small">No match</span>'}</div>
      <label class="pgfb"><input type="checkbox" id="pgfitbod" ${incFb ? 'checked' : ''}> Include Fitbod history</label>
    </div>
    <div class="pgcard"><h3>${esc(pgExercise)}</h3><div class="prs">${prs}</div>${pgChartSvg(sess)}<div class="muted small">Warm-up sets are not counted in PRs.</div></div>
    <div class="pgcard"><h3>Sessions</h3>${list || '<p class="muted small">None</p>'}</div>
    ${pgWeeksHtml()}`;
}

function pgSyncBadge(s) {
  const st = syncEditState(s);
  if (!st) return '';
  if (st === 'synced') return '<span class="syncpill ok">Synced</span>';
  if (st === 'pending') return '<span class="syncpill">Syncing…</span>';
  return `<span class="syncpill err">Sync failed — saved locally</span> <button class="retrybtn" data-pg="retry" data-id="${esc(s.id)}">Retry sync</button>`;
}

function pgPastHtml() {
  if (pgSession) return pgSessionDetailHtml(pgSession);
  const all = pgFinished().slice().sort((a, b) => String(b.startedAt || b.date).localeCompare(String(a.startedAt || a.date)));
  if (!all.length) return '<p class="muted">No finished sessions yet.</p>';
  return `<p class="muted small">${all.length} finished session${all.length > 1 ? 's' : ''} · the older Fitbod history is in ⋯ → History</p>` + all.map((s) => {
    const cond = pgCondBlocks(s).map((c) => c.b.name).join(', ');
    const notes = pgNoteCount(s);
    return `<button class="hitem pgsess" data-pg="session" data-id="${esc(s.id)}"><div><b>${esc(fmtDayLabel(s.date))}</b> <span class="muted small">${esc(pgDayName(s.date))} · ${esc(s.workoutTitle || s.workoutId)}</span> ${s.editedAt ? '<span class="editedtag">edited</span>' : ''}</div>
      <div class="muted small">${pgDur(s)} · ${pgWorkSets(s)} work sets${warmupSummaryText(s) ? ' · ' + esc(warmupSummaryText(s)) : ''}${cond ? ' · ' + esc(cond) : ''}${notes ? ` · ${notes} note${notes > 1 ? 's' : ''}` : ''}</div>${checkinHtml(s.checkin, 'small muted')}${pgSyncBadge(s) ? `<div class="small">${pgSyncBadge(s)}</div>` : ''}</button>`;
  }).join('');
}

function pgSessionBlocks(s) { return ((s.planSnapshot && s.planSnapshot.blocks) || []).slice(); }
// Sets of one exercise in a session, in plan order (lead warm-ups, then set index). Includes added sets.
function pgExerciseSets(s, blockId, exId) {
  return pgSortSets(Object.entries(s.sets || {}).filter(([k, x]) => x && k.split('|')[0] === blockId && k.split('|')[1] === exId).map(([k, x]) => Object.assign({ key: k }, x)));
}
function pgSessionDetailHtml(id) {
  const s = pgFindSession(id);
  if (!s) return '<button class="back" data-pg="back">‹ Past sessions</button><p class="muted">Session not found.</p>';
  const blocks = pgSessionBlocks(s);
  const seen = new Set();
  let html = `<button class="back" data-pg="back">‹ Past sessions</button>
    <h3>${esc(fmtDayLabel(s.date))} · ${esc(s.workoutTitle || '')}</h3>
    <div class="muted small">${pgDur(s)} · ${pgWorkSets(s)} work sets · started ${esc(hhmm(s.startedAt))} · ended ${esc(hhmm(s.endedAt))}${s.editedAt ? ' · edited ' + esc(s.editedAt.slice(0, 16).replace('T', ' ')) : ''}</div>
    ${checkinHtml(s.checkin, 'small')}
    ${warmupChecklistHtml(s)}
    <div class="pgactions"><button class="primary" data-pg="edit" data-id="${esc(s.id)}">✎ Edit session</button>${pgSyncBadge(s)}</div>`;
  const exSection = (b, ex) => {
    const sets = pgExerciseSets(s, b.id, ex.id);
    sets.forEach((x) => seen.add(x.key));
    if (!sets.length) return '';
    let wn = 0, n = 0;
    const tag = ex.swappedFrom ? ` <span class="muted small">(swapped from ${esc(ex.swappedFrom)})</span>` : (b.sessionAdded ? ' <span class="addedbadge">Added</span>' : '');
    return `<div class="hgroup"><div class="hname">${esc(ex.name)}${tag}</div>${sets.map((x) => {
      const lead = String(x.key).split('|')[2].startsWith('L');
      const lab = x.warmup || lead ? `W${++wn}` : `${++n}`;
      return `<div class="hset ${x.warmup ? 'wu' : ''} ${x.doneAt ? '' : 'notdone'}"><span class="sn">${lab}</span> ${esc(pgSetText(x))}${x.warmup ? ' (warm-up)' : ''}${x.doneAt ? '' : ' · not ticked'}${x.added ? ' · added' : ''}${x.userNote ? `<div class="pgnote">📝 ${esc(x.userNote)}</div>` : ''}</div>`;
    }).join('')}</div>`;
  };
  const ordered = blocks.length ? blocks : [];
  for (const b of ordered) {
    if (b.type === 'mobility') {
      const items = (s.blocks[b.id] || {}).items || {};
      const nd = Object.values(items).filter((x) => x && x.doneAt).length;
      html += `<div class="hgroup"><div class="hname">${esc(b.name)}</div><div class="muted small">${nd} of ${(b.items || []).length} moves done</div></div>`;
      continue;
    }
    if (b.type === 'strength' || b.type === 'superset') { for (const ex of blockExercises(b)) html += exSection(b, ex); continue; }
    const r = s.blocks[b.id];
    if (!r) { html += `<div class="hgroup"><div class="hname">${esc(b.name)}</div><div class="muted small">not logged</div></div>`; continue; }
    html += `<div class="hgroup"><div class="hname">${esc(b.name)}</div><div class="hset">${esc(pgBlockSummary(b, r))}</div>${pgCondDetail(b, r)}${r.note ? `<div class="pgnote">📝 ${esc(r.note)}</div>` : ''}</div>`;
  }
  // sets that don't belong to a plan block (shouldn't happen, but never hide logged data)
  const rest = Object.entries(s.sets || {}).filter(([k]) => !seen.has(k));
  if (rest.length) html += `<div class="hgroup"><div class="hname">Other sets</div>${rest.map(([, x]) => `<div class="hset">${esc(x.exercise || '')} ${esc(pgSetText(x))}</div>`).join('')}</div>`;
  return html;
}
function pgCondDetail(b, r) {
  let out = '';
  if (r.rounds && typeof r.rounds === 'object') out += `<div class="muted small">${Object.keys(r.rounds).sort((a, c) => a - c).map((k) => `Rd ${k}${r.rounds[k].cal != null ? ': ' + r.rounds[k].cal + ' cal' : ''}${r.rounds[k].doneAt ? ' ✓' : ''}`).join(' · ')}</div>`;
  return out;
}

function renderProgress() {
  const body = $('#progressbody');
  $('#progresstabs').classList.toggle('hidden', !!pgSession);
  $('#progresstabs').querySelectorAll('button').forEach((b) => b.classList.toggle('sel', b.dataset.tab === pgTab));
  body.innerHTML = pgSession ? pgSessionDetailHtml(pgSession) : pgTab === 'prs' ? pgPrsHtml() : pgTab === 'warmups' ? pgWarmupsHtml() : pgPastHtml();
}
function openProgress(tab, sessionId) {
  pgTab = tab || 'prs'; pgSession = sessionId || null; pgSearch = '';
  renderProgress();
  const d = $('#progress'); if (!d.open) d.showModal();
  $('#progressbody').scrollTop = 0;
}
function refreshProgressIfOpen() { if ($('#progress').open && !$('#editdlg').open) renderProgress(); }

$('#viewnav').addEventListener('click', (e) => { const b = e.target.closest('[data-view]'); if (b && b.dataset.view === 'progress') openProgress('prs'); });
$('#progress').addEventListener('click', (e) => {
  const rb = e.target.closest('[data-pg="retry"]'); if (rb) { e.stopPropagation(); syncEdits(true, rb.dataset.id); return; }
  const t = e.target.closest('[data-pg]'); if (!t) return;
  const a = t.dataset.pg;
  if (a === 'close') $('#progress').close();
  else if (a === 'tab') { pgTab = t.dataset.tab; pgSession = null; renderProgress(); $('#progressbody').scrollTop = 0; }
  else if (a === 'lift') { pgExercise = t.dataset.name; renderProgress(); }
  else if (a === 'session') { pgSession = t.dataset.id; renderProgress(); $('#progressbody').scrollTop = 0; }
  else if (a === 'back') { pgSession = null; renderProgress(); }
  else if (a === 'edit') openEditor(t.dataset.id);
});
$('#progress').addEventListener('input', (e) => {
  if (e.target.id === 'pgsearch') { pgSearch = e.target.value; const pos = e.target.selectionStart; renderProgress(); const i = $('#pgsearch'); if (i) { i.focus(); try { i.setSelectionRange(pos, pos); } catch {} } }
});
$('#progress').addEventListener('change', (e) => { if (e.target.id === 'pgfitbod') { pgFitbod = e.target.checked; renderProgress(); const c = $('#pgfitbod'); } });

// ---------- edit a finished session ----------
let edDraft = null, edId = null;
function openEditor(id) {
  const s = pgFindSession(id); if (!s || !s.endedAt) return;
  edId = id; edDraft = JSON.parse(JSON.stringify(s));
  const snap = edDraft.warmupChecklist;
  if (snap && Array.isArray(snap.items)) {
    for (const it of snap.items) {
      if (!it.blockId) continue;
      const blk = (edDraft.blocks[it.blockId] ||= {});
      if (Array.isArray(it.sets) && it.sets.length) {
        const bag = (blk.warmupSets ||= {});
        if (!bag[it.index] && !bag[String(it.index)]) bag[it.index] = it.sets.map((st) => ({ weightKg: st.weightKg ?? null, reps: st.reps ?? null, doneAt: st.doneAt || null }));
      }
      if (!it.done) continue;
      const doneP = (blk.warmupPrep ||= {});
      if (!doneP[it.index] && !doneP[String(it.index)]) doneP[it.index] = it.doneAt || isoLocal(Date.now());
    }
  }
  renderEditor();
  $('#editdlg').showModal();
  $('#editbody').scrollTop = 0;
}
function edNum(v, int) { if (v === '' || v == null) return null; const n = +v; if (!Number.isFinite(n) || n < 0) return null; return int ? Math.round(n) : Math.round(n * 100) / 100; }
function edSetRow(x, label) {
  const k = esc(x.key);
  const timed = x.durationSec != null && x.reps == null;
  const f = (field, val, ph, mode) => `<input class="edin" type="number" inputmode="${mode}" step="any" min="0" data-ed="set" data-key="${k}" data-field="${field}" value="${val ?? ''}" placeholder="${ph}" aria-label="${ph}">`;
  return `<div class="edrow ${x.warmup ? 'wu' : ''}"><div class="n ${x.warmup ? 'w' : ''}">${label}</div>
    ${timed ? f('durationSec', x.durationSec, 'sec', 'numeric') + '<span class="muted small">sec</span>' : f('weightKg', x.weightKg, 'kg', 'decimal') + '<span class="muted small">kg ×</span>' + f('reps', x.reps, 'reps', 'numeric')}
    <button class="done ${x.doneAt ? 'on' : ''}" data-ed="tick" data-key="${k}" aria-label="Done">${x.doneAt ? '✓' : ''}</button>
    <button class="rmbtn" data-ed="remove" data-key="${k}" aria-label="Remove set">✕</button></div>
    <div class="ednote"><input class="edin wide" type="text" maxlength="500" data-ed="set" data-key="${k}" data-field="userNote" value="${esc(x.userNote || '')}" placeholder="Note (optional)"></div>`;
}
function renderEditor() {
  const s = edDraft; if (!s) return;
  $('#edittitle').textContent = `Edit · ${fmtDayLabel(s.date)}`;
  let html = `<p class="muted small">${esc(s.workoutTitle || '')}. Changes are only saved when you tap Save edits. Unticking a set keeps it but marks it not done.</p>`;
  html += `<div class="hgroup edgrp checkin"><div class="hname">Check-in</div>${checkinFormHtml(s.checkin, 'edit')}</div>`;
  html += warmupChecklistHtml(s, { edit: true });
  const seen = new Set();
  for (const b of pgSessionBlocks(s)) {
    if (b.type === 'mobility') continue;
    if (b.type === 'strength' || b.type === 'superset') {
      for (const ex of blockExercises(b)) {
        const sets = pgExerciseSets(s, b.id, ex.id); sets.forEach((x) => seen.add(x.key));
        let wn = 0, n = 0;
        html += `<div class="hgroup edgrp"><div class="hname">${esc(ex.name)}</div>${sets.map((x) => edSetRow(x, (x.warmup || String(x.key).split('|')[2].startsWith('L')) ? `W${++wn}` : `${++n}`)).join('')}
          <button class="addbtn" data-ed="add" data-block="${esc(b.id)}" data-ex="${esc(ex.id)}">+ Add missed set</button></div>`;
      }
      continue;
    }
    html += edCondHtml(b, s.blocks[b.id] || {});
  }
  $('#editbody').innerHTML = html;
}
function edCondHtml(b, r) {
  const bid = esc(b.id), tot = r.totals || {};
  const f = (field, label, val, unit) => `<label class="blkf"><span>${label}</span><input type="number" inputmode="decimal" step="any" min="0" data-ed="blk" data-block="${bid}" data-field="${field}" value="${val ?? ''}" placeholder="–"><small>${unit}</small></label>`;
  let fields = '';
  if (b.type === 'amrap') fields = f('rounds', 'Rounds', r.rounds, 'rounds') + f('reps', 'Extra reps', r.reps, 'reps');
  else if (b.type === 'fortime') fields = `<label class="blkf"><span>Time</span><input type="text" inputmode="numeric" data-ed="time" data-block="${bid}" value="${r.timeSec != null ? fmtClock(r.timeSec) : ''}" placeholder="m:ss"><small>m:ss</small></label>`;
  else fields = f('cal', 'Total calories', tot.cal, 'cal') + f('distanceM', 'Total distance', tot.distanceM, 'm');
  let per = '';
  if (b.type === 'interval') {
    const rounds = r.rounds && typeof r.rounds === 'object' ? r.rounds : {};
    const n = Math.max(b.rounds || 0, ...Object.keys(rounds).map((k) => +k || 0));
    per = Array.from({ length: n }, (_, i) => `<div class="rnd"><div class="lbl">Rd ${i + 1}</div><label class="blkf slim"><input type="number" inputmode="decimal" step="any" min="0" data-ed="rnd" data-block="${bid}" data-rnd="${i + 1}" value="${rounds[i + 1]?.cal ?? ''}" placeholder="cal"><small>cal</small></label></div>`).join('');
  }
  return `<div class="hgroup edgrp"><div class="ss-label">Conditioning</div><div class="hname">${esc(b.name)}</div><div class="blkfields">${fields}</div>${per ? `<div class="rounds">${per}</div>` : ''}
    <input class="edin wide" type="text" maxlength="500" data-ed="bnote" data-block="${bid}" value="${esc(r.note || '')}" placeholder="Block note (optional)"></div>`;
}
function edAddSet(blockId, exId) {
  const s = edDraft;
  const b = pgSessionBlocks(s).find((x) => x.id === blockId); const ex = b && blockExercises(b).find((x) => x.id === exId); if (!ex) return;
  const mine = pgExerciseSets(s, blockId, exId);
  let max = -1; for (const x of mine) { const i = String(x.key).split('|')[2]; if (!i.startsWith('L')) max = Math.max(max, +i); }
  const idx = Math.max(max, ex.sets.length - 1) + 1;
  const lastWork = mine.filter((x) => !x.warmup).pop() || mine[mine.length - 1] || {};
  const planLast = ex.sets.filter((p) => !p.warmup).pop() || {};
  const key = setKey(blockId, exId, idx);
  s.sets[key] = { weightKg: lastWork.weightKg ?? planLast.weightKg ?? null, reps: lastWork.reps ?? planLast.reps ?? null, durationSec: lastWork.durationSec ?? planLast.durationSec ?? null,
    blockId, exerciseId: exId, exercise: ex.name, idx, warmup: false,
    target: { weightKg: planLast.weightKg ?? null, reps: planLast.reps ?? null, repsMax: planLast.repsMax ?? null, durationSec: planLast.durationSec ?? null },
    note: '', doneAt: isoLocal(Date.now()), added: true };
  renderEditor();
  const el = $(`#editbody [data-ed="set"][data-key="${CSS.escape(key)}"]`); if (el) el.closest('.edrow').scrollIntoView({ block: 'center' });
}
$('#editbody').addEventListener('click', (e) => {
  const t = e.target.closest('[data-ed]'); if (!t || !edDraft) return;
  const a = t.dataset.ed;
  if (a === 'tick') { const x = edDraft.sets[t.dataset.key]; if (!x) return; if (x.doneAt) delete x.doneAt; else x.doneAt = isoLocal(Date.now()); renderEditor(); }
  else if (a === 'wu') {
    const doneP = ((edDraft.blocks[t.dataset.block] ||= {}).warmupPrep ||= {});
    const i = t.dataset.i;
    if (doneP[i]) delete doneP[i]; else doneP[i] = isoLocal(Date.now());
    snapshotWarmupChecklist(edDraft);
    renderEditor();
  } else if (a === 'wuset') {
    const rec = ensureWarmupSet(edDraft, t.dataset.block, +t.dataset.i, +t.dataset.n);
    if (rec.doneAt) delete rec.doneAt; else rec.doneAt = isoLocal(Date.now());
    syncWarmupPrepFromSets(edDraft, t.dataset.block, +t.dataset.i);
    snapshotWarmupChecklist(edDraft);
    renderEditor();
  }
  else if (a === 'remove') {
    const x = edDraft.sets[t.dataset.key]; if (!x) return;
    if (confirm(`Remove this ${x.exercise || ''} set (${pgSetText(x)})?`)) { delete edDraft.sets[t.dataset.key]; renderEditor(); }
  } else if (a === 'add') edAddSet(t.dataset.block, t.dataset.ex);
});
$('#editbody').addEventListener('click', (e) => {
  const chip = e.target.closest('[data-ci="edit"]'); if (!chip || !edDraft) return;
  const noteEl = $('#editbody [data-cinote="edit"]'); if (noteEl) edDraft.checkin = Object.assign({}, edDraft.checkin, noteEl.value.trim() ? { note: noteEl.value } : {});
  if (noteEl && !noteEl.value.trim() && edDraft.checkin) delete edDraft.checkin.note;
  const c = checkinTap(Object.assign({}, edDraft.checkin || {}), chip.dataset.cikind, chip.dataset.cival);
  if (Object.keys(c).length) edDraft.checkin = c; else delete edDraft.checkin;
  const grp = chip.closest('.checkin'); grp.outerHTML = `<div class="hgroup edgrp checkin"><div class="hname">Check-in</div>${checkinFormHtml(edDraft.checkin, 'edit')}</div>`;
});
$('#editbody').addEventListener('input', (e) => { // draft only; no re-render so the keyboard stays up
  if (e.target.matches('[data-cinote="edit"]') && edDraft) {
    const c = Object.assign({}, edDraft.checkin || {});
    if (e.target.value.trim()) c.note = e.target.value; else delete c.note;
    if (Object.keys(c).length) edDraft.checkin = c; else delete edDraft.checkin;
    return;
  }
  const t = e.target.closest('[data-ed]'); if (!t || !edDraft) return;
  const a = t.dataset.ed, r = () => (edDraft.blocks[t.dataset.block] ||= {});
  if (a === 'set') {
    const x = edDraft.sets[t.dataset.key]; if (!x) return;
    if (t.dataset.field === 'userNote') { const v = t.value.trim(); if (v) x.userNote = t.value.trim(); else delete x.userNote; }
    else x[t.dataset.field] = edNum(t.value, t.dataset.field !== 'weightKg');
  } else if (a === 'bnote') { const v = t.value.trim(); if (v) r().note = v; else delete r().note; }
  else if (a === 'rnd') {
    const rr = r(); const rounds = (rr.rounds && typeof rr.rounds === 'object') ? rr.rounds : (rr.rounds = {});
    const v = edNum(t.value); const x = (rounds[t.dataset.rnd] ||= {});
    if (v == null) delete x.cal; else x.cal = v;
    if (!Object.keys(x).length) delete rounds[t.dataset.rnd];
  } else if (a === 'time') {
    const m = t.value.trim().match(/^(\d+):(\d{1,2})$/), sec = m ? +m[1] * 60 + +m[2] : (t.value.trim() === '' ? null : Math.round(+t.value));
    if (sec == null || !Number.isFinite(sec)) delete r().timeSec; else r().timeSec = sec;
  } else if (a === 'wufield') {
    const rec = ensureWarmupSet(edDraft, t.dataset.block, +t.dataset.i, +t.dataset.n);
    rec[t.dataset.field] = edNum(t.value, t.dataset.field !== 'weightKg');
    snapshotWarmupChecklist(edDraft);
  } else if (a === 'blk') {
    const rr = r(), v = edNum(t.value), fld = t.dataset.field;
    if (fld === 'rounds' || fld === 'reps') { if (v == null) delete rr[fld]; else rr[fld] = v; }
    else { const tot = (rr.totals ||= {}); if (v == null) delete tot[fld]; else tot[fld] = v; if (!Object.keys(tot).length) delete rr.totals; }
  }
});
$('#editdlg').addEventListener('click', (e) => {
  const t = e.target.closest('[data-ed]'); if (!t) return;
  if (t.dataset.ed === 'cancel') { edDraft = null; edId = null; $('#editdlg').close(); return; }
  if (t.dataset.ed !== 'save' || !edDraft) return;
  const i = db.sessions.findIndex((s) => s.id === edId); if (i < 0) { $('#editdlg').close(); return; }
  const before = JSON.stringify(Object.assign({}, db.sessions[i], { editedAt: undefined }));
  const after = JSON.stringify(Object.assign({}, edDraft, { editedAt: undefined }));
  if (before !== after) {
    const ci = checkinClean(edDraft.checkin); if (ci) edDraft.checkin = ci; else delete edDraft.checkin;
    snapshotWarmupChecklist(edDraft);
    edDraft.editedAt = isoLocal(Date.now());
    db.sessions[i] = edDraft; save();
    queueEditSync(edDraft);
  }
  edDraft = null; edId = null; $('#editdlg').close();
  render(); refreshProgressIfOpen();
  if (before !== after) toast('Edits saved');
});
$('#editdlg').addEventListener('cancel', () => { edDraft = null; edId = null; });

// Edit button on the finished-session summary (right after finishing)
function summaryEditHtml(s) { return `<div class="pgactions"><button class="big secondary" data-pg="editfinished" data-id="${esc(s.id)}">✎ Edit session</button>${pgSyncBadge(s)}</div>`; }
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-pg="editfinished"]'); if (b) { openEditor(b.dataset.id); return; }
  const r = e.target.closest('#main [data-pg="retry"]'); if (r) syncEdits(true, r.dataset.id);
});

// ---------- cloud update of an edited session (only that session's own file) ----------
// tt.sync.v1 gains optional maps: edits {id: editedAt still to upload}, syncedEdits {id: editedAt uploaded}, editErr {id: message}.
function queueEditSync(s) {
  const st = SyncStore.load();
  if ((st.sent || {})[s.id]) { st.edits = st.edits || {}; st.edits[s.id] = s.editedAt; if (st.editErr) delete st.editErr[s.id]; SyncStore.save(st); syncEdits(false); }
  else syncRun(false); // not sent yet: the normal create-only sync will send the edited version
}
function syncEditState(s) {
  if (!s.editedAt) return null;
  const st = SyncStore.load();
  if (!st.token) return 'failed';
  if ((st.editErr || {})[s.id]) return 'failed';
  if ((st.edits || {})[s.id]) return 'pending';
  if (!(st.sent || {})[s.id]) return syncPending().some((x) => x.id === s.id) ? 'pending' : 'synced';
  return 'synced';
}
let editSyncBusy = false;
async function syncEdits(manual, onlyId) {
  const st0 = SyncStore.load();
  if (!st0.token || editSyncBusy) { if (manual && !st0.token) toast('Cloud sync is not set up'); refreshAll(); return; }
  editSyncBusy = true;
  try {
    const st = SyncStore.load();
    if (manual && onlyId && !(st.edits || {})[onlyId]) { const s = pgFindSession(onlyId); if (s && s.editedAt && (st.sent || {})[s.id]) { st.edits = st.edits || {}; st.edits[s.id] = s.editedAt; SyncStore.save(st); } }
    for (const id of Object.keys(SyncStore.load().edits || {})) {
      if (onlyId && id !== onlyId) continue;
      const s = pgFindSession(id);
      const cur = SyncStore.load();
      if (!s) { delete cur.edits[id]; SyncStore.save(cur); continue; }
      const repo = cur.repo || SYNC_REPO;
      const path = syncPath(s); // sessions/<date>_<workout>_<id>.json: this session's own file only
      const url = `https://api.github.com/repos/${repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}`;
      const headers = { Authorization: `Bearer ${cur.token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
      const rows = exportRows().filter((r) => r.session_id === s.id);
      const day = String(s.workoutTitle || s.workoutId || '').trim();
      let ok = false, err = '';
      try {
        for (let attempt = 0; attempt < 2 && !ok; attempt++) {
          const g = await fetch(url, { headers, cache: 'no-store' });
          let sha;
          if (g.status === 200) sha = (await g.json()).sha;
          else if (g.status !== 404) { err = `GitHub GET ${g.status}`; if (g.status === 401 || g.status === 403) break; continue; }
          const body = { message: `Update session ${s.date} ${day} (${s.id})`, content: toB64(JSON.stringify(syncPayload(s, rows))) };
          if (sha) body.sha = sha; // update the existing file; without sha GitHub only creates a missing file
          const p = await fetch(url, { method: 'PUT', headers: Object.assign({ 'Content-Type': 'application/json' }, headers), body: JSON.stringify(body) });
          if (p.status === 200 || p.status === 201) ok = true;
          else { err = `GitHub PUT ${p.status}`; if (p.status !== 409 && p.status !== 422) break; }
        }
      } catch { err = 'offline'; }
      const after = SyncStore.load();
      after.edits = after.edits || {}; after.editErr = after.editErr || {}; after.syncedEdits = after.syncedEdits || {};
      if (ok) { after.syncedEdits[id] = s.editedAt; if (after.edits[id] === s.editedAt || !pgFindSession(id)) delete after.edits[id]; delete after.editErr[id]; after.lastOk = isoLocal(Date.now()); }
      else if (err !== 'offline') after.editErr[id] = err; // stays queued; retried on open / online / every minute, or Retry sync
      SyncStore.save(after);
    }
    if (manual) { const left = Object.keys(SyncStore.load().edits || {}).length; toast(left ? 'Sync failed — saved locally' : 'Synced'); }
  } finally { editSyncBusy = false; refreshAll(); renderSyncUI(); }
}
function refreshAll() { try { render(); } catch {} refreshProgressIfOpen(); }


// ---------- v18: per-exercise rest presets, mid-workout swap/add, in-app plan editor & block import (19 Dec 2026) ----------
const RestStore = {
  KEY: 'tt.rest.v1',
  load() { try { return JSON.parse(localStorage.getItem(this.KEY)) || {}; } catch { return {}; } },
  save(o) { localStorage.setItem(this.KEY, JSON.stringify(o)); },
};
const PlanStore = {
  KEY: 'tt.plan.v1',
  load() { try { return JSON.parse(localStorage.getItem(this.KEY)) || null; } catch { return null; } },
  save(p) { localStorage.setItem(this.KEY, JSON.stringify(p)); },
  clear() { try { localStorage.removeItem(this.KEY); } catch {} },
};
let defaultPlan = null;

function activeWorkout(workoutId, sess) {
  if (sess && sess.planSnapshot) return sess.planSnapshot;
  return workoutId ? workoutById(workoutId) : null;
}

// Smart rest defaults (if not explicitly set by user or plan): 180s compounds, 60s core/calves/holds, 90s accessories.
function smartRestDefault(ex) {
  const n = String(ex?.name || '');
  if (ex?.metric === 'time' || /plank|side bridge|dead bug|crunch|calf|hanging leg|inverted hang|front lever|scapula/i.test(n)) return 60;
  if (/deadlift|squat|barbell bench|push press|bent over barbell row|leg press|hip thrust|romanian deadlift/i.test(n)) return 180;
  return 90;
}
function planRestSec(block, ex) {
  if (ex && ex.restSec != null) return ex.restSec;
  if (block && block.restSec != null) return block.restSec;
  return smartRestDefault(ex);
}
function exerciseRestSec(block, ex) {
  const saved = RestStore.load();
  if (ex && saved[ex.name] != null) return saved[ex.name];
  return planRestSec(block, ex);
}

// Rest preset dialog
let restCtx = null;
function openRestDialog(blockId, exId, exName) {
  const w = activeWorkout(viewWorkoutId, currentFor(viewWorkoutId));
  const b = w && w.blocks.find((x) => x.id === blockId);
  const ex = b && blockExercises(b).find((x) => x.id === exId);
  const name = ex ? ex.name : exName;
  const defSec = planRestSec(b, ex || { name });
  const cur = exerciseRestSec(b, ex || { name });
  restCtx = { name, defSec };
  $('#resttitle').textContent = `Rest · ${name}`;
  $('#restsub').textContent = `Default: ${defSec ? fmtClock(defSec) : 'off'}. Saved for future sessions.`;
  $('#restcustom').value = cur;
  $('#restauto').checked = db.settings.autoRest !== false;
  $('#restpills').querySelectorAll('button').forEach((btn) => btn.classList.toggle('sel', +btn.dataset.rsec === cur));
  $('#restdlg').showModal();
}
function saveRestPreset(sec) {
  if (!restCtx) return;
  const v = Math.max(0, Math.min(600, Math.round(+sec || 0)));
  const all = RestStore.load();
  all[restCtx.name] = v;
  RestStore.save(all);
  $('#restdlg').close();
  render();
  toast(v ? `Rest set to ${fmtClock(v)} for ${restCtx.name}` : `Rest timer off for ${restCtx.name}`);
}
$('#restdlg').addEventListener('click', (e) => {
  const pill = e.target.closest('[data-rsec]');
  if (pill) { saveRestPreset(+pill.dataset.rsec); return; }
  const b = e.target.closest('[data-rest]'); if (!b) return;
  const a = b.dataset.rest;
  if (a === 'close') $('#restdlg').close();
  else if (a === 'save') saveRestPreset($('#restcustom').value);
  else if (a === 'reset' && restCtx) {
    const all = RestStore.load(); delete all[restCtx.name]; RestStore.save(all);
    $('#restdlg').close(); render(); toast('Reset to default rest');
  }
});
$('#restauto').addEventListener('change', (e) => {
  db.settings.autoRest = !!e.target.checked; save();
  const el = $('#autoreststate'); if (el) el.textContent = db.settings.autoRest ? 'on' : 'off';
});

// ---------- Mid-workout exercise swap & add (session-only) ----------
const SWAP_SUGGESTIONS = [
  [/bench press/i, ['Dumbbell Bench Press', 'Incline Barbell Bench Press', 'Machine Chest Press', 'Smith Machine Bench Press', 'Dumbbell Incline Bench Press']],
  [/push press|shoulder press/i, ['Dumbbell Shoulder Press', 'Seated Overhead Press', 'Machine Shoulder Press', 'Landmine Press', 'Arnold Press']],
  [/deadlift/i, ['Trap Bar Deadlift', 'Romanian Deadlift', 'Rack Pull', 'Hip Thrust', 'Back Extension']],
  [/squat/i, ['Leg Press', 'Hack Squat', 'Goblet Squat', 'Dumbbell Step Up', 'Bodyweight Bulgarian Split Squat']],
  [/row/i, ['Chest Supported Row', 'Dumbbell Row', 'Wide Grip Cable Row', 'Incline Dumbbell Row', 'T-Bar Row']],
  [/pull up|pulldown/i, ['Wide Grip Lat Pulldown', 'Assisted Pull Up', 'Neutral Grip Pull Up', 'Straight Arm Pulldown', 'Chin Up']],
  [/dip/i, ['Close Grip Bench Press', 'Cable Tricep Pushdown', 'Machine Chest Press', 'Seated Overhead Tricep Extension']],
  [/curl/i, ['Dumbbell Bicep Curl', 'Hammer Curls', 'Cable Bicep Curl', 'EZ Bar Curl', 'Spider Curls']],
  [/tricep/i, ['Cable Tricep Pushdown', 'Rope Pushdown', 'Skullcrusher', 'Dumbbell Overhead Tricep Extension']],
  [/lateral|fly|delt/i, ['Dumbbell Lateral Raise', 'Cable Lateral Raise', 'Machine Fly', 'Single Arm Rear Delt Fly', 'Face Pull']],
  [/leg curl|leg ext|calf|thrust|split/i, ['Lying Leg Curl', 'Seated Leg Curl', 'Leg Extension', 'Seated Machine Calf Press', 'Standing Calf Raise', 'Hip Thrust']],
  [/plank|bridge|crunch|dead bug|leg raise|lever/i, ['Plank', 'Side Bridge', 'Cable Crunch', 'Dead Bug', 'Hanging Leg Raise', 'Ab Wheel Rollout']],
];
const QUICK_ADD_EXERCISES = ['Cable Lateral Raise', 'Face Pull', 'Cable Tricep Pushdown', 'Hammer Curls', 'Cable Crunch', 'Plank', 'Dip', 'Hanging Leg Raise'];

function swapSuggestionsFor(name) {
  const out = [];
  const src = inferCatalogProfile(name);
  if (catalogIndex.length) {
    const scored = [];
    const pat = new Set(src.movementPattern || []);
    const prim = new Set(src.primaryMuscles || []);
    const eq = new Set(src.equipment || []);
    const sec = new Set(src.secondaryMuscles || []);
    for (const row of catalogIndex) {
      const e = row.e;
      if (catalogNorm(e.name) === catalogNorm(name) || (e.aliases || []).some((a) => catalogNorm(a) === catalogNorm(name))) continue;
      let score = 0;
      if ((e.movementPattern || []).some((p) => pat.has(p))) score += 5;
      score += (e.primaryMuscles || []).filter((m) => prim.has(m)).length * 4;
      if ((e.equipment || []).some((x) => eq.has(x))) score += 3;
      if ((e.secondaryMuscles || []).some((m) => prim.has(m) || sec.has(m))) score += 1;
      if (!!src.isUnilateral === !!e.isUnilateral) score += 0.5;
      if (score >= 5) scored.push({ name: e.name, score });
    }
    scored.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
    scored.slice(0, 8).forEach((x) => out.push(x.name));
  }
  for (const [re, list] of SWAP_SUGGESTIONS) if (re.test(name)) list.forEach((x) => { if (x !== name && !out.includes(x)) out.push(x); });
  for (const l of pgLiftNames(false)) { if (l.name !== name && !out.includes(l.name) && out.length < 8) out.push(l.name); }
  return out.slice(0, 8);
}
function guessExType(name) {
  const e = catalogFind(name);
  if (e) {
    if ((e.movementPattern || []).includes('Stretch') || /hold|plank/i.test(e.name)) return 'timed';
    if ((e.equipment || []).length === 1 && e.equipment[0] === 'Bodyweight' && !(e.movementPattern || []).includes('Stretch')) return 'bodyweight';
  }
  if (/plank|side bridge|hold|dead hang/i.test(name)) return 'timed';
  if (/pull up|chin up|^dip$|dead bug|hanging leg|inverted hang|push up/i.test(name)) return 'bodyweight';
  return 'weighted';
}

let swapCtx = null;
function setTypePills(containerSel, attr, val) {
  $(containerSel).querySelectorAll('button').forEach((b) => b.classList.toggle('sel', b.dataset[attr] === val));
}
function getTypePill(containerSel, attr) {
  const sel = $(containerSel + ' button.sel');
  return sel ? sel.dataset[attr] : 'weighted';
}
function openSwapDialog(blockId, exId) {
  const s = currentFor(viewWorkoutId);
  const w = activeWorkout(viewWorkoutId, s);
  const b = w && w.blocks.find((x) => x.id === blockId);
  const ex = b && blockExercises(b).find((x) => x.id === exId);
  if (!ex) return;
  const exKey = `${blockId}|${exId}`;
  const existingSwap = s?.swaps?.[exKey];
  const origName = existingSwap ? existingSwap.originalName : ex.name;
  swapCtx = { blockId, exId, origName };
  $('#swaptitle').textContent = `Swap · ${ex.name}`;
  $('#swapsub').textContent = existingSwap ? `Originally ${origName}. For this session only.` : 'For this session only. Your base plan stays unchanged.';
  const sugs = swapSuggestionsFor(origName);
  $('#swapchips').innerHTML = sugs.map((n) => `<button type="button" data-swapchip="${esc(n)}">${esc(n)}</button>`).join('');
  $('#swapname').value = '';
  if ($('#swapmuscle')) $('#swapmuscle').value = '';
  if ($('#swapequip')) $('#swapequip').value = '';
  refreshSwapCatalog();
  const curType = ex.metric === 'time' ? 'timed' : (ex.bodyweight ? 'bodyweight' : 'weighted');
  setTypePills('#swaptype', 'stype', curType);
  $('#swaprevert').classList.toggle('hidden', !existingSwap);
  $('#swaprevert').textContent = existingSwap ? `Revert to ${origName}` : 'Revert to original';
  $('#swapdlg').showModal();
}
function applySwap() {
  if (!swapCtx) return;
  const newName = $('#swapname').value.trim();
  if (!newName) { toast('Enter or pick an exercise name'); return; }
  const newType = getTypePill('#swaptype', 'stype');
  const s = ensureSession(viewWorkoutId); if (!s) return;
  if (!s.planSnapshot) s.planSnapshot = JSON.parse(JSON.stringify(workoutById(viewWorkoutId)));
  const b = s.planSnapshot.blocks.find((x) => x.id === swapCtx.blockId);
  const ex = b && blockExercises(b).find((x) => x.id === swapCtx.exId);
  if (!ex) return;
  const exKey = `${swapCtx.blockId}|${swapCtx.exId}`;
  s.swaps = s.swaps || {};
  if (!s.swaps[exKey]) {
    s.swaps[exKey] = {
      originalName: ex.name,
      originalMetric: ex.metric || 'reps',
      originalBodyweight: !!ex.bodyweight,
      originalSets: JSON.parse(JSON.stringify(ex.sets)),
    };
  }
  const origName = s.swaps[exKey].originalName;
  const typeChanged = (ex.metric === 'time') !== (newType === 'timed') || (!!ex.bodyweight) !== (newType === 'bodyweight');
  ex.name = newName;
  ex.swappedFrom = origName;
  ex.metric = newType === 'timed' ? 'time' : 'reps';
  ex.bodyweight = newType === 'bodyweight';
  // Adjust set targets cleanly if swapping type or name so stale weights don't bleed into a different lift.
  ex.sets = ex.sets.map((st) => {
    const c = Object.assign({}, st);
    if (newType === 'timed') { delete c.weightKg; delete c.reps; delete c.repsMax; c.durationSec = c.durationSec || 30; }
    else if (newType === 'bodyweight') { delete c.weightKg; delete c.durationSec; c.reps = c.reps || 10; }
    else { delete c.durationSec; if (typeChanged) c.weightKg = null; c.reps = c.reps || 10; }
    return c;
  });
  // Update any already-logged sets for this exercise; drop unticked stale records so new prefill applies.
  const prefix = `${swapCtx.blockId}|${swapCtx.exId}|`;
  for (const [k, st] of Object.entries(s.sets)) {
    if (!k.startsWith(prefix)) continue;
    if (!st.doneAt) { delete s.sets[k]; continue; }
    st.exercise = newName;
    st.swappedFrom = origName;
  }
  save(); $('#swapdlg').close(); render();
  toast(`Swapped to ${newName} for this session`);
}
function revertSwap(blockId, exId) {
  const s = currentFor(viewWorkoutId); if (!s || !s.swaps) return;
  const exKey = `${blockId}|${exId}`;
  const orig = s.swaps[exKey]; if (!orig) return;
  const b = s.planSnapshot?.blocks.find((x) => x.id === blockId);
  const ex = b && blockExercises(b).find((x) => x.id === exId);
  if (!ex) return;
  ex.name = orig.originalName;
  ex.metric = orig.originalMetric;
  ex.bodyweight = orig.originalBodyweight;
  ex.sets = JSON.parse(JSON.stringify(orig.originalSets));
  delete ex.swappedFrom;
  delete s.swaps[exKey];
  if (!Object.keys(s.swaps).length) delete s.swaps;
  const prefix = `${blockId}|${exId}|`;
  for (const [k, st] of Object.entries(s.sets)) {
    if (!k.startsWith(prefix)) continue;
    if (!st.doneAt) { delete s.sets[k]; continue; }
    st.exercise = orig.originalName;
    delete st.swappedFrom;
  }
  save(); if ($('#swapdlg').open) $('#swapdlg').close(); render();
  toast(`Reverted to ${orig.originalName}`);
}
$('#swapdlg').addEventListener('click', (e) => {
  const ch = e.target.closest('[data-swapchip]');
  if (ch) {
    const n = ch.dataset.swapchip;
    $('#swapname').value = n;
    setTypePills('#swaptype', 'stype', guessExType(n));
    $('#swapchips').querySelectorAll('button').forEach((b) => b.classList.toggle('sel', b === ch));
    $('#swapresults')?.querySelectorAll('button').forEach((b) => b.classList.toggle('sel', b === ch));
    return;
  }
  const tp = e.target.closest('[data-stype]');
  if (tp) { setTypePills('#swaptype', 'stype', tp.dataset.stype); return; }
  const b = e.target.closest('[data-swap]'); if (!b) return;
  if (b.dataset.swap === 'close') $('#swapdlg').close();
  else if (b.dataset.swap === 'apply') applySwap();
  else if (b.dataset.swap === 'revert' && swapCtx) revertSwap(swapCtx.blockId, swapCtx.exId);
});
$('#swapname').addEventListener('input', refreshSwapCatalog);
$('#swapmuscle').addEventListener('change', refreshSwapCatalog);
$('#swapequip').addEventListener('change', refreshSwapCatalog);

// Add extra exercise mid-workout
function updateAddExFields(t) {
  $('#addexwlbl').classList.toggle('hidden', t !== 'weighted');
  $('#addexrlbl').childNodes[0].textContent = t === 'timed' ? 'Seconds' : 'Reps';
  $('#addexr').placeholder = t === 'timed' ? '45' : '10';
}
function openAddExDialog() {
  const sugs = [...new Set([...QUICK_ADD_EXERCISES, ...pgLiftNames(false).slice(0, 6).map((x) => x.name)])].slice(0, 8);
  $('#addexchips').innerHTML = sugs.map((n) => `<button type="button" data-addchip="${esc(n)}">${esc(n)}</button>`).join('');
  $('#addexname').value = '';
  if ($('#addexmuscle')) $('#addexmuscle').value = '';
  if ($('#addexequip')) $('#addexequip').value = '';
  refreshAddCatalog();
  $('#addexsets').value = '3';
  $('#addexw').value = '';
  $('#addexr').value = '10';
  $('#addexrest').value = '90';
  setTypePills('#addextype', 'atype', 'weighted');
  updateAddExFields('weighted');
  $('#addexdlg').showModal();
}
function applyAddEx() {
  const name = $('#addexname').value.trim();
  if (!name) { toast('Enter an exercise name'); return; }
  const type = getTypePill('#addextype', 'atype');
  const numSets = Math.max(1, Math.min(12, Math.round(+$('#addexsets').value || 3)));
  const w = $('#addexw').value === '' ? null : edNum($('#addexw').value, false);
  const r = $('#addexr').value === '' ? null : edNum($('#addexr').value, true);
  const restSec = Math.max(0, Math.min(600, Math.round(+$('#addexrest').value || 0)));
  const s = ensureSession(viewWorkoutId); if (!s) return;
  if (!s.planSnapshot) s.planSnapshot = JSON.parse(JSON.stringify(workoutById(viewWorkoutId)));
  const bid = 'add-' + uid();
  const oneSet = type === 'timed'
    ? { durationSec: r || 30 }
    : type === 'bodyweight'
      ? { reps: r || 10 }
      : Object.assign({ reps: r || 10 }, w != null ? { weightKg: w } : {});
  const block = {
    type: 'strength', id: bid, name, restSec,
    bodyweight: type === 'bodyweight',
    metric: type === 'timed' ? 'time' : 'reps',
    sessionAdded: true,
    sets: Array.from({ length: numSets }, () => Object.assign({}, oneSet)),
  };
  const blocks = s.planSnapshot.blocks;
  const condIdx = blocks.findIndex((x) => isCond(x));
  const cdIdx = condIdx >= 0 ? condIdx : blocks.findIndex((x) => isMob(x) && x.phase === 'cooldown');
  if (cdIdx >= 0) blocks.splice(cdIdx, 0, block); else blocks.push(block);
  s.addedBlocks = s.addedBlocks || [];
  s.addedBlocks.push(bid);
  startClock(s); save(); $('#addexdlg').close(); render();
  const el = document.querySelector(`section[data-block="${CSS.escape(bid)}"]`);
  if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  toast(`Added ${name} to this workout`);
}
function removeAddedEx(blockId) {
  const s = currentFor(viewWorkoutId); if (!s || !s.planSnapshot) return;
  const b = s.planSnapshot.blocks.find((x) => x.id === blockId && x.sessionAdded);
  if (!b) return;
  if (!confirm(`Remove added exercise "${b.name}" from this workout?`)) return;
  s.planSnapshot.blocks = s.planSnapshot.blocks.filter((x) => x.id !== blockId);
  if (s.addedBlocks) { s.addedBlocks = s.addedBlocks.filter((x) => x !== blockId); if (!s.addedBlocks.length) delete s.addedBlocks; }
  for (const k of Object.keys(s.sets)) if (k.startsWith(blockId + '|')) delete s.sets[k];
  save(); render(); toast(`Removed ${b.name}`);
}
$('#addexdlg').addEventListener('click', (e) => {
  const ch = e.target.closest('[data-addchip]');
  if (ch) {
    const n = ch.dataset.addchip;
    $('#addexname').value = n;
    const t = guessExType(n);
    setTypePills('#addextype', 'atype', t); updateAddExFields(t);
    $('#addexrest').value = String(smartRestDefault({ name: n, metric: t === 'timed' ? 'time' : 'reps' }));
    $('#addexchips').querySelectorAll('button').forEach((b) => b.classList.toggle('sel', b.dataset.addchip === n));
    return;
  }
  const tp = e.target.closest('[data-atype]');
  if (tp) { setTypePills('#addextype', 'atype', tp.dataset.atype); updateAddExFields(tp.dataset.atype); return; }
  const b = e.target.closest('[data-addex]'); if (!b) return;
  if (b.dataset.addex === 'close') $('#addexdlg').close();
  else if (b.dataset.addex === 'apply') applyAddEx();
});
$('#addexname').addEventListener('input', refreshAddCatalog);
$('#addexmuscle').addEventListener('change', refreshAddCatalog);
$('#addexequip').addEventListener('change', refreshAddCatalog);

// ---------- In-app Plan Editor & Block JSON Import/Export ----------
let plTab = 'edit', plDraft = null, plWorkoutId = null, plScope = 'base', plImportText = '', plImportPreview = null, plImportErr = '';

function validatePlan(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { ok: false, error: 'Plan must be a JSON object.' };
  if (typeof obj.name !== 'string' || !obj.name.trim()) return { ok: false, error: 'Missing plan "name" (string).' };
  if (!Array.isArray(obj.workouts) || !obj.workouts.length) return { ok: false, error: 'Plan must have a non-empty "workouts" array.' };
  let exCount = 0, blkCount = 0;
  for (let i = 0; i < obj.workouts.length; i++) {
    const w = obj.workouts[i];
    if (!w || typeof w !== 'object' || typeof w.id !== 'string' || !w.id || typeof w.title !== 'string' || !Array.isArray(w.blocks)) {
      return { ok: false, error: `Workout #${i + 1} needs "id", "title", and a "blocks" array.` };
    }
    for (let j = 0; j < w.blocks.length; j++) {
      const b = w.blocks[j];
      if (!b || typeof b !== 'object' || typeof b.id !== 'string' || typeof b.type !== 'string') {
        return { ok: false, error: `Workout "${w.title}" block #${j + 1} needs "id" and "type".` };
      }
      blkCount++;
      if (b.type === 'strength') { if (!Array.isArray(b.sets)) return { ok: false, error: `"${b.name || b.id}" needs a "sets" array.` }; exCount++; }
      else if (b.type === 'superset') {
        if (!Array.isArray(b.exercises) || !b.exercises.length) return { ok: false, error: `Superset "${b.name || b.id}" needs "exercises".` };
        exCount += b.exercises.length;
      }
    }
  }
  if (obj.weekdays && typeof obj.weekdays !== 'object') return { ok: false, error: '"weekdays" must be an object.' };
  if (obj.weeks && !Array.isArray(obj.weeks)) return { ok: false, error: '"weeks" must be an array.' };
  return {
    ok: true,
    summary: {
      name: obj.name,
      blockStart: obj.blockStart || '–',
      workoutCount: obj.workouts.length,
      workoutNames: obj.workouts.map((w) => w.title),
      blockCount: blkCount,
      exerciseCount: exCount,
      weeks: Array.isArray(obj.weeks) ? obj.weeks.length : 0,
    },
  };
}

function applyNewPlan(newPlan, saveToStore) {
  plan = JSON.parse(JSON.stringify(newPlan));
  if (saveToStore) PlanStore.save(plan); else PlanStore.clear();
  weekWorkoutCache.clear();
  if (!plan.workouts.some((w) => w.id === viewWorkoutId)) viewWorkoutId = scheduledWorkoutId(viewDate || new Date());
  render();
}

function openPlanEditor() {
  $('#menu').close();
  plTab = 'edit';
  plDraft = JSON.parse(JSON.stringify(plan));
  plWorkoutId = (viewWorkoutId && plDraft.workouts.some((w) => w.id === viewWorkoutId)) ? viewWorkoutId : plDraft.workouts[0]?.id;
  plScope = 'base';
  plImportText = ''; plImportPreview = null; plImportErr = '';
  renderPlanEditor();
  $('#plandlg').showModal();
  $('#planbody').scrollTop = 0;
}

function plEffectiveWorkout() {
  const base = plDraft.workouts.find((w) => w.id === plWorkoutId);
  if (!base) return null;
  if (plScope === 'base') return base;
  const wk = (plDraft.weeks || [])[+plScope - 1];
  return applyWeekPatch(base, wk?.patch?.[plWorkoutId]);
}
function plEnsureWeekPatch(wkNum, wid) {
  const wk = (plDraft.weeks || [])[wkNum - 1]; if (!wk) return null;
  wk.patch = wk.patch || {};
  wk.patch[wid] = wk.patch[wid] || {};
  wk.patch[wid].blocks = wk.patch[wid].blocks || {};
  return wk.patch[wid].blocks;
}

function plEditHtml() {
  const isCustom = !!PlanStore.load();
  const w = plEffectiveWorkout();
  if (!w) return '<p class="muted">No workouts in plan.</p>';
  const wOpts = plDraft.workouts.map((x) => `<option value="${esc(x.id)}" ${x.id === plWorkoutId ? 'selected' : ''}>${esc(x.title)}</option>`).join('');
  const sOpts = `<option value="base" ${plScope === 'base' ? 'selected' : ''}>Base plan (default)</option>` +
    (plDraft.weeks || []).map((wk) => `<option value="${wk.n}" ${String(plScope) === String(wk.n) ? 'selected' : ''}>Week ${wk.n} (${esc(wk.theme)})</option>`).join('');
  const blocks = w.blocks || [];
  const cards = blocks.map((b, bi) => {
    const canMove = plScope === 'base' && b.type !== 'mobility';
    const mv = canMove ? `<button class="plmove" data-pl="mv" data-bi="${bi}" data-dir="-1" ${bi <= 0 || blocks[bi - 1]?.type === 'mobility' ? 'disabled' : ''} aria-label="Move up">↑</button>
      <button class="plmove" data-pl="mv" data-bi="${bi}" data-dir="1" ${bi >= blocks.length - 1 || blocks[bi + 1]?.type === 'mobility' ? 'disabled' : ''} aria-label="Move down">↓</button>` : '';
    if (b.type === 'mobility' || (b.type !== 'strength' && b.type !== 'superset')) {
      return `<div class="plcard"><div class="plcard-head"><div style="flex:1"><b>${esc(b.name || b.id)}</b> <span class="muted small">(${esc(b.type)})</span></div>${mv}</div></div>`;
    }
    const exRows = (ex, exId) => {
      const timed = ex.metric === 'time';
      let wn = 0, n = 0;
      const setsHtml = (ex.sets || []).map((st, si) => {
        const lbl = st.warmup ? `W${++wn}` : `${++n}`;
        const f = (fld, val, ph) => `<input class="edin" type="number" inputmode="${fld === 'weightKg' ? 'decimal' : 'numeric'}" step="any" min="0" data-pl="set" data-bid="${esc(b.id)}" data-exid="${esc(exId)}" data-si="${si}" data-fld="${fld}" value="${val ?? ''}" placeholder="${ph}">`;
        return `<div class="plsetrow"><div class="n ${st.warmup ? 'w' : ''}">${lbl}</div>
          ${timed ? f('durationSec', st.durationSec, 'sec') + '<span class="muted small">sec</span>' : (ex.bodyweight ? '<span class="muted small">BW ×</span>' : f('weightKg', st.weightKg, 'kg') + '<span class="muted small">kg ×</span>') + f('reps', st.reps, 'reps')}
          <button class="rmbtn" data-pl="rmset" data-bid="${esc(b.id)}" data-exid="${esc(exId)}" data-si="${si}" aria-label="Remove set">✕</button></div>`;
      }).join('');
      return `<div class="plsets">${setsHtml}</div>
        <div class="plmeta"><button type="button" data-pl="addset" data-bid="${esc(b.id)}" data-exid="${esc(exId)}">+ Set</button></div>`;
    };
    if (b.type === 'strength') {
      return `<div class="plcard">
        <div class="plcard-head">
          <input class="edin wide" type="text" data-pl="name" data-bid="${esc(b.id)}" data-exid="${esc(b.id)}" value="${esc(b.name)}" aria-label="Exercise name">
          ${mv}
          ${plScope === 'base' ? `<button class="rmbtn" data-pl="rmblk" data-bid="${esc(b.id)}" aria-label="Remove exercise">✕</button>` : ''}
        </div>
        ${planCatalogHtml(b.id, b.id, b.name)}
        ${exRows(b, b.id)}
        <div class="plmeta"><span class="muted small">Rest (sec):</span><input class="edin" type="number" inputmode="numeric" min="0" step="15" data-pl="rest" data-bid="${esc(b.id)}" value="${b.restSec ?? smartRestDefault(b)}"></div>
      </div>`;
    }
    // superset
    return `<div class="plcard">
      <div class="plcard-head"><div style="flex:1"><b>${esc(b.name)}</b> <span class="muted small">superset</span></div>${mv}${plScope === 'base' ? `<button class="rmbtn" data-pl="rmblk" data-bid="${esc(b.id)}" aria-label="Remove superset">✕</button>` : ''}</div>
      ${(b.exercises || []).map((ex) => `<div style="margin-top:8px"><input class="edin wide" type="text" data-pl="name" data-bid="${esc(b.id)}" data-exid="${esc(ex.id)}" value="${esc(ex.name)}">${planCatalogHtml(b.id, ex.id, ex.name)}${exRows(ex, ex.id)}</div>`).join('')}
      <div class="plmeta"><span class="muted small">Rest (sec):</span><input class="edin" type="number" inputmode="numeric" min="0" step="15" data-pl="rest" data-bid="${esc(b.id)}" value="${b.restSec ?? 75}"></div>
    </div>`;
  }).join('');
  return `<div class="plrow"><span class="plbadge ${isCustom ? '' : 'def'}">${isCustom ? 'Custom plan active' : 'Built-in default plan'}</span><span class="muted small">${esc(plDraft.name)}</span></div>
    <div class="plrow"><select id="plworkout" class="plsel" aria-label="Workout day">${wOpts}</select><select id="plscope" class="plsel" aria-label="Week scope">${sOpts}</select></div>
    ${cards}
    ${plScope === 'base' ? '<button class="addbtn" data-pl="addblk">+ Add exercise to workout</button>' : '<p class="muted small">Switch to "Base plan" to add, remove, or reorder exercises.</p>'}
    <div class="menulist" style="margin-top:12px">
      <button data-pl="save" class="primary">Save plan changes</button>
      <button data-pl="reset" class="danger">Reset to built-in default</button>
    </div>`;
}

function plIoHtml() {
  const isCustom = !!PlanStore.load();
  const prev = plImportPreview ? `<div class="plprev"><b>Ready to import: ${esc(plImportPreview.summary.name)}</b>
    <div class="small" style="margin-top:4px">Start: ${esc(plImportPreview.summary.blockStart)} · ${plImportPreview.summary.workoutCount} workout days · ${plImportPreview.summary.exerciseCount} exercises${plImportPreview.summary.weeks ? ' · ' + plImportPreview.summary.weeks + ' weeks' : ''}</div>
    <div class="muted small" style="margin-top:4px">${esc(plImportPreview.summary.workoutNames.join(', '))}</div>
    <button data-pl="applyimport" class="primary" style="margin-top:10px;width:100%;min-height:46px;border-radius:12px;background:var(--accent);color:var(--accent-ink);font-weight:700">Apply imported plan</button></div>` : '';
  return `<div class="plcard"><h3>Export current plan</h3>
      <p class="muted small">Hand this JSON to Fitness or keep a backup. Existing workout logs are never affected.</p>
      <div class="menulist"><button data-pl="copyjson">Copy plan JSON</button><button data-pl="dljson">Download plan .json</button></div>
    </div>
    <div class="plcard"><h3>Import training block JSON</h3>
      <p class="muted small">Pick a .json file or paste plan JSON below, then preview before applying.</p>
      <div class="menulist" style="margin-bottom:8px"><button data-pl="pickfile">Choose .json file</button></div>
      <textarea id="plimportta" class="plta" placeholder='{"name": "New 12-week block", "workouts": [...]}'>${esc(plImportText)}</textarea>
      <div class="menulist"><button data-pl="preview" class="primary">Validate &amp; preview import</button></div>
      ${plImportErr ? `<div class="plerr">${esc(plImportErr)}</div>` : ''}${prev}
    </div>
    <div class="plcard"><h3>Built-in default</h3>
      <p class="muted small">${isCustom ? 'You are using a custom/imported plan. Reset restores the original built-in programme without touching logged workouts.' : 'Currently using the built-in default plan.'}</p>
      <div class="menulist"><button data-pl="reset" class="danger">Reset to built-in default</button></div>
    </div>`;
}

function renderPlanEditor() {
  $('#plantabs').querySelectorAll('button').forEach((b) => b.classList.toggle('sel', b.dataset.tab === plTab));
  $('#planbody').innerHTML = plTab === 'edit' ? plEditHtml() : plIoHtml();
}

function plTargetExercise(bid, exid) {
  const base = plDraft.workouts.find((w) => w.id === plWorkoutId);
  if (!base) return null;
  const baseBlk = base.blocks.find((x) => x.id === bid);
  if (!baseBlk) return null;
  const baseEx = baseBlk.type === 'superset' ? baseBlk.exercises.find((e) => e.id === exid) : baseBlk;
  if (!baseEx) return null;
  if (plScope === 'base') return { blk: baseBlk, ex: baseEx, isPatch: false };
  const patches = plEnsureWeekPatch(+plScope, plWorkoutId);
  const key = baseBlk.type === 'superset' ? `${bid}/${exid}` : bid;
  const eff = plEffectiveWorkout();
  const effBlk = eff.blocks.find((x) => x.id === bid);
  const effEx = effBlk.type === 'superset' ? effBlk.exercises.find((e) => e.id === exid) : effBlk;
  patches[key] = patches[key] || {};
  if (!patches[key].sets) patches[key].sets = JSON.parse(JSON.stringify(effEx.sets || []));
  return { blk: patches[key], ex: patches[key], isPatch: true, baseEx };
}
// When editing Base, clear conflicting non-light week sets patches for this block so the edit shows up on the current week too.
function plClearCurrentWeekConflict(bid, exid) {
  if (plScope !== 'base') return;
  const curN = weekNumFor(viewDate || new Date());
  if (!curN) return;
  const wk = (plDraft.weeks || [])[curN - 1];
  if (!wk || wk.light || !wk.patch?.[plWorkoutId]?.blocks) return;
  const pb = wk.patch[plWorkoutId].blocks;
  for (const k of [bid, `${bid}/${exid}`]) if (pb[k] && pb[k].sets) delete pb[k].sets;
}

$('#plandlg').addEventListener('change', (e) => {
  if (e.target.id === 'plworkout') { plWorkoutId = e.target.value; renderPlanEditor(); return; }
  if (e.target.id === 'plscope') { plScope = e.target.value; renderPlanEditor(); return; }
});
$('#plandlg').addEventListener('input', (e) => {
  if (e.target.id === 'plimportta') { plImportText = e.target.value; return; }
  const t = e.target.closest('[data-pl]'); if (!t || !plDraft) return;
  const a = t.dataset.pl;
  if (a === 'name') {
    const tgt = plTargetExercise(t.dataset.bid, t.dataset.exid);
    if (tgt) tgt.ex.name = t.value;
    const mini = t.parentElement.querySelector(`[data-plmini="${t.dataset.bid}|${t.dataset.exid}"]`) || t.parentElement.parentElement.querySelector(`[data-plmini="${CSS.escape(t.dataset.bid)}|${CSS.escape(t.dataset.exid)}"]`);
    if (mini) mini.outerHTML = planCatalogHtml(t.dataset.bid, t.dataset.exid, t.value) || `<div class="catmini" data-plmini="${esc(t.dataset.bid)}|${esc(t.dataset.exid)}"></div>`;
  } else if (a === 'rest') {
    const base = plDraft.workouts.find((w) => w.id === plWorkoutId);
    const b = base?.blocks.find((x) => x.id === t.dataset.bid);
    const v = edNum(t.value, true);
    if (plScope === 'base' && b) { if (v == null) delete b.restSec; else b.restSec = v; }
    else if (plScope !== 'base') { const pb = plEnsureWeekPatch(+plScope, plWorkoutId); (pb[t.dataset.bid] ||= {}).restSec = v; }
  } else if (a === 'set') {
    const tgt = plTargetExercise(t.dataset.bid, t.dataset.exid);
    if (!tgt || !tgt.ex.sets?.[+t.dataset.si]) return;
    const fld = t.dataset.fld;
    const v = edNum(t.value, fld !== 'weightKg');
    if (v == null) delete tgt.ex.sets[+t.dataset.si][fld]; else tgt.ex.sets[+t.dataset.si][fld] = v;
    plClearCurrentWeekConflict(t.dataset.bid, t.dataset.exid);
  }
});
$('#plandlg').addEventListener('click', async (e) => {
  const t = e.target.closest('[data-pl]'); if (!t) return;
  const a = t.dataset.pl;
  if (a === 'close') { $('#plandlg').close(); return; }
  if (a === 'pick') {
    const tgt = plTargetExercise(t.dataset.bid, t.dataset.exid);
    if (tgt) tgt.ex.name = t.dataset.name;
    renderPlanEditor();
    return;
  }
  if (a === 'tab') { plTab = t.dataset.tab; renderPlanEditor(); $('#planbody').scrollTop = 0; return; }
  if (a === 'mv' && plScope === 'base') {
    const w = plDraft.workouts.find((x) => x.id === plWorkoutId);
    const bi = +t.dataset.bi, j = bi + (+t.dataset.dir);
    if (w && j >= 0 && j < w.blocks.length && w.blocks[j].type !== 'mobility') {
      [w.blocks[bi], w.blocks[j]] = [w.blocks[j], w.blocks[bi]];
      renderPlanEditor();
    }
    return;
  }
  if (a === 'addset') {
    const tgt = plTargetExercise(t.dataset.bid, t.dataset.exid); if (!tgt) return;
    const last = (tgt.ex.sets || []).filter((x) => !x.warmup).pop() || tgt.ex.sets[tgt.ex.sets.length - 1] || { reps: 10 };
    tgt.ex.sets.push(Object.assign({}, last, { warmup: false }));
    plClearCurrentWeekConflict(t.dataset.bid, t.dataset.exid);
    renderPlanEditor(); return;
  }
  if (a === 'rmset') {
    const tgt = plTargetExercise(t.dataset.bid, t.dataset.exid); if (!tgt || tgt.ex.sets.length <= 1) { toast('Keep at least 1 set'); return; }
    tgt.ex.sets.splice(+t.dataset.si, 1);
    plClearCurrentWeekConflict(t.dataset.bid, t.dataset.exid);
    renderPlanEditor(); return;
  }
  if (a === 'rmblk' && plScope === 'base') {
    const w = plDraft.workouts.find((x) => x.id === plWorkoutId);
    const b = w?.blocks.find((x) => x.id === t.dataset.bid);
    if (b && confirm(`Remove "${b.name}" from ${w.title}?`)) { w.blocks = w.blocks.filter((x) => x.id !== t.dataset.bid); renderPlanEditor(); }
    return;
  }
  if (a === 'addblk' && plScope === 'base') {
    const w = plDraft.workouts.find((x) => x.id === plWorkoutId); if (!w) return;
    const nb = { type: 'strength', id: 'ex-' + uid(), name: 'New Exercise', restSec: 90, sets: [{ weightKg: 20, reps: 10 }, { weightKg: 20, reps: 10 }, { weightKg: 20, reps: 10 }] };
    const cdIdx = w.blocks.findIndex((x) => isMob(x) && x.phase === 'cooldown');
    if (cdIdx >= 0) w.blocks.splice(cdIdx, 0, nb); else w.blocks.push(nb);
    renderPlanEditor(); return;
  }
  if (a === 'save') {
    const v = validatePlan(plDraft);
    if (!v.ok) { toast(v.error); return; }
    applyNewPlan(plDraft, true);
    $('#plandlg').close();
    toast('Plan saved');
    return;
  }
  if (a === 'reset') {
    if (!confirm('Reset to the built-in default plan? Your logged workouts and PRs will not be touched.')) return;
    applyNewPlan(defaultPlan, false);
    plDraft = JSON.parse(JSON.stringify(plan));
    plImportPreview = null; plImportErr = '';
    renderPlanEditor();
    toast('Restored built-in plan');
    return;
  }
  if (a === 'copyjson') {
    const ok = await copyText(JSON.stringify(plan, null, 2));
    toast(ok ? 'Plan JSON copied' : 'Copy failed — use Download instead');
    return;
  }
  if (a === 'dljson') {
    const text = JSON.stringify(plan, null, 2);
    const blob = new Blob([text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const el = document.createElement('a'); el.href = url; el.download = `training-plan-${localDateStr()}.json`;
    document.body.appendChild(el); el.click(); el.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    toast('Plan downloaded');
    return;
  }
  if (a === 'pickfile') { $('#planfile').value = ''; $('#planfile').click(); return; }
  if (a === 'preview') {
    plImportErr = ''; plImportPreview = null;
    try {
      const parsed = JSON.parse(plImportText);
      const res = validatePlan(parsed);
      if (!res.ok) plImportErr = res.error;
      else plImportPreview = { plan: parsed, summary: res.summary };
    } catch (err) { plImportErr = 'Invalid JSON: ' + err.message; }
    renderPlanEditor(); return;
  }
  if (a === 'applyimport' && plImportPreview) {
    applyNewPlan(plImportPreview.plan, true);
    plDraft = JSON.parse(JSON.stringify(plan));
    plWorkoutId = plDraft.workouts[0]?.id;
    plImportPreview = null; plImportText = ''; plImportErr = '';
    $('#plandlg').close();
    toast(`Imported "${plan.name}"`);
  }
});
$('#planfile').addEventListener('change', async (e) => {
  const f = e.target.files && e.target.files[0]; if (!f) return;
  try {
    plImportText = await f.text();
    plImportErr = ''; plImportPreview = null;
    const parsed = JSON.parse(plImportText);
    const res = validatePlan(parsed);
    if (!res.ok) plImportErr = res.error;
    else plImportPreview = { plan: parsed, summary: res.summary };
  } catch (err) { plImportErr = 'Could not read JSON file: ' + err.message; }
  renderPlanEditor();
});

// ---------- session warm-up checklist tracking (tt-v24) ----------
// Tick-only moves stay in session.blocks[blockId].warmupPrep. Set/rep moves log each set in warmupSets.
// On finish we snapshot names, sets, completion, and timestamps onto session.warmupChecklist.
function warmupBlocksOf(w) {
  return ((w && w.blocks) || []).filter((b) => b && b.sessionWarmup && Array.isArray(b.sessionWarmup.items) && b.sessionWarmup.items.length);
}
function parseWarmupRx(detail) {
  const m = String(detail || '').match(/(\d+)\s*[×x]\s*(\d+)/);
  return m ? { sets: +m[1], reps: +m[2] } : null;
}
function warmupSetBag(s, blockId, index) {
  const bag = s?.blocks?.[blockId]?.warmupSets || {};
  return bag[index] || bag[String(index)] || null;
}
function lastWarmupSets(name) {
  const sessions = (db.sessions || []).filter((s) => s && s.endedAt).slice().reverse();
  for (const s of sessions) {
    const items = s.warmupChecklist && Array.isArray(s.warmupChecklist.items) ? s.warmupChecklist.items : null;
    const it = items && items.find((x) => x.name === name && Array.isArray(x.sets) && x.sets.some((st) => st.done));
    if (it) return it.sets.filter((st) => st.done).map((st) => ({ weightKg: st.weightKg ?? null, reps: st.reps ?? null }));
    const w = s.planSnapshot || workoutById(s.workoutId);
    for (const b of warmupBlocksOf(w)) {
      const idx = b.sessionWarmup.items.findIndex((x) => x.name === name);
      if (idx < 0) continue;
      const logged = warmupSetBag(s, b.id, idx);
      if (logged && logged.some((st) => st && st.doneAt)) {
        return logged.filter((st) => st && st.doneAt).map((st) => ({ weightKg: st.weightKg ?? null, reps: st.reps ?? null }));
      }
    }
  }
  return null;
}
function warmupPrefill(name, setIdx, rx) {
  const last = lastWarmupSets(name);
  const src = last && (last[setIdx] || last[last.length - 1]);
  return { weightKg: src ? (src.weightKg ?? null) : null, reps: src && src.reps != null ? src.reps : (rx ? rx.reps : 10) };
}
function warmupSetView(s, blockId, item, index, setIdx, rx) {
  const logged = warmupSetBag(s, blockId, index);
  const rec = logged && logged[setIdx];
  const pre = warmupPrefill(item.name, setIdx, rx);
  const legacyDone = !logged && !!(s?.blocks?.[blockId]?.warmupPrep?.[index] || s?.blocks?.[blockId]?.warmupPrep?.[String(index)]);
  return {
    weightKg: rec && rec.weightKg !== undefined ? rec.weightKg : pre.weightKg,
    reps: rec && rec.reps != null ? rec.reps : pre.reps,
    doneAt: rec?.doneAt || (legacyDone ? (s.blocks[blockId].warmupPrep[index] || s.blocks[blockId].warmupPrep[String(index)]) : null),
  };
}
function ensureWarmupSet(s, blockId, index, setIdx) {
  const w = s.planSnapshot || workoutById(s.workoutId);
  const b = w && w.blocks.find((x) => x.id === blockId);
  const item = b && b.sessionWarmup && b.sessionWarmup.items[index];
  const rx = parseWarmupRx(item && item.detail);
  const view = warmupSetView(s, blockId, item || { name: '' }, index, setIdx, rx);
  const bag = ((s.blocks[blockId] ||= {}).warmupSets ||= {});
  const arr = (bag[index] ||= []);
  if (!arr[setIdx]) arr[setIdx] = { weightKg: view.weightKg ?? null, reps: view.reps ?? null, doneAt: view.doneAt || null };
  return arr[setIdx];
}
function syncWarmupPrepFromSets(s, blockId, index) {
  const w = s.planSnapshot || workoutById(s.workoutId);
  const b = w && w.blocks.find((x) => x.id === blockId);
  const item = b && b.sessionWarmup && b.sessionWarmup.items[index];
  const rx = parseWarmupRx(item && item.detail);
  if (!rx) return;
  const arr = warmupSetBag(s, blockId, index) || [];
  const allDone = rx.sets > 0 && Array.from({ length: rx.sets }, (_, n) => arr[n] && arr[n].doneAt).every(Boolean);
  const doneP = ((s.blocks[blockId] ||= {}).warmupPrep ||= {});
  if (allDone) doneP[index] = arr[rx.sets - 1].doneAt;
  else delete doneP[index];
}
function wuStepper(blockId, index, setIdx, field, value, unit, step, text) {
  const shown = text ?? (value == null ? '–' : (field === 'weightKg' ? fmtKg(value) : String(value)));
  return `<div class="step"><button data-act="wu-adj" data-block="${esc(blockId)}" data-i="${index}" data-n="${setIdx}" data-field="${field}" data-d="${-step}" aria-label="decrease ${unit}">−</button>
    <div class="val" data-wuedit="${field}" data-block="${esc(blockId)}" data-i="${index}" data-n="${setIdx}" role="button"><b>${esc(shown)}</b><small>${unit}</small></div>
    <button data-act="wu-adj" data-block="${esc(blockId)}" data-i="${index}" data-n="${setIdx}" data-field="${field}" data-d="${step}" aria-label="increase ${unit}">+</button></div>`;
}
function warmupItemHtml(b, it, i, sess, doneP) {
  const rx = parseWarmupRx(it.detail);
  if (!rx) {
    return `<button class="wuitem ${doneP[i] ? 'isdone' : ''}" data-act="wu-prep" data-block="${b.id}" data-i="${i}"><span class="wutick">${doneP[i] ? '✓' : ''}</span><span><b>${esc(it.name)}</b> <span class="muted">${esc(it.detail || '')}</span></span></button>`;
  }
  const sets = Array.from({ length: rx.sets }, (_, n) => {
    const v = warmupSetView(sess, b.id, it, i, n, rx);
    const isBW = v.weightKg == null;
    return `<div class="wuset ${v.doneAt ? 'isdone' : ''}"><div class="n">${n + 1}</div>
      ${wuStepper(b.id, i, n, 'weightKg', v.weightKg, isBW ? '' : 'kg', 0.5, isBW ? 'BW' : fmtKg(v.weightKg))}
      ${wuStepper(b.id, i, n, 'reps', v.reps, 'reps', 1, v.reps == null ? '–' : String(v.reps))}
      <button class="done" data-act="wu-tick" data-block="${b.id}" data-i="${i}" data-n="${n}" aria-label="Mark ${esc(it.name)} set ${n + 1} done">${v.doneAt ? '✓' : ''}</button></div>`;
  }).join('');
  const doneN = Array.from({ length: rx.sets }, (_, n) => warmupSetView(sess, b.id, it, i, n, rx).doneAt).filter(Boolean).length;
  return `<div class="wulog ${doneN === rx.sets ? 'isdone' : ''}"><div class="wuloghead"><b>${esc(it.name)}</b> <span class="muted">${esc(it.detail || '')}</span> <span class="muted small">${doneN}/${rx.sets}</span></div>${sets}</div>`;
}
function adjustWarmupSet(blockId, index, setIdx, field, d) {
  const s = ensureSession(viewWorkoutId); if (!s) return;
  const rec = ensureWarmupSet(s, blockId, index, setIdx);
  const cur = rec[field] ?? 0;
  let nv = field === 'weightKg' ? Math.round((cur + d) * 100) / 100 : Math.round(cur + d);
  if (nv < 0) nv = 0;
  rec[field] = nv;
  carryWarmupField(s, blockId, index, setIdx, field, nv);
  save(); render();
}
function carryWarmupField(s, blockId, index, setIdx, field, value) {
  const w = s.planSnapshot || workoutById(s.workoutId);
  const b = w && w.blocks.find((x) => x.id === blockId);
  const rx = parseWarmupRx(b && b.sessionWarmup && b.sessionWarmup.items[index] && b.sessionWarmup.items[index].detail);
  if (!rx) return;
  for (let n = setIdx + 1; n < rx.sets; n++) {
    const later = ensureWarmupSet(s, blockId, index, n);
    if (!later.doneAt) later[field] = value;
  }
}
function tickWarmupSet(blockId, index, setIdx) {
  const s = ensureSession(viewWorkoutId); if (!s) return;
  const rec = ensureWarmupSet(s, blockId, index, setIdx);
  if (rec.doneAt) delete rec.doneAt; else rec.doneAt = isoLocal(Date.now());
  syncWarmupPrepFromSets(s, blockId, index);
  startClock(s); save(); render();
}
function startWarmupEdit(valEl) {
  if (valEl.querySelector('input')) return;
  const s = currentFor(viewWorkoutId);
  const w = activeWorkout(viewWorkoutId, s);
  const b = w && w.blocks.find((x) => x.id === valEl.dataset.block);
  const item = b && b.sessionWarmup && b.sessionWarmup.items[+valEl.dataset.i];
  const rec = warmupSetView(s, valEl.dataset.block, item || { name: '' }, +valEl.dataset.i, +valEl.dataset.n, parseWarmupRx(item && item.detail));
  const field = valEl.dataset.wuedit;
  const cur = field === 'weightKg' ? rec.weightKg : rec.reps;
  const inp = document.createElement('input');
  inp.type = 'text';
  inp.inputMode = field === 'weightKg' ? 'decimal' : 'numeric';
  inp.className = 'valinput wuvalinput';
  inp.value = cur == null ? '' : (field === 'weightKg' ? fmtKg(cur) : String(cur));
  inp.dataset.block = valEl.dataset.block; inp.dataset.i = valEl.dataset.i; inp.dataset.n = valEl.dataset.n; inp.dataset.field = field;
  valEl.querySelector('b').style.display = 'none';
  valEl.appendChild(inp);
  inp.focus(); inp.select();
}
function commitWarmupEdit(inp) {
  if (inp.dataset.done) return;
  inp.dataset.done = '1';
  const v = parseTyped(inp.value);
  if (v == null) { render(); return; }
  const s = ensureSession(viewWorkoutId); if (!s) return;
  const rec = ensureWarmupSet(s, inp.dataset.block, +inp.dataset.i, +inp.dataset.n);
  rec[inp.dataset.field] = v;
  carryWarmupField(s, inp.dataset.block, +inp.dataset.i, +inp.dataset.n, inp.dataset.field, v);
  save(); render();
}
document.addEventListener('click', (e) => {
  const v = e.target.closest('.step .val[data-wuedit]');
  if (v) startWarmupEdit(v);
});
document.addEventListener('focusout', (e) => { if (e.target.classList?.contains('wuvalinput')) commitWarmupEdit(e.target); });
document.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.classList?.contains('wuvalinput')) e.target.blur(); });

function liveWarmupChecklist(s) {
  if (!s) return null;
  const w = s.planSnapshot || (s.workoutId ? workoutById(s.workoutId) : null);
  const blocks = warmupBlocksOf(w);
  if (!blocks.length) return null;
  const items = [];
  for (const b of blocks) {
    const doneP = (s.blocks && s.blocks[b.id] && s.blocks[b.id].warmupPrep) || {};
    b.sessionWarmup.items.forEach((it, i) => {
      const rx = parseWarmupRx(it.detail);
      const tickAt = doneP[i] || doneP[String(i)] || null;
      if (!rx) {
        items.push({ name: it.name, detail: it.detail || '', blockId: b.id, index: i, done: !!tickAt, doneAt: tickAt || null });
        return;
      }
      const sets = Array.from({ length: rx.sets }, (_, n) => {
        const v = warmupSetView(s, b.id, it, i, n, rx);
        return { set: n + 1, weightKg: v.weightKg ?? null, reps: v.reps ?? null, done: !!v.doneAt, doneAt: v.doneAt || null };
      });
      const doneSets = sets.filter((x) => x.done);
      const done = doneSets.length === sets.length && sets.length > 0;
      items.push({ name: it.name, detail: it.detail || '', blockId: b.id, index: i, sets, done, doneAt: done ? (doneSets[doneSets.length - 1].doneAt || tickAt) : null });
    });
  }
  return { title: blocks[0].sessionWarmup.title || 'Session warm-up', blockId: blocks[0].id, items, done: items.filter((x) => x.done).length, total: items.length };
}
function collectWarmupChecklist(s) {
  const live = liveWarmupChecklist(s);
  if (live) return live;
  if (s && s.warmupChecklist && Array.isArray(s.warmupChecklist.items) && s.warmupChecklist.items.length) return s.warmupChecklist;
  return null;
}
function snapshotWarmupChecklist(s) {
  const c = liveWarmupChecklist(s);
  if (c) s.warmupChecklist = c; else delete s.warmupChecklist;
  return c;
}
function warmupSummaryText(s) {
  const c = collectWarmupChecklist(s);
  return c ? `warm-up ${c.done}/${c.total}` : '';
}
function fmtWarmupSet(st) {
  const w = st.weightKg == null ? 'BW' : `${fmtKg(st.weightKg)} kg`;
  return `${w} × ${st.reps ?? '–'}`;
}
function warmupChecklistHtml(s, opts) {
  const c = collectWarmupChecklist(s);
  if (!c) return '';
  const edit = opts && opts.edit;
  const rows = c.items.map((it) => {
    const tick = it.done ? '✓' : '–';
    const when = it.doneAt ? ` · ${hhmm(it.doneAt)}` : '';
    const setLines = Array.isArray(it.sets) ? it.sets.map((st) => {
      if (edit) {
        return `<div class="edwu"><button class="done ${st.done ? 'on' : ''}" data-ed="wuset" data-block="${esc(it.blockId)}" data-i="${it.index}" data-n="${st.set - 1}" aria-label="Toggle ${esc(it.name)} set ${st.set}">${st.done ? '✓' : ''}</button>
          <div class="wusetedit"><span class="muted small">Set ${st.set}</span>
            <input class="edin" type="number" inputmode="decimal" step="any" min="0" data-ed="wufield" data-block="${esc(it.blockId)}" data-i="${it.index}" data-n="${st.set - 1}" data-field="weightKg" value="${st.weightKg ?? ''}" placeholder="kg">
            <span class="muted small">kg ×</span>
            <input class="edin" type="number" inputmode="numeric" min="0" data-ed="wufield" data-block="${esc(it.blockId)}" data-i="${it.index}" data-n="${st.set - 1}" data-field="reps" value="${st.reps ?? ''}" placeholder="reps"></div></div>`;
      }
      return `<div class="wuitemhist ${st.done ? '' : 'miss'}">${st.done ? '✓' : '–'} Set ${st.set}: ${esc(fmtWarmupSet(st))}${st.doneAt ? ` <span class="muted small">${hhmm(st.doneAt)}</span>` : ''}</div>`;
    }).join('') : '';
    if (edit && !it.sets) {
      return `<div class="edwu"><button class="done ${it.done ? 'on' : ''}" data-ed="wu" data-block="${esc(it.blockId)}" data-i="${it.index}" aria-label="Toggle ${esc(it.name)}">${it.done ? '✓' : ''}</button>
        <div><b>${esc(it.name)}</b> <span class="muted small">${esc(it.detail || '')}${when}</span></div></div>`;
    }
    if (edit && it.sets) return `<div class="edwuhead"><b>${esc(it.name)}</b> <span class="muted small">${esc(it.detail || '')}</span></div>${setLines}`;
    return `<div class="wuitemhist ${it.done ? '' : 'miss'}">${tick} ${esc(it.name)}${it.detail ? ` <span class="muted small">${esc(it.detail)}</span>` : ''}<span class="muted small">${when}</span>${setLines}</div>`;
  }).join('');
  return `<div class="hgroup"><div class="hname">${esc(c.title || 'Session warm-up')}</div><div class="muted small">${c.done} of ${c.total} ticked</div>${rows}</div>`;
}
function warmupSessions() {
  return pgFinished().map((s) => ({ s, c: collectWarmupChecklist(s) })).filter((x) => x.c);
}
function pgWarmupsHtml() {
  const rows = warmupSessions().slice().sort((a, b) => String(b.s.startedAt || b.s.date).localeCompare(String(a.s.startedAt || a.s.date)));
  if (!rows.length) return '<p class="muted">No finished sessions with a warm-up checklist yet.</p>';
  const recent = rows.slice(0, 8);
  const tot = recent.reduce((a, x) => a + x.c.total, 0), done = recent.reduce((a, x) => a + x.c.done, 0);
  const pct = tot ? Math.round(done / tot * 100) : 0;
  const full = recent.filter((x) => x.c.done === x.c.total).length;
  const byItem = new Map();
  for (const x of rows) for (const it of x.c.items) {
    const e = byItem.get(it.name) || { name: it.name, n: 0, done: 0, last: null, logs: [] };
    e.n++; if (it.done) e.done++;
    if (Array.isArray(it.sets) && it.sets.some((st) => st.done)) {
      const logged = it.sets.filter((st) => st.done);
      e.last = logged.map((st) => fmtWarmupSet(st)).join(', ');
      e.logs.push({ date: x.s.date, text: e.last });
    }
    byItem.set(it.name, e);
  }
  const items = [...byItem.values()].sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
  return `<div class="pgcard"><h3>Warm-up consistency</h3>
      <div class="muted small">Last ${recent.length} session${recent.length > 1 ? 's' : ''}: ${done}/${tot} items · ${full} fully ticked</div>
      <div class="wubar" aria-hidden="true"><i style="width:${pct}%"></i></div>
      <div class="muted small">${pct}% completed</div></div>
    <div class="pgcard"><h3>By move</h3><div class="wuhist">${items.map((e) => `<div class="wurow"><span>${esc(e.name)}${e.last ? `<div class="muted small">Last: ${esc(e.last)}</div>` : ''}${e.logs.slice(1, 3).map((l) => `<div class="muted small">${esc(fmtDayLabel(l.date))} · ${esc(l.text)}</div>`).join('')}</span><b>${e.done}/${e.n}</b></div>`).join('')}</div></div>
    <div class="pgcard"><h3>Recent sessions</h3>${recent.map((x) => `<button class="hitem" data-pg="session" data-id="${esc(x.s.id)}"><div><b>${esc(fmtDayLabel(x.s.date))}</b> <span class="muted small">${esc(x.s.workoutTitle || '')}</span></div>
      <div class="muted small">${x.c.done} of ${x.c.total} · ${esc(x.c.title || 'Session warm-up')}</div></button>`).join('')}</div>`;
}
function historyWarmupsHtml() {
  const rows = db.sessions.filter((s) => s && s.endedAt).map((s) => ({ s, c: collectWarmupChecklist(s) })).filter((x) => x.c)
    .sort((a, b) => String(b.s.startedAt || b.s.date).localeCompare(String(a.s.startedAt || a.s.date)));
  if (!rows.length) return '<p class="muted">No warm-up checklists in finished sessions yet.</p>';
  return `<p class="muted small">${rows.length} session${rows.length > 1 ? 's' : ''} with a warm-up checklist</p>` + rows.slice(0, historyLimit).map((x) =>
    `<button class="hitem" data-hsession="${esc('app:' + x.s.id)}"><div><b>${esc(fmtDayLabel(x.s.date))}</b> <span class="muted small">${esc(x.s.workoutTitle || '')}</span></div>
      <div class="muted small">${x.c.done} of ${x.c.total} ticked · ${esc(x.c.title || 'Session warm-up')}</div></button>`).join('')
    + (rows.length > historyLimit ? '<button class="hitem more" data-hmore>Show more</button>' : '');
}

// ---------- MoveKit exercise catalog (CC BY 4.0 metadata only, tt-v24) ----------
let catalog = null;
let catalogIndex = [];
const CATALOG_STOP = new Set(['the', 'and', 'with', 'for', 'from', 'bar']);
function catalogNorm(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); }
function catalogTokens(s) { return catalogNorm(s).split(' ').filter((w) => w.length > 1 && !CATALOG_STOP.has(w)); }
function indexCatalog(data) {
  catalog = data && Array.isArray(data.exercises) ? data : null;
  catalogIndex = catalog ? catalog.exercises.map((e) => {
    const names = [e.name].concat(e.aliases || []);
    const hay = catalogNorm([e.name].concat(e.aliases || [], e.primaryMuscles || [], e.secondaryMuscles || [], e.equipment || [], e.movementPattern || []).join(' '));
    return { e, nameNorm: catalogNorm(e.name), aliasNorms: (e.aliases || []).map(catalogNorm), norms: names.map(catalogNorm), tokens: new Set(names.flatMap(catalogTokens)), hay };
  }) : [];
}
function catalogFind(name) {
  if (!catalogIndex.length || !name) return null;
  const n = catalogNorm(name);
  const nt = catalogTokens(name);
  let best = null, bestScore = 0;
  for (const row of catalogIndex) {
    if (row.norms.includes(n)) return row.e;
    let score = 0;
    if (row.norms.some((x) => x.includes(n) || n.includes(x))) score += 6;
    score += nt.filter((t) => row.tokens.has(t) || row.hay.includes(t)).length * 2;
    if (score > bestScore) { bestScore = score; best = row.e; }
  }
  return bestScore >= 4 ? best : null;
}
function catalogSearch(query, opts) {
  opts = opts || {};
  const q = catalogNorm(query);
  const qTokens = catalogTokens(query);
  const muscle = opts.muscle || '';
  const equipment = opts.equipment || '';
  const exclude = catalogNorm(opts.exclude || '');
  const limit = opts.limit || 12;
  const out = [];
  for (const row of catalogIndex) {
    const e = row.e;
    if (exclude && (row.norms.includes(exclude) || catalogNorm(e.name) === exclude)) continue;
    if (muscle && !(e.primaryMuscles || []).includes(muscle) && !(e.secondaryMuscles || []).includes(muscle)) continue;
    if (equipment && !(e.equipment || []).includes(equipment)) continue;
    let score = 0;
    if (!q) score = 1;
    else {
      if (row.nameNorm === q) score += 40;
      else if (row.aliasNorms.includes(q)) score += 32;
      else if (row.nameNorm.startsWith(q)) score += 24;
      else if (row.aliasNorms.some((x) => x.startsWith(q))) score += 16;
      else if (row.nameNorm.includes(q) || row.aliasNorms.some((x) => x.includes(q))) score += 10;
      else if (row.hay.includes(q)) score += 4;
      const nameHit = qTokens.filter((t) => row.nameNorm.includes(t)).length;
      const anyHit = qTokens.filter((t) => row.hay.includes(t)).length;
      score += nameHit * 6 + anyHit * 2;
      if (qTokens.length && nameHit === qTokens.length) score += 10;
      else if (qTokens.length && anyHit === qTokens.length) score += 4;
    }
    if (score > 0) out.push({ e, score });
  }
  out.sort((a, b) => b.score - a.score || a.e.name.localeCompare(b.e.name));
  return out.slice(0, limit).map((x) => x.e);
}
function inferCatalogProfile(name) {
  const found = catalogFind(name);
  if (found) return found;
  const n = catalogNorm(name);
  const p = { name, primaryMuscles: [], secondaryMuscles: [], equipment: [], movementPattern: [], isUnilateral: /single|one arm|unilateral|split/.test(n) };
  const add = (arr, v) => { if (v && !arr.includes(v)) arr.push(v); };
  if (/bench|chest|fly|dip|push up|pushup/.test(n)) { add(p.primaryMuscles, 'Chest'); add(p.movementPattern, 'Push'); }
  if (/squat|leg press|leg ext/.test(n)) { add(p.primaryMuscles, 'Quadriceps'); add(p.movementPattern, 'Squat'); }
  if (/lunge|split|step up|stepup/.test(n)) { add(p.primaryMuscles, 'Quadriceps'); add(p.movementPattern, 'Lunge'); }
  if (/deadlift|hinge|rdl|good morning|hip thrust|pull through/.test(n)) { add(p.primaryMuscles, /thrust/.test(n) ? 'Glutes' : 'Hamstrings'); add(p.movementPattern, 'Hinge'); }
  if (/row|pulldown|pull up|pullup|chin|face pull/.test(n)) { add(p.primaryMuscles, 'Back'); add(p.movementPattern, 'Pull'); }
  if ((/press|raise|delt|shoulder/.test(n)) && !/bench|leg press/.test(n)) { add(p.primaryMuscles, 'Shoulders'); add(p.movementPattern, /raise|fly|delt/.test(n) ? 'Isolation' : 'Push'); }
  if (/curl/.test(n)) { add(p.primaryMuscles, 'Biceps'); add(p.movementPattern, 'Isolation'); }
  if (/tricep|pushdown|skull/.test(n)) { add(p.primaryMuscles, 'Triceps'); add(p.movementPattern, 'Isolation'); }
  if (/calf/.test(n)) { add(p.primaryMuscles, 'Calves'); add(p.movementPattern, 'Isolation'); }
  if (/plank|crunch|bridge|dead bug|leg raise|lever/.test(n)) { add(p.primaryMuscles, 'Core'); add(p.movementPattern, 'Core'); }
  if (/dumbbell/.test(n)) add(p.equipment, 'Dumbbell');
  else if (/barbell|zercher/.test(n)) add(p.equipment, 'Barbell');
  else if (/cable/.test(n)) add(p.equipment, 'Cable Machine');
  else if (/machine/.test(n)) add(p.equipment, 'Machine');
  else if (/bodyweight|pull up|dip|plank/.test(n)) add(p.equipment, 'Bodyweight');
  return p;
}
function catalogMeta(e) {
  return [(e.primaryMuscles || []).join(', '), (e.equipment || []).join(', '), (e.movementPattern || []).join(', '), e.isUnilateral ? 'unilateral' : ''].filter(Boolean).join(' · ');
}
function catalogResultsHtml(list, attr) {
  if (!catalogIndex.length) return '<p class="muted small">Exercise catalog is not loaded. You can still type a custom name.</p>';
  if (!list.length) return '<p class="muted small">No catalog match. You can still type a custom name.</p>';
  return list.map((e) => `<button type="button" class="catitem" ${attr}="${esc(e.name)}"><b>${esc(e.name)}</b><span class="muted small">${esc(catalogMeta(e))}</span></button>`).join('');
}
function fillCatalogFilters(muscleSel, equipSel) {
  const muscles = (catalog && catalog.muscles) || [];
  const equipment = (catalog && catalog.equipment) || [];
  if (muscleSel && muscleSel.options.length <= 1) muscleSel.innerHTML = '<option value="">Any muscle</option>' + muscles.map((m) => `<option value="${esc(m)}">${esc(m)}</option>`).join('');
  if (equipSel && equipSel.options.length <= 1) equipSel.innerHTML = '<option value="">Any equipment</option>' + equipment.map((m) => `<option value="${esc(m)}">${esc(m)}</option>`).join('');
}
function refreshSwapCatalog() {
  fillCatalogFilters($('#swapmuscle'), $('#swapequip'));
  const q = ($('#swapname') && $('#swapname').value) || '';
  const muscle = $('#swapmuscle')?.value || '';
  const equipment = $('#swapequip')?.value || '';
  const box = $('#swapresults'); if (!box) return;
  if (!q && !muscle && !equipment) { box.innerHTML = ''; return; }
  const list = catalogSearch(q, { muscle, equipment, exclude: swapCtx && swapCtx.origName, limit: 10 });
  box.innerHTML = catalogResultsHtml(list, 'data-swapchip');
}
function refreshAddCatalog() {
  fillCatalogFilters($('#addexmuscle'), $('#addexequip'));
  const q = ($('#addexname') && $('#addexname').value) || '';
  const muscle = $('#addexmuscle')?.value || '';
  const equipment = $('#addexequip')?.value || '';
  const box = $('#addexresults'); if (!box) return;
  if (!q && !muscle && !equipment) { box.innerHTML = ''; return; }
  const list = catalogSearch(q, { muscle, equipment, limit: 10 });
  box.innerHTML = catalogResultsHtml(list, 'data-addchip');
}
function planCatalogHtml(bid, exid, name) {
  const list = catalogSearch(name, { limit: 5 });
  if (!list.length) return '';
  return `<div class="catmini" data-plmini="${esc(bid)}|${esc(exid)}">${list.map((e) => `<button type="button" class="catitem" data-pl="pick" data-bid="${esc(bid)}" data-exid="${esc(exid)}" data-name="${esc(e.name)}"><b>${esc(e.name)}</b><span class="muted small">${esc(catalogMeta(e))}</span></button>`).join('')}</div>`;
}
async function loadCatalogJson() {
  const fromNet = fetch('exercises.json', { cache: 'no-cache' }).then((r) => { if (!r.ok) throw new Error('exercises.json HTTP ' + r.status); return r.json(); });
  try { return await withTimeout(fromNet, BOOT_NET_TIMEOUT_MS); }
  catch (e) {
    const c = await cachedJson('exercises.json');
    if (c) { fromNet.catch(() => {}); return c; }
    try { return await withTimeout(fromNet, 8000); } catch { return null; }
  }
}

// ---------- boot ----------
// Boot that always ends with something on screen (14 Dec 2026): plan.json is fetched with a ~4 s timeout and falls back to
// the offline copy; any error is shown instead of leaving "Loading…". Stored logs (localStorage) are never changed here.
// One-time corrections to already-finished sessions on this phone (idempotent). 14 Dec 2026: Mon Push set 4 of Behind the Neck
// Push Press was done but not ticked; the same fix was applied to the synced copy in MrLobl/training-logs.
function applyLocalFixes() {
  const s = db.sessions.find((x) => x.id === 'mxmgi188sh7om'); if (!s) return;
  const key = 'btn-push-press|btn-push-press|3';
  if (s.sets[key]) return;
  const add = { weightKg: 47.5, reps: 5, durationSec: null, blockId: 'btn-push-press', exerciseId: 'btn-push-press', exercise: 'Behind the Neck Push Press', idx: 3, warmup: false,
    target: { weightKg: 47.5, reps: 5, repsMax: null, durationSec: null }, note: '', doneAt: '2026-12-14T11:01:40+11:00',
    userNote: 'Added after the workout: he did this set but forgot to tick it (time estimated)' };
  const sets = {};
  for (const [k, v] of Object.entries(s.sets)) { sets[k] = v; if (k === 'btn-push-press|btn-push-press|2') sets[key] = add; }
  if (!sets[key]) sets[key] = add;
  s.sets = sets; save();
}
const BOOT_NET_TIMEOUT_MS = 4000;
function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms);
    promise.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}
async function cachedJson(name) {
  try {
    if (!('caches' in window)) return null;
    const r = await caches.match(name, { ignoreSearch: true }) || await caches.match('./' + name, { ignoreSearch: true });
    return r ? await r.json() : null;
  } catch { return null; }
}
async function loadPlanJson() {
  const fromNet = fetch('plan.json', { cache: 'no-cache' }).then((r) => { if (!r.ok) throw new Error('plan.json HTTP ' + r.status); return r.json(); });
  try { return await withTimeout(fromNet, BOOT_NET_TIMEOUT_MS); }
  catch (e) {
    const c = await cachedJson('plan.json');
    if (c) { fromNet.catch(() => {}); return c; }
    return await withTimeout(fromNet, 15000); // nothing cached yet: give the network a bit longer, then show the error
  }
}
function showBootError(err, where) {
  const msg = (err && (err.message || err.name)) || String(err);
  try {
    const t = document.querySelector('#wtitle'); if (t && (t.textContent === 'Loading…' || where === 'boot')) t.textContent = 'Could not load';
    const main = document.querySelector('#main');
    if (main) main.innerHTML = `<div class="card" id="booterr"><div class="big-num">Something went wrong</div>
      <p>The app could not ${where === 'render' ? 'show the workout' : 'load the plan'}. Your logged workouts are safe on this phone.</p>
      <p class="muted small">Error: ${String(msg).replace(/[<>&]/g, '')}</p>
      <button class="primary" onclick="location.reload()">Try again</button></div>`;
  } catch {}
}
window.addEventListener('error', (e) => { if (document.querySelector('#wtitle')?.textContent === 'Loading…') showBootError(e.error || e.message, 'boot'); });
window.addEventListener('unhandledrejection', (e) => { if (document.querySelector('#wtitle')?.textContent === 'Loading…') showBootError(e.reason, 'boot'); });
const renderUnsafe = render;
render = function () {
  try { return renderUnsafe(); }
  catch (e) { console.error(e); showBootError(e, 'render'); }
};
async function boot() {
  try {
    defaultPlan = await loadPlanJson();
    if (!defaultPlan || !Array.isArray(defaultPlan.workouts)) throw new Error('plan.json is not a valid plan');
    const custom = PlanStore.load();
    plan = (custom && validatePlan(custom).ok) ? custom : defaultPlan;
  } catch (e) { showBootError(e, 'boot'); return; }
  try { indexCatalog(await loadCatalogJson()); } catch (e) { console.error(e); indexCatalog(null); }
  const today = new Date();
  // Resume an unfinished session from another day only if it is today's; otherwise show today.
  viewDate = today;
  viewWorkoutId = scheduledWorkoutId(today);
  try { applyLocalFixes(); restoreRun(); } catch (e) { console.error(e); }
  render();
  try { renderSyncUI(); syncRun(false); syncEdits(false); setInterval(() => { syncRun(false); syncEdits(false); }, 60000); } catch (e) { console.error(e); }
  setInterval(() => { updateClock(); renderTimer(); }, 250);
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('sw.js').then((r) => r.update()).catch(() => {});
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { if (db.current) keepAwake(true); try { renderTimer(); } catch {} } });
}
boot();
