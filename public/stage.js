import { cameraAt, floorAt, glide, hasDarkEdge, heldAt, iconFor, lineIndexAt, offsetHint, offsetKey, paceAt, parseOffset, pickColors, positionAt, quietAt, roundnessOf, toRows } from './logic.js';
import { buildLook, look } from './look.js';

const $ = (id) => document.getElementById(id);
const stage = $('stage');
const box = $('lyrics');
const glows = $('glows');
const art = $('art');
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const MATCHA = ['#a8d46f', '#3f9e7a', '#d9e58c'];
const AHEAD = 0.05; // seconds the stage runs ahead of the song: a landing word takes that long to be seen

let state;
let visible = false;
let trackId; // of what is on the stage
let request = null; // the lyrics lookup for that track
let retry;
let rows = [];
const onScreen = new Map(); // row index -> its element and size
let current;
let settled; // the row index and floor whose words have stopped moving
let shownAt; // seconds into the song, AHEAD included
let offset = 0; // tenths of a second the lyrics of this song come early
let songKey;
let outputOffset = 0; // the same for every song on this sound output: Bluetooth is heard late
let outputKey;
let frame;

function savedOffset(key) {
  try {
    return parseOffset(localStorage.getItem(key));
  } catch {
    return 0; // storage can be blocked
  }
}

export function updateStage(next, shown) {
  const toggled = shown !== visible;
  state = next;
  visible = shown;
  if (state.track?.id !== trackId) {
    reset();
    trackId = state.track?.id;
  }
  const key = state.track && offsetKey(state.track);
  if (key !== songKey) {
    songKey = key;
    offset = savedOffset(key);
    shownAt = undefined;
  }
  const output = `output:${state.output}`;
  if (output !== outputKey) {
    outputKey = output;
    outputOffset = savedOffset(output);
    shownAt = undefined;
  }
  if (visible && !request) load();
  if (toggled) wake();
  keepAwake(visible && state.status === 'playing');
  run();
}

function reset() {
  request?.abort();
  request = null;
  clearTimeout(retry);
  rows = [];
  shownAt = undefined;
  clear();
  stage.classList.add('quiet');
}

async function load() {
  const { track } = state;
  if (!track?.duration) return; // a stream can report its length late
  const mine = (request = new AbortController());
  const query = new URLSearchParams({ title: track.title, artist: track.artist, duration: track.duration });
  let status;
  let body;
  try {
    const res = await fetch(`/api/lyrics?${query}`, { signal: mine.signal });
    status = res.status;
    if (res.ok) body = await res.json();
  } catch {}
  if (mine.signal.aborted) return; // the song changed while we were waiting
  if (body?.lines?.length) {
    rows = toRows(body.lines);
    box.style.setProperty('--round', roundnessOf(rows, track.genre).toFixed(2));
    refreshLook();
    return run();
  }
  // the next read looks again, and only while the stage is visible
  if (!body && status !== 400) retry = setTimeout(() => (request = null), 15_000);
}

const element = (tag, name) => Object.assign(document.createElement(tag), { className: name });

const letters = new Intl.Segmenter();
// a script that joins its letters must stay in one piece
const JOINED = /[^\p{sc=Latin}\p{sc=Hangul}\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Cyrillic}\p{sc=Greek}\p{sc=Common}\p{sc=Inherited}]/u;

// the emoji's own light and shade in the album color
function tint(icon) {
  const context = icon.getContext('2d');
  const draw = () => context.fillText(icon.dataset.emoji, 128, 140);
  context.globalCompositeOperation = 'source-over';
  context.clearRect(0, 0, 256, 256);
  Object.assign(context, { font: '200px sans-serif', textAlign: 'center', textBaseline: 'middle' });
  draw();
  context.globalCompositeOperation = 'color';
  context.fillStyle = look.past ?? box.style.getPropertyValue('--c1');
  context.fillRect(0, 0, 256, 256);
  context.globalCompositeOperation = 'destination-in';
  draw();
}

function drawIcon(emoji) {
  const icon = Object.assign(element('canvas', 'icon'), { width: 256, height: 256 });
  icon.dataset.emoji = emoji;
  tint(icon);
  return icon;
}

function addRow(index) {
  const { text } = rows[index];
  const el = element('p', 'row');
  el.role = 'img'; // read as one word, not letter by letter
  el.ariaLabel = text;
  const word = element('span', 'word');
  word.dir = 'auto';
  const parts = JOINED.test(text) ? [text] : Array.from(letters.segment(text), (part) => part.segment);
  parts.forEach((part, i) => {
    const letter = element('span', 'letter');
    letter.textContent = part;
    // -1 at the first letter, 1 at the last
    letter.style.setProperty('--u', parts.length > 1 ? (2 * i) / (parts.length - 1) - 1 : 0);
    word.append(letter);
  });
  el.append(word);
  const emoji = iconFor(text);
  if (emoji) el.append(drawIcon(emoji));
  box.append(el);
  // a long word shrinks to the column, and a short one never outgrows it
  const fit = Math.min(1, box.clientWidth / el.offsetWidth);
  const row = { el, fit, height: el.offsetHeight * fit };
  onScreen.set(index, row);
  return row;
}

function clear() {
  onScreen.clear();
  box.replaceChildren();
  current = settled = undefined;
}

const lens = (d) => 1 / (1 + 1.25 * d * d);

function place(index, floor, t) {
  if (calm.matches) t = Infinity; // with reduced motion every word has long landed
  const camera = cameraAt(rows, index, floor, t);
  const first = Math.max(floor, Math.floor(camera) - 1); // one row above the centre
  for (const [i, { el }] of onScreen) {
    if (i >= first && i <= index) continue;
    el.remove();
    onScreen.delete(i);
  }
  // a new word is there at full size at once: it does not grow in from far away
  const distance = (i) => Math.min(1, i - camera);
  const size = (i) => (onScreen.get(i) ?? addRow(i)).height * lens(distance(i));
  const step = (i) => ((size(i) + size(i + 1)) / 2) * 0.96;
  // rows are stacked outwards from the one nearest below the camera
  const anchor = Math.min(Math.max(Math.floor(camera), first), index);
  const top = anchor < index ? -(camera - anchor) * step(anchor) : (anchor - camera) * size(anchor) * 0.9;
  const tops = new Map([[anchor, top]]);
  for (let i = anchor, y = top; i < index; i++) tops.set(i + 1, (y += step(i)));
  for (let i = anchor - 1, y = top; i >= first; i--) tops.set(i, (y -= step(i)));

  for (const [i, y] of tops) {
    const { el, fit } = onScreen.get(i);
    const d = distance(i);
    const { style } = el;
    style.setProperty('--d', d.toFixed(4));
    // the box goes out while the next word moves its row to the centre
    style.setProperty('--box', i === index ? 1 : i === index - 1 ? (1 - glide(t - rows[index].start)).toFixed(3) : 0);
    // paused right at a word's start, that word is shown in full
    const shown = state.status === 'playing' ? Math.min(1, (t - rows[i].start) / 0.05) : 1;
    style.opacity = shown * Math.min(1, Math.max(0, 2 + d));
    style.transform = `translate(-50%, -50%) translateY(${y}px) perspective(12em) rotateX(${-d * 34}deg) scale(${fit * lens(d)})`;
    el.classList.toggle('now', i === index);
  }
}

function pulse() {
  if (calm.matches || state.status !== 'playing') return;
  // no end keyframes: both ends follow the current value, so a restart never drops
  glows.animate([{ opacity: 1, offset: 0.12 }], { duration: 450, easing: 'ease-out' });
}

function run() {
  cancelAnimationFrame(frame);
  if (!visible || !rows.length) return;
  // ahead while paused too, so pausing does not change the picture
  const t = (shownAt = heldAt(shownAt, positionAt(state, Date.now()) + AHEAD + (offset + outputOffset) / 10));
  const index = lineIndexAt(rows, t);
  const floor = floorAt(rows, t);
  stage.classList.toggle('quiet', quietAt(rows, index, t));
  if (index < floor) clear();
  else {
    // a word stands still from 0.2 s after it starts until the next one: nothing to draw
    const still = t - rows[index].start > 0.2 && `${index} ${floor}`;
    if (!still || still !== settled) place(index, floor, t);
    settled = still;
    if (index !== current) pulse();
    current = index;
  }
  if (state.status === 'playing') frame = requestAnimationFrame(run);
}

// moves the lyrics of this song, or of every song, and says by how much, or nothing without lyrics
export function nudge(step, everySong) {
  if (!visible || !rows.length) return;
  const key = everySong ? outputKey : songKey;
  const tenths = Math.min(100, Math.max(-100, (everySong ? outputOffset : offset) + step));
  if (everySong) outputOffset = tenths;
  else offset = tenths;
  try {
    if (tenths) localStorage.setItem(key, tenths);
    else localStorage.removeItem(key);
  } catch {} // blocked: the change lasts until the song or the output changes
  shownAt = undefined; // or a small step back would be taken for jitter
  run();
  return offsetHint(tenths, everySong);
}

addEventListener('resize', () => {
  clear();
  run();
});

// the neon light turns faster and glows brighter while the singing is dense; without lyrics it stays as styled
function paceLight() {
  if (!visible) return;
  const pace = rows.length && !calm.matches ? paceAt(rows, shownAt) : undefined;
  // below 1, so that the pulse on each word still shows
  if (pace === undefined) glows.style.removeProperty('--glow');
  else glows.style.setProperty('--glow', (0.7 + 0.25 * pace).toFixed(2));
  const rate = (pace === undefined ? 1 : 0.5 + 1.5 * pace) * ((look.speed ?? 100) / 100);
  for (const animation of glows.getAnimations({ subtree: true })) {
    // unlike a new duration, this keeps the light where it is
    if (animation.animationName === 'spin') animation.updatePlaybackRate(rate);
  }
}
setInterval(paceLight, 1000);

let painted; // the album colors in use
const refreshLook = buildLook(
  () => {
    const [c1, c2] = painted?.split(',') ?? MATCHA;
    return { light1: c1, light2: c2, now: '#ffffff', past: c1, plate: c1, corner: 100 * box.style.getPropertyValue('--round') };
  },
  () => {
    clear(); // the sizes and icons are made with the row
    run();
    paceLight();
  },
);

// album colors: the hidden glow layer takes them and the two layers cross-fade
function setColors(colors) {
  if (painted === colors.join()) return;
  painted = colors.join();
  const next = glows.querySelector('.glow:not(.on)');
  colors.forEach((color, i) => next.style.setProperty(`--c${i + 1}`, color));
  for (const layer of glows.children) layer.classList.toggle('on', layer === next);
  box.style.setProperty('--c1', colors[0]); // the words and icons
  for (const icon of box.querySelectorAll('.icon')) tint(icon);
  refreshLook();
}
setColors(MATCHA);
art.addEventListener('error', () => setColors(MATCHA));
art.addEventListener('load', () => {
  const context = Object.assign(document.createElement('canvas'), { width: 32, height: 32 }).getContext('2d');
  context.drawImage(art, 0, 0, 32, 32);
  const { data } = context.getImageData(0, 0, 32, 32);
  art.classList.toggle('dark', hasDarkEdge(data, 32));
  setColors(pickColors(data));
});

let wanted = false; // a screen wake lock
let sentinel;
async function acquire() {
  if (!wanted || document.hidden) return;
  try {
    const next = await navigator.wakeLock.request('screen');
    if (!wanted || sentinel?.released === false) return next.release();
    sentinel = next;
  } catch {} // refused on low battery, or unsupported
}
export function keepAwake(want) {
  if (want === wanted) return;
  wanted = want;
  if (want) acquire();
  else sentinel?.release();
}
document.addEventListener('visibilitychange', acquire);

let idle;
function wake() {
  stage.classList.remove('idle');
  clearTimeout(idle);
  if (visible) idle = setTimeout(() => stage.classList.toggle('idle', $('look').hidden), 3000);
}
for (const type of ['pointermove', 'pointerdown', 'keydown']) document.addEventListener(type, wake);
