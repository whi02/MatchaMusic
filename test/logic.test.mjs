import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lineIndexAt, nextView, pickColors, positionAt, withBreaks } from '../public/logic.js';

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

test('withBreaks: an interlude longer than 5 s becomes three dots filling it', () => {
  const out = withBreaks(lines);
  assert.deepEqual(out.map((line) => Boolean(line.dots)), [false, false, true, false]);
  const { start, end, words } = out[2];
  assert.deepEqual([start, end, words.length], [6, 20, 3]);
  assert.equal(words[0].start, 6);
  assert.equal(words[1].start, words[0].end);
  assert.equal(words[2].end, 20);
});

test('withBreaks: a long intro gets dots, a 5 s gap does not', () => {
  assert.equal(withBreaks([{ start: 9, end: 10, words: [] }])[0].dots, true);
  assert.equal(withBreaks([{ start: 5, end: 6, words: [] }]).length, 1);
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
