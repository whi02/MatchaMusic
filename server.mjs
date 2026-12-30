import { realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLyrics } from './lyrics.mjs';
import * as realMusic from './music.mjs';

const PUBLIC = fileURLToPath(new URL('./public', import.meta.url));
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
};
const ID = /^[0-9A-F]{16}$/;
const MAX_BODY = 1024;

function send(res, status, body, type) {
  res.writeHead(status, { 'cache-control': 'no-store', ...(type && { 'content-type': type }) });
  res.end(body);
}
const json = (res, status, value) => send(res, status, JSON.stringify(value), 'application/json; charset=utf-8');
const fail = (res, status) => json(res, status, { error: status });

function imageType(data) {
  if (data?.[0] === 0xff && data[1] === 0xd8) return 'image/jpeg';
  if (data?.[0] === 0x89 && data[1] === 0x50) return 'image/png';
}

// Drains an oversized body instead of destroying the socket, so the 413 still reaches the client.
async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= MAX_BODY) chunks.push(chunk);
  }
  return size > MAX_BODY ? null : Buffer.concat(chunks).toString();
}

export function createApp({ music, lyrics }) {
  let reading;
  const readState = () => (reading ??= music.getState().finally(() => (reading = undefined)));

  async function post(req, res, path) {
    // stops other websites from driving playback
    const { origin, host } = req.headers;
    if (origin !== undefined && origin !== `http://${host}`) return fail(res, 403);
    if (path !== '/api/play' && path !== '/api/control') return fail(res, 404);
    if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') return fail(res, 415);
    const text = await readBody(req);
    if (text === null) return fail(res, 413);
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      return fail(res, 400);
    }
    if (path === '/api/play') {
      const id = body?.playlistId;
      if (typeof id !== 'string' || !ID.test(id)) return fail(res, 400);
      await music.playPlaylist(id);
    } else {
      if (!realMusic.ACTIONS.includes(body?.action)) return fail(res, 400);
      await music.control(body.action);
    }
    send(res, 204);
  }

  async function get(res, { pathname, searchParams }) {
    if (pathname === '/api/state') return json(res, 200, await readState());
    if (pathname === '/api/playlists') return json(res, 200, await music.getPlaylists());
    if (pathname === '/api/artwork') {
      const id = searchParams.get('id');
      const art = ID.test(id) ? await music.getArtwork(id) : null;
      const type = imageType(art);
      return type ? send(res, 200, art, type) : fail(res, 404);
    }
    if (pathname === '/api/lyrics') {
      const [title, artist, duration] = ['title', 'artist', 'duration'].map((key) => searchParams.get(key)?.trim());
      const seconds = Number(duration);
      if (!title || !artist || !(seconds > 0 && seconds < Infinity)) return fail(res, 400);
      let lines;
      try {
        lines = await lyrics.find({ title, artist, duration: seconds });
      } catch (err) {
        console.error(err.message);
        return fail(res, 502);
      }
      return json(res, 200, { lines });
    }
    let file, data;
    try {
      file = join(PUBLIC, decodeURIComponent(pathname === '/' ? '/index.html' : pathname));
      // an encoded slash can still climb out after URL normalization
      if (!file.startsWith(PUBLIC + sep)) return fail(res, 404);
      data = await readFile(file);
    } catch {
      return fail(res, 404);
    }
    send(res, 200, data, TYPES[extname(file)] ?? 'application/octet-stream');
  }

  return createServer(async (req, res) => {
    try {
      // a foreign Host means DNS rebinding
      const port = req.socket.localPort;
      if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(req.headers.host)) return fail(res, 403);
      const url = new URL(`http://localhost${req.url}`);
      if (req.method === 'POST') await post(req, res, url.pathname);
      else if (req.method === 'GET') await get(res, url);
      else fail(res, 404);
    } catch (err) {
      console.error(err.stderr || err.message);
      if (!res.headersSent) fail(res, 500);
    }
  });
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 4747);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error(`PORT는 1부터 65535 사이의 숫자여야 합니다: ${process.env.PORT}`);
    process.exit(1);
  }
  const server = createApp({ music: realMusic, lyrics: createLyrics({ fetch }) });
  server.on('error', (err) => {
    if (err.code !== 'EADDRINUSE') throw err;
    console.error(`포트 ${port}가 이미 사용 중입니다. 다른 포트로 실행하세요: PORT=${port + 1} npm start`);
    process.exit(1);
  });
  server.listen(port, '127.0.0.1', () => console.log(`MatchaMusic: http://localhost:${port}`));
}
