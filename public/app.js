import { nextBrightness, nextView, parseBrightness } from './logic.js';
import { keepAwake, nudge, updateStage } from './stage.js';

const $ = (id) => document.getElementById(id);
const blocked = (status) => status === 'closed' || status === 'denied';
const active = (status) => status === 'playing' || status === 'paused';
const OFFLINE = '서버와 연결이 끊겼습니다. 다시 연결하는 중입니다.';
const NO_ANSWER = '음악 앱이 응답하지 않습니다. 권한을 묻는 창이 떠 있는지 확인해 주세요.';

let view = 'dashboard'; // also the id of the visible element
let state = null;
let artId;
let artTries;
let artTimer;
let leaves = 0; // times the user asked for the dashboard
let clicked; // leaves when a playlist was clicked, until its music starts
let ownExit = false;
let listed; // the answer on screen, so an unchanged list keeps its focus and scroll
let listMissing = false;
let loading;
let problem = ''; // why the last state read failed
let failure = ''; // the last action that failed, shown for a moment
let failureTimer;
let hintTimer;
let brightness = 100;
try {
  brightness = parseBrightness(localStorage.getItem('brightness'));
} catch {} // storage can be blocked
let plays = 0; // play clicks so far
let playing = Promise.resolve();

const reachable = () => state && !blocked(state.status) && !problem;
const loadArt = () => ($('art').src = `/api/artwork?id=${encodeURIComponent(artId)}`);

// rewriting the same text would make screen readers announce it again
function say(id, text) {
  if ($(id).textContent !== text) $(id).textContent = text;
}

function notify() {
  const text = [problem, failure].filter(Boolean).join(' ');
  say('offline', text);
  $('offline').hidden = !text;
}

function warn(text) {
  problem = text;
  notify();
  if (text) keepAwake(false); // the monitor may sleep while nothing can be read
}

function fail(text) {
  clearTimeout(failureTimer);
  failure = text;
  notify();
  if (text) failureTimer = setTimeout(fail, 4000, '');
}

// a short note about a key press
function hint(text) {
  clearTimeout(hintTimer);
  say('hint', text);
  $('hint').classList.add('on');
  hintTimer = setTimeout(() => $('hint').classList.remove('on'), 1500);
}

function dim() {
  brightness = nextBrightness(brightness);
  document.documentElement.style.setProperty('--dim', 1 - brightness / 100);
  try {
    localStorage.setItem('brightness', brightness);
  } catch {}
  hint(`밝기 ${brightness}%`);
}

function show(next) {
  if (next === view) return;
  view = next;
  customize(false);
  $('dashboard').inert = view !== 'dashboard';
  $('stage').inert = view !== 'stage';
  $(view).focus({ preventScroll: true });
  updateStage(state, view === 'stage');
  if (view === 'dashboard' && reachable()) loadPlaylists();
}

function customize(open) {
  $('look').hidden = !open;
  $('customize').ariaExpanded = open;
}

function goHome() {
  leaves++;
  show('dashboard');
}

function render() {
  const { status, track } = state;
  const title = track ? track.title : active(status) ? '곡 정보를 읽을 수 없습니다' : '';
  document.body.dataset.status = status;
  // its button is about to go away, and the keyboard focus with it
  if (status !== 'closed' && $('closed').contains(document.activeElement)) $('dashboard').focus({ preventScroll: true });
  $('closed').hidden = status !== 'closed';
  $('denied').hidden = status !== 'denied';
  $('library').hidden = blocked(status);
  $('bar').hidden = !active(status);
  $('bar-label').textContent = status === 'paused' ? '일시정지' : '지금 재생 중';
  $('bar-title').textContent = title;
  $('title').textContent = title;
  $('artist').textContent = track?.artist ?? (status === 'playing' ? '재생은 계속됩니다' : '');
  $('playpause').ariaLabel = $('playpause').title = status === 'playing' ? '일시정지' : '재생';

  if (track?.id === artId) return;
  artId = track?.id;
  artTries = 0;
  clearTimeout(artTimer);
  // dropping src cancels the previous request, so late art never shows up
  $('art').hidden = $('bar-art').hidden = true;
  $('art').removeAttribute('src');
  if (artId) loadArt();
}

async function read() {
  let next;
  try {
    const res = await fetch('/api/state', { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return warn(NO_ANSWER);
    next = await res.json();
  } catch {
    return warn(OFFLINE);
  }
  warn('');
  const prev = state;
  state = next;
  render();
  const target = nextView(view, prev, next);
  // Esc while the music was about to start: stay on the dashboard
  if (target === 'dashboard' || clicked === undefined || clicked === leaves) show(target);
  if (next.status === 'playing') clicked = undefined;
  updateStage(state, view === 'stage');
  if (!blocked(next.status) && (!prev || blocked(prev.status))) loadPlaylists();
}

// one read at a time, so an older answer can never overwrite a newer one
let queue = Promise.resolve();
const refresh = () => (queue = queue.then(read));

async function poll() {
  await refresh();
  setTimeout(poll, 1000);
}

async function post(path, body) {
  let ok = false;
  try {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    ok = res.ok;
  } catch {}
  await refresh();
  return ok;
}

async function control(action) {
  fail((await post('/api/control', { action })) ? '' : '음악 앱을 조작하지 못했습니다');
}

function playlistItem({ id, name, count }) {
  const item = document.createElement('li');
  const button = document.createElement('button');
  const label = document.createElement('span');
  const size = document.createElement('span');
  button.type = 'button';
  label.className = 'name';
  label.textContent = name;
  size.className = 'count';
  size.textContent = `${count}곡`;
  button.append(label, size);
  button.insertAdjacentHTML('beforeend', '<svg aria-hidden="true"><use href="#i-play"/></svg>');
  button.ariaLabel = `${name}, ${count}곡 재생`;
  button.onclick = async () => {
    const wasPlaying = state.status === 'playing';
    const seen = (clicked = leaves);
    enterFullscreen();
    const mine = ++plays;
    // one at a time, so the last click wins; a click that is overtaken, or would launch a closed app, is never sent
    playing = playing.then(() => mine === plays && !blocked(state.status) && post('/api/play', { playlistId: id }));
    const ok = await playing;
    if (mine !== plays) return;
    fail(ok ? '' : '재생하지 못했습니다');
    if (!ok) clicked = undefined;
    // switching playlists does not change the status, so nextView cannot move the view
    if (ok && wasPlaying && seen === leaves && active(state.status)) show('stage');
  };
  item.append(button);
  return item;
}

async function fetchPlaylists() {
  let message = '';
  try {
    const res = await fetch('/api/playlists');
    if (!res.ok) throw new Error(`playlists ${res.status}`);
    const text = await res.text();
    const items = JSON.parse(text);
    if (text !== listed) {
      $('playlists').replaceChildren(...items.map(playlistItem));
      listed = text;
    }
    listMissing = !items.length;
    if (listMissing) message = '플레이리스트가 없습니다';
  } catch {
    listMissing = true;
    message = '플레이리스트를 불러오지 못했습니다.';
  }
  say('library-message', message);
}

const loadPlaylists = () => (loading ??= fetchPlaylists().finally(() => (loading = undefined)));

setInterval(() => {
  if (listMissing && view === 'dashboard' && reachable()) loadPlaylists();
}, 5000);

function enterFullscreen() {
  document.documentElement.requestFullscreen().catch(() => {});
}

function toggleFullscreen() {
  if (!document.fullscreenElement) return enterFullscreen();
  ownExit = true;
  document.exitFullscreen().catch(() => (ownExit = false));
}

// the browser keeps the first Esc for itself, so leaving fullscreen is the only sign of it
document.addEventListener('fullscreenchange', () => {
  if (document.fullscreenElement) return;
  if (!ownExit && $('look').hidden) goHome();
  if (!ownExit) customize(false);
  ownExit = false;
});

for (const button of document.querySelectorAll('[data-action]')) {
  button.onclick = () => control(button.dataset.action);
}
$('bar').onclick = () => show('stage');
$('home').onclick = goHome;
// a clicked button must not take focus, or Space would press it again
document.querySelector('#stage nav').onmousedown = (event) => event.preventDefault();
$('fullscreen').onclick = toggleFullscreen;
$('customize').onclick = () => customize($('look').hidden);
$('art').onload = () => {
  $('bar-art').src = $('art').src;
  $('art').hidden = $('bar-art').hidden = false;
};
// a streaming song's art can arrive late
const ART_WAITS = [3000, 6000, 12_000, 24_000];
$('art').onerror = () => {
  if (artTries < ART_WAITS.length) artTimer = setTimeout(loadArt, ART_WAITS[artTries++]);
  else $('art').removeAttribute('src');
};

document.addEventListener('keydown', (event) => {
  // a held Enter would click the focused button dozens of times a second
  if (event.key === 'Enter' && event.repeat) event.preventDefault();
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  // code, not key: with the Korean layout the F key types a Hangul letter
  if (event.code === 'Space') {
    if (event.target.closest('button, [type=color]')) return;
    event.preventDefault();
    // any command but open would launch a closed Music app
    if (!event.repeat && state && !blocked(state.status)) control('playpause');
  } else if (event.code === 'KeyF' && !event.repeat) {
    toggleFullscreen();
  } else if (event.code === 'KeyB' && !event.repeat) {
    dim();
  } else if (event.key === 'Escape') {
    if ($('look').hidden) return goHome();
    if ($('look').contains(document.activeElement)) $('customize').focus();
    customize(false);
  } else if (event.target.closest('#look')) {
    // the arrow keys move the slider
  } else if ((event.code === 'ArrowLeft' || event.code === 'ArrowRight') && view === 'stage') {
    const text = nudge(event.code === 'ArrowRight' ? 1 : -1, event.shiftKey);
    if (text) hint(text);
  }
});

poll();
