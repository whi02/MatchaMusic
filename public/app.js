import { nextView } from './logic.js';

const $ = (id) => document.getElementById(id);
const blocked = (status) => status === 'closed' || status === 'denied';
const active = (status) => status === 'playing' || status === 'paused';

let view = 'dashboard'; // also the id of the visible element
let state = null;
let artId;

function show(next) {
  if (next === view) return;
  view = next;
  $('dashboard').inert = view !== 'dashboard';
  $('stage').inert = view !== 'stage';
  $(view).focus({ preventScroll: true });
}

function render() {
  const { status, track } = state;
  const title = track ? track.title : active(status) ? '곡 정보를 읽을 수 없습니다' : '';
  document.body.dataset.status = status;
  $('closed').hidden = status !== 'closed';
  $('denied').hidden = status !== 'denied';
  $('library').hidden = blocked(status);
  $('bar').hidden = !active(status);
  $('bar-label').textContent = status === 'paused' ? '일시정지' : '지금 재생 중';
  $('bar-title').textContent = title;
  $('title').textContent = title;
  $('artist').textContent = track?.artist ?? (status === 'playing' ? '재생은 계속됩니다' : '');
  const label = status === 'playing' ? '일시정지' : '재생';
  $('playpause').textContent = label;
  $('playpause').ariaLabel = label;

  if (track?.id === artId) return;
  artId = track?.id;
  // dropping src cancels the previous request, so late art never shows up
  $('art').hidden = true;
  $('art').removeAttribute('src');
  if (artId) $('art').src = `/api/artwork?id=${encodeURIComponent(artId)}`;
}

async function read() {
  let next;
  try {
    const res = await fetch('/api/state', { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`state ${res.status}`);
    next = await res.json();
  } catch {
    $('offline').hidden = false;
    return;
  }
  $('offline').hidden = true;
  const prev = state;
  state = next;
  render();
  show(nextView(view, prev, next));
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
  button.ariaLabel = `${name}, ${count}곡 재생`;
  button.onclick = async () => {
    enterFullscreen();
    // the view has to move here: switching playlists does not change the status
    if ((await post('/api/play', { playlistId: id })) && active(state.status)) show('stage');
  };
  item.append(button);
  return item;
}

async function loadPlaylists() {
  let message = '';
  try {
    const res = await fetch('/api/playlists');
    if (!res.ok) throw new Error(`playlists ${res.status}`);
    const items = await res.json();
    $('playlists').replaceChildren(...items.map(playlistItem));
    if (!items.length) message = '플레이리스트가 없습니다';
  } catch {
    message = '플레이리스트를 불러오지 못했습니다. 새로고침해 주세요.';
  }
  $('library-message').textContent = message;
}

function enterFullscreen() {
  document.documentElement.requestFullscreen().catch(() => {});
}

function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  else enterFullscreen();
}

for (const button of document.querySelectorAll('[data-action]')) {
  button.onclick = () => post('/api/control', { action: button.dataset.action });
}
$('bar').onclick = () => show('stage');
$('home').onclick = () => show('dashboard');
$('fullscreen').onclick = toggleFullscreen;
$('art').onload = () => ($('art').hidden = false);

document.addEventListener('keydown', (event) => {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  // code, not key: with the Korean layout the F key types a Hangul letter
  if (event.code === 'Space') {
    if (event.target.closest('button')) return;
    event.preventDefault();
    // any command but open would launch a closed Music app
    if (!event.repeat && state && !blocked(state.status)) post('/api/control', { action: 'playpause' });
  } else if (event.code === 'KeyF' && !event.repeat) {
    toggleFullscreen();
  } else if (event.key === 'Escape') {
    show('dashboard');
  }
});

poll();
