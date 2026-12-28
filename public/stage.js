import { lineIndexAt, pickColors, positionAt, withBreaks } from './logic.js';

const $ = (id) => document.getElementById(id);
const stage = $('stage');
const box = $('lyrics');
const glows = $('glows');
const art = $('art');
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const MATCHA = ['#a8d46f', '#3f9e7a', '#d9e58c'];
const SHRUNK = 0.56;
const OPACITY = { '-2': 0.1, '-1': 0.24, 0: 1, 1: 1, 2: 0.55 }; // by distance from the current line

let state;
let visible = false;
let trackId; // of what is on the stage
let request = null; // the lyrics lookup for that track
let retry;
let rows = [];
let current;
let frame;

export function updateStage(next, shown) {
  const toggled = shown !== visible;
  state = next;
  visible = shown;
  if (state.track?.id !== trackId) {
    reset();
    trackId = state.track?.id;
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
  current = undefined;
  box.replaceChildren();
  stage.classList.remove('titled');
}

async function load() {
  const { track } = state;
  if (!track?.duration) return stage.classList.add('titled'); // a stream can report its length late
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
    stage.classList.remove('titled');
    build(body.lines);
    return run();
  }
  stage.classList.add('titled');
  // the next read looks again, and only while the stage is visible
  if (!body && status !== 400) retry = setTimeout(() => (request = null), 15_000);
}

const element = (tag, name) => Object.assign(document.createElement(tag), { className: name });

function build(lines) {
  rows = withBreaks(lines).map(({ start, words, dots }) => {
    const el = element('p', dots ? 'line dots' : 'line');
    let group; // syllables of one word, so a line never breaks inside it
    const spans = words.map((word) => {
      const span = element('span', 'word');
      span.textContent = word.text.trimEnd();
      if (!group) el.append((group = element('span', 'group')));
      group.append(span);
      if (span.textContent !== word.text) {
        el.append(' ');
        group = null;
      }
      return { el: span, start: word.start, end: word.end, p: 0 };
    });
    return { el, start, dots, words: spans };
  });
  box.replaceChildren(...rows.map((row) => row.el));
  fit();
}

// long lines shrink once, up front, so that nothing reflows while they move
function fit() {
  for (const row of rows) {
    const { style } = row.el;
    style.fontSize = '';
    for (let size = 1; size > 0.4; size -= 0.08) {
      if (row.el.offsetHeight < 4.5 * parseFloat(getComputedStyle(row.el).lineHeight)) break;
      style.fontSize = `${size - 0.08}em`;
    }
    row.height = row.el.offsetHeight;
  }
}

function place(index, jump) {
  current = index;
  const base = parseFloat(getComputedStyle(box).fontSize);
  const height = box.clientHeight;
  const room = (i) => (rows[i].dots && i !== index ? 0 : rows[i].height * (i === index ? 1 : SHRUNK) + base * 0.28);
  const own = rows[index]?.height ?? base;
  // centred a little above the middle of the screen, and never down into the bottom fade
  const top = Math.min(innerHeight * 0.47 - own / 2, height * 0.87 - own);
  const tops = new Map();
  for (let i = Math.max(index, 0), y = top; i <= index + 5 && i < rows.length; i++) {
    tops.set(i, y);
    y += room(i);
  }
  for (let i = index - 1, y = top; i >= Math.max(index - 5, 0); i--) {
    y -= room(i);
    tops.set(i, y);
  }

  box.classList.toggle('jump', jump);
  rows.forEach((row, i) => {
    const d = i - index;
    const y = tops.get(i);
    row.el.classList.toggle('near', y !== undefined);
    row.el.classList.toggle('now', d === 0);
    if (y === undefined) return;
    row.el.style.transform = `translate3d(0, ${y}px, 0) scale(${d ? SHRUNK : 1})`;
    row.el.style.opacity = row.dots && d ? 0 : (OPACITY[d] ?? 0);
    if (d) paint(row, d < 0 ? Infinity : -Infinity);
  });
  if (jump) {
    box.offsetHeight; // apply the new places before transitions come back
    box.classList.remove('jump');
  }
}

function paint(row, t) {
  for (const word of row.words) {
    const p = t >= word.end ? 1 : t <= word.start ? 0 : (t - word.start) / (word.end - word.start);
    if (p === word.p) continue;
    word.p = p;
    word.el.style.setProperty('--p', p);
    word.el.classList.toggle('on', p > 0 && p < 1);
  }
}

function swell() {
  if (calm.matches || state.status !== 'playing') return;
  const timing = { duration: 1600, easing: 'ease-in-out' };
  // no end keyframes: both ends follow the current value, so a restart never drops
  glows.animate([{ opacity: 1, offset: 0.25 }], timing);
  // `scale` composes with the drift, which owns `transform`
  for (const light of glows.querySelectorAll('.on i')) light.animate([{ scale: 1.22, offset: 0.25 }], timing);
}

function run() {
  cancelAnimationFrame(frame);
  if (!visible || !rows.length) return;
  const t = positionAt(state, Date.now());
  let index = lineIndexAt(rows, t);
  // reads jitter by a few ms: do not bounce back across a line start
  if (index === current - 1 && rows[current].start - t < 0.25) index = current;
  if (index !== current) {
    const jump = current === undefined || Math.abs(index - current) > 2;
    place(index, jump);
    if (!jump) swell();
  }
  if (rows[index]) paint(rows[index], t);
  if (state.status === 'playing') frame = requestAnimationFrame(run);
}

addEventListener('resize', () => {
  if (!rows.length) return;
  fit();
  if (current !== undefined) place(current, true);
});

// album colors: the hidden glow layer takes them and the two layers cross-fade
let painted;
function setColors(colors) {
  if (painted === colors.join()) return;
  painted = colors.join();
  const next = glows.querySelector('.glow:not(.on)');
  colors.forEach((color, i) => next.style.setProperty(`--c${i + 1}`, color));
  for (const layer of glows.children) layer.classList.toggle('on', layer === next);
}
setColors(MATCHA);
art.addEventListener('error', () => setColors(MATCHA));
art.addEventListener('load', () => {
  const context = Object.assign(document.createElement('canvas'), { width: 32, height: 32 }).getContext('2d');
  context.drawImage(art, 0, 0, 32, 32);
  setColors(pickColors(context.getImageData(0, 0, 32, 32).data));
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
  if (visible) idle = setTimeout(() => stage.classList.add('idle'), 3000);
}
for (const type of ['pointermove', 'pointerdown', 'keydown']) document.addEventListener(type, wake);
