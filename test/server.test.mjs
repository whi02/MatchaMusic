import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import * as realMusic from '../music.mjs';
import { createApp } from '../server.mjs';

const ID = '0123456789ABCDEF';
const STATE = { status: 'playing', track: { id: ID, title: 't', artist: 'a', album: 'b', duration: 10 }, position: 1, at: 2 };
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 1]);

async function start(t, overrides = {}, lyrics = { find: async () => null }) {
  const calls = [];
  const music = {
    getState: async () => (calls.push(['getState']), STATE),
    getPlaylists: async () => [{ id: ID, name: 'p', count: 3 }],
    playPlaylist: async (id) => void calls.push(['playPlaylist', id]),
    control: async (action) => void calls.push(['control', action]),
    getArtwork: async () => null,
    ...overrides,
  };
  const server = createApp({ music, lyrics });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const { port } = server.address();
  const origin = `http://127.0.0.1:${port}`;

  // node:http, because fetch refuses to set Host and normalizes dot segments
  const send = (path, { method = 'GET', headers = {}, body } = {}) =>
    new Promise((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path, method, headers }, async (res) => {
        const data = Buffer.concat(await res.toArray());
        resolve({ status: res.statusCode, type: res.headers['content-type'], cache: res.headers['cache-control'], data, json: () => JSON.parse(data) });
      });
      req.on('error', reject);
      req.end(body);
    });
  const post = (path, body, headers = {}) =>
    send(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
  return { server, calls, send, post, port, origin };
}

test('returns state and playlists as JSON', async (t) => {
  const { send } = await start(t);
  const state = await send('/api/state');
  assert.equal(state.status, 200);
  assert.match(state.type, /^application\/json/);
  assert.deepEqual(state.json(), STATE);
  assert.deepEqual((await send('/api/playlists')).json(), [{ id: ID, name: 'p', count: 3 }]);
});

test('concurrent state requests share one read, later ones read again', async (t) => {
  let reads = 0;
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const { server, send } = await start(t, { getState: async () => (reads++, await gate, STATE) });
  let arrived = 0;
  server.on('request', () => ++arrived === 3 && release());
  const all = await Promise.all([1, 2, 3].map(() => send('/api/state')));
  assert.deepEqual(all.map((r) => r.status), [200, 200, 200]);
  assert.equal(reads, 1);
  await send('/api/state');
  assert.equal(reads, 2);
});

test('rejects foreign Host and Origin, accepts its own', async (t) => {
  const { calls, send, post, port, origin } = await start(t);
  assert.equal((await send('/api/state', { headers: { host: 'evil.example' } })).status, 403);
  assert.equal((await send('/api/state', { headers: { host: `localhost:${port}` } })).status, 200);
  calls.length = 0;
  for (const bad of ['https://evil.example', 'null', 'http://127.0.0.1:1']) {
    assert.equal((await post('/api/control', { action: 'next' }, { origin: bad })).status, 403, bad);
  }
  assert.equal((await post('/api/control', { action: 'next' }, { host: 'evil.example' })).status, 403);
  assert.deepEqual(calls, []);
  assert.equal((await post('/api/control', { action: 'next' }, { origin })).status, 204);
  const local = `localhost:${port}`;
  assert.equal((await post('/api/play', { playlistId: ID }, { host: local, origin: `http://${local}` })).status, 204);
  assert.deepEqual(calls, [['control', 'next'], ['playPlaylist', ID]]);
});

test('rejects bad bodies', async (t) => {
  const { calls, post } = await start(t);
  assert.equal((await post('/api/control', '{"action":"next"}', { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await post('/api/control', { action: 'next', pad: 'x'.repeat(2000) })).status, 413);
  assert.equal((await post('/api/control', { action: 'next', pad: 'x'.repeat(5_000_000) })).status, 413);
  assert.equal((await post('/api/control', '{nope')).status, 400);
  assert.deepEqual(calls, []);
});

test('rejects unknown playlist ids and actions without touching music', async (t) => {
  const { calls, post } = await start(t);
  for (const playlistId of ['abc', ID.toLowerCase(), `${ID}0`, [ID], undefined]) {
    assert.equal((await post('/api/play', { playlistId })).status, 400, String(playlistId));
  }
  for (const body of [{ action: 'stop' }, { action: 'toString' }, {}, 'null']) {
    assert.equal((await post('/api/control', body)).status, 400, JSON.stringify(body));
  }
  assert.deepEqual(calls, []);
});

test('serves artwork with its real content type, 404 without art', async (t) => {
  const art = { [ID]: PNG, FEDCBA9876543210: JPEG };
  const { send } = await start(t, { getArtwork: async (id) => art[id] ?? null });
  const png = await send(`/api/artwork?id=${ID}`);
  assert.deepEqual([png.status, png.type, png.cache, png.data], [200, 'image/png', 'no-store', PNG]);
  assert.equal((await send('/api/artwork?id=FEDCBA9876543210')).type, 'image/jpeg');
  assert.equal((await send('/api/artwork?id=1111111111111111')).status, 404);
  assert.equal((await send('/api/artwork')).status, 404);
});

test('passes a lyrics query to find and returns its lines', async (t) => {
  const asked = [];
  const lines = [{ start: 1, end: 2, words: [{ text: 'made up', start: 1, end: 2 }] }];
  const { send } = await start(t, {}, { find: async (song) => (asked.push(song), song.title === 'none' ? null : lines) });
  const res = await send(`/api/lyrics?${new URLSearchParams({ title: '종이 & 배', artist: 'a', duration: '186.5' })}`);
  assert.deepEqual([res.status, res.cache, res.json()], [200, 'no-store', { lines }]);
  assert.deepEqual(asked, [{ title: '종이 & 배', artist: 'a', duration: 186.5 }]);
  assert.deepEqual((await send('/api/lyrics?title=none&artist=a&duration=1')).json(), { lines: null });
});

test('rejects an incomplete lyrics query without looking', async (t) => {
  const { send } = await start(t, {}, { find: () => assert.fail('looked up') });
  for (const query of ['', 'artist=a&duration=1', 'title=t&duration=1', 'title=&artist=a&duration=1', 'title=t&artist=%20&duration=1', 'title=t&artist=a']) {
    assert.equal((await send(`/api/lyrics?${query}`)).status, 400, query);
  }
  for (const duration of ['', '0', '-1', 'abc', 'Infinity']) {
    assert.equal((await send(`/api/lyrics?title=t&artist=a&duration=${duration}`)).status, 400, duration);
  }
});

test('a lyrics failure is a 502', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { send } = await start(t, {}, { find: async () => Promise.reject(new Error('LRCLIB 500')) });
  const res = await send('/api/lyrics?title=t&artist=a&duration=1');
  assert.deepEqual([res.status, res.json()], [502, { error: 502 }]);
});

test('serves files from public/ only', async (t) => {
  const dir = new URL('../public/', import.meta.url);
  const file = new URL('test-static.css', dir);
  await mkdir(dir, { recursive: true });
  await writeFile(file, 'a{}');
  t.after(() => rm(file));
  const { send } = await start(t);
  const css = await send('/test-static.css');
  assert.deepEqual([css.status, css.type, String(css.data)], [200, 'text/css; charset=utf-8', 'a{}']);
  for (const path of ['/../package.json', '/%2e%2e/package.json', '/..%2fpackage.json', '/%2e%2e%2fpackage.json', '/%', '/%00', '/missing.js']) {
    assert.equal((await send(path)).status, 404, path);
  }
});

test('a music failure is a JSON 500 and the server keeps answering', async (t) => {
  t.mock.method(console, 'error', () => {});
  let fail = true;
  const { send } = await start(t, {
    getState: async () => {
      if (fail) throw new Error('boom');
      return STATE;
    },
  });
  const res = await send('/api/state');
  assert.equal(res.status, 500);
  assert.deepEqual(res.json(), { error: 500 });
  fail = false;
  assert.equal((await send('/api/state')).status, 200);
});

// A stand-in osascript, alone on PATH, so these can never reach the real Music app.
async function fakeOsascript(t, script) {
  const dir = await mkdtemp(join(tmpdir(), 'fake-osascript-'));
  await writeFile(join(dir, 'osascript'), `#!/bin/sh\n${script}\n`);
  await chmod(join(dir, 'osascript'), 0o755);
  const { PATH } = process.env;
  process.env.PATH = dir;
  t.after(async () => {
    process.env.PATH = PATH;
    await rm(dir, { recursive: true, force: true });
  });
  return dir;
}

test('a refused automation permission reads as denied, other failures throw', async (t) => {
  await fakeOsascript(t, 'echo "execution error: Not authorized to send Apple events to Music. (-1743)" >&2; exit 1');
  const state = await realMusic.getState();
  assert.deepEqual([state.status, state.track], ['denied', null]);
  await fakeOsascript(t, 'echo "execution error: something else (-1728)" >&2; exit 1');
  await assert.rejects(realMusic.getState());
});

test('commands reach Music as the matching call, the playlist id as an argument', async (t) => {
  const dir = await fakeOsascript(t, 'printf "%s\\n" "$@" > "$0.log"');
  const sent = async () => (await readFile(join(dir, 'osascript.log'), 'utf8')).trim().split('\n');
  for (const [action, call] of [['playpause', 'playpause()'], ['next', 'nextTrack()'], ['previous', 'previousTrack()']]) {
    await realMusic.control(action);
    assert.ok((await sent()).includes(`Application('Music').${call}`), action);
  }
  await realMusic.playPlaylist(ID);
  assert.equal((await sent()).at(-1), ID);
});

test('artwork is read once per track and leaves no file behind', async (t) => {
  // writes the image to the last argument, like the AppleScript does, and records that path
  const dir = await fakeOsascript(t, 'for last; do :; done\nprintf "\\377\\330art" > "$last"\necho "$last" >> "$0.log"');
  const first = await realMusic.getArtwork(ID);
  assert.deepEqual(first, Buffer.from([0xff, 0xd8, 0x61, 0x72, 0x74]));
  assert.deepEqual(await realMusic.getArtwork(ID), first);
  const paths = (await readFile(join(dir, 'osascript.log'), 'utf8')).trim().split('\n');
  assert.equal(paths.length, 1);
  await assert.rejects(readFile(paths[0]), { code: 'ENOENT' });
});

test('an empty art file is no art and is not cached', async (t) => {
  // leaves the file empty on the first run, writes the image from then on
  await fakeOsascript(t, 'for last; do :; done\nif [ -e "$0.log" ]; then printf art > "$last"; else : > "$last"; fi\necho >> "$0.log"');
  const id = 'FEDCBA9876543210';
  assert.equal(await realMusic.getArtwork(id), null);
  assert.deepEqual(await realMusic.getArtwork(id), Buffer.from('art'));
});

test('a PORT that is not a port number is refused with a message', async () => {
  for (const PORT of ['abc', '0', '70000', '47.5']) {
    const err = await promisify(execFile)(process.execPath, ['server.mjs'], { env: { ...process.env, PORT }, timeout: 5000 }).catch((e) => e);
    assert.equal(err.code, 1, PORT);
    assert.match(err.stderr, /^PORT는 1부터 65535 사이의 숫자여야 합니다/, PORT);
  }
});
