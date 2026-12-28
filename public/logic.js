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

export function lineIndexAt(lines, t) {
  return lines.findLastIndex((line) => line.start <= t);
}

// an interlude is a line of three dots, so it scrolls and fills like any other line
export function withBreaks(lines) {
  return lines.flatMap((line, i) => {
    const from = i ? lines[i - 1].end : 0;
    if (line.start - from <= 5) return [line];
    const third = (line.start - from) / 3;
    const words = [0, 1, 2].map((k) => ({ text: '● ', start: from + k * third, end: from + (k + 1) * third }));
    return [{ start: from, end: line.start, words, dots: true }, line];
  });
}

function toHsl(r, g, b) {
  const max = Math.max(r, g, b) / 255;
  const min = Math.min(r, g, b) / 255;
  const light = (max + min) / 2;
  const span = max - min;
  if (!span) return [0, 0, light];
  const [x, y, z] = [r / 255, g / 255, b / 255];
  const sixth = max === x ? (y - z) / span : max === y ? (z - x) / span + 2 : (x - y) / span + 4;
  return [(sixth * 60 + 360) % 360, span / (1 - Math.abs(2 * light - 1)), light];
}

const css = (h, s, l) => `hsl(${Math.round(h) % 360} ${Math.round(s * 100)}% ${Math.round(l * 100)}%)`;
const clamp = (value, low, high) => Math.min(Math.max(value, low), high);

export function pickColors(rgba) {
  const bins = Array.from({ length: 12 }, () => ({ weight: 0, r: 0, g: 0, b: 0 }));
  let brightness = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const [r, g, b] = rgba.subarray(i, i + 3);
    const max = Math.max(r, g, b);
    const chroma = max - Math.min(r, g, b);
    brightness += max;
    // near-black and near-grey pixels carry no usable hue
    if (max < 50 || chroma < 40) continue;
    const bin = bins[Math.floor(((toHsl(r, g, b)[0] + 15) % 360) / 30)];
    bin.weight += chroma;
    bin.r += r * chroma;
    bin.g += g * chroma;
    bin.b += b * chroma;
  }

  const pixels = rgba.length / 4;
  const hues = [];
  for (const bin of [...bins].sort((a, z) => z.weight - a.weight)) {
    // under 1% of the picture is compression noise
    if (hues.length === 3 || bin.weight < pixels * 0.4) break;
    const [h, s, l] = toHsl(bin.r / bin.weight, bin.g / bin.weight, bin.b / bin.weight);
    if (hues.every(([other]) => Math.min(Math.abs(h - other), 360 - Math.abs(h - other)) >= 40)) hues.push([h, s, l]);
  }

  if (!hues.length) {
    const grey = clamp(brightness / pixels / 255, 0.45, 0.65);
    return [css(220, 0.08, grey), css(30, 0.06, grey - 0.08), css(200, 0.1, grey + 0.12)];
  }
  const [first] = hues;
  for (const turn of [35, -35]) {
    if (hues.length < 3) hues.push([(first[0] + turn + 360) % 360, first[1], first[2]]);
  }
  return hues.map(([h, s, l]) => css(h, Math.max(s, 0.7), clamp(l, 0.52, 0.68)));
}
