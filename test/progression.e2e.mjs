// Headless Chrome checks for work-set carry-forward and auto-nudge (tt-v22).
// Run: node test/progression.e2e.mjs
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };

function loadPuppeteer() {
  for (const id of ['puppeteer-core', '/tmp/ppt/node_modules/puppeteer-core', '/tmp/node_modules/puppeteer-core']) {
    try { return require(id); } catch {}
  }
  throw new Error('puppeteer-core is required (npm install puppeteer-core)');
}

function serve() {
  return new Promise((resolve) => {
    const server = createServer(async (req, res) => {
      const url = decodeURIComponent((req.url || '/').split('?')[0]);
      const path = join(ROOT, url === '/' ? 'index.html' : url.replace(/^\//, ''));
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

function setRec({ blockId, exId, name, idx, weightKg, reps, warmup = false, target }) {
  return {
    blockId, exerciseId: exId, exercise: name, idx, warmup: !!warmup,
    weightKg, reps, durationSec: null, note: '',
    target: target || { weightKg, reps, repsMax: null, durationSec: null },
    doneAt: '2026-12-12T10:30:00+11:00',
  };
}

function dbWith(sessions, current = null) {
  return { sessions, current, settings: { sound: false } };
}

function legExtSession(repsList, weightKg = 42.5) {
  const sets = {};
  repsList.forEach((reps, idx) => {
    sets[`ss-ext-curl|sl-leg-ext|${idx}`] = setRec({
      blockId: 'ss-ext-curl', exId: 'sl-leg-ext', name: 'Single Leg Leg Extension',
      idx, weightKg, reps, target: { weightKg: 40, reps: 10, repsMax: null, durationSec: null },
    });
  });
  return {
    id: 'prev-sat', workoutId: 'sat-legs', workoutTitle: 'Sat Legs', date: '2026-12-12',
    createdAt: '2026-12-12T10:00:00+11:00', startedAt: '2026-12-12T10:00:00+11:00', endedAt: '2026-12-12T11:00:00+11:00',
    sets, blocks: {},
  };
}

function deadliftSession() {
  const sets = {};
  for (let idx = 0; idx < 7; idx++) {
    sets[`deadlift|deadlift|${idx}`] = setRec({
      blockId: 'deadlift', exId: 'deadlift', name: 'Deadlift',
      idx, weightKg: 150, reps: 3, target: { weightKg: 137.5, reps: 3, repsMax: null, durationSec: null },
    });
  }
  return {
    id: 'prev-dl', workoutId: 'tue-deadlift', workoutTitle: 'Tue Deadlift', date: '2027-01-05',
    createdAt: '2027-01-05T10:00:00+11:00', startedAt: '2027-01-05T10:00:00+11:00', endedAt: '2027-01-05T11:00:00+11:00',
    sets, blocks: {},
  };
}

async function boot(page, origin, data) {
  await page.goto(origin + '/', { waitUntil: 'domcontentloaded' });
  await page.evaluate((db) => {
    localStorage.clear();
    localStorage.setItem('tt.v1', JSON.stringify(db));
  }, data);
  await page.reload({ waitUntil: 'networkidle0' });
  await page.waitForFunction(() => document.querySelector('#wtitle') && document.querySelector('#wtitle').textContent !== 'Loading…');
}

async function openDay(page, dow) {
  await page.click(`#days button[data-dow="${dow}"]`);
  await page.waitForFunction((d) => document.querySelector(`#days button[data-dow="${d}"]`)?.classList.contains('sel'), {}, dow);
}

async function gotoWeek(page, n) {
  await page.click('.wklabel');
  await page.waitForSelector('#weeks[open] button[data-wk="' + n + '"]');
  await page.click('#weeks button[data-wk="' + n + '"]');
  await page.waitForFunction((week) => document.querySelector('.wklabel')?.textContent.includes('Week ' + week), {}, n);
}

async function exerciseCard(page, name) {
  return page.evaluate((exName) => {
    const heads = [...document.querySelectorAll('.exhead h3')];
    const h = heads.find((el) => el.textContent.trim() === exName);
    if (!h) return null;
    const card = h.closest('.ss-ex') || h.closest('section.card');
    const workRows = [...card.querySelectorAll('.sets > .set')].filter((row) => row.querySelector('.n') && !row.querySelector('.n.w'));
    const weights = workRows.map((row) => {
      const b = row.querySelector('.step .val b');
      return b ? b.textContent.trim() : null;
    });
    const reps = workRows.map((row) => {
      const steps = row.querySelectorAll('.step .val b');
      return steps[1] ? steps[1].textContent.trim() : null;
    });
    return {
      last: card.querySelector('.last')?.textContent || '',
      hint: card.querySelector('.progline')?.textContent || '',
      weights, reps,
    };
  }, name);
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

const puppeteer = loadPuppeteer();
const server = await serve();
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
  page.setDefaultTimeout(15000);
  try {
    await fn(page);
    results.push({ name, ok: true });
    console.log('PASS', name);
  } catch (err) {
    results.push({ name, ok: false, error: String(err && err.stack || err) });
    console.error('FAIL', name, err);
  } finally {
    await page.close();
  }
}

try {
  await run('Single Leg Leg Extension beat target -> 45 kg +2.5 kg', async (page) => {
    await boot(page, origin, dbWith([legExtSession([15, 15, 12])]));
    await openDay(page, 6);
    const card = await exerciseCard(page, 'Single Leg Leg Extension');
    assert(card, 'exercise card missing');
    assert(card.weights.every((w) => w === '45'), `expected 45 kg work sets, got ${JSON.stringify(card.weights)}`);
    assert(!card.weights.includes('40'), 'regressed to 40 kg baseline');
    assert(/\+2\.5 kg/.test(card.hint) && /Progressed/.test(card.hint), `missing progressed hint: ${card.hint}`);
    assert(/Last:/.test(card.last), 'missing last-session summary');
  });

  await run('missed-rep carries last weight without nudge', async (page) => {
    await boot(page, origin, dbWith([legExtSession([10, 8])]));
    await openDay(page, 6);
    const card = await exerciseCard(page, 'Single Leg Leg Extension');
    assert(card.weights.every((w) => w === '42.5'), `expected carried 42.5 kg, got ${JSON.stringify(card.weights)}`);
    assert(/Carried forward/.test(card.hint), `missing carry hint: ${card.hint}`);
    assert(!/\+2\.5 kg/.test(card.hint), 'nudged after a missed rep');
  });

  await run('light week carries last weight and does not nudge', async (page) => {
    await boot(page, origin, dbWith([legExtSession([15, 15, 12])]));
    await gotoWeek(page, 4);
    await openDay(page, 6);
    const light = await page.$eval('.wklabel', (el) => el.classList.contains('light') || /LIGHT/i.test(el.textContent));
    assert(light, 'week 4 is not marked light');
    const card = await exerciseCard(page, 'Single Leg Leg Extension');
    assert(card.weights.length >= 2, 'light week work sets missing');
    assert(card.weights.every((w) => w === '42.5'), `expected light-week 42.5 kg, got ${JSON.stringify(card.weights)}`);
    assert(/Carried forward/.test(card.hint), `missing light-week carry hint: ${card.hint}`);
    assert(!/Progressed/.test(card.hint), 'light week nudged the weight');
  });

  await run('fixed deadlift programme keeps prescribed load', async (page) => {
    await boot(page, origin, dbWith([deadliftSession()]));
    await gotoWeek(page, 6);
    await openDay(page, 2);
    const title = await page.$eval('#wtitle', (el) => el.textContent);
    assert(/deadlift/i.test(title), `expected deadlift workout, got ${title}`);
    const card = await exerciseCard(page, 'Deadlift');
    assert(card, 'deadlift card missing');
    assert(card.weights[0] === '145', `expected prescribed top set 145, got ${JSON.stringify(card.weights)}`);
    assert(card.weights.slice(1).every((w) => w === '110'), `expected prescribed back-offs 110, got ${JSON.stringify(card.weights)}`);
    assert(!card.weights.includes('152.5') && !card.weights.includes('150'), 'auto-progress overrode prescribed deadlift loads');
    assert(!card.hint, `fixed block should not show progression hint: ${card.hint}`);
  });

  await run('warm-up and bodyweight sets stay on the plan', async (page) => {
    const sat = legExtSession([15, 15, 12]);
    sat.sets['zercher|zercher|0'] = setRec({
      blockId: 'zercher', exId: 'zercher', name: 'Zercher Squat',
      idx: 0, weightKg: 55, reps: 8, warmup: true, target: { weightKg: 50, reps: 8, repsMax: null, durationSec: null },
    });
    const mon = {
      id: 'prev-mon', workoutId: 'mon-push', workoutTitle: 'Mon Push', date: '2026-12-14',
      createdAt: '2026-12-14T10:00:00+11:00', startedAt: '2026-12-14T10:00:00+11:00', endedAt: '2026-12-14T11:00:00+11:00',
      blocks: {},
      sets: {
        'ss-pullover-dip|dip|0': setRec({
          blockId: 'ss-pullover-dip', exId: 'dip', name: 'Dip',
          idx: 0, weightKg: null, reps: 12, target: { weightKg: null, reps: 10, repsMax: null, durationSec: null },
        }),
      },
    };
    await boot(page, origin, dbWith([sat, mon]));
    await openDay(page, 6);
    const warmup = await page.evaluate(() => {
      const heads = [...document.querySelectorAll('.exhead h3')];
      const h = heads.find((el) => el.textContent.trim() === 'Zercher Squat');
      const card = h.closest('section.card');
      const warm = [...card.querySelectorAll('.sets > .set')].filter((row) => row.querySelector('.n.w'));
      return warm.map((row) => row.querySelector('.step .val b')?.textContent.trim());
    });
    assert(warmup[0] === '50', `warm-up was overridden: ${JSON.stringify(warmup)}`);
    await openDay(page, 1);
    const dip = await exerciseCard(page, 'Dip');
    assert(dip.weights.every((w) => w === 'BW'), `bodyweight dip was given a load: ${JSON.stringify(dip.weights)}`);
    assert(!dip.hint, `bodyweight exercise should not show a weight progression hint: ${dip.hint}`);
  });

  await run('in-progress session values are not overwritten', async (page) => {
    await boot(page, origin, dbWith([legExtSession([15, 15, 12])]));
    await openDay(page, 6);
    const before = await exerciseCard(page, 'Single Leg Leg Extension');
    assert(before.weights[0] === '45', 'setup prefill was not 45 kg');
    const edited = await page.evaluate(() => {
      const heads = [...document.querySelectorAll('.exhead h3')];
      const h = heads.find((el) => el.textContent.trim() === 'Single Leg Leg Extension');
      const card = h.closest('.ss-ex') || h.closest('section.card');
      const workRows = [...card.querySelectorAll('.sets > .set')].filter((row) => row.querySelector('.n') && !row.querySelector('.n.w'));
      const plus = workRows[0].querySelector('.step button[data-d]:last-of-type') || workRows[0].querySelectorAll('.step button')[1];
      plus.click();
      return true;
    });
    assert(edited, 'could not edit in-progress set');
    await page.waitForFunction(() => {
      const heads = [...document.querySelectorAll('.exhead h3')];
      const h = heads.find((el) => el.textContent.trim() === 'Single Leg Leg Extension');
      const card = h.closest('.ss-ex') || h.closest('section.card');
      const workRows = [...card.querySelectorAll('.sets > .set')].filter((row) => row.querySelector('.n') && !row.querySelector('.n.w'));
      return workRows[0].querySelector('.step .val b')?.textContent.trim() === '47.5';
    });
    await page.reload({ waitUntil: 'networkidle0' });
    await page.waitForFunction(() => document.querySelector('#wtitle') && document.querySelector('#wtitle').textContent !== 'Loading…');
    await openDay(page, 6);
    const after = await exerciseCard(page, 'Single Leg Leg Extension');
    assert(after.weights[0] === '47.5', `in-progress edit was overwritten: ${JSON.stringify(after.weights)}`);
    assert(after.weights[1] === '45', `untouched set lost progressed prefill: ${JSON.stringify(after.weights)}`);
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
