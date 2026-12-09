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
// Stage 2: parse a Fitbod export CSV and merge into db.sessions / prefill.
const ImportFitbod = { parse(csvText) { throw new Error('Fitbod import is stage 2'); } };

const db = Object.assign({ sessions: [], current: null, settings: { sound: true } }, Storage.load());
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
function orderedBlocks(w) {
  const saved = OrderStore.load()[w.id];
  if (!Array.isArray(saved) || !saved.length) return w.blocks;
  const byId = new Map(w.blocks.map((b) => [b.id, b]));
  const out = [];
  // A replaced exercise keeps its old spot in a saved order (old block id -> new block id).
  for (const raw of saved) { const id = REPLACED_BLOCKS[raw] || raw; if (byId.has(id)) { out.push(byId.get(id)); byId.delete(id); } }
  for (const b of w.blocks) if (byId.has(b.id)) out.push(b);
  return out;
}
function moveBlock(blockId, dir) {
  const w = workoutById(viewWorkoutId); if (!w) return;
  const ids = orderedBlocks(w).map((b) => b.id);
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
  const ids = orderedBlocks(w).map((b) => b.id);
  const i = ids.indexOf(blockId);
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

function workoutById(id) { return plan.workouts.find((w) => w.id === id) || null; }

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
function lastLoggedSets(exerciseName) {
  for (let i = db.sessions.length - 1; i >= 0; i--) {
    const sess = db.sessions[i];
    const sets = Object.values(sess.sets).filter((x) => x.exercise === exerciseName && x.doneAt)
      .sort((a, b) => a.idx - b.idx);
    if (sets.length) return { date: sess.date, sets };
  }
  return null;
}

// Exercises inside a block (strength block = one exercise; superset = several).
function blockExercises(block) {
  if (block.type === 'strength') return [block];
  if (block.type === 'superset') return block.exercises;
  return [];
}
function setKey(blockId, exId, idx) { return `${blockId}|${exId}|${idx}`; }

// Prefill for a set: current session value > last time same set (same warmup flag) > plan.
function prefill(sess, block, ex, idx) {
  const key = setKey(block.id, ex.id, idx);
  if (sess && sess.sets[key]) return sess.sets[key];
  const p = ex.sets[idx];
  const v = { weightKg: p.weightKg ?? null, reps: p.reps ?? null, durationSec: p.durationSec ?? null };
  const last = lastLoggedSets(ex.name);
  if (last) {
    const same = last.sets.filter((x) => !!x.warmup === !!p.warmup);
    const warmBefore = ex.sets.slice(0, idx).filter((s) => s.warmup).length;
    const ordinal = p.warmup ? warmBefore : idx - warmBefore; // position among warmups / among work sets
    const m = same[ordinal];
    if (m) {
      if (m.weightKg != null) v.weightKg = m.weightKg;
      if (m.reps != null && ex.metric !== 'time') v.reps = m.reps;
      if (m.durationSec != null) v.durationSec = m.durationSec;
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
  $('#days').innerHTML = order.map((dow) => {
    const d = dateOfWeekdayInWeek(today, dow);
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

function summaryHtml(s) {
  const dur = sessionElapsedSec(s);
  const n = Object.values(s.sets).filter((x) => x.doneAt && !x.warmup).length;
  return `<div class="card summary"><div class="muted">Finished ${esc(s.date)}</div><div class="big-num">${fmtClock(dur)}</div><div class="muted">${n} work sets logged · started ${esc((s.startedAt || '').slice(11, 16))} · ended ${esc((s.endedAt || '').slice(11, 16))}</div></div>`;
}

function renderBlock(b, sess) {
  if (b.type === 'strength') return `<section class="card ${blockComplete(b, sess) ? 'complete' : ''}" data-block="${b.id}">${exerciseHtml(b, b, sess)}</section>`;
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
      mid = stepper(key, 'weightKg', v.weightKg, isBW ? '' : 'kg', weightStep(v.weightKg), wTxt) + stepper(key, 'reps', v.reps, 'reps', 1);
    }
    return `<div class="set ${metric === 'time' ? 'timed' : ''} ${done ? 'isdone' : ''} ${key === nextKey ? 'setnext' : ''}">
      <div class="n ${p.warmup ? 'w' : ''}">${label}</div>${mid}
      <button class="done" data-act="toggle" data-key="${key}" aria-label="Mark set ${label} done">${done ? '✓' : ''}</button></div>
      ${notes ? `<div class="set"><div></div><div class="note">${esc(notes)}</div></div>` : ''}`;
  }).join('');
  const restTxt = block.type === 'strength' && block.restSec ? ` · rest ${fmtClock(block.restSec)}` : '';
  const lastTxt = last ? `Last (${fmtShortDate(last.date)}): ${last.sets.map(fmtSetShort).join(', ')}` : '';
  return `<h3>${esc(ex.name)}</h3><div class="meta">${ex.sets.filter((s) => !s.warmup).length} work sets${restTxt}${ex.note ? ' · ' + esc(ex.note) : ''}</div>
    ${lastTxt ? `<div class="last">${esc(lastTxt)}</div>` : ''}<div class="sets">${rows}</div>`;
}
function fmtShortDate(ds) { const [y, m, d] = ds.split('-'); return `${+d}/${+m}`; }
function fmtSetShort(s) {
  if (s.durationSec != null && s.reps == null) return `${s.durationSec}s`;
  const w = s.weightKg ? `${fmtKg(s.weightKg)}×` : '';
  return `${w}${s.reps ?? ''}${s.warmup ? 'w' : ''}`;
}
function weightStep(w) { return w != null && w < 10 ? 1.25 : 2.5; }
function stepper(key, field, value, unit, step, text) {
  const shown = text ?? (value == null ? '–' : (field === 'weightKg' ? fmtKg(value) : String(value)));
  return `<div class="step"><button data-act="adj" data-key="${key}" data-field="${field}" data-d="${-step}" aria-label="decrease ${unit}">−</button>
    <div class="val"><b>${esc(shown)}</b><small>${unit}</small></div>
    <button data-act="adj" data-key="${key}" data-field="${field}" data-d="${step}" aria-label="increase ${unit}">+</button></div>`;
}

// The first not-done strength set in plan order (supersets go round by round).
function nextSetKey(sess) {
  const w = workoutById(viewWorkoutId); if (!w) return null;
  for (const b of orderedBlocks(w)) {
    const exs = blockExercises(b);
    if (!exs.length) continue;
    const maxSets = Math.max(...exs.map((x) => x.sets.length));
    const order = b.type === 'superset'
      ? Array.from({ length: maxSets }, (_, i) => exs.filter((x) => i < x.sets.length).map((x) => [x, i])).flat()
      : exs.flatMap((x) => x.sets.map((_, i) => [x, i]));
    for (const [ex, i] of order) {
      const k = setKey(b.id, ex.id, i);
      if (!sess?.sets[k]?.doneAt) return k;
    }
  }
  return null;
}

function findSet(key) {
  const [blockId, exId, idx] = key.split('|');
  const w = workoutById(viewWorkoutId);
  const b = w.blocks.find((x) => x.id === blockId);
  const ex = blockExercises(b).find((x) => x.id === exId);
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
    body = `<ul class="moves">${(b.moves || []).map((m) => `<li>${esc(m)}</li>`).join('')}</ul>
      <div class="detail muted small">${esc(b.note || '')}</div>
      <button class="condbtn" data-act="timer-start" data-block="${b.id}">${timer && timer.blockId === b.id ? 'Timer running' : `Start AMRAP ${Math.round(b.durationSec / 60)}`}</button>
      <div class="score"><label>Rounds<input type="number" inputmode="numeric" min="0" data-act="score" data-block="${b.id}" data-field="rounds" value="${r.rounds ?? ''}"></label>
      <label>+ reps<input type="number" inputmode="numeric" min="0" data-act="score" data-block="${b.id}" data-field="reps" value="${r.reps ?? ''}"></label></div>`;
  } else if (b.type === 'steady') {
    body = `<div class="detail muted">${esc(b.detail || '')} · ${fmtClock(b.durationSec)}</div>
      <button class="condbtn" data-act="timer-start" data-block="${b.id}">${r.doneAt ? 'Done ✓ · run again' : 'Start timer'}</button>`;
  } else if (b.type === 'fortime') {
    body = `<div class="detail muted">${esc(b.detail || '')}</div>
      <button class="condbtn" data-act="timer-start" data-block="${b.id}">${timer && timer.blockId === b.id ? 'Stop' : 'Start stopwatch'}</button>
      ${r.timeSec != null ? `<div class="result">Time: ${fmtClock(r.timeSec)}</div>` : ''}
      <div class="score">${(b.log || []).map((l) => `<label>${esc(l.label)}<input type="number" inputmode="numeric" data-act="score" data-block="${b.id}" data-field="${l.key}" value="${r[l.key] ?? ''}"></label>`).join('')}</div>`;
  }
  return `<section class="card cond" data-block="${b.id}"><div class="ss-label">Conditioning</div><h3>${esc(b.name)}</h3>${body}</section>`;
}

// ---------- session clock ----------
let capCueDone = false, warnCueDone = false;
function updateClock() {
  const el = $('#clock'), val = $('#clockval'), hint = $('#clockhint'), banner = $('#banner');
  const w = viewWorkoutId ? workoutById(viewWorkoutId) : null;
  const sess = w && (currentFor(w.id) || db.sessions.filter((s) => s.workoutId === w.id && s.date === localDateStr(viewDate)).pop());
  const cap = plan.sessionCapSec || 3600;
  el.classList.remove('warn', 'over', 'done');
  banner.classList.add('hidden');
  if (!sess || !sess.startedAt) { val.textContent = '0:00'; hint.textContent = 'tap to start'; return; }
  const e = sessionElapsedSec(sess);
  val.textContent = fmtClock(e);
  if (sess.endedAt) { el.classList.add('done'); hint.textContent = 'finished'; return; }
  const left = cap - e;
  if (left <= 0) {
    el.classList.add('over'); hint.textContent = `${fmtClock(-left)} over cap`;
    banner.textContent = '60:00 reached. Stop the workout wherever you are.'; banner.className = 'banner over';
    if (!capCueDone) { capCueDone = true; cue('end'); }
  } else if (left <= (plan.warnBeforeCapSec ?? 600)) {
    el.classList.add('warn'); hint.textContent = `${fmtClock(left)} to cap`;
    banner.textContent = `${Math.ceil(left / 60)} min to the 60-minute cap. Main lifts first, then shorten conditioning.`; banner.className = 'banner';
    if (!warnCueDone) { warnCueDone = true; cue('tick'); }
  } else hint.textContent = `${fmtClock(left)} to cap`;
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
  const el = $('#timer');
  if (!timer) { el.className = 'timer hidden'; el.innerHTML = ''; return; }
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
function findBlock(id) { for (const w of plan.workouts) { const b = w.blocks.find((x) => x.id === id); if (b) return b; } return null; }

// ---------- actions ----------
document.addEventListener('click', (e) => {
  const dayBtn = e.target.closest('#days button');
  if (dayBtn) {
    viewDate = dateOfWeekdayInWeek(new Date(), +dayBtn.dataset.dow);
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
  if (act === 'move') { moveBlock(btn.dataset.block, +btn.dataset.dir); return; }
  if (act === 'reorder-done') { reorderMode = false; render(); return; }
  if (act === 'start') {
    const s = ensureSession(viewWorkoutId); if (!s) return;
    startClock(s); save(); keepAwake(true); render();
  } else if (act === 'toggle') {
    toggleSet(btn.dataset.key);
  } else if (act === 'adj') {
    adjustSet(btn.dataset.key, btn.dataset.field, +btn.dataset.d);
  } else if (act === 'finish') {
    finishSession();
  } else if (act === 'restart') {
    db.current = newSession(workoutById(viewWorkoutId), localDateStr(viewDate)); save(); render();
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
  if (b.restSec) {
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
  return moreInBlock || bi < ob.length - 1;
}
function adjustSet(key, field, d) {
  const s = ensureSession(viewWorkoutId); if (!s) return;
  const { b, ex, idx, p } = findSet(key);
  const st = s.sets[key] || (s.sets[key] = Object.assign({}, prefill(s, b, ex, idx), {
    blockId: b.id, exerciseId: ex.id, exercise: ex.name, idx, warmup: !!p.warmup, note: p.note || '',
    target: { weightKg: p.weightKg ?? null, reps: p.reps ?? null, repsMax: p.repsMax ?? null, durationSec: p.durationSec ?? null },
  }));
  const cur = st[field] ?? 0;
  let nv = Math.round((cur + d) * 100) / 100;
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
  timer = null;
  save(); keepAwake(false); render(); renderTimer();
  window.scrollTo(0, 0);
}

function onTimerAction(a) {
  if (!timer) return;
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
  else if (a === 'reorder') { reorderMode = true; $('#menu').close(); render(); window.scrollTo(0, 0); }
  else if (a === 'reset-order') {
    const all = OrderStore.load();
    if (viewWorkoutId && all[viewWorkoutId]) { delete all[viewWorkoutId]; OrderStore.save(all); render(); }
    $('#menu').close();
  }
  else if (a === 'discard') {
    if (db.current && confirm('Discard the current unfinished workout?')) { db.current = null; timer = null; save(); render(); renderTimer(); }
    $('#menu').close();
  }
}

function allSessions() { return db.current ? [...db.sessions, Object.assign({ unfinished: true }, db.current)] : [...db.sessions]; }

// Flat rows: one per logged set / conditioning item, with session start/end for HR matching.
function exportRows() {
  const rows = [];
  for (const s of allSessions()) {
    const base = { session_id: s.id, date: s.date, workout: s.workoutTitle, session_start: s.startedAt || '', session_end: s.endedAt || '', unfinished: !!s.unfinished };
    for (const st of Object.values(s.sets)) {
      if (!st.doneAt && st.weightKg == null && st.reps == null) continue;
      rows.push(Object.assign({}, base, {
        block: st.blockId, item: st.exercise, kind: st.warmup ? 'warmup' : 'work', set: setLabelFor(s, st),
        weight_kg: st.weightKg ?? '', reps: st.reps ?? '', duration_s: st.durationSec ?? '', distance_m: '', calories: '',
        logged_at: st.doneAt || '', done: !!st.doneAt, note: st.note || '',
      }));
    }
    const w = s.planSnapshot || workoutById(s.workoutId);
    for (const [bid, r] of Object.entries(s.blocks || {})) {
      const b = w?.blocks.find((x) => x.id === bid) || { name: bid };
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
    }
  }
  return rows;
}
// "W1"/"W2" for warm-ups, 1/2/3 for work sets, as shown on screen.
function setLabelFor(sess, st) {
  const w = sess.planSnapshot || workoutById(sess.workoutId);
  const b = w?.blocks.find((x) => x.id === st.blockId);
  const ex = b && blockExercises(b).find((x) => x.id === st.exerciseId);
  if (!ex) return st.idx + 1;
  const before = ex.sets.slice(0, st.idx);
  return st.warmup ? `W${before.filter((x) => x.warmup).length + 1}` : before.filter((x) => !x.warmup).length + 1;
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

function showHistory() {
  $('#menu').close();
  const list = [...db.sessions].reverse();
  $('#historylist').innerHTML = list.length ? list.map((s) => {
    const n = Object.values(s.sets).filter((x) => x.doneAt && !x.warmup).length;
    return `<div class="hitem"><b>${esc(s.workoutTitle)}</b> · ${esc(s.date)}<div class="muted small">${fmtClock(sessionElapsedSec(s))} · ${n} work sets · ${(s.startedAt || '').slice(11, 16)}–${(s.endedAt || '').slice(11, 16)}</div></div>`;
  }).join('') : '<p class="muted">No finished workouts yet.</p>';
  $('#history').showModal();
}

// ---------- boot ----------
async function boot() {
  const res = await fetch('plan.json', { cache: 'no-cache' });
  plan = await res.json();
  const today = new Date();
  // Resume an unfinished session from another day only if it is today's; otherwise show today.
  viewDate = today;
  viewWorkoutId = scheduledWorkoutId(today);
  render();
  setInterval(() => { updateClock(); renderTimer(); }, 250);
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && db.current) keepAwake(true); });
}
boot();
