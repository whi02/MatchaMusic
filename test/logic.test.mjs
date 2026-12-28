import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nextView, positionAt } from '../public/logic.js';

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
