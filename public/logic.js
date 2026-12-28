const HOME = ['stopped', 'closed', 'denied'];

export function nextView(view, prev, next) {
  if (HOME.includes(next.status)) return 'dashboard';
  // only the moment music starts moves the view, so Esc survives track changes
  if (next.status === 'playing' && prev?.status !== 'playing') return 'stage';
  return view;
}

export function positionAt(state, now) {
  const elapsed = state.status === 'playing' ? (now - state.at) / 1000 : 0;
  // Music reports 0 for a duration it does not know
  const end = state.track?.duration || Infinity;
  return Math.min(Math.max(state.position + elapsed, 0), end);
}
