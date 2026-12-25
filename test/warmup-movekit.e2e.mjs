// Headless Chrome checks for session warm-up tracking, MoveKit catalog, and tt-v23 -> tt-v24 upgrade.
// Run: node test/warmup-movekit.e2e.mjs
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile, cp } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';

const require = createRequire(import.meta.url);
const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };

function loadPuppeteer() {
  for (const id of ['puppeteer-core', '/tmp/ppt/node_modules/puppeteer-core', '/tmp/node_modules/puppeteer-core']) {
    try { return require(id); } catch {}
  }
  throw new Error('puppeteer-core is required (npm install puppeteer-core)');
}

function serve(getRoot) {
  return new Promise((resolve) => {
    const server = createServer(async (req, res) => {
      const url = decodeURIComponent((req.url || '/').split('?')[0]);
      const path = join(getRoot(), url === '/' ? 'index.html' : url.replace(/^\//, ''));
      try {
        const body = await readFile(path);
        res.writeHead(200, { 'content-type': MIME[extname(path)] || 'application/octet-stream', 'cache-control': 'no-store' });
        res.end(body);
      } catch {
        res.writeHead(404); res.end('not found');
      }
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function materializeV23() {
  const dir = join(tmpdir(), 'tt-v23-upgrade');
  await mkdir(dir, { recursive: true });
  await mkdir(join(dir, 'icons'), { recursive: true });
  const files = ['index.html', 'styles.css', 'app.js', 'plan.json', 'sw.js', 'manifest.webmanifest', 'fitbod-history.json', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png'];
  for (const f of files) {
    const buf = execFileSync('git', ['show', `main:${f}`], { cwd: ROOT });
    await writeFile(join(dir, f), buf);
  }
  const sw = await readFile(join(dir, 'sw.js'), 'utf8');
  assert(sw.includes("tt-v23"), 'materialized service worker is not tt-v23');
  return dir;
}

async function waitReady(page) {
  await page.waitForFunction(() => document.querySelector('#wtitle') && document.querySelector('#wtitle').textContent !== 'Loading…');
}

async function openDay(page, dow) {
  await page.click(`#days button[data-dow="${dow}"]`);
  await page.waitForFunction((d) => document.querySelector(`#days button[data-dow="${d}"]`)?.classList.contains('sel'), {}, dow);
}

const puppeteer = loadPuppeteer();
let rootDir = ROOT;
const server = await serve(() => rootDir);
const origin = `http://127.0.0.1:${server.address().port}`;
const chrome = process.env.CHROME_PATH || '/usr/local/bin/google-chrome';
const browser = await puppeteer.launch({
  executablePath: chrome,
  headless: 'new',
  args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'],
});

const results = [];
async function run(name, fn) {
  const page = await browser.newPage();
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on('pageerror', (err) => errors.push(String(err)));
  page.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text()); });
  try {
    await fn(page, errors);
    const real = errors.filter((e) => !/favicon|Download the React DevTools/i.test(e));
    assert(!real.length, 'console errors: ' + real.join(' | '));
    results.push({ name, ok: true });
    console.log('PASS', name);
  } catch (err) {
    results.push({ name, ok: false, error: String(err && err.stack || err) });
    console.error('FAIL', name, err);
  } finally {
    try { if (!page.isClosed()) await page.close(); } catch {}
  }
}

try {
  await run('warm-up sets log 2.5 kg x 10 twice, persist, prefill, history, export, and sync', async (page) => {
    await page.goto(origin + '/', { waitUntil: 'networkidle0' });
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: 'networkidle0' });
    await waitReady(page);
    await openDay(page, 1);
    await page.click('[data-act="start"]');
    await page.waitForSelector('.wulog');
    const setRows = await page.$$eval('.wulog .wuset', (els) => els.length);
    assert(setRows >= 4, `expected set rows for 2x10 moves, got ${setRows}`);
    const stretch = await page.$$eval('.wuitem', (els) => els.length);
    assert(stretch >= 1, 'timed stretch should stay a 1-tap tick');

    await page.evaluate(() => {
      const first = document.querySelector('.wulog .wuset .val[data-wuedit="weightKg"]');
      first.click();
    });
    await page.waitForSelector('.wuvalinput');
    await page.$eval('.wuvalinput', (el) => { el.value = '2.5'; el.blur(); });
    await page.waitForFunction(() => document.querySelector('.wulog .wuset .val[data-wuedit="weightKg"] b')?.textContent.trim() === '2.5');
    await page.evaluate(() => {
      const sets = [...document.querySelectorAll('.wulog')][0].querySelectorAll('.wuset .done');
      sets[0].click();
    });
    await page.waitForFunction(() => document.querySelectorAll('.wulog')[0].querySelectorAll('.wuset.isdone').length === 1);
    await page.evaluate(() => {
      const sets = [...document.querySelectorAll('.wulog')][0].querySelectorAll('.wuset .done');
      sets[1].click();
    });
    await page.waitForFunction(() => document.querySelectorAll('.wulog')[0].querySelectorAll('.wuset.isdone').length === 2);
    await page.evaluate(() => document.querySelector('.wuitem').click());
    await page.waitForFunction(() => document.querySelector('.wuitem.isdone'));

    await page.reload({ waitUntil: 'networkidle0' });
    await waitReady(page);
    await openDay(page, 1);
    const persisted = await page.evaluate(() => ({
      sets: document.querySelectorAll('.wulog')[0].querySelectorAll('.wuset.isdone').length,
      weight: document.querySelector('.wulog .wuset .val[data-wuedit="weightKg"] b')?.textContent.trim(),
      stretch: !!document.querySelector('.wuitem.isdone'),
    }));
    assert(persisted.sets === 2 && persisted.weight === '2.5' && persisted.stretch, `warm-up sets did not persist: ${JSON.stringify(persisted)}`);

    await page.click('[data-act="finish"]');
    await page.waitForSelector('#finishdlg[open]');
    await page.click('#finishdlg [data-fin="anyway"]');
    await page.waitForFunction(() => !JSON.parse(localStorage.getItem('tt.v1') || '{}').current);

    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('tt.v1')));
    const sess = stored.sessions[stored.sessions.length - 1];
    const incline = sess.warmupChecklist.items.find((it) => /Incline Shoulder Rotation Extension/.test(it.name));
    assert(sess.warmupChecklist, 'finished session missing warmupChecklist snapshot');
    assert(incline && incline.sets && incline.sets.length === 2, 'snapshot missing incline sets');
    assert(incline.sets.every((st) => st.done && st.weightKg === 2.5 && st.reps === 10 && st.doneAt), `snapshot sets wrong: ${JSON.stringify(incline.sets)}`);
    assert(sess.blocks.bench.warmupSets[0].length === 2, 'live warmupSets missing');

    const exported = await page.evaluate(() => {
      const rows = exportRows().filter((r) => r.kind === 'session-warmup');
      const payload = syncPayload(db.sessions[db.sessions.length - 1], rows);
      return { rows, payload, copy: sessionLogData() };
    });
    const inclineRows = exported.rows.filter((r) => /Incline Shoulder Rotation Extension/.test(r.item) && r.done);
    assert(inclineRows.length === 2, `export missing logged incline sets: ${JSON.stringify(exported.rows)}`);
    assert(inclineRows.every((r) => +r.weight_kg === 2.5 && +r.reps === 10), 'export missing 2.5 kg x 10');
    assert(exported.payload.sessions[0].warmupChecklist.items.some((it) => it.sets && it.sets[0].weightKg === 2.5), 'sync payload missing set loads');
    assert(exported.copy.rows.some((r) => r.kind === 'session-warmup' && +r.weight_kg === 2.5), 'copied session log missing warm-up sets');

    await page.click('[data-act="restart"]');
    await page.waitForSelector('.wulog');
    const prefill = await page.evaluate(() => [...document.querySelectorAll('.wulog')][0].querySelectorAll('.wuset .val[data-wuedit="weightKg"] b, .wuset .val[data-wuedit="reps"] b').map ? null : null);
    const pref = await page.evaluate(() => {
      const sets = [...document.querySelectorAll('.wulog')][0].querySelectorAll('.wuset');
      return [...sets].map((row) => ({
        w: row.querySelector('[data-wuedit="weightKg"] b')?.textContent.trim(),
        r: row.querySelector('[data-wuedit="reps"] b')?.textContent.trim(),
      }));
    });
    assert(pref.length === 2 && pref.every((x) => x.w === '2.5' && x.r === '10'), `prefill failed: ${JSON.stringify(pref)}`);

    await page.click('#menubtn');
    await page.click('[data-menu="history"]');
    await page.waitForSelector('#history[open]');
    await page.click('[data-htab="warmups"]');
    await page.click('#historylist .hitem');
    const detail = await page.$eval('#historylist', (el) => el.textContent);
    assert(/Incline Shoulder Rotation Extension/.test(detail) && /2\.5 kg × 10/.test(detail), `history session detail missing set loads: ${detail}`);

    await page.click('[data-menu="close-history"]');
    await page.click('[data-view="progress"]');
    await page.waitForSelector('#progress[open]');
    await page.click('[data-pg="tab"][data-tab="warmups"]');
    const prog = await page.$eval('#progressbody', (el) => el.textContent);
    assert(/Warm-up consistency/.test(prog) && /Incline Shoulder Rotation Extension/.test(prog) && /2\.5 kg × 10/.test(prog), `progress warm-ups missing loads: ${prog}`);
  });

  await run('older finished sessions without warmupChecklist still surface from warmupPrep', async (page) => {
    await page.goto(origin + '/', { waitUntil: 'networkidle0' });
    const plan = JSON.parse(await readFile(join(ROOT, 'plan.json'), 'utf8'));
    const mon = plan.workouts.find((w) => w.id === 'mon-push');
    const db = {
      sessions: [{
        id: 'old-wu', workoutId: 'mon-push', workoutTitle: 'Mon Push', date: '2026-12-14',
        createdAt: '2026-12-14T10:00:00+11:00', startedAt: '2026-12-14T10:00:00+11:00', endedAt: '2026-12-14T11:00:00+11:00',
        planSnapshot: mon, sets: {},
        blocks: { bench: { warmupPrep: { 0: '2026-12-14T10:02:00+11:00', 2: '2026-12-14T10:04:00+11:00' } } },
      }],
      current: null,
      settings: { sound: false },
    };
    await page.evaluate((data) => { localStorage.clear(); localStorage.setItem('tt.v1', JSON.stringify(data)); }, db);
    await page.reload({ waitUntil: 'networkidle0' });
    await waitReady(page);
    const derived = await page.evaluate(() => {
      const s = db.sessions[0];
      return { checklist: collectWarmupChecklist(s), rows: exportRows().filter((r) => r.kind === 'session-warmup'), payload: syncPayload(s, []) };
    });
    assert(derived.checklist.done === 2 && derived.checklist.total === 3, `legacy derive failed: ${JSON.stringify(derived.checklist)}`);
    assert(derived.rows.length >= 3, 'legacy export rows missing');
    assert(derived.rows.filter((r) => r.done).length >= 2, 'legacy ticked warm-up rows missing');
    assert(derived.payload.sessions[0].warmupChecklist.done === 2, 'legacy sync payload missing derived checklist');
  });

  await run('MoveKit swap suggestions, alias/muscle/equipment search, and plan editor catalog', async (page) => {
    await page.goto(origin + '/', { waitUntil: 'networkidle0' });
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: 'networkidle0' });
    await waitReady(page);
    const cat = await page.evaluate(async () => {
      const data = await fetch('exercises.json').then((r) => r.json());
      return {
        count: data.count,
        preview: JSON.stringify(data).includes('previews.movekit.com') || JSON.stringify(data).includes('.mp4'),
        bench: swapSuggestionsFor('Barbell Bench Press'),
        alias: catalogSearch('OHP').map((e) => e.name),
        muscle: catalogSearch('', { muscle: 'Chest', limit: 5 }).every((e) => e.primaryMuscles.includes('Chest') || e.secondaryMuscles.includes('Chest')),
        equip: catalogSearch('press', { equipment: 'Dumbbell', limit: 8 }).every((e) => e.equipment.includes('Dumbbell')),
      };
    });
    assert(cat.count === 711, `expected 711 catalog exercises, got ${cat.count}`);
    assert(!cat.preview, 'catalog still contains preview/mp4 URLs');
    assert(cat.bench.length >= 3, `swap suggestions too short: ${cat.bench}`);
    assert(cat.bench.some((n) => /dumbbell|machine|incline|smith/i.test(n)), `bench swaps not pattern-matched: ${cat.bench}`);
    assert(cat.muscle, 'muscle filter failed');
    assert(cat.equip, 'equipment filter failed');

    await openDay(page, 1);
    await page.click('[data-act="start"]');
    await page.click('[data-act="swap-ex"][data-ex="bench"]');
    await page.waitForSelector('#swapdlg[open]');
    const chips = await page.$$eval('#swapchips button', (els) => els.map((e) => e.textContent));
    assert(chips.length >= 3, 'swap chips missing');
    await page.type('#swapname', 'incline dumbbell');
    await page.waitForFunction(() => [...document.querySelectorAll('#swapresults .catitem b')].some((el) => /dumbbell incline bench press/i.test(el.textContent)));
    const hits = await page.$$eval('#swapresults .catitem b', (els) => els.map((e) => e.textContent));
    assert(hits.some((n) => /dumbbell incline bench press/i.test(n)), `alias/name search miss: ${hits}`);
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('#swapresults .catitem')].find((el) => /dumbbell incline bench press/i.test(el.textContent));
      btn.click();
    });
    await page.click('[data-swap="apply"]');
    await page.waitForFunction(() => [...document.querySelectorAll('.exhead h3')].some((h) => /incline/i.test(h.textContent) && /dumbbell/i.test(h.textContent)));

    await page.click('[data-act="add-ex"]');
    await page.waitForSelector('#addexdlg[open]');
    await page.select('#addexmuscle', 'Back');
    await page.select('#addexequip', 'Cable Machine');
    await page.waitForSelector('#addexresults .catitem');
    const addHit = await page.$eval('#addexresults .catitem', (el) => el.textContent);
    assert(/cable/i.test(addHit) && /back|row|pulldown|face/i.test(addHit), `filtered add search miss: ${addHit}`);
    await page.click('[data-addex="close"]');

    await page.click('#menubtn');
    await page.click('[data-menu="plan-editor"]');
    await page.waitForSelector('#plandlg[open] .catmini .catitem');
    const planHit = await page.$eval('#plandlg .catmini .catitem b', (el) => el.textContent);
    assert(planHit, 'plan editor catalog matches missing');
    const attrib = await page.evaluate(() => document.body.textContent);
    await page.click('[data-pl="close"]');
    await page.click('#menubtn');
    const menu = await page.$eval('#menu', (el) => el.textContent);
    assert(/MoveKit/.test(menu) && /CC BY 4.0/.test(menu), 'MoveKit attribution missing from menu');
    assert(attrib, 'page text missing');
  });

  await run('offline catalog search after service worker cache', async (page) => {
    await page.goto(origin + '/', { waitUntil: 'networkidle0' });
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: 'networkidle0' });
    await waitReady(page);
    await page.waitForFunction(async () => {
      const keys = await caches.keys();
      return keys.includes('tt-v24');
    });
    const cached = await page.evaluate(async () => {
      const c = await caches.open('tt-v24');
      const hit = await c.match('./exercises.json') || await c.match('exercises.json');
      return !!hit;
    });
    assert(cached, 'exercises.json not in tt-v24 cache');
    await page.setOfflineMode(true);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitReady(page);
    await openDay(page, 1);
    await page.click('[data-act="start"]');
    await page.click('[data-act="add-ex"]');
    await page.waitForSelector('#addexdlg[open]');
    await page.type('#addexname', 'face pull');
    await page.waitForSelector('#addexresults .catitem');
    const offlineHit = await page.$eval('#addexresults', (el) => el.textContent);
    assert(/face pull/i.test(offlineHit), `offline catalog search failed: ${offlineHit}`);
    await page.setOfflineMode(false);
  });

  await run('upgrade from tt-v23 keeps an active session and warm-up ticks', async (page) => {
    const v23 = await materializeV23();
    rootDir = v23;
    await page.goto(origin + '/', { waitUntil: 'networkidle0' });
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: 'networkidle0' });
    await waitReady(page);
    await page.waitForFunction(async () => (await caches.keys()).includes('tt-v23'));
    await openDay(page, 1);
    await page.click('[data-act="start"]');
    await page.waitForSelector('.wuitem');
    await page.click('.wuitem');
    const work = await page.$('.done[data-act="toggle"]');
    if (work) await work.click();
    const before = await page.evaluate(() => JSON.parse(localStorage.getItem('tt.v1')));
    assert(before.current && before.current.startedAt, 'v23 session did not start');
    const sessionId = before.current.id;
    const prep = before.current.blocks?.bench?.warmupPrep || {};
    assert(Object.keys(prep).length >= 1, 'v23 warm-up tick missing');

    await page.close();
    rootDir = ROOT;
    const page2 = await browser.newPage();
    page2.setDefaultTimeout(20000);
    const errors = [];
    page2.on('pageerror', (err) => errors.push(String(err)));
    page2.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text()); });
    await page2.goto(origin + '/', { waitUntil: 'networkidle0' });
    await waitReady(page2);
    await page2.waitForFunction(async () => (await caches.keys()).includes('tt-v24'));
    const after = await page2.evaluate(() => JSON.parse(localStorage.getItem('tt.v1')));
    assert(after.current && after.current.id === sessionId, 'active session lost across upgrade');
    assert(after.current.startedAt, 'active session clock lost');
    assert(Object.keys(after.current.blocks?.bench?.warmupPrep || {}).length >= 1, 'warm-up ticks lost across upgrade');
    await openDay(page2, 1);
    const still = await page2.evaluate(() => document.querySelectorAll('.wuitem.isdone, .wuset.isdone, .wulog.isdone').length);
    assert(still >= 1, 'warm-up tick not shown after upgrade');
    const sw = await page2.evaluate(async () => (await fetch('sw.js')).text());
    assert(sw.includes("tt-v24"), 'upgraded page is not serving tt-v24');
    const real = errors.filter((e) => !/favicon/i.test(e));
    assert(!real.length, 'upgrade console errors: ' + real.join(' | '));
    await page2.close();
  });
} finally {
  await browser.close();
  server.close();
}

const failed = results.filter((r) => !r.ok);
if (failed.length) {
  console.error(`\n${failed.length} failed`);
  process.exit(1);
}
console.log(`\n${results.length} passed`);
