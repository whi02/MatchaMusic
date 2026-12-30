import assert from 'node:assert/strict';
import { test } from 'node:test';
import { apartAt, cameraAt, floorAt, glide, hasDarkEdge, heldAt, iconFor, lineIndexAt, nextBrightness, nextView, offsetHint, offsetKey, paceAt, parseBrightness, parseLook, parseOffset, pickColors, positionAt, quietAt, roundnessOf, toRows } from '../public/logic.js';

const state = (status, id = 'A', more = {}) => ({
  status,
  track: { id, duration: 100 },
  position: 10,
  at: 1000,
  ...more,
});

test('nextView: music already playing on first load opens the stage', () => {
  assert.equal(nextView('dashboard', null, state('playing')), 'stage');
});

test('nextView: paused on first load stays on the dashboard', () => {
  assert.equal(nextView('dashboard', null, state('paused')), 'dashboard');
});

test('nextView: starting music opens the stage', () => {
  for (const before of ['stopped', 'paused', 'closed', 'denied']) {
    assert.equal(nextView('dashboard', state(before), state('playing')), 'stage', before);
  }
});

test('nextView: a track change while playing keeps the current view', () => {
  assert.equal(nextView('dashboard', state('playing', 'A'), state('playing', 'B')), 'dashboard');
  assert.equal(nextView('stage', state('playing', 'A'), state('playing', 'B')), 'stage');
});

test('nextView: pausing keeps the current view', () => {
  assert.equal(nextView('stage', state('playing'), state('paused')), 'stage');
  assert.equal(nextView('dashboard', state('playing'), state('paused')), 'dashboard');
});

test('nextView: stopped, closed and denied go back to the dashboard', () => {
  for (const after of ['stopped', 'closed', 'denied']) {
    assert.equal(nextView('stage', state('playing'), state(after)), 'dashboard', after);
  }
});

test('positionAt: advances while playing', () => {
  assert.equal(positionAt(state('playing'), 3500), 12.5);
});

test('positionAt: frozen while paused', () => {
  assert.equal(positionAt(state('paused'), 60_000), 10);
});

test('positionAt: stays inside the track', () => {
  assert.equal(positionAt(state('playing'), 1_000_000), 100);
  assert.equal(positionAt(state('playing', 'A', { position: 0 }), 500), 0);
});

test('positionAt: an unknown duration does not pin the position to 0', () => {
  assert.equal(positionAt(state('playing', 'A', { track: null }), 3000), 12);
  assert.equal(positionAt(state('playing', 'A', { track: { id: 'A', duration: 0 } }), 3000), 12);
});

const lines = [
  { start: 2, end: 4, words: [] },
  { start: 4, end: 6, words: [] },
  { start: 20, end: 22, words: [] },
];

test('lineIndexAt: the last line that has started', () => {
  assert.equal(lineIndexAt(lines, 0), -1);
  assert.equal(lineIndexAt(lines, 2), 0);
  assert.equal(lineIndexAt(lines, 3.9), 0);
  assert.equal(lineIndexAt(lines, 12), 1);
  assert.equal(lineIndexAt(lines, 99), 2);
});

test('lineIndexAt: follows a jump back', () => {
  assert.equal(lineIndexAt(lines, 21), 2);
  assert.equal(lineIndexAt(lines, 4.5), 1);
});

// parts as [text, start, end]
const sung = (...parts) => ({ words: parts.map(([text, start, end]) => ({ text, start, end })) });
const texts = (rows) => rows.map((row) => row.text);

test('toRows: one row per word', () => {
  const rows = toRows([sung(['slow ', 1, 2], ['light ', 2, 3], ['stays', 3, 4])]);
  assert.deepEqual(rows.map((r) => [r.text, r.start, r.end]), [['slow', 1, 2], ['light', 2, 3], ['stays', 3, 4]]);
});

test('toRows: syllables of one word are one row from the first start to the last end', () => {
  const rows = toRows([sung(['beau', 1, 2], ['ti', 2, 4], ['ful ', 4, 5], ['night', 5, 6])]);
  assert.deepEqual(texts(rows), ['beautiful', 'night']);
  assert.deepEqual([rows[0].start, rows[0].end], [1, 5]);
});

test('toRows: quick neighbours share a row until it gets long', () => {
  const rows = toRows([sung(['we ', 1, 1.1], ['go ', 1.1, 1.2], ['now', 2, 3])]);
  assert.deepEqual(texts(rows), ['we go', 'now']);
  assert.equal(rows[0].end, 1.2);
  assert.deepEqual(texts(toRows([sung(['running ', 1, 1.1], ['faster', 1.1, 1.2])])), ['running', 'faster']);
});

test('toRows: words sung 0.2 s apart each get their own row', () => {
  assert.deepEqual(texts(toRows([sung(['we ', 1, 1.2], ['go', 1.2, 1.4])])), ['we', 'go']);
});

test('toRows: rows are never merged across lines', () => {
  assert.deepEqual(texts(toRows([sung(['we', 1, 1.1]), sung(['go', 1.1, 1.2])])), ['we', 'go']);
});

test('toRows: lines sung over each other keep every word, in the order they are sung', () => {
  const rows = toRows([sung(['a ', 2, 3], ['b ', 3, 4], ['c', 4, 5]), sung(['x ', 3.5, 4.5], ['y', 4.5, 5.5]), sung(['z', 6, 7])]);
  assert.deepEqual(texts(rows), ['a', 'b', 'x', 'c', 'y', 'z']);
});

test('toRows: punctuation joins the row before it', () => {
  const rows = toRows([sung(['— ', 0, 1], ['wait ', 1, 2], ['… ', 2, 3], ['now', 3, 4])]);
  assert.deepEqual(texts(rows), ['wait …', 'now']);
  assert.equal(rows[0].end, 3);
});

test('toRows: a line of punctuation adds no row and leaves the break before it', () => {
  const rows = toRows([sung(['night', 1, 2]), sung(['…', 20, 30])]);
  assert.deepEqual(texts(rows), ['night']);
  assert.equal(rows[0].end, 2);
});

test('toRows: symbols that open a line are dropped, after a word they join it', () => {
  assert.deepEqual(texts(toRows([sung(['night', 1, 2]), sung(['♪', 3, 4]), sung(['— ', 5, 6], ['stay ', 6, 7], ['…', 7, 8])])), ['night', 'stay …']);
});

test('toRows: a long run with no spaces is cut, in order and inside its time', () => {
  const japanese = '私たちは静かな朝の光の中でゆっくり歩いていく';
  const perCharacter = [...japanese].map((c, i, all) => [c, 10 + (i * 8) / all.length, 10 + ((i + 1) * 8) / all.length]);
  // as one timed part, and as the single characters the server makes of unspaced text
  for (const line of [sung([japanese, 10, 18]), sung(...perCharacter)]) {
    const rows = toRows([line]);
    assert.ok(rows.length > 2, texts(rows).join('|'));
    assert.equal(texts(rows).join(''), japanese);
    for (const row of rows) assert.ok([...row.text].length <= 10, row.text);
    assert.equal(rows[0].start, 10);
    assert.ok(Math.abs(rows.at(-1).end - 18) < 1e-9);
    rows.forEach((row, i) => {
      assert.ok(row.end > row.start, row.text);
      if (i) assert.ok(row.start >= rows[i - 1].end - 1e-9, row.text);
    });
  }
});

test('toRows: a long word is cut the same way however fast it is sung', () => {
  const japanese = '私たちは静かな朝の光の中でゆっくり歩いていく';
  const cutAt = (end) => texts(toRows([sung([japanese, 10, end])]));
  assert.deepEqual(cutAt(11), cutAt(60));
});

test('toRows: a long Latin word stays whole', () => {
  assert.deepEqual(texts(toRows([sung(['Supercalifragilistic', 1, 2])])), ['Supercalifragilistic']);
});

test('glide: starts and lands softly inside 0.2 s, never too far, then dead still', () => {
  assert.equal(glide(-1), 0);
  assert.equal(glide(0), 0);
  let last = 0;
  for (let ms = 1; ms < 1000; ms++) {
    const now = glide(ms / 1000);
    assert.ok(now >= last && now <= 1, `${ms} ms: ${now}`);
    if (ms >= 200) assert.equal(now, 1);
    last = now;
  }
});

const wordsAt = (...starts) => starts.map((start) => ({ start, end: start + 0.1 }));

test('cameraAt: how long a word is sung does not move it', () => {
  const short = wordsAt(1, 2, 3);
  const long = short.map((row) => ({ ...row, end: row.start + 8 }));
  for (const t of [3, 3.05, 3.2, 5]) assert.equal(cameraAt(long, 2, 0, t), cameraAt(short, 2, 0, t));
});

test('cameraAt: the first word of a line is in the centre, and the second lands under it', () => {
  const rows = wordsAt(1, 2, 3);
  for (const t of [1, 1.05, 1.9]) assert.equal(cameraAt(rows, 0, 0, t), 0);
  for (const t of [2, 2.05, 2.9]) assert.equal(cameraAt(rows, 1, 0, t), 0);
});

test('cameraAt: every later word kicks the stack up one row, then it stands still', () => {
  const rows = wordsAt(1, 2, 3, 4);
  assert.equal(cameraAt(rows, 2, 0, 3), 0); // still where it was as the word arrives
  for (const t of [3.2, 3.5, 3.99]) assert.equal(cameraAt(rows, 2, 0, t), 1);
  assert.equal(cameraAt(rows, 3, 0, Infinity), 2);
});

test('cameraAt: no jump with words every 0.1 s', () => {
  const rows = wordsAt(...Array.from({ length: 20 }, (_, i) => 1 + i * 0.1));
  let last = cameraAt(rows, 0, 0, 1);
  for (let ms = 1001; ms < 4000; ms++) {
    const camera = cameraAt(rows, lineIndexAt(rows, ms / 1000), 0, ms / 1000);
    assert.ok(Math.abs(camera - last) < 0.03, `${ms} ms: ${last} to ${camera}`);
    last = camera;
  }
});

test('cameraAt: rows before the floor have no effect', () => {
  const rows = wordsAt(1, 1.1, 1.2, 1.3);
  assert.ok(Math.abs(cameraAt(rows, 3, 2, 1.35) - cameraAt(rows.slice(2), 1, 0, 1.35) - 2) < 1e-9);
});

test('quietAt: a long intro, a long gap and the end, but not a short gap', () => {
  const rows = [{ start: 9, end: 10 }, { start: 13, end: 14 }, { start: 30, end: 31 }];
  assert.equal(quietAt(rows, -1, 0), true);
  assert.equal(quietAt(rows, -1, 8.5), false); // the first word is about to come
  assert.equal(quietAt(rows, 0, 12), false);
  assert.equal(quietAt(rows, 1, 14.5), false); // the last word is still up
  assert.equal(quietAt(rows, 1, 20), true);
  assert.equal(quietAt(rows, 1, 29.5), false);
  assert.equal(quietAt(rows, 2, 40), true);
  assert.equal(quietAt([{ start: 3, end: 4 }], -1, 1), false);
});

test('quietAt and floorAt: a break ends early enough for the cover, and its rows stay gone', () => {
  const rows = [{ start: 9, end: 10 }, { start: 11, end: 12 }, { start: 30, end: 31 }, { start: 32, end: 33 }];
  assert.equal(quietAt(rows, -1, 7.9), false); // the intro is over 1.2 s before the first word
  assert.equal(quietAt(rows, 1, 28.7), true);
  assert.equal(quietAt(rows, 1, 28.9), false);
  assert.equal(floorAt(rows, 12), 0);
  assert.equal(floorAt(rows, 20), 0); // the last word is still fading
  assert.equal(floorAt(rows, 28.9), 2);
  assert.equal(floorAt(rows, 32), 2);
});

test('heldAt: a read slightly earlier does not move time back, a seek does', () => {
  assert.equal(heldAt(undefined, 5), 5);
  assert.equal(heldAt(10, 10.1), 10.1);
  assert.equal(heldAt(10, 9.8), 10);
  assert.equal(heldAt(10, 9.7), 9.7);
});

test('iconFor: a word that only looks like a noun gets no icon', () => {
  for (const word of ['들어와', '들어가', '별도', '문의', '문과', '헤어나', 'fall', '차가', '바람직', '숨은', '집는', '잠가', '기다란', '손잡이']) {
    assert.equal(iconFor(word), undefined, word);
  }
});

test('iconFor: nouns with a particle and verb stems still match', () => {
  const want = { 비가: '🌧️', 별이: '⭐', 밤에: '🌙', 사랑을: '❤️', 바다처럼: '🌊', 기다려: '⏳', 차가운: '❄️', 사랑해: '❤️', 헤어져: '💔', 문을: '🚪', 생각해: '💭' };
  for (const [word, icon] of Object.entries(want)) assert.equal(iconFor(word), icon, word);
});

test('iconFor: English, Korean with a particle, punctuation around', () => {
  assert.equal(iconFor('Rain'), '🌧️');
  assert.equal(iconFor('(love!)'), '❤️');
  assert.equal(iconFor('the morning'), '☀️');
  assert.equal(iconFor('별이'), '⭐');
  assert.equal(iconFor('바다처럼,'), '🌊');
});

test('iconFor: a short Korean word does not match inside another word', () => {
  for (const word of ['비밀', '별로', '비만', 'road']) assert.equal(iconFor(word), undefined, word);
});

test('hasDarkEdge: looks at the outer pixels only', () => {
  const cover = (edge, middle) => {
    const data = new Uint8ClampedArray(4 * 4 * 4);
    for (let i = 0; i < 16; i++) data.set([...([5, 6, 9, 10].includes(i) ? middle : edge), 255], i * 4);
    return data;
  };
  assert.equal(hasDarkEdge(cover([4, 3, 6], [250, 250, 250]), 4), true);
  assert.equal(hasDarkEdge(cover([200, 90, 40], [0, 0, 0]), 4), false);
});

const picture = (...pixels) => {
  const data = new Uint8ClampedArray(32 * 32 * 4);
  for (let i = 0; i < 32 * 32; i++) data.set([...pixels[i % pixels.length], 255], i * 4);
  return data;
};
const hsl = (color) => {
  const match = /^hsl\((\d+) (\d+)% (\d+)%\)$/.exec(color);
  assert.ok(match, color);
  return match.slice(1).map(Number);
};
const near = (hue, want) => Math.min(Math.abs(hue - want), 360 - Math.abs(hue - want)) < 20;

test('pickColors: a red and blue picture gives both colors', () => {
  const colors = pickColors(picture([220, 20, 20], [20, 30, 210]));
  assert.equal(colors.length, 3);
  const hues = colors.map((color) => hsl(color)[0]);
  assert.ok(hues.some((h) => near(h, 0)), colors.join());
  assert.ok(hues.some((h) => near(h, 237)), colors.join());
});

test('pickColors: dark vivid art is lifted so it can glow', () => {
  for (const color of pickColors(picture([70, 0, 0]))) assert.ok(hsl(color)[2] >= 45, color);
});

test('pickColors: black and grey art give three soft greys', () => {
  for (const art of [picture([0, 0, 0]), picture([128, 128, 128], [90, 92, 90])]) {
    const colors = pickColors(art);
    assert.equal(colors.length, 3);
    for (const color of colors) {
      const [, saturation, light] = hsl(color);
      assert.ok(saturation <= 15 && light >= 35 && light <= 80, color);
    }
  }
});

test('offsetKey: one key per song by title and artist, whatever the track id', () => {
  const key = offsetKey({ id: 'A', title: 'Song', artist: 'Singer' });
  assert.equal(offsetKey({ id: 'B', title: 'Song', artist: 'Singer' }), key);
  assert.notEqual(offsetKey({ title: 'Song', artist: 'Other' }), key);
  assert.notEqual(offsetKey({ title: 'a b', artist: 'c' }), offsetKey({ title: 'a', artist: 'b c' }));
});

test('parseOffset: whole tenths from -100 to 100, anything else is 0', () => {
  for (const [stored, want] of [['3', 3], ['-100', -100], ['100', 100], ['101', 0], ['-101', 0], ['1.5', 0], ['abc', 0], ['', 0], [null, 0]]) {
    assert.equal(parseOffset(stored), want, String(stored));
  }
});

test('offsetHint: says which way the lyrics moved', () => {
  assert.equal(offsetHint(3), '가사 0.3초 빠르게');
  assert.equal(offsetHint(-3), '가사 0.3초 늦게');
  assert.equal(offsetHint(-100), '가사 10.0초 늦게');
  assert.equal(offsetHint(0), '가사 시간 원래대로');
  assert.equal(offsetHint(-2, true), '모든 곡 가사 0.2초 늦게');
  assert.equal(offsetHint(0, true), '모든 곡 가사 시간 원래대로');
});

test('brightness steps 100, 60, 30 and around', () => {
  assert.deepEqual([100, 60, 30].map(nextBrightness), [60, 30, 100]);
});

test('parseBrightness: a missing or bad stored value is full brightness', () => {
  assert.equal(parseBrightness('60'), 60);
  assert.equal(parseBrightness('30'), 30);
  for (const stored of [null, '', '0', '45', 'dark']) assert.equal(parseBrightness(stored), 100, String(stored));
});

// rows sung at an even rate from 10 s to 40 s
const evenly = (perSecond) => Array.from({ length: 30 * perSecond }, (_, i) => ({ text: 'la', start: 10 + i / perSecond }));

test('paceAt: a ballad, a pop song and a rap stay apart between 0 and 1', () => {
  const [ballad, pop, rap] = [1, 2.5, 5].map((rate) => paceAt(evenly(rate), 25));
  assert.ok(ballad > 0 && ballad < 0.25, String(ballad));
  assert.ok(pop > 0.35 && pop < 0.65, String(pop));
  assert.equal(rap, 1);
});

test('paceAt: a rest is 0', () => {
  for (const t of [0, 60]) assert.equal(paceAt(evenly(2), t), 0);
  assert.equal(paceAt([], 5), 0);
});

test('paceAt: words that share a row all count', () => {
  const pairs = evenly(1).map((row) => ({ ...row, text: 'la la' }));
  assert.equal(paceAt(pairs, 25), paceAt(evenly(2), 25));
});

test('apartAt: the cover rests whole, comes apart, drifts and gathers again', () => {
  for (const t of [0, 6, 12, 42, 48]) assert.equal(apartAt(t), 0, `rest at ${t}`);
  assert.equal(apartAt(15.5), 0.5);
  for (const t of [19, 27, 35]) assert.equal(apartAt(t), 1, `drifting at ${t}`);
  assert.equal(apartAt(38.5), 0.5);
  assert.equal(apartAt(57.5), 0.5); // the next cycle
});

test('apartAt: it never jumps', () => {
  for (let t = 0; t < 90; t += 1 / 30) assert.ok(Math.abs(apartAt(t + 1 / 30) - apartAt(t)) < 0.01, `at ${t}`);
});

// one word of `letters` Korean characters every second
const sungAt = (letters) => Array.from({ length: 20 }, (_, i) => ({ text: '가'.repeat(letters), start: i, end: i + 1 }));

test('roundnessOf: a slow song is round, a fast one is sharp', () => {
  assert.equal(roundnessOf(sungAt(1)), 1);
  assert.ok(roundnessOf(sungAt(2)) > 0.5);
  assert.ok(roundnessOf(sungAt(3)) < 0.1);
  assert.equal(roundnessOf(sungAt(5)), 0);
});

test('roundnessOf: the genre pulls it either way, in English or Korean', () => {
  const plain = roundnessOf(sungAt(2), 'Pop');
  for (const genre of ['Hip-Hop/Rap', 'Korean Rock', 'Dance', '랩/힙합']) assert.ok(roundnessOf(sungAt(2), genre) < plain, genre);
  for (const genre of ['Jazz', 'R&B/Soul', '발라드']) assert.ok(roundnessOf(sungAt(2), genre) > plain, genre);
});

test('roundnessOf: rests do not count as slow singing', () => {
  const rested = sungAt(5).map((row, i) => (i < 10 ? row : { ...row, start: row.start + 60, end: row.end + 60 }));
  assert.ok(roundnessOf(rested) < 0.02);
});

test('parseLook: keeps only known settings with values in range', () => {
  assert.deepEqual(parseLook('{"light":40,"light1":"#ff00aa","corner":0}'), { light: 40, light1: '#ff00aa', corner: 0 });
  assert.deepEqual(parseLook('{"light":140,"speed":"fast","size":null,"now":"red","plate":"#fff;x","other":1}'), {});
  assert.deepEqual(parseLook('{"shape":"bolt"}'), { shape: 'bolt' });
  for (const shape of ['"star"', '"toString"', '1', 'null']) assert.deepEqual(parseLook(`{"shape":${shape}}`), {}, shape);
  for (const broken of [null, '', 'null', '{', '[]', '5', '"x"']) assert.deepEqual(parseLook(broken), {}, broken);
});
