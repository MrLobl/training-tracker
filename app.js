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
  const w = workoutById(viewWorkoutId); if (!w) return;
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
    planSnapshot: workout, sets: {}, blocks: {},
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

// Prefill for a set: current session value > last time same set (same warmup flag) > plan.
function prefill(sess, block, ex, idx) {
  const lead = typeof idx === 'string' && idx.startsWith('L');
  const key = lead ? leadKey(block, ex, idx.slice(1)) : setKey(block.id, ex.id, idx);
  if (sess && sess.sets[key]) return sess.sets[key];
  const p = (lead ? (block.leadWarmups || [])[+idx.slice(1)] : ex.sets[idx]) || {};
  const v = { weightKg: p.weightKg ?? null, reps: p.reps ?? null, durationSec: p.durationSec ?? null };
  // Plan targets win (13 Dec 2026). Last logged values are only used for a field the plan leaves empty,
  // and are shown as a grey "Last: …" hint on the exercise instead.
  const last = block.fixed || lead ? null : lastLoggedSets(ex.name);
  if (last) {
    const same = last.sets.filter((x) => !!x.warmup === !!p.warmup);
    const warmBefore = ex.sets.slice(0, idx).filter((s) => s.warmup).length;
    const ordinal = p.warmup ? warmBefore : idx - warmBefore; // position among warmups / among work sets
    const m = same[ordinal];
    if (m) {
      if (p.weightKg == null && m.weightKg != null) v.weightKg = m.weightKg;
      if (p.reps == null && m.reps != null && ex.metric !== 'time') v.reps = m.reps;
      if (p.durationSec == null && m.durationSec != null) v.durationSec = m.durationSec;
    }
  }
  return v;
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
  const w = viewWorkoutId ? workoutById(viewWorkoutId) : null;
  const main = $('#main');
  if (!w) {
    $('#wtitle').textContent = 'Rest day';
    $('#wsub').textContent = 'Sunday: rest, optional walk';
    main.innerHTML = `<div class="rest-day card"><div class="big-num">Rest day</div><p class="muted">Pick a day above to see its workout.</p></div>`;
    updateClock();
    return;
  }
  const sess = currentFor(w.id);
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
  for (const b of orderedBlocks(w)) html += renderBlock(b, sess).replace('>', '>' + reorderBar(b.id, w)); // reorder controls sit inside their own card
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
  startClock(s); save(); render();
}
function mobTickAll(blockId) {
  const b = findBlock(blockId); if (!isMob(b)) return;
  const s = ensureSession(viewWorkoutId); if (!s) return;
  const items = (blockResult(s, blockId).items ||= {});
  b.items.forEach((_, i) => { if (!items[i]?.doneAt) items[i] = { doneAt: isoLocal(Date.now()), via: 'manual' }; });
  startClock(s); save(); render();
}

function summaryHtml(s) {
  const dur = sessionElapsedSec(s);
  const n = Object.values(s.sets).filter((x) => x.doneAt && !x.warmup).length;
  return `<div class="card summary"><div class="muted">Finished ${esc(s.date)}</div><div class="big-num">${fmtClock(dur)}</div><div class="muted">${n} work sets logged · started ${esc((s.startedAt || '').slice(11, 16))} · ended ${esc((s.endedAt || '').slice(11, 16))}</div></div>`;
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
    ${sw.items.map((it, i) => `<button class="wuitem ${doneP[i] ? 'isdone' : ''}" data-act="wu-prep" data-block="${b.id}" data-i="${i}"><span class="wutick">${doneP[i] ? '✓' : ''}</span><span><b>${esc(it.name)}</b> <span class="muted">${esc(it.detail || '')}</span></span></button>`).join('')}</div>` : '';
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
  const restTxt = block.type === 'strength' && block.restSec ? ` · rest ${fmtClock(block.restSec)}` : '';
  const lastTxt = last ? `Last: ${last.sets.map(fmtSetShort).join(', ')}` : '';
  const lastNotes = last ? last.sets.filter((x) => x.userNote).map((x) => `${x.warmup ? 'warm-up' : 'set'} “${x.userNote}”`) : [];
  return `<h3>${esc(ex.name)}</h3><div class="meta">${ex.sets.filter((s) => !s.warmup).length} work sets${restTxt}${ex.note ? ' · ' + esc(ex.note) : ''}${matchAllPill(block, ex, sess, metric)}</div>
    ${lastTxt ? `<div class="last">${esc(lastTxt)}</div>` : ''}${lastNotes.length ? `<div class="last">Last notes: ${esc(lastNotes.join('; '))}</div>` : ''}<div class="sets">${rows}</div>`;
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
  const w = workoutById(viewWorkoutId); if (!w) return null;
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
  const w = workoutById(viewWorkoutId);
  const b = w.blocks.find((x) => x.id === blockId) || [...plan.workouts.flatMap((x) => x.blocks)].find((x) => x.id === blockId);
  const ex = blockExercises(b).find((x) => x.id === exId);
  if (/^L\d+$/.test(idx)) { const n = +idx.slice(1); return { b, ex, idx: 'L' + n, p: Object.assign({ warmup: true }, (b.leadWarmups || [])[n] || {}) }; }
  return { b, ex, idx: +idx, p: ex.sets[+idx] };
}

// ---------- conditioning blocks ----------
function conditioningHtml(b, sess) {
  const r = sess?.blocks[b.id] || {};
  let body = '';
  if (b.type === 'emom') {
    const mins = r.minutes || {};
    const rows = Array.from({ length: b.minutes }, (_, i) => {
      const slot = b.slots[i % b.slots.length];
      const m = mins[i + 1] || {};
      return `<div class="rnd ${m.doneAt ? 'isdone' : ''}"><div class="lbl">Min ${i + 1}</div>
        <div><b>${esc(slot.name)}</b><div class="muted small">${esc(slot.detail || '')}</div></div>
        <button class="done" data-act="emom-min" data-block="${b.id}" data-min="${i + 1}">${m.doneAt ? '✓' : ''}</button></div>`;
    }).join('');
    body = `<div class="detail muted">${esc(b.note || '')}</div>
      <button class="condbtn" data-act="timer-start" data-block="${b.id}">${timer && timer.blockId === b.id ? 'Timer running' : `Start EMOM ${b.minutes}`}</button>
      <div class="rounds">${rows}</div>`;
  } else if (b.type === 'interval') {
    const rounds = r.rounds || {};
    const rows = Array.from({ length: b.rounds }, (_, i) => {
      const x = rounds[i + 1] || {};
      const cal = b.log?.some((l) => l.key === 'cal');
      return `<div class="rnd ${x.doneAt ? 'isdone' : ''}"><div class="lbl">Rd ${i + 1}</div>
        ${cal ? `<div class="step"><button data-act="rnd-adj" data-block="${b.id}" data-rnd="${i + 1}" data-d="-1">−</button><div class="val"><b>${x.cal ?? '–'}</b><small>cal</small></div><button data-act="rnd-adj" data-block="${b.id}" data-rnd="${i + 1}" data-d="1">+</button></div>` : '<div></div>'}
        <button class="done" data-act="rnd-done" data-block="${b.id}" data-rnd="${i + 1}">${x.doneAt ? '✓' : ''}</button></div>`;
    }).join('');
    body = `<div class="detail muted">${esc(b.detail || '')}</div>
      <button class="condbtn" data-act="timer-start" data-block="${b.id}">${timer && timer.blockId === b.id ? 'Timer running' : 'Start intervals'}</button>
      <div class="rounds">${rows}</div>`;
  } else if (b.type === 'amrap') {
    body = amrapBody(b, sess);
  } else if (b.type === 'steady') {
    body = `<div class="detail muted">${esc(b.detail || '')} · ${fmtClock(b.durationSec)}</div>
      <button class="condbtn" data-act="timer-start" data-block="${b.id}">${r.doneAt ? 'Done ✓ · run again' : 'Start timer'}</button>`;
  } else if (b.type === 'fortime') {
    body = `<div class="detail muted">${esc(b.detail || '')}</div>
      <button class="condbtn" data-act="timer-start" data-block="${b.id}">${timer && timer.blockId === b.id ? 'Stop' : 'Start stopwatch'}</button>
      ${r.timeSec != null ? `<div class="result">Time: ${fmtClock(r.timeSec)}</div>` : ''}
      <div class="score">${(b.log || []).map((l) => `<label>${esc(l.label)}<input type="number" inputmode="numeric" data-act="score" data-block="${b.id}" data-field="${l.key}" value="${r[l.key] ?? ''}"></label>`).join('')}</div>`;
  }
  return `<section class="card cond" data-block="${b.id}"><div class="ss-label">Conditioning</div><h3>${esc(b.name)}</h3>${body}${blockNoteHtml(b, sess)}</section>`;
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
function startRest(sec, label) {
  if (timer && timer.kind !== 'rest' && !timer.endedAt) return; // don't interrupt a running conditioning timer
  timer = { kind: 'rest', start: Date.now(), dur: sec, label };
  renderTimer();
}
function startBlockTimer(b) {
  if (timer && timer.blockId === b.id && !timer.endedAt && timer.kind !== 'fortime') return;
  const sess = ensureSession(viewWorkoutId); if (!sess) return;
  startClock(sess); save();
  const now = Date.now();
  if (b.type === 'emom') {
    timer = { kind: 'emom', blockId: b.id, start: now, minutes: b.minutes, slots: b.slots, lastTick: -1 };
  } else if (b.type === 'interval') {
    const phases = [];
    (b.prep || []).forEach((p, i) => {
      phases.push({ kind: 'prep', label: p.label, sec: p.sec });
      if (b.prepRestSec && i < b.prep.length - 1) phases.push({ kind: 'easy', label: 'Rest · next build-up', sec: b.prepRestSec });
    });
    for (let i = 1; i <= b.rounds; i++) {
      phases.push({ kind: 'work', label: `Round ${i} of ${b.rounds}`, sec: b.workSec, rnd: i });
      if (b.restSec && i < b.rounds) phases.push({ kind: 'easy', label: `Rest · next round ${i + 1}`, sec: b.restSec });
    }
    timer = { kind: 'interval', blockId: b.id, start: now, phases, lastPhase: -1 };
  } else if (b.type === 'amrap' || b.type === 'steady') {
    timer = { kind: b.type, blockId: b.id, start: now, dur: b.durationSec, lastTick: -1 };
  } else if (b.type === 'fortime') {
    if (timer && timer.kind === 'fortime' && timer.blockId === b.id) { // stop
      const t = (now - timer.start) / 1000;
      blockResult(sess, b.id).timeSec = Math.round(t);
      blockResult(sess, b.id).endedAt = isoLocal(now);
      timer = null; save(); render(); renderTimer(); return;
    }
    blockResult(sess, b.id).startedAt = isoLocal(now);
    timer = { kind: 'fortime', blockId: b.id, start: now };
  }
  keepAwake(true);
  render(); renderTimer();
}
function blockResult(sess, blockId) { return (sess.blocks[blockId] ||= {}); }

function renderTimer() {
  amrapTick();
  const el = $('#timer');
  if (!timer || timer.kind === 'amrap') { el.className = 'timer hidden'; el.innerHTML = ''; return; }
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
  } else if (t.kind === 'emom') {
    const el_ = (now - t.start) / 1000;
    const minute = Math.floor(el_ / 60); // 0-based
    if (minute >= t.minutes) {
      if (!t.endedAt) { t.endedAt = now; cue('end'); }
      cls += ' work'; label = 'EMOM done'; main = `${t.minutes} minutes complete`; clock = '✓';
      btns = `<button data-tact="skip" class="primary">Close</button>`;
    } else {
      const slot = t.slots[minute % t.slots.length];
      const next = t.slots[(minute + 1) % t.slots.length];
      const left = 60 - (el_ % 60);
      cls += ' work'; label = `EMOM · minute ${minute + 1} of ${t.minutes}`;
      main = esc(slot.name); sub = esc(slot.detail || '') + (minute + 1 < t.minutes ? ` · next: ${esc(next.name)}` : '');
      clock = fmtClock(Math.ceil(left));
      prog = (el_ % 60) / 60;
      btns = `<button data-tact="emom-done" class="primary">✓ Minute ${minute + 1} done</button><button data-tact="skip">Stop</button>`;
      if (t.lastTick !== minute) { t.lastTick = minute; cue('go'); flash();
      } else if (left <= 3 && t.lastSec !== Math.ceil(left)) { t.lastSec = Math.ceil(left); cue('tick'); }
    }
  } else if (t.kind === 'interval') {
    let acc = 0, idx = -1, into = 0;
    const el_ = (now - t.start) / 1000;
    for (let i = 0; i < t.phases.length; i++) { if (el_ < acc + t.phases[i].sec) { idx = i; into = el_ - acc; break; } acc += t.phases[i].sec; }
    if (idx === -1) {
      if (!t.endedAt) { t.endedAt = now; cue('end'); }
      cls += ' work'; label = 'Intervals done'; main = 'All rounds complete'; clock = '✓';
      btns = `<button data-tact="skip" class="primary">Close</button>`;
    } else {
      const p = t.phases[idx];
      cls += ' ' + p.kind; label = p.kind === 'work' ? 'Work' : p.kind === 'easy' ? 'Easy / rest' : 'Build-up';
      main = esc(p.label); clock = fmtClock(Math.ceil(p.sec - into)); prog = into / p.sec;
      const nx = t.phases[idx + 1]; sub = nx ? `next: ${esc(nx.label)} (${fmtClock(nx.sec)})` : 'last effort';
      btns = `<button data-tact="skip">Stop</button>`;
      if (t.lastPhase !== idx) { t.lastPhase = idx; cue(p.kind === 'easy' ? 'rest-end' : 'go'); flash(); }
      else if (p.sec - into <= 3 && p.sec >= 8 && t.lastSec !== Math.ceil(p.sec - into)) { t.lastSec = Math.ceil(p.sec - into); cue('tick'); }
    }
  } else if (t.kind === 'amrap' || t.kind === 'steady') {
    const left = t.dur - (now - t.start) / 1000;
    cls += ' work'; label = t.kind === 'amrap' ? 'AMRAP · time left' : 'Countdown';
    const b = findBlock(t.blockId); main = esc(b?.name || '');
    clock = fmtClock(Math.max(0, left)); prog = Math.min(1, (now - t.start) / 1000 / t.dur);
    btns = `<button data-tact="skip">Stop</button>`;
    if (left <= 0) {
      if (!t.endedAt) {
        t.endedAt = now; cue('end');
        const sess = currentFor(viewWorkoutId); if (sess && t.kind === 'steady') blockResult(sess, t.blockId).doneAt = isoLocal(now);
        save();
      }
      label += ' done'; clock = '✓';
      btns = `<button data-tact="skip" class="primary">Close</button>`;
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
    if (changed) { save(); render(); }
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
  } else if (t.kind === 'fortime') {
    cls += ' work'; label = 'Stopwatch'; main = esc(findBlock(t.blockId)?.name || '');
    clock = fmtClock((now - t.start) / 1000);
    btns = `<button data-tact="fortime-stop" class="primary">Stop & save time</button>`;
  }
  el.className = cls;
  el.innerHTML = `<div class="trow"><div><div class="tlabel">${label}</div><div class="tmain">${main}</div>${sub ? `<div class="tsub">${sub}</div>` : ''}</div><div class="tclock">${clock}</div></div>
    <div class="prog"><i style="width:${(prog * 100).toFixed(1)}%"></i></div><div class="tbtns">${btns}</div>`;
}
function flash() { const el = $('#timer'); el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); }
function findBlock(id) { for (const w of [workoutById(viewWorkoutId), ...plan.workouts]) { if (!w) continue; const b = w.blocks.find((x) => x.id === id); if (b) return b; } return null; }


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
      const s = currentFor(viewWorkoutId); if (s) { blockResult(s, b.id).finished = true; save(); }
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
  }));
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
  const wk = workoutById(viewWorkoutId);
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
document.addEventListener('focusout', (e) => { if (e.target.classList?.contains('valinput')) commitEdit(e.target); });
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
    save(); render(); renderTimer(); return;
  } else if (act === 'timer-start') {
    startBlockTimer(findBlock(btn.dataset.block));
  } else if (act === 'emom-min') {
    const s = ensureSession(viewWorkoutId); if (!s) return;
    const mins = (blockResult(s, btn.dataset.block).minutes ||= {});
    const m = (mins[btn.dataset.min] ||= {});
    if (m.doneAt) delete m.doneAt; else m.doneAt = isoLocal(Date.now());
    save(); render();
  } else if (act === 'rnd-done') {
    const s = ensureSession(viewWorkoutId); if (!s) return;
    const x = ((blockResult(s, btn.dataset.block).rounds ||= {})[btn.dataset.rnd] ||= {});
    if (x.doneAt) delete x.doneAt; else x.doneAt = isoLocal(Date.now());
    save(); render();
  } else if (act === 'rnd-adj') {
    const s = ensureSession(viewWorkoutId); if (!s) return;
    const x = ((blockResult(s, btn.dataset.block).rounds ||= {})[btn.dataset.rnd] ||= {});
    x.cal = Math.max(0, (x.cal || 0) + (+btn.dataset.d));
    save(); render();
  }
});

document.addEventListener('input', (e) => {
  const inp = e.target.closest('[data-act="score"]'); if (!inp) return;
  const s = ensureSession(viewWorkoutId); if (!s) return;
  const v = inp.value === '' ? null : +inp.value;
  blockResult(s, inp.dataset.block)[inp.dataset.field] = v;
  save();
});

$('#clock').addEventListener('click', () => {
  if (!viewWorkoutId) return;
  unlockAudio();
  const s = ensureSession(viewWorkoutId); if (!s) return;
  startClock(s); save(); keepAwake(true); render();
});
$('#menubtn').addEventListener('click', () => { $('#soundstate').textContent = db.settings.sound ? 'on' : 'off'; $('#menu').showModal(); });

function toggleSet(key) {
  const s = ensureSession(viewWorkoutId); if (!s) return;
  const { b, ex, idx, p } = findSet(key);
  const st = s.sets[key];
  if (st?.doneAt) { delete st.doneAt; save(); render(); return; }
  const v = prefill(s, b, ex, idx);
  s.sets[key] = Object.assign({}, v, st || {}, {
    blockId: b.id, exerciseId: ex.id, exercise: ex.name, idx, warmup: !!p.warmup,
    target: { weightKg: p.weightKg ?? null, reps: p.reps ?? null, repsMax: p.repsMax ?? null, durationSec: p.durationSec ?? null },
    note: p.note || '', doneAt: isoLocal(Date.now()),
  });
  startClock(s);
  save(); keepAwake(true);
  // Rest: straight sets -> after each set. Supersets -> after the round (all exercises done for that round).
  // No rest timer after the extra lead warm-up sets added on 10 Dec 2026.
  if (b.restSec && !(typeof idx === 'string' && idx.startsWith('L'))) {
    let go = true;
    if (b.type === 'superset') {
      go = b.exercises.every((x) => idx >= x.sets.length || s.sets[setKey(b.id, x.id, idx)]?.doneAt);
    }
    if (go && hasLaterWork(b, idx)) startRest(b.restSec, b.type === 'superset' ? `After ${b.name}` : `After ${ex.name}`);
  }
  render();
}
function hasLaterWork(b, idx) {
  const w = workoutById(viewWorkoutId);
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
  }));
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

function finishSession() {
  const s = currentFor(viewWorkoutId); if (!s) return;
  if (!confirm('Finish this workout and save it to history?')) return;
  startClock(s);
  s.endedAt = isoLocal(Date.now());
  db.sessions.push(s); db.current = null;
  timer = null; amrapTimer = null;
  save(); keepAwake(false); render(); renderTimer();
  window.scrollTo(0, 0);
  if (typeof syncRun === 'function') syncRun(false);
}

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
  else if (a === 'emom-done') {
    const minute = Math.floor((Date.now() - timer.start) / 60000) + 1;
    const s = ensureSession(viewWorkoutId);
    if (s && minute <= timer.minutes) { ((blockResult(s, timer.blockId).minutes ||= {})[minute] ||= {}).doneAt = isoLocal(Date.now()); save(); render(); }
  } else if (a === 'fortime-stop') {
    startBlockTimer(findBlock(timer.blockId)); return;
  }
  renderTimer();
}

// ---------- menu / export ----------
function onMenu(a) {
  if (a === 'close') $('#menu').close();
  else if (a === 'close-history') $('#history').close();
  else if (a === 'sound') { db.settings.sound = !db.settings.sound; save(); $('#soundstate').textContent = db.settings.sound ? 'on' : 'off'; unlockAudio(); beep(880, 120); }
  else if (a === 'export-json') exportLog('json');
  else if (a === 'copy-session') copyLog('session');
  else if (a === 'copy-all') copyLog('all');
  else if (a === 'export-csv') exportLog('csv');
  else if (a === 'history') { showHistory(); }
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
        logged_at: st.doneAt || '', done: !!st.doneAt, note: joinNote(st.note, st.userNote),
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
      if (b.type === 'amrap' && (r.rounds != null || r.reps != null)) {
        rows.push(Object.assign({}, base, { block: bid, item: b.name, kind: 'amrap', set: '', weight_kg: '', reps: r.reps ?? '', duration_s: b.durationSec ?? '', distance_m: '', calories: '', logged_at: '', done: true, note: `score ${r.rounds ?? 0} rounds + ${r.reps ?? 0} reps` }));
      }
      if (b.type === 'steady' && r.doneAt) {
        rows.push(Object.assign({}, base, { block: bid, item: b.name, kind: 'steady', set: 1, weight_kg: '', reps: '', duration_s: b.durationSec ?? '', distance_m: '', calories: '', logged_at: r.doneAt, done: true, note: b.detail || '' }));
      }
      if (b.type === 'fortime' && r.timeSec != null) {
        const extra = (b.log || []).map((l) => (r[l.key] != null ? `${l.label} ${r[l.key]}` : '')).filter(Boolean).join('; ');
        rows.push(Object.assign({}, base, { block: bid, item: b.name, kind: 'for_time', set: 1, weight_kg: '', reps: '', duration_s: r.timeSec, distance_m: b.distanceM ?? '', calories: '', logged_at: r.endedAt || '', done: true, note: extra }));
      }
      if (r.note) { // conditioning block note (14 Dec 2026): added to this block's rows, or its own row if nothing was logged
        if (rows.length > rowsBefore) { for (let q = rowsBefore; q < rows.length; q++) rows[q].note = joinNote(rows[q].note, r.note); }
        else rows.push(Object.assign({}, base, { block: bid, item: b.name || bid, kind: 'block-note', set: '', weight_kg: '', reps: '', duration_s: '', distance_m: '', calories: '', logged_at: '', done: false, note: 'Note: ' + r.note }));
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
  let blob, name;
  if (fmt === 'json') {
    const data = { app: 'training-tracker', schemaVersion: 1, exportedAt: isoLocal(Date.now()), sessions: allSessions(), rows: exportRows() };
    // .txt + text/plain so iOS chat apps accept the attachment; content is the same JSON.
    blob = new Blob([JSON.stringify(data, null, 2)], { type: 'text/plain' }); name = `training-log-${stamp}.txt`;
  } else {
    blob = new Blob([toCSV(exportRows())], { type: 'text/csv' }); name = `training-log-${stamp}.csv`;
  }
  const file = new File([blob], name, { type: blob.type });
  $('#menu').close();
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: name }); return; }
  } catch (err) { if (err && err.name === 'AbortError') return; }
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
  const data = which === 'all' ? fullLogData() : sessionLogData();
  if (which !== 'all' && !data.sessions.length) { toast('No session to copy yet'); return; }
  const ok = await copyText(JSON.stringify(data));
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
  list.innerHTML = historyTab === 'sessions' ? sessionsListHtml() : exercisesListHtml();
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
  return `<button class="back" data-hback>‹ All sessions</button>
    <h3>${esc(fmtDayLabel(s.date))}</h3><div class="muted small">${s.source === 'app' ? esc(s.title) : 'Fitbod'} · ${hhmm(s.start)}${s.end && s.end !== s.start ? '–' + hhmm(s.end) : ''}</div>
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
      durationSec: x.durationSec ?? null, distanceM: null, warmup: !!x.warmup, note: x.note || '', userNote: x.userNote || '', idx: x.idx }));
    sets.sort((a, b) => a.t - b.t);
    return { source: 'app', id: 'app:' + s.id, title: s.workoutTitle, date: s.date, start: s.startedAt, end: s.endedAt, unfinished: !!s.unfinished, sets };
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
    const sets = sess.sets.filter((x) => x.exercise === exerciseName).sort((a, b) => a.idx - b.idx);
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
  return { app: 'training-tracker', schemaVersion: 1, exportedAt: isoLocal(Date.now()), sessions: [s], rows };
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
window.addEventListener('online', () => syncRun(false));
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') syncRun(false); });

// ---------- boot ----------
// Boot that always ends with something on screen (14 Dec 2026): plan.json is fetched with a ~4 s timeout and falls back to
// the offline copy; any error is shown instead of leaving "Loading…". Stored logs (localStorage) are never changed here.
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
    plan = await loadPlanJson();
    if (!plan || !Array.isArray(plan.workouts)) throw new Error('plan.json is not a valid plan');
  } catch (e) { showBootError(e, 'boot'); return; }
  const today = new Date();
  // Resume an unfinished session from another day only if it is today's; otherwise show today.
  viewDate = today;
  viewWorkoutId = scheduledWorkoutId(today);
  render();
  try { renderSyncUI(); syncRun(false); setInterval(() => syncRun(false), 60000); } catch (e) { console.error(e); }
  setInterval(() => { updateClock(); renderTimer(); }, 250);
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('sw.js').then((r) => r.update()).catch(() => {});
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && db.current) keepAwake(true); });
}
boot();
