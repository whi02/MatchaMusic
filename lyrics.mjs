import { readFileSync } from 'node:fs';

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url)));
const SEARCH = 'https://lrclib.net/api/search';
const CACHE_SIZE = 50;

const BEAT = 0.36; // seconds one Korean, Chinese or Japanese character is sung
const LATIN = 0.7; // beats of a syllable in the other scripts
const CJK = '\\p{sc=Hangul}\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}';
const ONE_BEAT = new RegExp(`[${CJK}]`, 'gu');
const SPELLED = new RegExp(`[^\\P{L}${CJK}]+|\\d`, 'gu');

// How long a word takes to sing. Letters mislead: "strengths" is as short as "the".
function beatsOf(word) {
  const text = word.normalize('NFC').toLowerCase();
  let beats = text.match(ONE_BEAT)?.length ?? 0;
  for (const [run] of text.matchAll(SPELLED)) {
    // a syllable has one group of vowels, and a last e is mostly silent
    const sung = run.replace(/(?<=.)e$/, '');
    beats += LATIN * (sung.match(/[aeiouyà-ÿ]+/g)?.length ?? Math.ceil(sung.length / 2));
  }
  return beats || LATIN;
}

// A line without word timing: its words share the time it takes to sing, not the time until the next line.
function estimate(text, start, limit = Infinity) {
  const unspaced = !/\s/.test(text) && /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text);
  const parts = (unspaced ? [...text] : text.match(/\S+\s*/g)).map((part) => [part, beatsOf(part)]);
  const total = parts.reduce((sum, [, beats]) => sum + beats, 0);
  const end = Math.min(limit, start + total * BEAT + 0.2);
  let done = 0;
  const now = () => start + ((end - start) * done) / total;
  const words = parts.map(([part, beats]) => {
    const from = now();
    done += beats;
    return { text: part, start: from, end: now() };
  });
  return { start, end, words };
}

export function parseLrc(text) {
  const rows = [];
  for (const row of text.split(/[\r\n\u2028\u2029]/)) {
    const [, stamps, rest] = row.match(/^\s*((?:\[\d+:\d+(?:\.\d+)?\]\s*)*)(.*)$/);
    for (const [, min, sec] of stamps.matchAll(/\[(\d+):([\d.]+)\]/g)) {
      rows.push({ start: min * 60 + Number(sec), text: rest.replace(/<\d+:\d+(?:\.\d+)?>/g, '').trim() });
    }
  }
  // at one time the first text wins, over a translation or a blank row
  rows.sort((a, b) => a.start - b.start || !a.text - !b.text);
  const kept = rows.filter((row, i) => row.start !== rows[i - 1]?.start);
  // blank rows only mark where the line before them ends
  return kept.flatMap((row, i) => (row.text ? [estimate(row.text, row.start, kept[i + 1]?.start)] : []));
}

function scalar(raw = '') {
  const quote = raw[0];
  if (quote === '|' || quote === '>') throw new Error('unsupported block string');
  if (quote !== "'" && quote !== '"') return raw;
  if (raw.length < 2 || !raw.endsWith(quote)) throw new Error('unterminated string');
  return quote === '"' ? JSON.parse(raw) : raw.slice(1, -1).replaceAll("''", "'");
}

function seconds(value) {
  if (!/^\d+$/.test(value)) throw new Error('bad time');
  return value / 1000;
}

// Reads only the `lines:` block in the layout LRCLIB writes. Anything else throws.
export function parseLyricsfile(yaml) {
  const rows = yaml.split(/\r?\n/);
  const from = rows.indexOf('lines:');
  if (from < 0) return [];
  const lines = [];
  for (const row of rows.slice(from + 1)) {
    if (!row.trim()) continue;
    if (/^[^ -]/.test(row)) break; // next top-level key
    const field = row.trimEnd().match(/^( *)(- )?(\w+):(?: (.*))?$/);
    if (!field) throw new Error('unexpected lyricsfile row');
    const [, indent, dash, key, raw] = field;
    if (dash && indent === '') lines.push({ words: [] });
    else if (dash) lines.at(-1).words.push({});
    const inWord = indent.length + (dash ? 2 : 0) === 4;
    const target = inWord ? lines.at(-1).words.at(-1) : lines.at(-1);
    if (key !== 'words') target[key] = scalar(raw);
  }
  // a second text at the same time is a translation
  const kept = lines.filter((line, i) => line.text?.trim() && line.start_ms !== lines.slice(0, i).findLast((other) => other.text?.trim())?.start_ms);
  return kept.flatMap((line, i) => {
    const { text, words } = line;
    const start = seconds(line.start_ms);
    const limit = line.end_ms ?? kept[i + 1]?.start_ms;
    const end = limit === undefined ? undefined : seconds(limit);
    if (!words.length) return [estimate(text, start, end)];
    if (words.some((word) => word.text === undefined)) throw new Error('word without text');
    const starts = words.map((word) => seconds(word.start_ms));
    const last = end ?? Math.max(estimate(text, start).end, starts.at(-1) + 0.5);
    return [{ start, end: last, words: words.map((word, j) => ({ text: word.text, start: starts[j], end: starts[j + 1] ?? last })) }];
  });
}

const bare = (text) => text.replace(/[^\p{L}\p{M}\p{N}]/gu, '');
function normalize(value) {
  const text = String(value ?? '').normalize('NFKC').toLowerCase();
  // a name that is all brackets keeps them, so it cannot match every other such name
  return bare(text.replace(/\([^)]*\)|\[[^\]]*\]/g, '').replace(/\s(?:feat|ft)\..*$/, '')) || bare(text);
}
const hangul = (text) => /\p{Script=Hangul}/u.test(text);

// "Song (Japanese Ver.)" is as long as the original and has other words
const LANGUAGES = [/japanese|日本語|일본어/i, /english|영어/i, /korean|한국어/i, /chinese|中文|중국어/i];
const languageOf = (title) => LANGUAGES.findIndex((name) => name.test(title));

export function pickRecord(records, { title, artist, duration }) {
  const wantTitle = normalize(title);
  const wantArtist = normalize(artist);
  const off = (record) => Math.abs(record.duration - duration);
  const named = (record) => normalize(record.artistName) === wantArtist;
  // 아이유 is listed as IU: names in different scripts cannot be compared, so the length has to be closer
  const sameArtist = (r) => named(r) || (hangul(normalize(r.artistName)) !== hangul(wantArtist) && off(r) <= 1);
  // LRCLIB lists some Korean songs as "English title (한글 제목)"
  const sameTitle = (name) =>
    normalize(name) === wantTitle ||
    (hangul(wantTitle) && [...String(name).normalize('NFKC').matchAll(/[([]([^)\]]*)[)\]]/g)].some(([, inner]) => normalize(inner) === wantTitle));
  return (
    records
      .filter((r) => (r.syncedLyrics || r.hasWordSync) && off(r) <= 3)
      .filter((r) => sameTitle(r.trackName) && languageOf(r.trackName) === languageOf(title) && sameArtist(r))
      .sort((a, b) => named(b) - named(a) || Boolean(b.hasWordSync) - Boolean(a.hasWordSync) || off(a) - off(b))[0] ?? null
  );
}

function linesOf({ lyricsfile, syncedLyrics }) {
  let lines = [];
  try {
    lines = parseLyricsfile(lyricsfile ?? '');
  } catch {
    // fall back to the LRC text
  }
  if (!lines.length) lines = parseLrc(syncedLyrics ?? '');
  return lines.length ? lines : null;
}

export function createLyrics({ fetch }) {
  const cache = new Map(); // song key -> promise of lines, least recently used first
  let blockedUntil = 0;

  async function search(params) {
    if (Date.now() < blockedUntil) throw new Error('LRCLIB rate limit, waiting');
    const res = await fetch(`${SEARCH}?${new URLSearchParams(params)}`, {
      headers: { 'user-agent': `MatchaMusic/${version}` },
      signal: AbortSignal.timeout(8000),
    });
    if (res.status === 429) {
      const wait = Number(res.headers.get('retry-after') || NaN);
      blockedUntil = Date.now() + (Number.isFinite(wait) ? wait : 60) * 1000;
    }
    if (!res.ok) throw new Error(`LRCLIB ${res.status}`);
    // a parse error message quotes the body, which holds lyrics, and the server logs messages
    return res.json().catch(() => {
      throw new Error('LRCLIB sent an unreadable body');
    });
  }

  async function lookup(song) {
    const { title, artist } = song;
    const pick = async (params) => pickRecord((await search(params)).filter(linesOf), song); // only records we can read
    const record = (await pick({ track_name: title, artist_name: artist })) ?? (await pick({ track_name: title }));
    return record && linesOf(record);
  }

  return {
    find(song) {
      const key = JSON.stringify([song.title, song.artist, song.duration]);
      let result = cache.get(key);
      cache.delete(key);
      if (!result) {
        result = lookup(song);
        result.catch(() => cache.get(key) === result && cache.delete(key));
      }
      cache.set(key, result);
      if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value);
      return result;
    },
  };
}
