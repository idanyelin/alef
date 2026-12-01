import { LETTERS, BY_ID, SIMILAR, BUNDLED_PICTURES } from './letters.js';
import * as store from './store.js';
import * as sound from './sound.js';
import * as art from './art.js';
import { initParent } from './parent.js';
import { getSequence } from './sequences.js';

const $ = s => document.querySelector(s);
const wait = ms => new Promise(r => setTimeout(r, ms));
const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

const screens = { home: $('#home'), story: $('#story'), say: $('#say'), find: $('#find'), trace: $('#trace'), dots: $('#dots') };
let token = 0;              // increases whenever a round is cancelled or a new one starts
let busy = false;           // a round is in progress
let pendingSticker = false; // add a sticker when we get back home (one per completed letter)
let objectURLs = [];

// ---------------------------------------------------------------- screens
function show(name) {
  for (const [k, el] of Object.entries(screens)) el.classList.toggle('on', k === name);
}

// ---------------------------------------------------------------- home: letters field
function seeded(i, k) { const x = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453; return x - Math.floor(x); }

// A new arrangement (order, colours, small tilts) is drawn every time the
// letters screen is about to appear, so the child can't rely on a letter's
// place or colour, only on its shape. Window resizes keep the arrangement.
let arrangement = null;
function reshuffle() {
  const s = store.getSettings();
  let ids = LETTERS.map(l => l.id).filter(id => s.activeLetters.includes(id));
  if (s.shuffleOrder) {
    // avoid showing the same order twice in a row
    const prev = arrangement && arrangement.ids.join();
    for (let t = 0; t < 5; t++) { shuffle(ids); if (ids.join() !== prev || ids.length < 3) break; }
  }
  const pal = shuffle([...art.PALETTE.keys()]);
  const colors = {}, tilt = {};
  ids.forEach((id, i) => {
    // colours cycle through a shuffled palette, so neighbours differ
    colors[id] = s.shuffleColors ? pal[i % pal.length] : LETTERS.findIndex(l => l.id === id) % art.PALETTE.length;
    tilt[id] = [Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5];
  });
  arrangement = { ids, colors, tilt, key: s.activeLetters.join() };
}

function renderField() {
  const field = $('#field');
  const s = store.getSettings();
  if (!arrangement || arrangement.key !== s.activeLetters.join()) reshuffle();
  const letters = arrangement.ids.map(id => BY_ID[id]);
  field.innerHTML = '';
  if (!letters.length) return;
  const W = field.clientWidth, H = field.clientHeight;
  // pick the number of columns that gives the biggest tiles
  let best = { size: 0, cols: 1 };
  for (let c = 1; c <= letters.length; c++) {
    const rows = Math.ceil(letters.length / c);
    const size = Math.min(W / c, H / rows);
    if (size > best.size) best = { size, cols: c };
  }
  const cols = best.cols, rows = Math.ceil(letters.length / cols);
  const cell = best.size;
  const tile = Math.min(cell * 0.84, 260);
  const offX = (W - cols * cell) / 2, offY = (H - rows * cell) / 2;
  letters.forEach((l, i) => {
    const r = Math.floor(i / cols), c = i % cols;
    // right-to-left order; the last row is centred
    const inRow = r === rows - 1 ? letters.length - r * cols : cols;
    const rowOff = (cols - inRow) * cell / 2;
    const [jx, jy, jr] = arrangement.tilt[l.id];
    const x = W - offX - rowOff - (c + 0.5) * cell + jx * cell * 0.12;
    const y = offY + (r + 0.5) * cell + jy * cell * 0.12;
    const rot = jr * 10;
    const b = document.createElement('button');
    b.className = 'tile';
    b.textContent = l.ch;
    b.style.cssText = `width:${tile}px;height:${tile}px;left:${x - tile / 2}px;top:${y - tile / 2}px;
      font-size:${tile * 0.66}px;background:${art.PALETTE[arrangement.colors[l.id]]};--rot:${rot}deg`;
    b.addEventListener('click', () => startRound(l, b));
    field.appendChild(b);
  });
}

// ---------------------------------------------------------------- jar
// Stickers are equal circles that pile up like bubbles: each one is dropped
// from a slightly different spot and rolls down until it settles in a pocket
// between the jar and the stickers already there. Earlier stickers never move.
// Everything is worked out in the jar drawing's own units (100 wide x 120 tall)
// and is deterministic, so the same jar always looks the same.
const JAR_INNER = (() => {
  // inner outline of the jar body (see JAR_SVG), slightly inset from the glass
  const pts = [];
  const bez = (p0, p1, p2, p3) => {
    for (let k = 1; k <= 12; k++) {
      const t = k / 12, u = 1 - t;
      pts.push([u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0],
                u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1]]);
    }
  };
  pts.push([22, 22]);
  bez([22, 22], [10, 28], [6, 40], [6, 54]);
  pts.push([6, 102]);
  bez([6, 102], [6, 112], [14, 118], [24, 118]);
  pts.push([76, 118]);
  bez([76, 118], [86, 118], [94, 112], [94, 102]);
  pts.push([94, 54]);
  bez([94, 54], [94, 40], [90, 28], [78, 22]);
  return pts;
})();
const JAR_MARGIN = 3;   // keep stickers clear of the glass line
const JAR_TOP = 30;     // stickers stay below the jar's neck (the lid closes there)

function keepInside(c, r) {
  // The jar outline is convex, so "inside, at least r + margin from the glass"
  // means being on the inner side of every edge line by that much.
  const need = r + JAR_MARGIN;
  for (let pass = 0; pass < 2; pass++) {
    for (let k = 0; k < JAR_INNER.length; k++) {
      const [ax, ay] = JAR_INNER[k], [bx, by] = JAR_INNER[(k + 1) % JAR_INNER.length];
      const ex = bx - ax, ey = by - ay, l = Math.hypot(ex, ey);
      const nx = ey / l, ny = -ex / l;             // inward normal
      const side = (c.x - ax) * nx + (c.y - ay) * ny;
      if (side < need) { c.x += (need - side) * nx; c.y += (need - side) * ny; }
    }
  }
}

function pileUp(n, r) {
  const placed = [];
  for (let i = 0; i < n; i++) {
    const c = { x: 24 + seeded(i, 5) * 52, y: JAR_TOP - r };
    for (let step = 0; step < 600; step++) {
      const before = c.y;
      c.y += 0.6;                                  // gravity
      for (let it = 0; it < 3; it++) {
        for (const o of placed) {                  // never overlap an earlier sticker
          const dx = c.x - o.x, dy = c.y - o.y, d = Math.hypot(dx, dy), min = 2 * r;
          if (d < min) {
            if (d < 1e-6) { c.x += 0.01; continue; }
            c.x += dx / d * (min - d); c.y += dy / d * (min - d);
          }
        }
        keepInside(c, r);
      }
      if (step > 40 && Math.abs(c.y - before) < 0.002) break;  // settled
    }
    // final check: if pushing apart left any overlap, nudge straight up out of it
    for (let guard = 0; guard < 50; guard++) {
      const hit = placed.some(o => Math.hypot(c.x - o.x, c.y - o.y) < 2 * r - 0.05);
      if (!hit) break;
      c.y -= 0.3;
    }
    placed.push(c);
  }
  return placed;
}

const layoutCache = new Map();
function slotLayout(n) {
  if (layoutCache.has(n)) return layoutCache.get(n);
  // biggest sticker size for which all n settle below the neck
  const area = 86 * 80;                            // rough usable area of the jar
  let r = Math.sqrt(area * 0.8 / (n * Math.PI));
  let pile;
  for (let tries = 0; tries < 40; tries++) {
    pile = pileUp(n, r);
    if (pile.every(c => c.y - r >= JAR_TOP - 0.5)) break;
    r *= 0.97;
  }
  const layout = {
    slots: pile.map((c, i) => ({ x: c.x / 100, y: c.y / 120, rot: (seeded(i, 7) - 0.5) * 50 })),
    size: (2 * r * 0.98) / 100,                    // a hair smaller, so neighbours just touch
  };
  layoutCache.set(n, layout);
  return layout;
}

function stickerEl(st, i, layout) {
  const s = layout.slots[i];
  const el = document.createElement('div');
  el.className = 'sticker';
  el.innerHTML = art.stickerSVG(st[0], st[1]);
  el.style.cssText = `left:${s.x * 100}%;top:${s.y * 100}%;width:${layout.size * 100}%;--rot:${s.rot}deg`;
  return el;
}

function renderJar() {
  const jar = store.getJar();
  const n = store.getSettings().jarSize;
  const box = $('#jarStickers');
  box.innerHTML = '';
  const layout = slotLayout(n);
  jar.stickers.slice(0, n).forEach((st, i) => box.appendChild(stickerEl(st, i, layout)));
}

async function addSticker() {
  const jar = store.getJar();
  const n = store.getSettings().jarSize;
  const last = jar.stickers[jar.stickers.length - 1];
  let shape, color;
  do { shape = Math.floor(Math.random() * art.STICKER_SHAPES); color = Math.floor(Math.random() * art.STICKER_COLORS); }
  while (last && last[0] === shape && last[1] === color);
  jar.stickers.push([shape, color]);
  jar.totalStickers = (jar.totalStickers || 0) + 1;
  store.saveJar(jar);

  const layout = slotLayout(n);
  const el = stickerEl([shape, color], jar.stickers.length - 1, layout);
  el.classList.add('falling');
  $('#jarStickers').appendChild(el);
  await wait(30);
  el.classList.remove('falling');
  await wait(1500);

  if (jar.stickers.length >= n) {
    // jar is full: close the lid, then swap for a new empty jar (no sound)
    const jarEl = $('#jar');
    jarEl.classList.add('closed');
    await wait(1800);
    jarEl.classList.add('away');
    await wait(900);
    jar.stickers = [];
    jar.jarsFilled = (jar.jarsFilled || 0) + 1;
    store.saveJar(jar);
    renderJar();
    jarEl.classList.remove('closed');
    await wait(50);
    jarEl.classList.remove('away');
  }
}

// ---------------------------------------------------------------- content helpers
const IMG_RE = /^(\d+)\.(jpe?g|png|webp|gif|svg)$/;

// The letter's pencil drawing (always shown first, while its name is said).
function drawingURL(letter) {
  if (BUNDLED_PICTURES.includes(letter.id)) return `pictures/${letter.id}.svg`;
  return art.placeholderPictures(LETTERS.indexOf(letter))[0];
}

// The parent's photos for the story (1.jpg, 2.jpg …), in number order. May be empty.
async function photoURLs(letter) {
  const prefix = `letters/${letter.id}/`;
  const files = [...store.contentKeys()]
    .filter(k => k.startsWith(prefix) && IMG_RE.test(k.slice(prefix.length)))
    .sort((a, b) => parseInt(a.slice(prefix.length)) - parseInt(b.slice(prefix.length)));
  const urls = [];
  for (const k of files) {
    const blob = await store.getFile(k);
    if (blob) { const u = URL.createObjectURL(blob); objectURLs.push(u); urls.push(u); }
  }
  return urls;
}

// Start second of each photo, counted from the start of the story recording.
// timing.txt gives one number per photo, in order. Photo 1 always starts at 0.
// If the file lists fewer numbers than there are photos, the last listed photo and
// the unlisted ones after it share the remaining time equally.
// Without timing.txt, all photos share the story's length equally.
function photoStarts(count, dur, given) {
  const out = [0];
  for (const n of (given || []).slice(1, count)) {
    if (!(n > out[out.length - 1] && n < dur)) break;   // ignore anything out of order or past the end
    out.push(n);
  }
  const k = out.length;                // photos with a start time so far
  if (k < count) {
    const from = out[k - 1];
    const step = (dur - from) / (count - k + 1);
    for (let i = 1; i <= count - k; i++) out.push(from + step * i);
  }
  return out;
}

async function timings(letter) {
  const blob = await store.getFile(`letters/${letter.id}/timing.txt`);
  if (!blob) return null;
  const nums = (await blob.text()).split(/[\s,;]+/).map(Number).filter(n => isFinite(n));
  return nums.length ? nums : null;
}

function freeURLs() { objectURLs.forEach(u => URL.revokeObjectURL(u)); objectURLs = []; }

// Empty both story picture slots instantly (no fade), so no earlier
// letter's picture can ever be seen at the start of a new story.
function clearPics() {
  [$('#picA'), $('#picB')].forEach(im => {
    im.style.transitionDuration = '0s';
    im.classList.remove('on');
    im.removeAttribute('src');
  });
}

// Load an image fully before it is shown (ignore failures).
function loadPic(im, url) {
  im.src = url;
  return (im.decode ? im.decode() : Promise.resolve()).catch(() => { });
}

// ---------------------------------------------------------------- one round
function localStamp(d) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
const WEEKDAYS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
const deviceKind = () => Math.min(screen.width, screen.height) >= 600 ? 'tablet' : 'phone';

async function startRound(letter, tileEl) {
  if (busy) return;
  busy = true;
  sound.unlock();
  const my = ++token;
  const alive = () => my === token;
  const s = store.getSettings();
  const seq = getSequence(s.sequence);
  // "Say it" on/off affects only the full sequence (its optional step 'sayOpt')
  const steps = seq.steps.filter(st => st !== 'sayOpt' || s.sayIt).map(st => (st === 'sayOpt' ? 'say' : st));
  const has = st => steps.includes(st);
  const d = new Date();
  const row = store.addRow({
    timestamp: localStamp(d), date: localStamp(d).slice(0, 10), weekday: WEEKDAYS[d.getDay()],
    letter: letter.ch, letter_name: letter.id,
    story_completed: has('story') ? 'no' : '', story_seconds: has('story') ? 0 : '',
    choices_shown: '', tapped: '', correct: '', seconds_to_tap: '',
    device: deviceKind(), active_letters_count: s.activeLetters.length, choices_count: '',
    sequence: seq.id, completed: 'no', say_it: has('say') ? '' : 'no',
    choices_shown_2: '', tapped_2: '', correct_2: '', seconds_to_tap_2: '',
    traced: '', trace_seconds: '', trace_coverage: '',
    dotted: '', dots_seconds: '', dots_coverage: '', dots_count: '',
  });
  keepAwake(true);

  // ---- story screen: drawing + name (every sequence starts here)
  tileEl.classList.add('picked');
  await wait(450);
  if (!alive()) return;
  $('#storyLetter').textContent = letter.ch;
  const drawing = drawingURL(letter);
  const photos = has('story') ? await photoURLs(letter) : [];
  const times = has('story') ? await timings(letter) : null;
  const imgs = [$('#picA'), $('#picB')];
  clearPics();
  await loadPic(imgs[0], drawing);
  if (!alive()) return;
  imgs[0].classList.add('on');          // appears at once, with the screen's own fade
  void imgs[0].offsetWidth;             // apply before turning cross-fades back on
  imgs.forEach(im => { im.style.transitionDuration = s.fade + 's'; });
  let front = 0;
  const showPic = url => {
    if (!alive()) return;
    const back = 1 - front;
    imgs[back].src = url;
    imgs[back].classList.add('on');
    imgs[front].classList.remove('on');
    front = back;
  };
  show('story');
  tileEl.classList.remove('picked');
  await wait(700);
  if (!alive()) return;

  let t0 = null;   // when the story recording itself started
  const timers = [];
  backHandler = () => {
    timers.forEach(clearTimeout);
    if (has('story')) {
      const secs = t0 === null ? 0 : Math.round((performance.now() - t0) / 1000);
      store.updateRow(row, { story_completed: 'no', story_seconds: secs });
    }
    endRound();
  };

  // 1. letter + drawing, while the letter's name is said, then 1 second
  let r = await sound.play(`letters/${letter.id}/name`, letter.name);
  if (!alive() || r.stopped) return;
  await wait(1000);
  if (!alive()) return;

  // 2. the drawing's own recording, if there is one, then 1 second
  if (has('drawing') && sound.findKey(`letters/${letter.id}/drawing`)) {
    r = await sound.play(`letters/${letter.id}/drawing`, '');
    if (!alive() || r.stopped) return;
    await wait(1000);
    if (!alive()) return;
  }

  // 3. the story, with the photos (or the drawing stays if there are none)
  if (has('story')) {
    if (photos.length) showPic(photos[0]);
    t0 = performance.now();
    const res = await sound.play(`letters/${letter.id}/story`, `כאן יהיה הסיפור של האות ${letter.name}. ${letter.word}.`, {
      placeholderSeconds: 8,
      onDuration: dur => {
        if (photos.length < 2) return;
        const starts = photoStarts(photos.length, dur || 8, times);
        starts.forEach((sec, i) => { if (i > 0) timers.push(setTimeout(() => showPic(photos[i]), sec * 1000)); });
      },
    });
    timers.forEach(clearTimeout);
    if (!alive() || res.stopped) return;
    store.updateRow(row, { story_completed: 'yes', story_seconds: Math.round((performance.now() - t0) / 1000) });
  }
  backHandler = null;
  await wait(700);
  if (!alive()) return;

  // ---- the steps after the story screen, in the sequence's order
  let firstChoices = [];
  for (const st of steps) {
    if (st === 'say') {
      if (!(await sayStep(letter, s, alive))) return;
      store.updateRow(row, { say_it: 'yes' });
    } else if (st === 'find' || st === 'find2') {
      const second = st === 'find2';
      const out = await findStep(letter, s, alive, row, second ? '_2' : '', second ? firstChoices : [], second);
      if (!out) return;
      firstChoices = out;
    } else if (st === 'trace') {
      const out = await traceStep(letter, s, alive);
      if (!out) return;
      store.updateRow(row, { traced: out.done ? 'yes' : 'no', trace_seconds: out.secs, trace_coverage: out.coverage });
    } else if (st === 'dots') {
      const out = await dotsStep(letter, s, alive);
      if (!out) return;
      store.updateRow(row, { dotted: out.done ? 'yes' : 'no', dots_seconds: out.secs, dots_coverage: out.coverage, dots_count: out.dots });
    }
  }
  if (!alive()) return;
  // one sticker for every letter whose sequence reached its end, whatever the answers were
  store.updateRow(row, { completed: 'yes' });
  pendingSticker = true;
  endRound();
}

// ---- "Say it": the letter, the prompt, a pause, then the letter's name
async function sayStep(letter, s, alive) {
  $('#sayLetter').textContent = letter.ch;
  show('say');
  await wait(900);
  if (!alive()) return false;
  await sound.play('prompts/say_it', 'מה שם האות הזאת? תגיד בקול');
  if (!alive()) return false;
  await wait(s.sayPause * 1000);
  if (!alive()) return false;
  await sound.play(`letters/${letter.id}/name`, letter.name);
  if (!alive()) return false;
  await wait(900);
  return alive();
}

// ---- "Find it". suffix '' for the first, '_2' for the second find in a round.
// Returns the letters offered (or null if the round was cancelled).
async function findStep(letter, s, alive, row, suffix, avoid, again) {
  const box = $('#choices');
  if (again) { box.classList.add('hide'); await wait(700); if (!alive()) return null; }
  const options = pickChoices(letter, s, avoid);
  store.updateRow(row, { ['choices_shown' + suffix]: options.map(l => l.ch).join(' '), ...(suffix ? {} : { choices_count: options.length }) });
  const tiles = layoutChoices(options);
  box.classList.remove('hide');
  show('find');
  await wait(800);
  if (!alive()) return null;
  const shownAt = performance.now();
  let answered = false;
  let resolveTap;
  const tapped = new Promise(res => (resolveTap = res));
  tiles.forEach(({ el, l }) => el.addEventListener('click', () => {
    if (answered) return;
    answered = true;
    sound.stop();
    resolveTap({ el, l });
  }));
  const ask = () => sound.play(`letters/${letter.id}/where`, `איפה האות ${letter.name}?`);
  ask();
  // if nothing is tapped for a while, ask once more
  const repeat = setTimeout(() => { if (!answered && alive()) ask(); }, 14000);
  // a cancelled round (e.g. the app was hidden) must not leave this waiting forever
  const watch = setInterval(() => { if (!alive()) resolveTap(null); }, 300);
  const hit = await tapped;
  clearTimeout(repeat); clearInterval(watch);
  if (!hit || !alive()) return null;
  const { el, l } = hit;
  const correct = l.id === letter.id;
  store.updateRow(row, {
    ['tapped' + suffix]: l.ch, ['correct' + suffix]: correct ? 'yes' : 'no',
    ['seconds_to_tap' + suffix]: ((performance.now() - shownAt) / 1000).toFixed(1),
  });
  if (correct) {
    el.classList.add('right');
    if (s.chime) sound.chime();
    await praise();
    await wait(700);
  } else {
    const target = tiles.find(t => t.l.id === letter.id);
    target.el.classList.add('show');
    await wait(500);
    await sound.play(`letters/${letter.id}/here_is`, `הנה ${letter.name}`);
    await wait(1100);
  }
  return alive() ? options : null;
}

function praise() {
  const n = 1 + Math.floor(Math.random() * 3);
  return sound.play(`prompts/correct${n}`, ['נכון', 'יפה', 'כל הכבוד'][n - 1]);
}

// ---- Tracing: the letter is drawn large and pale; the child paints over it
// with a finger. When enough of the letter is covered, it fills in with colour
// and a praise phrase is said. If the child stops, it fills in anyway and the
// letter's name is said. Painting outside the letter is fine and never counts against.
const TRACE_ENOUGH = 0.7;      // share of the letter that has to be painted
const TRACE_PART = 0.5;        // share of each part of the letter (3x3 grid over it) that has to be painted
const TRACE_PART_MIN = 0.06;   // a grid part holding less than this share of the letter is ignored
const TRACE_IDLE = 12000;      // ms without touching (after the first touch) before it finishes by itself
const TRACE_NO_TOUCH = 10000;  // ms before asking again if the child hasn't touched at all; finishes after twice that
const TRACE_MAX = 60000;       // ms, longest a tracing step lasts

// The big pale letter used by tracing and dots. Both screens use the same box
// (#traceBox / #dotsBox have the same size), so the letter comes out the same size.
// Sizes the canvases and returns the letter's position, size and a drawing function.
async function layoutLetter(box, canvases, letter) {
  const W = box.clientWidth, H = box.clientHeight;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  for (const c of canvases) {
    c.width = Math.round(W * dpr); c.height = Math.round(H * dpr);
    c.getContext('2d').setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  try { await document.fonts.load('500 100px Heebo', letter.ch); } catch { }
  // fit the letter into the box and centre its visible shape
  const font = px => `500 ${px}px Heebo, system-ui, sans-serif`;
  const probe = document.createElement('canvas').getContext('2d');
  probe.font = font(100);
  const mt = probe.measureText(letter.ch);
  const gw = (mt.actualBoundingBoxLeft + mt.actualBoundingBoxRight) || 60;
  const gh = (mt.actualBoundingBoxAscent + mt.actualBoundingBoxDescent) || 70;
  const fs = 100 * Math.min(W * 0.8 / gw, H * 0.72 / gh);
  const k = fs / 100;
  const gx = W / 2 + (mt.actualBoundingBoxLeft - mt.actualBoundingBoxRight) * k / 2;
  const gy = H / 2 + (mt.actualBoundingBoxAscent - mt.actualBoundingBoxDescent) * k / 2;
  const drawGlyph = (ctx, color) => {
    ctx.font = font(fs); ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'; ctx.direction = 'ltr';
    ctx.fillStyle = color; ctx.fillText(letter.ch, gx, gy);
  };
  return { W, H, dpr, fs, drawGlyph };
}

// A coarse mask of the letter (one cell per 4 px) to measure how much is covered,
// split into a 3x3 grid of parts so every part has to be covered, not just the biggest stroke.
const MASK_CELL = 4;
function letterMask(W, H, drawGlyph) {
  const CELL = MASK_CELL, mw = Math.ceil(W / CELL), mh = Math.ceil(H / CELL);
  const mc = document.createElement('canvas'); mc.width = mw; mc.height = mh;
  const mx = mc.getContext('2d'); mx.setTransform(1 / CELL, 0, 0, 1 / CELL, 0, 0);
  drawGlyph(mx, '#000');
  const alpha = mx.getImageData(0, 0, mw, mh).data;
  const mask = new Uint8Array(mw * mh), hit = new Uint8Array(mw * mh);
  const m = { mw, mh, mask, total: 0, covered: 0 };
  let x0 = mw, x1 = -1, y0 = mh, y1 = -1;
  for (let i = 0; i < mask.length; i++) if (alpha[i * 4 + 3] > 110) {
    mask[i] = 1; m.total++;
    const x = i % mw, y = (i - x) / mw;
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  m.bounds = { x: x0 * CELL, y: y0 * CELL, w: (x1 - x0 + 1) * CELL, h: (y1 - y0 + 1) * CELL };
  const part = new Uint8Array(mw * mh), partTotal = new Array(9).fill(0), partHit = new Array(9).fill(0);
  for (let i = 0; i < mask.length; i++) if (mask[i]) {
    const x = i % mw, y = (i - x) / mw;
    const px = Math.min(2, Math.floor(3 * (x - x0) / (x1 - x0 + 1)));
    const py = Math.min(2, Math.floor(3 * (y - y0) / (y1 - y0 + 1)));
    part[i] = py * 3 + px; partTotal[part[i]]++;
  }
  // overall share needed, and share needed in each part (parts with very little of the letter are ignored)
  m.enough = (all, each, partMin) => m.total > 0 && m.covered / m.total >= all &&
    partTotal.every((t, p) => t < partMin * m.total || partHit[p] / t >= each);
  // mark the cells of the letter inside a circle (in px) as covered; true if the circle touches the letter
  m.mark = (px, py, radius) => {
    const R = radius / CELL, cx = px / CELL, cy = py / CELL;
    let any = false;
    for (let j = Math.max(0, Math.floor(cy - R)); j <= Math.min(mh - 1, Math.ceil(cy + R)); j++)
      for (let i = Math.max(0, Math.floor(cx - R)); i <= Math.min(mw - 1, Math.ceil(cx + R)); i++) {
        const n = j * mw + i;
        if (mask[n] && (i + 0.5 - cx) ** 2 + (j + 0.5 - cy) ** 2 <= R * R) {
          any = true;
          if (!hit[n]) { hit[n] = 1; m.covered++; partHit[part[n]]++; }
        }
      }
    return any;
  };
  m.coverage = () => (m.total ? Math.round(100 * m.covered / m.total) : 0);
  return m;
}

// Keep the child's finished picture: the pale letter with their paint or dots on
// the cream background, cropped around the letter, with the date and time in a corner.
// Saved for the parent menu (Drawings); nothing leaves the device.
const SNAP_MAX = 900;   // px, longest side of a saved picture
function saveDrawing(letter, kind, layers, bounds) {
  try {
    const W = layers[0].width, H = layers[0].height;          // canvas pixels
    const k = W / layers[0].clientWidth || 1;                  // canvas pixels per css px
    const pad = Math.max(bounds.w, bounds.h) * 0.12;
    let x = Math.max(0, (bounds.x - pad) * k), y = Math.max(0, (bounds.y - pad) * k);
    let w = Math.min(W - x, (bounds.w + 2 * pad) * k), h = Math.min(H - y, (bounds.h + 2 * pad) * k);
    const sc = Math.min(1, SNAP_MAX / Math.max(w, h));
    const label = 0.07 * Math.max(w, h) * sc;                  // room for the date at the bottom
    const c = document.createElement('canvas');
    c.width = Math.round(w * sc); c.height = Math.round(h * sc + label);
    const x2 = c.getContext('2d');
    x2.fillStyle = '#f7f1e6'; x2.fillRect(0, 0, c.width, c.height);
    for (const L of layers) x2.drawImage(L, x, y, w, h, 0, 0, w * sc, h * sc);
    const d = new Date(), at = localStamp(d);
    x2.fillStyle = '#a39b8f';
    x2.font = `500 ${Math.round(label * 0.5)}px Heebo, system-ui, sans-serif`;
    x2.textBaseline = 'middle'; x2.textAlign = 'left'; x2.direction = 'ltr';
    x2.fillText(at.slice(0, 16).replace('T', '  '), label * 0.4, h * sc + label * 0.45);
    c.toBlob(blob => {
      if (blob) store.addDrawing({ id: `${at}_${letter.id}_${kind}_${Math.random().toString(36).slice(2, 6)}`, at, letter: letter.id, kind, blob });
    }, 'image/png');
  } catch { /* never let saving a picture disturb the game */ }
}

async function traceStep(letter, s, alive) {
  const box = $('#traceBox');
  const guide = $('#traceGuide'), ink = $('#traceInk'), done = $('#traceDone');
  done.style.transition = 'none';
  done.classList.remove('on');
  show('trace');
  const { W, H, fs, drawGlyph } = await layoutLetter(box, [guide, ink, done], letter);
  if (!alive()) return null;

  const ci = Math.floor(Math.random() * art.PALETTE.length);
  const g = guide.getContext('2d');
  g.clearRect(0, 0, W, H);
  drawGlyph(g, art.PALETTE[ci]);
  const ic = ink.getContext('2d');
  ic.clearRect(0, 0, W, H);
  const dc = done.getContext('2d');
  dc.clearRect(0, 0, W, H);
  drawGlyph(dc, art.DEEP[ci]);

  const m = letterMask(W, H, drawGlyph);
  const enough = () => m.enough(TRACE_ENOUGH, TRACE_PART, TRACE_PART_MIN);

  const brush = Math.max(14, fs * 0.085);   // generous for small fingers
  ic.lineCap = 'round'; ic.lineJoin = 'round'; ic.lineWidth = brush * 1.5; ic.strokeStyle = art.DEEP[ci];
  // count only what is visibly painted: the same radius as the drawn line
  const mark = (px, py) => m.mark(px, py, ic.lineWidth / 2);

  const start = performance.now();
  let lastTouch = 0, finished = null, asked = false;
  const pts = new Map();
  const pos = e => { const b = ink.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
  const paint = (a, b) => {
    ic.beginPath(); ic.moveTo(a[0], a[1]); ic.lineTo(b[0], b[1]); ic.stroke();
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.max(1, Math.ceil(len / (brush / 2)));
    for (let t = 0; t <= n; t++) mark(a[0] + (b[0] - a[0]) * t / n, a[1] + (b[1] - a[1]) * t / n);
    lastTouch = performance.now();
  };
  const down = e => {
    if (finished) return;
    e.preventDefault();
    try { ink.setPointerCapture(e.pointerId); } catch { }
    const p = pos(e); pts.set(e.pointerId, p); paint(p, p);
  };
  const move = e => {
    if (finished || !pts.has(e.pointerId)) return;
    const p = pos(e); paint(pts.get(e.pointerId), p); pts.set(e.pointerId, p);
  };
  // finish only when the finger lifts, never in the middle of a stroke
  const up = e => {
    pts.delete(e.pointerId);
    if (!finished && pts.size === 0 && enough()) finished = 'done';
  };
  ink.addEventListener('pointerdown', down);
  ink.addEventListener('pointermove', move);
  ['pointerup', 'pointercancel', 'pointerleave'].forEach(ev => ink.addEventListener(ev, up));

  await wait(800);
  const ask = () => sound.play('prompts/trace', 'בוא נצייר את האות עם האצבע');
  if (alive()) ask();
  const askedAt = performance.now();
  const outcome = await new Promise(res => {
    const iv = setInterval(() => {
      const now = performance.now();
      if (!alive()) finished = 'cancel';
      else if (!finished) {
        if (now - start > TRACE_MAX) finished = enough() ? 'done' : 'timeout';
        else if (lastTouch && now - lastTouch > TRACE_IDLE) finished = enough() ? 'done' : 'timeout';
        else if (!lastTouch && now - askedAt > 2 * TRACE_NO_TOUCH) finished = 'timeout';
        else if (!lastTouch && !asked && now - askedAt > TRACE_NO_TOUCH) { asked = true; ask(); }
      }
      if (finished) { clearInterval(iv); res(finished); }
    }, 200);
  });
  ink.removeEventListener('pointerdown', down);
  ink.removeEventListener('pointermove', move);
  ['pointerup', 'pointercancel', 'pointerleave'].forEach(ev => ink.removeEventListener(ev, up));
  if (outcome === 'cancel' || !alive()) return null;

  const secs = Math.round((performance.now() - start) / 1000);
  const coverage = m.coverage();
  if (lastTouch) saveDrawing(letter, 'trace', [guide, ink], m.bounds);   // before the letter fills in
  sound.stop();
  done.style.transition = '';
  void done.offsetWidth;
  done.classList.add('on');
  await wait(900);
  if (!alive()) return null;
  if (outcome === 'done') {
    if (s.chime) sound.chime();
    await praise();
  } else {
    await sound.play(`letters/${letter.id}/name`, letter.name);
  }
  await wait(1100);
  return alive() ? { done: outcome === 'done', secs, coverage } : null;
}

// ---- Dots: the same pale letter, the same size as in tracing. Every touch puts
// one round dot (about 2/3 of the letter's line width) in the colour picked in the
// small palette on the right. Only the part of a dot that falls on the letter is
// coloured; nothing is drawn outside it. Dots are never erased or filled over:
// at the end the child's dots stay on screen while it is praised (or the name is said).
const DOTS_ENOUGH = 0.5;      // share of the letter that has to be dotted
const DOTS_PART = 0.3;        // share of each part of the letter (3x3 grid) that has to be dotted
const DOTS_PART_MIN = 0.06;   // a grid part holding less than this share of the letter is ignored
const DOTS_IDLE = 12000;      // ms without touching (after the first touch) before it finishes by itself
const DOTS_NO_TOUCH = 10000;  // ms before asking again if the child hasn't touched at all; finishes after twice that
const DOTS_MAX = 90000;       // ms, longest a dots step lasts
const DOTS_DONE_PAUSE = 5000; // ms without a new dot, once enough is dotted, before it finishes
const DOTS_SIZE = 2 / 3;      // dot diameter, as a share of the letter's line width
const DOTS_TEMPLATE = '#e2d8c6';   // the faint letter, neutral so every colour shows on it
// six clearly different colours from the app's deep palette
const DOTS_COLORS = [0, 1, 2, 3, 4, 5].map(i => art.DEEP[i]);

// The line width of the drawn letter: twice the typical distance from the middle
// of a stroke to its edge (the median over the stroke's centre line).
function letterLineWidth(W, H, drawGlyph, fs) {
  const C = 2, w = Math.ceil(W / C), h = Math.ceil(H / C);
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const x = c.getContext('2d'); x.setTransform(1 / C, 0, 0, 1 / C, 0, 0);
  drawGlyph(x, '#000');
  const a = x.getImageData(0, 0, w, h).data;
  const INF = 1e9, d = new Float32Array(w * h);
  for (let i = 0; i < d.length; i++) d[i] = a[i * 4 + 3] > 127 ? INF : 0;
  const D = Math.SQRT2;
  const at = (i, j) => (i < 0 || j < 0 || i >= w || j >= h ? 0 : d[j * w + i]);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const n = j * w + i; if (!d[n]) continue;
    d[n] = Math.min(d[n], at(i - 1, j) + 1, at(i, j - 1) + 1, at(i - 1, j - 1) + D, at(i + 1, j - 1) + D);
  }
  for (let j = h - 1; j >= 0; j--) for (let i = w - 1; i >= 0; i--) {
    const n = j * w + i; if (!d[n]) continue;
    d[n] = Math.min(d[n], at(i + 1, j) + 1, at(i, j + 1) + 1, at(i + 1, j + 1) + D, at(i - 1, j + 1) + D);
  }
  const ridge = [];
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const v = d[j * w + i]; if (v < 1.5) continue;
    let top = true;
    for (let dj = -1; dj <= 1 && top; dj++) for (let di = -1; di <= 1; di++) if (at(i + di, j + dj) > v) { top = false; break; }
    if (top) ridge.push(v);
  }
  if (!ridge.length) return fs * 0.1;
  ridge.sort((p, q) => p - q);
  // distance is counted from the last pixel inside, so add half a pixel on each side
  return (2 * ridge[ridge.length >> 1] - 1) * C;
}

async function dotsStep(letter, s, alive) {
  const box = $('#dotsBox');
  const guide = $('#dotsGuide'), ink = $('#dotsInk');
  const palette = $('#dotsPalette');
  show('dots');
  const { W, H, dpr, fs, drawGlyph } = await layoutLetter(box, [guide, ink], letter);
  if (!alive()) return null;

  const g = guide.getContext('2d');
  g.clearRect(0, 0, W, H);
  drawGlyph(g, DOTS_TEMPLATE);
  const ic = ink.getContext('2d');
  ic.clearRect(0, 0, W, H);

  // the letter's exact shape at full resolution, used to cut each dot to the letter
  const shape = document.createElement('canvas');
  shape.width = ink.width; shape.height = ink.height;
  const sc = shape.getContext('2d'); sc.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawGlyph(sc, '#000');
  const scratch = document.createElement('canvas');
  const xc = scratch.getContext('2d');

  const m = letterMask(W, H, drawGlyph);
  const enough = () => m.enough(DOTS_ENOUGH, DOTS_PART, DOTS_PART_MIN);
  const R = Math.max(4, letterLineWidth(W, H, drawGlyph, fs) * DOTS_SIZE / 2);   // dot radius, px

  // palette: one colour is picked at the start, a touch picks another
  let color = Math.floor(Math.random() * DOTS_COLORS.length);
  palette.innerHTML = DOTS_COLORS.map((c, i) => `<button class="swatch" data-i="${i}" style="--c:${c}" aria-label=""></button>`).join('');
  const swatches = [...palette.children];
  const pick = i => { color = i; swatches.forEach((b, k) => b.classList.toggle('on', k === i)); };
  pick(color);

  const start = performance.now();
  let lastTouch = 0, finished = null, asked = false, dots = 0;
  const onPalette = e => {
    const b = e.target.closest('.swatch');
    if (!b || finished) return;
    e.preventDefault();
    pick(+b.dataset.i);
    lastTouch = performance.now();
  };
  const pos = e => { const b = ink.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
  const dot = (px, py) => {
    // draw the dot on a small scratch canvas, keep only the part on the letter, copy it over
    const size = Math.ceil(2 * R * dpr) + 4;
    const bx = Math.round(px * dpr - size / 2), by = Math.round(py * dpr - size / 2);
    if (scratch.width !== size) { scratch.width = size; scratch.height = size; }
    xc.globalCompositeOperation = 'source-over';
    xc.clearRect(0, 0, size, size);
    xc.fillStyle = DOTS_COLORS[color];
    xc.beginPath(); xc.arc(px * dpr - bx, py * dpr - by, R * dpr, 0, Math.PI * 2); xc.fill();
    xc.globalCompositeOperation = 'destination-in';
    xc.drawImage(shape, bx, by, size, size, 0, 0, size, size);
    ic.save(); ic.setTransform(1, 0, 0, 1, 0, 0); ic.drawImage(scratch, bx, by); ic.restore();
    if (m.mark(px, py, R)) dots++;   // count the dots that landed on the letter
  };
  // one touch = one dot; moving the finger does nothing
  const down = e => {
    if (finished) return;
    e.preventDefault();
    const [x, y] = pos(e);
    dot(x, y);
    lastTouch = performance.now();
  };
  ink.addEventListener('pointerdown', down);
  palette.addEventListener('pointerdown', onPalette);

  await wait(800);
  const ask = () => sound.play('prompts/dots', 'בוא נקשט את האות בנקודות');
  if (alive()) ask();
  const askedAt = performance.now();
  const outcome = await new Promise(res => {
    const iv = setInterval(() => {
      const now = performance.now();
      if (!alive()) finished = 'cancel';
      else if (!finished) {
        // when enough is dotted, finish after a calm moment without a new dot
        if (enough() && now - lastTouch > DOTS_DONE_PAUSE) finished = 'done';
        else if (now - start > DOTS_MAX) finished = enough() ? 'done' : 'timeout';
        else if (lastTouch && now - lastTouch > DOTS_IDLE) finished = enough() ? 'done' : 'timeout';
        else if (!lastTouch && now - askedAt > 2 * DOTS_NO_TOUCH) finished = 'timeout';
        else if (!lastTouch && !asked && now - askedAt > DOTS_NO_TOUCH) { asked = true; ask(); }
      }
      if (finished) { clearInterval(iv); res(finished); }
    }, 200);
  });
  ink.removeEventListener('pointerdown', down);
  palette.removeEventListener('pointerdown', onPalette);
  if (outcome === 'cancel' || !alive()) return null;

  const secs = Math.round((performance.now() - start) / 1000);
  if (dots) saveDrawing(letter, 'dots', [guide, ink], m.bounds);
  sound.stop();
  palette.classList.add('rest');
  await wait(600);
  if (!alive()) { palette.classList.remove('rest'); return null; }
  if (outcome === 'done') {
    if (s.chime) sound.chime();
    await praise();
  } else {
    await sound.play(`letters/${letter.id}/name`, letter.name);
  }
  await wait(1800);   // a moment to look at the dotted letter
  palette.classList.remove('rest');
  return alive() ? { done: outcome === 'done', secs, coverage: m.coverage(), dots } : null;
}

let backHandler = null;

async function endRound() {
  token++;
  backHandler = null;
  sound.stop();
  stillHere();   // stay awake on the letters screen; the idle timer starts over
  reshuffle();
  renderField();
  show('home');
  busy = false;
  await wait(900);
  if (!busy) clearPics();
  freeURLs();
  if (pendingSticker) { pendingSticker = false; await addSticker(); }
}

// avoid: letters to leave out if possible (the other letters of a first "Find it",
// so a second one in the same round shows different letters beside the right one)
function pickChoices(letter, s, avoid = []) {
  const n = Math.max(2, Math.min(4, s.choices));
  let pool = LETTERS.filter(l => l.id !== letter.id && s.activeLetters.includes(l.id));
  // with too few active letters, fall back to the whole alphabet
  if (pool.length < n - 1) pool = LETTERS.filter(l => l.id !== letter.id);
  const avoided = new Set(avoid.map(l => l.id));
  const fresh = pool.filter(l => !avoided.has(l.id));
  if (fresh.length >= n - 1) pool = fresh;
  const conflicts = id => SIMILAR.some(g => g.includes(id) && g.some(x => x !== id && chosen.some(c => c.id === x)));
  let chosen = [letter];
  for (const l of shuffle([...pool])) {
    if (chosen.length >= n) break;
    if (!s.allowSimilar && conflicts(l.id)) continue;
    chosen.push(l);
  }
  // if the similar-letter rule left us short, fill up anyway
  for (const l of shuffle([...pool])) { if (chosen.length >= n) break; if (!chosen.includes(l)) chosen.push(l); }
  return shuffle(chosen);
}

const SLOTS = {
  2: [[0.30, 0.33], [0.70, 0.68]],
  3: [[0.72, 0.18], [0.28, 0.50], [0.72, 0.82]],
  4: [[0.28, 0.20], [0.72, 0.38], [0.30, 0.62], [0.70, 0.82]],
};
function layoutChoices(options) {
  const box = $('#choices');
  box.innerHTML = '';
  const W = box.clientWidth, H = box.clientHeight;
  const n = options.length;
  const size = Math.min(W * (n === 2 ? 0.5 : n === 3 ? 0.46 : 0.42), H * (n === 4 ? 0.21 : n === 3 ? 0.28 : 0.36), 320);
  const colors = shuffle([...art.PALETTE.keys()]);
  const flipX = Math.random() < 0.5, flipY = Math.random() < 0.5;
  const slots = SLOTS[n].map(([x, y]) => [flipX ? 1 - x : x, flipY ? 1 - y : y]);
  return options.map((l, i) => {
    const [fx, fy] = slots[i];
    const x = fx * W + (Math.random() - 0.5) * W * 0.05;
    const y = fy * H + (Math.random() - 0.5) * H * 0.03;
    const el = document.createElement('button');
    el.className = 'tile choice';
    el.textContent = l.ch;
    const idx = colors[i];
    el.style.cssText = `width:${size}px;height:${size}px;left:${x - size / 2}px;top:${y - size / 2}px;
      font-size:${size * 0.66}px;background:${art.PALETTE[idx]};--rot:${(Math.random() - 0.5) * 12}deg`;
    box.appendChild(el);
    return { el, l };
  });
}

// ---------------------------------------------------------------- screen wake lock
// Keeps the screen on for as long as the app is being used, not only during
// a round. The browser drops the lock whenever the app is hidden (another app,
// screen locked), so it is asked for again on return and on every touch.
// After IDLE_MS with no touch, the lock is let go so a forgotten device
// can still go to sleep as usual.
const IDLE_MS = 10 * 60 * 1000;
let wakeLock = null, requesting = false, idleTimer = null;
async function keepAwake(on) {
  try {
    if (on && !wakeLock && !requesting && 'wakeLock' in navigator && document.visibilityState === 'visible') {
      requesting = true;
      try {
        const lock = await navigator.wakeLock.request('screen');
        wakeLock = lock;
        lock.addEventListener('release', () => { if (wakeLock === lock) wakeLock = null; });
      } finally { requesting = false; }
    }
    if (!on && wakeLock) { const lock = wakeLock; wakeLock = null; await lock.release(); }
  } catch { }  // not supported, battery saver, etc. - the app just works without it
}
function stillHere() {
  keepAwake(true);
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => { if (!busy) keepAwake(false); else stillHere(); }, IDLE_MS);
}

// ---------------------------------------------------------------- setup
function init() {
  $('#backBtn').innerHTML = art.BACK_SVG;
  $('#backBtn').addEventListener('click', () => { if (backHandler) backHandler(); });
  $('#jarBody').innerHTML = art.JAR_SVG;
  $('#jarLid').innerHTML = art.LID_SVG;

  // parent menu: 3-second press on the faint dot
  const dot = $('#parentDot');
  let pressTimer = null;
  const cancel = () => clearTimeout(pressTimer);
  dot.addEventListener('pointerdown', e => { e.preventDefault(); pressTimer = setTimeout(openParent, 3000); });
  ['pointerup', 'pointerleave', 'pointercancel'].forEach(ev => dot.addEventListener(ev, cancel));

  document.addEventListener('contextmenu', e => e.preventDefault());
  document.addEventListener('pointerdown', () => sound.unlock(), { once: true });
  document.addEventListener('pointerdown', stillHere, true);
  window.addEventListener('resize', () => { renderField(); });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && busy) { if (backHandler) backHandler(); else endRound(); }
    if (!document.hidden) stillHere();
  });
  stillHere();

  store.loadContentIndex().then(() => { renderField(); renderJar(); });
  renderField();
  renderJar();
  show('home');
  store.requestPersist();

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').catch(() => { });
  }
}

const { open: openParent } = initParent({
  onChange: () => { reshuffle(); renderField(); renderJar(); },
});

init();
