import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const exec = async (file, args) => (await run(file, args, { timeout: 10_000 })).stdout;
// values travel as arguments after "--", never inside the script text
const jxa = (script, ...args) => exec('osascript', ['-l', 'JavaScript', '-e', script, '--', ...args]);

export const ACTIONS = ['open', 'playpause', 'next', 'previous'];
const COMMANDS = { playpause: 'playpause', next: 'nextTrack', previous: 'previousTrack' };

// Reading anything but running() would launch Music.
const STATE = `
// how the sound leaves this Mac, as Core Audio names it: 'blue' for Bluetooth, 'bltn' for the built-in speakers
function output() {
  ObjC.bindFunction('AudioObjectGetPropertyData', ['int', ['unsigned int', 'void *', 'unsigned int', 'void *', 'void *', 'void *']]);
  const data = (bytes) => {
    const d = $.NSMutableData.dataWithLength(bytes.length);
    bytes.forEach((byte, i) => (d.mutableBytes[i] = byte));
    return d;
  };
  const codes = (name) => [...name].reverse().map((c) => c.charCodeAt(0)); // a four-letter code, low byte first
  const read = (object, name) => {
    const out = data([0, 0, 0, 0]);
    const address = data([...codes(name), ...codes('glob'), 0, 0, 0, 0]);
    if ($.AudioObjectGetPropertyData(object, address.mutableBytes, 0, null, data([4, 0, 0, 0]).mutableBytes, out.mutableBytes)) throw 0;
    return [0, 1, 2, 3].map((i) => out.bytes[i]);
  };
  const device = read(1, 'dOut').reduceRight((n, byte) => n * 256 + byte, 0);
  return String.fromCharCode(...read(device, 'tran').reverse()).trim();
}
function run() {
  const music = Application('Music');
  const out = { status: 'closed', track: null, position: 0, at: Date.now() };
  if (!music.running()) return JSON.stringify(out);
  const state = music.playerState();
  out.status = state === 'stopped' || state === 'paused' ? state : 'playing';
  if (state !== 'stopped') {
    try { out.output = output(); } catch (e) {}
    try {
      out.position = music.playerPosition() || 0;
      out.at = Date.now();
      // one call, so a track change cannot pair one song's id with another's title
      const t = music.currentTrack.properties();
      out.track = { id: t.persistentID, title: t.name, artist: t.artist, album: t.album, genre: t.genre, duration: t.duration || 0 };
    } catch (e) {}
  }
  return JSON.stringify(out);
}`;

const PLAYLISTS = `function run() {
  const music = Application('Music');
  if (!music.running()) return '[]';
  // not userPlaylists(), which omits the ones added from Apple Music
  return JSON.stringify(music.playlists()
    .filter((p) => p.specialKind() === 'none')
    .map((p) => ({ id: p.persistentID(), name: p.name(), count: p.tracks.length }))
    .filter((p) => p.count));
}`;

const PLAY = `function run(argv) {
  Application('Music').playlists.whose({ persistentID: argv[0] })[0].play();
}`;

// AppleScript, because JXA cannot write the raw artwork data cleanly
const ARTWORK = `on run argv
  if application "Music" is not running then return
  tell application "Music"
    if player state is stopped then return
    set t to current track
    if persistent ID of t is not item 1 of argv then return
    if (count of artworks of t) is 0 then return
    set art to raw data of artwork 1 of t
  end tell
  set f to open for access (POSIX file (item 2 of argv)) with write permission
  write art to f
  close access f
end run`;

export async function getState() {
  try {
    return JSON.parse(await jxa(STATE));
  } catch (err) {
    if (!err.stderr?.includes('-1743')) throw err;
    return { status: 'denied', track: null, position: 0, at: Date.now() };
  }
}

export async function getPlaylists() {
  return JSON.parse(await jxa(PLAYLISTS));
}

export async function playPlaylist(id) {
  await jxa(PLAY, id);
}

export async function control(action) {
  if (action === 'open') await exec('open', ['-ga', 'Music']);
  else await jxa(`Application('Music').${COMMANDS[action]}()`);
}

let lastArt;

export async function getArtwork(trackId) {
  if (lastArt?.id === trackId) return lastArt.data;
  const dir = await mkdtemp(join(tmpdir(), 'matchamusic-'));
  try {
    const file = join(dir, 'art');
    await exec('osascript', ['-e', ARTWORK, '--', trackId, file]);
    const data = await readFile(file).catch((err) => {
      if (err.code !== 'ENOENT') throw err;
      return null;
    });
    // an empty file is a failed write: caching it would hide the art until the track changes
    if (!data?.length) return null;
    lastArt = { id: trackId, data };
    return data;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
