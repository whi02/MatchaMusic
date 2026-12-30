import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createLyrics, parseLrc, parseLyricsfile, pickRecord } from '../lyrics.mjs';

const ms = (n) => Math.round(n * 1000) / 1000;
// [start, end, [text, start, end], ...] per line, times rounded to milliseconds
const shape = (lines) => lines.map((l) => [ms(l.start), ms(l.end), ...l.words.map((w) => [w.text, ms(w.start), ms(w.end)])]);
const texts = (lines) => lines.map((l) => l.words.map((w) => w.text).join(''));
const starts = (lines) => lines.map((l) => ms(l.start));

test('LRC: fractions, repeated stamps, meta tags, order', () => {
  const lines = parseLrc('[ar:nobody]\r\n[offset:5]\n[00:09.000] paper boat\n[00:01.50][01:00.500]tin drum\nno stamp\n');
  assert.deepEqual(starts(lines), [1.5, 9, 60.5]);
  assert.deepEqual(texts(lines), ['tin drum', 'paper boat', 'tin drum']);
});

test('LRC: words share the lit time by syllables, however they are spelled', () => {
  // 5 syllables of 0.36 * 0.7 s and 0.2 s of tail, the next line is far away
  assert.deepEqual(shape(parseLrc('[00:01.00]the strengths beautiful\n[00:30.00]x')), [
    [1, 2.46, ['the ', 1, 1.292], ['strengths ', 1.292, 1.584], ['beautiful', 1.584, 2.46]],
    [30, 30.452, ['x', 30, 30.452]],
  ]);
});

test('LRC: Korean goes by the character, and a line of signs still has a time', () => {
  assert.deepEqual(shape(parseLrc('[00:01.00]나는 바다로\n[00:30.00]♪ ♪')), [
    [1, 3, ['나는 ', 1, 1.8], ['바다로', 1.8, 3]],
    [30, 30.704, ['♪ ', 30, 30.352], ['♪', 30.352, 30.704]],
  ]);
});

test('LRC: the next line or a blank line cuts the lit time short, blanks are dropped', () => {
  const lines = parseLrc('[00:01.00]abcd\n[00:01.20]efgh\n[00:01.40]\n[00:20.00]  ');
  assert.deepEqual(lines.map((l) => [l.start, l.end]), [[1, 1.2], [1.2, 1.4]]);
});

test('LRC: rows at one time keep the first text, over a translation or a blank', () => {
  const lines = parseLrc('[00:01.00]abcd\n[00:01.00]번역\n[00:01.00]\n[00:02.00]\n[00:02.00]efgh\n[00:02.00]번역');
  assert.deepEqual(lines.map((l) => [ms(l.start), ms(l.end)]), [[1, 1.452], [2, 2.452]]);
  assert.deepEqual(texts(lines), ['abcd', 'efgh']);
});

test('LRC: a lone CR, CR CR LF, U+2028 and U+2029 are line breaks', () => {
  const lines = parseLrc('[00:01.00]one\r[00:02.00]two\r\r\n[00:03.00]three\u2028[00:04.00]four\u2029[00:05.00]five');
  assert.deepEqual(starts(lines), [1, 2, 3, 4, 5]);
  assert.deepEqual(texts(lines), ['one', 'two', 'three', 'four', 'five']);
});

test('LRC: time tags inside a line are not shown', () => {
  assert.deepEqual(texts(parseLrc('[00:01.00]<00:01.00>Hello <00:02.00>world <3')), ['Hello world <3']);
});

test('unspaced Japanese and Chinese split per character, unspaced Korean does not', () => {
  const [ja, zh, ko] = parseLrc('[00:01.00]かみの舟\n[00:10.00]纸船\n[00:20.00]종이배');
  assert.deepEqual(ja.words.map((w) => w.text), ['か', 'み', 'の', '舟']);
  assert.deepEqual(zh.words.map((w) => w.text), ['纸', '船']);
  assert.deepEqual(ko.words.map((w) => w.text), ['종이배']);
  assert.equal(ja.words.at(-1).end, ja.end);
});

const FILE = `version: '1.0'
metadata:
  title: made up
  duration_ms: 60000
  instrumental: false
lines:
- text: one two
  start_ms: 2000
  end_ms: 5000
  words:
  - text: 'one '
    start_ms: 2000
  - text: two
    start_ms: 3000
- text: 'it''s here'
  start_ms: 6000
  end_ms: 8000
  words:
  - text: 'it''s '
    start_ms: 6000
  - text: "here"
    start_ms: 6500
- text: "say \\"hi\\""
  start_ms: 10000
  end_ms: 30000
- text: ''
  start_ms: 31000
  end_ms: 32000
plain: |-
  one two
  it's here
`;

test('Lyricsfile: scalar styles, word ends, lines without words', () => {
  const lines = parseLyricsfile(FILE);
  assert.deepEqual(shape(lines.slice(0, 2)), [
    [2, 5, ['one ', 2, 3], ['two', 3, 5]],
    [6, 8, ["it's ", 6, 6.5], ['here', 6.5, 8]],
  ]);
  assert.equal(lines.length, 3);
  // no word timing: estimated like an LRC line, not stretched to end_ms
  assert.deepEqual(shape(lines.slice(2)), [[10, 10.704, ['say ', 10, 10.352], ['"hi"', 10.352, 10.704]]]);
});

test('Lyricsfile: a shape we cannot read throws', () => {
  for (const broken of [
    FILE.replace("'one '", "'one "),
    FILE.replace('start_ms: 3000', 'start_ms: soon'),
    FILE.replace('- text: one two', '- text: >-\n    one two'),
  ]) {
    assert.throws(() => parseLyricsfile(broken));
  }
});

test('Lyricsfile: a translation at the same time is dropped', () => {
  const line = (text, start) => `- text: ${text}\n  start_ms: ${start}\n  words:\n  - text: ${text}\n    start_ms: ${start}\n`;
  const lines = parseLyricsfile(`lines:\n${line('first', 1000)}${line('second', 1000)}${line('third', 3000)}`);
  assert.deepEqual(lines.map((l) => [l.words[0].text, l.start]), [['first', 1], ['third', 3]]);
  assert.equal(lines[0].end, 3);
});

test('Lyricsfile: a last line without end_ms never ends before its last word starts', () => {
  const [line] = parseLyricsfile(`lines:
- text: go now
  start_ms: 1000
  words:
  - text: 'go '
    start_ms: 1000
  - text: now
    start_ms: 9000
`);
  assert.deepEqual(shape([line]), [[1, 9.5, ['go ', 1, 9], ['now', 9, 9.5]]]);
});

test('Lyricsfile: a word without text throws', () => {
  assert.throws(() => parseLyricsfile(FILE.replace("- text: two\n    start_ms", '- start_ms')));
});

const SONG = { title: 'Paper Boat', artist: 'Tin Drum', duration: 100 };
const record = (over = {}) => ({
  id: 1,
  trackName: 'Paper Boat',
  artistName: 'Tin Drum',
  duration: 100,
  hasWordSync: false,
  syncedLyrics: '[00:01.00]line sync',
  lyricsfile: null,
  ...over,
});
const picked = (records, song = SONG) => pickRecord(records, song)?.id ?? null;

test('pickRecord: synced within 3 s only, word sync first, then closest duration', () => {
  assert.equal(picked([record({ syncedLyrics: null }), record({ duration: 103.5 })]), null);
  assert.equal(picked([record({ duration: 97 })]), 1);
  assert.equal(picked([record(), record({ id: 2, duration: 102, hasWordSync: true })]), 2);
  assert.equal(picked([record({ id: 3, duration: 102 }), record({ id: 4, duration: 101 })]), 4);
});

test('pickRecord: titles ignore brackets, feat., case, spaces and symbols', () => {
  for (const trackName of ['PAPERBOAT!', 'Paper Boat (Remastered)', 'paper-boat [Live]', 'Paper Boat feat. Someone']) {
    assert.equal(picked([record({ trackName })]), 1, trackName);
  }
  assert.equal(picked([record({ trackName: 'Paper Boats' })]), null);
  assert.equal(picked([record({ trackName: '(Intro)' })]), null);
});

test('pickRecord: a version sung in another language is another song', () => {
  const japanese = { ...SONG, title: 'Paper Boat (Japanese Ver.)' };
  assert.equal(picked([record()], japanese), null);
  assert.equal(picked([record(), record({ id: 2, trackName: 'Paper Boat (Japanese Ver.)', hasWordSync: true })], { ...SONG, title: 'Paper Boat' }), 1);
  assert.equal(picked([record(), record({ id: 2, trackName: 'Paper Boat (日本語バージョン)' })], japanese), 2);
  assert.equal(picked([record({ trackName: 'Paper Boat (English Version)' })]), null);
  assert.equal(picked([record({ trackName: 'Broken English' })], { ...SONG, title: 'Broken English' }), 1);
});

test('pickRecord: a Hangul title also matches the bracketed half of a translated title', () => {
  const song = { ...SONG, title: '종이배' };
  assert.equal(picked([record({ trackName: 'Night Letter (종이배)' })], song), 1);
  assert.equal(picked([record({ trackName: 'Night Letter [종이배]' })], song), 1);
  assert.equal(picked([record({ trackName: 'Night Letter (종이배 Live)' })], song), null);
  assert.equal(picked([record({ trackName: 'Night Letter (Live)' })], { ...SONG, title: 'Live' }), null);
});

test('pickRecord: another artist is rejected unless only one side is Hangul', () => {
  assert.equal(picked([record({ artistName: 'Other Band' })]), null);
  const hangul = { ...SONG, artist: '아이유' };
  assert.equal(picked([record({ artistName: 'IU' })], hangul), 1);
  assert.equal(picked([record({ artistName: 'IU (아이유)' })], hangul), 1);
  assert.equal(picked([record({ artistName: '다른 가수' })], hangul), null);
});

test('pickRecord: a cross-script artist must be within 1 s and loses to a real match', () => {
  const song = { ...SONG, artist: '아이유' };
  const cross = (over) => record({ artistName: 'IU', ...over });
  assert.equal(picked([cross({ duration: 101 })], song), 1);
  assert.equal(picked([cross({ duration: 99 })], song), 1);
  assert.equal(picked([cross({ duration: 102 })], song), null);
  const real = record({ id: 2, artistName: '아이유', duration: 103 });
  assert.equal(picked([cross({ hasWordSync: true }), real], song), 2);
});

// answer(url) returns records, or a Response for anything else
function fake(answer = () => [record()]) {
  const requests = [];
  const fetch = async (url, options) => {
    requests.push({ url: new URL(url), options });
    options.signal.throwIfAborted();
    const out = await answer(new URL(url));
    return out instanceof Response ? out : new Response(JSON.stringify(out));
  };
  return { requests, ...createLyrics({ fetch }) };
}
const asked = ({ url }) => Object.fromEntries(url.searchParams);

test('find: sends only title and artist, with an anonymous User-Agent', async () => {
  const { requests, find } = fake();
  assert.deepEqual(texts(await find(SONG)), ['line sync']);
  const [{ url, options }] = requests;
  assert.equal(url.origin + url.pathname, 'https://lrclib.net/api/search');
  assert.deepEqual(asked(requests[0]), { track_name: 'Paper Boat', artist_name: 'Tin Drum' });
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)));
  assert.deepEqual(options.headers, { 'user-agent': `MatchaMusic/${version}` });
});

test('find: retries by title alone when nothing matches, null when still nothing', async () => {
  const { requests, find } = fake((url) => (url.searchParams.has('artist_name') ? [] : [record({ artistName: 'IU' })]));
  assert.equal((await find({ ...SONG, artist: '아이유' })).length, 1);
  assert.deepEqual(asked(requests[1]), { track_name: 'Paper Boat' });
  assert.equal(await find(SONG), null);
  assert.equal(requests.length, 4);
});

test('find: word sync from the lyricsfile, syncedLyrics when it is broken', async () => {
  const good = fake(() => [record({ hasWordSync: true, lyricsfile: FILE })]);
  assert.equal(texts(await good.find(SONG))[0], 'one two');
  const bad = fake(() => [record({ hasWordSync: true, lyricsfile: FILE.replace("'one '", "'one ") })]);
  assert.deepEqual(texts(await bad.find(SONG)), ['line sync']);
});

test('find: a record that cannot be read gives way to one that can', async () => {
  const broken = record({ hasWordSync: true, lyricsfile: 'lines:\n- text: |\n', syncedLyrics: 'no times here' });
  assert.equal((await fake(() => [broken, record()]).find(SONG)).length, 1);
});

test('find: keeps the latest 50 songs, misses included', async () => {
  const { requests, find } = fake(() => []);
  const song = (n) => ({ ...SONG, title: `song ${n}` });
  for (let n = 0; n < 50; n++) await find(song(n));
  await find(song(0));
  assert.equal(requests.length, 100);
  await find(song(50)); // pushes out song 1, the least recently used
  await find(song(0));
  assert.equal(requests.length, 102);
  await find(song(1));
  assert.equal(requests.length, 104);
});

test('find: simultaneous requests for one song share a lookup', async () => {
  const { requests, find } = fake();
  await Promise.all([find(SONG), find(SONG)]);
  assert.equal(requests.length, 1);
});

test('find: errors are thrown and not remembered', async () => {
  let response = new Response('', { status: 500 });
  const { find } = fake(() => response);
  await assert.rejects(find(SONG));
  response = new Response('[00:01.00]secret words');
  // the message reaches the server log, so it must not quote the body
  await assert.rejects(find(SONG), (err) => !err.message.includes('secret'));
  response = [record()];
  assert.equal((await find(SONG)).length, 1);
});

test('find: after a 429 nothing is sent until Retry-After passes', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  let limited = true;
  const { requests, find } = fake(() => (limited ? new Response('', { status: 429, headers: { 'retry-after': '30' } }) : [record()]));
  await assert.rejects(find(SONG));
  limited = false;
  t.mock.timers.setTime(30_999);
  await assert.rejects(find(SONG));
  await assert.rejects(find({ ...SONG, title: 'another' }));
  assert.equal(requests.length, 1);
  t.mock.timers.setTime(31_000);
  assert.equal((await find(SONG)).length, 1);
});

test('find: a request is aborted after 8 seconds', async (t) => {
  const limits = [];
  t.mock.method(AbortSignal, 'timeout', (limit) => (limits.push(limit), AbortSignal.abort()));
  await assert.rejects(fake().find(SONG), { name: 'AbortError' });
  assert.deepEqual(limits, [8000]);
});
