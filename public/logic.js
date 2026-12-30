const HOME = ['stopped', 'closed', 'denied'];
const clamp = (value, low, high) => Math.min(Math.max(value, low), high);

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

const FAST = 0.12; // seconds: a word that starts this soon after a row shares it
const LONG = 10; // graphemes: a longer word is cut into chunks of about CHUNK
const CHUNK = 5;
const graphemes = new Intl.Segmenter();
const boundaries = new Intl.Segmenter(undefined, { granularity: 'word' });
const lengthOf = (text) => [...graphemes.segment(text)].length;

// timed parts with no space between them are one word; a mark says when the text up to `to` is sung
function wordsOf(line) {
  const words = [];
  let word;
  for (const { text, start, end } of line.words) {
    const part = text.trim();
    if (part) {
      if (!word) words.push((word = { text: '', marks: [] }));
      word.text += part;
      word.marks.push({ start, end, to: word.text.length });
    }
    if (!part || text !== text.trimEnd()) word = undefined;
  }
  return words;
}

// a piece of a row: its text, from the first start of its marks to their last end
const timed = (text, marks) => ({ text, start: marks[0].start, end: marks.at(-1).end });

// the characters from a to b of a word, each mark sharing its time by length
function slice(word, a, b) {
  const text = word.text.slice(a, b).trimEnd();
  const marks = [];
  let from = 0;
  for (const { start, end, to } of word.marks) {
    const low = Math.max(from, a);
    const high = Math.min(to, a + text.length);
    const at = (i) => start + ((end - start) * (i - from)) / (to - from);
    if (low < high) marks.push({ start: at(low), end: at(high) });
    from = to;
  }
  return timed(text, marks);
}

// Japanese and Chinese have no spaces, so a long word is cut where the dictionary says words end
// a lone hiragana is a particle or a verb ending and stays with what it follows
const ENDING = /^\p{sc=Hiragana}$/u;
function cut(word) {
  if (lengthOf(word.text) <= LONG) return [timed(word.text, word.marks)];
  const cuts = [0];
  let size = 0;
  for (const { segment, index, isWordLike } of boundaries.segment(word.text)) {
    const length = lengthOf(segment);
    if (isWordLike && !ENDING.test(segment) && size && size + length > CHUNK) {
      cuts.push(index);
      size = 0;
    }
    size += length;
  }
  return cuts.map((from, i) => slice(word, from, cuts[i + 1]));
}

function extend(row, gap, { text, end }) {
  row.text += gap + text;
  row.end = end;
}

// one row per sung word
export function toRows(lines) {
  const rows = [];
  for (const line of lines) {
    let row;
    for (const word of wordsOf(line)) {
      cut(word).forEach((piece, i) => {
        const { text, start } = piece;
        const silent = !/[\p{L}\p{N}]/u.test(text); // a dash or dots only ever follow a word of their line
        const quick = !i && row && start - row.start < FAST && row.text.length + text.length < 12;
        if (row && (silent || quick)) extend(row, i ? '' : ' ', piece);
        else if (!silent) rows.push((row = piece));
      });
    }
  }
  return rows.sort((a, b) => a.start - b.start); // lines can overlap
}

// 0 to 1 as the stack moves: 0.17 s, no bounce
export function glide(t) {
  const p = Math.min(1, Math.max(0, t / 0.17));
  return p * p * (3 - 2 * p);
}

// the row at the lens centre: the one before the word being sung, so that word lands just under it
// first is the oldest row on stage: alone it takes the centre, and the next word does not move it
export function cameraAt(rows, index, first, t) {
  let camera = Math.max(first, index - 1);
  for (let i = index; i > first + 1 && t - rows[i].start < 0.2; i--) camera -= 1 - glide(t - rows[i].start);
  return camera;
}

const BREAK = 5; // seconds without singing
const LEAD = 1.2; // a break is over this long before the next word: the cover takes 1.4 s to step aside

// nobody sings for a while: before the first row, between rows, after the last
export function quietAt(rows, index, t) {
  const from = rows[index]?.end ?? 0;
  const to = rows[index + 1]?.start ?? Infinity;
  return to - from > BREAK && t >= from + (index < 0 ? 0 : 1.2) && t < to - LEAD;
}

// the first row that may be on stage: the rows before a break are gone once it is over
export function floorAt(rows, t) {
  return Math.max(0, rows.findLastIndex((row, i) => row.start - (rows[i - 1]?.end ?? 0) > BREAK && t >= row.start - LEAD));
}

// position reads jitter: time shown only goes back for a real seek
export const heldAt = (shown, t) => (t < shown && shown - t <= 0.25 ? shown : t);

const ICONS = Object.entries({
  '❤️': 'love heart lover 사랑 사랑하- 사랑해- 사랑한- 사랑할- 사랑했- 마음 심장', '💔': 'broken heartbreak 이별 이별하- 이별해- 헤어져- 헤어지- 헤어진- 헤어질- 헤어졌-', '🔥': 'fire burn flame hot 불꽃 불타- 뜨거-',
  '🌙': 'moon night tonight midnight 달빛 밤 오늘밤 새벽', '☀️': 'sun sunny sunshine sunlight morning sunrise dawn 태양 햇살 햇빛 아침',
  '⭐': 'star stars 별 별빛', '✨': 'shine magic glow 빛 반짝- 빛나-', '💡': 'light lights bright 불빛', '🌧️': 'rain raining rainy 비 비가 비를 비는 비와 빗물 빗소리',
  '💧': 'tear tears cry crying 눈물 울어-', '🌊': 'sea ocean wave waves water 바다 파도 물결', '❄️': 'snow cold ice winter 눈꽃 겨울 차가운- 차가워- 차갑-',
  '🌸': 'flower flowers bloom spring 꽃 꽃잎 봄 봄날', '🌹': 'rose roses 장미', '🍂': 'autumn leaves 가을 낙엽', '🌈': 'rainbow 무지개',
  '☁️': 'cloud clouds sky 하늘 구름', '💨': 'wind breeze breath breathe 바람 숨', '🌍': 'world earth 세상 세계', '🌱': 'grow green seed 초록 새싹',
  '⏳': 'wait waiting 기다려- 기다리- 기다린- 기다릴- 기다렸-', '🕒': 'time hour minute minutes clock 시간 순간', '👀': 'eyes eye see look watch 눈빛 바라봐- 바라보- 바라본- 바라볼- 바라봤- 보여-', '👂': 'hear listen 들려-',
  '👋': 'hello bye goodbye 안녕 안녕하-', '🤝': 'hand hands hold together 손 손잡고- 손잡아- 손잡은- 함께 함께하- 함께해-', '💋': 'kiss kisses lips 입술 키스', '😊': 'smile happy 미소 웃어- 행복 행복하- 행복한- 행복해- 행복할-',
  '💤': 'sleep asleep 잠 잠들-', '💭': 'dream dreams dreaming think mind 꿈 생각 생각하- 생각해- 생각나- 생각난- 기억 기억하- 기억해- 기억나- 기억난-', '🎵': 'song music melody sing singing 노래 노래하- 노래해- 음악 멜로디',
  '💃': 'dance dancing 춤 춤춰- 춤추-', '📞': 'phone call calling 전화', '💌': 'letter message 편지', '🏠': 'home house 집', '🚪': 'door 문', '🪟': 'window 창밖 창문 창가',
  '🚗': 'car drive driving ride 운전', '✈️': 'fly flying plane 날아- 비행', '🏃': 'run running 달려- 뛰어 뛰어가- 뛰어와-',
  '💰': 'money cash rich 돈', '👑': 'king queen crown 왕', '💎': 'diamond diamonds gold 다이아', '🌿': 'perfume scent 향기', '☕': 'coffee tea kettle cup 커피 온기', '🍷': 'wine drink drunk 술',
  '⚡': 'lightning electric power 번개', '💣': 'bomb boom 폭탄', '🎭': 'mask lie lies 거짓말', '🔑': 'key 열쇠', '👻': 'ghost 유령', '😈': 'devil hell 악마', '👼': 'angel heaven 천사 천국', '🔄': 'karma',
}).flatMap(([icon, words]) => words.split(' ').map((word) => [word, icon]));
// a trailing - marks a verb or adjective stem, which takes any ending; a noun takes only a particle
const EXACT = new Map(ICONS.filter(([word]) => !word.endsWith('-')));
const STEMS = ICONS.filter(([word]) => word.endsWith('-')).map(([word, icon]) => [word.slice(0, -1), icon]);
// no 로 or 만: 별로 and 비만 are other words
const PARTICLE = /(이|가|을|를|은|는|에|의|도|과|와|으로|에서|처럼|속에|마다|까지)$/;
// after one syllable the others make other words: 별도, 문의, 문과, 잠가, 집는
const AFTER_ONE = /^(이|은|을|에|에서|처럼|속에|마다|까지)$/;

function nounIcon(word) {
  const noun = word.replace(PARTICLE, '');
  if (noun.length === 1 && (!AFTER_ONE.test(word.slice(1)) || word === '숨은')) return;
  return EXACT.get(noun);
}

export function iconFor(text) {
  for (const word of text.toLowerCase().split(' ')) {
    const bare = word.replace(/[^\p{L}\p{N}]/gu, '');
    const icon = EXACT.get(bare) ?? nounIcon(bare) ?? STEMS.find(([stem]) => bare.startsWith(stem))?.[1];
    if (icon) return icon;
  }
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

// a cover whose outer pixels are close to black can fade into the stage
export function hasDarkEdge(rgba, size) {
  let sum = 0;
  for (let i = 0; i < size; i++) {
    for (const p of [i, (size - 1) * size + i, i * size, i * size + size - 1]) sum += Math.max(...rgba.subarray(p * 4, p * 4 + 3));
  }
  return sum / (size * 4) < 40;
}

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

// the listener's timing for one song, in tenths of a second; title and artist, since a stream's track id can change
export const offsetKey = ({ title, artist }) => `offset:${JSON.stringify([title, artist])}`;

export function parseOffset(stored) {
  const tenths = Number(stored);
  return Number.isInteger(tenths) && Math.abs(tenths) <= 100 ? tenths : 0;
}

export function offsetHint(tenths, everySong) {
  const what = everySong ? '모든 곡 가사' : '가사';
  if (!tenths) return `${what} 시간 원래대로`;
  return `${what} ${(Math.abs(tenths) / 10).toFixed(1)}초 ${tenths > 0 ? '빠르게' : '늦게'}`;
}

const LEVELS = [100, 60, 30]; // percent
export const parseBrightness = (stored) => LEVELS.find((level) => String(level) === stored) ?? 100;
export const nextBrightness = (level) => LEVELS[(LEVELS.indexOf(level) + 1) % LEVELS.length];

const SLOW = 0.5; // words a second: this or less is the calmest light
const FAST_SINGING = 4.5; // words a second: rap; a ballad is near 1, most songs 2 to 3

// 0 to 1: how dense the singing is from 3 s before t to 3 s after
export function paceAt(rows, t) {
  let words = 0;
  for (const { text, start } of rows) {
    if (start >= t - 3 && start < t + 3) words += text.split(' ').length;
  }
  return clamp((words / 6 - SLOW) / (FAST_SINGING - SLOW), 0, 1);
}

// seconds: a long rest keeps the sharp cover the normal sight
export const COVER = { rest: 12, open: 7, drift: 16, close: 7 };
export const ease = (x) => {
  const u = clamp(x, 0, 1);
  return u * u * u * (u * (u * 6 - 15) + 10);
};

// 0 is the plain cover, 1 is fully drifting
export function apartAt(t) {
  const { rest, open, drift, close } = COVER;
  const u = (t % (rest + open + drift + close)) - rest;
  return u < open + drift ? ease(u / open) : 1 - ease((u - open - drift) / close);
}

const SHARP = /hip.?hop|\brap\b|rock|metal|punk|electronic|dance|house|techno|힙합|랩|록|메탈|일렉|댄스/i;
const SOFT = /classical|jazz|soul|r&b|ballad|acoustic|folk|country|soundtrack|클래식|재즈|소울|발라드|어쿠스틱|포크/i;

// 0 for sharp corners, 1 for round ones: how fast the song is sung, and a nudge from its genre
export function roundnessOf(rows, genre = '') {
  let sung = 0; // Korean characters; about three Latin letters take as long as one
  let seconds = 0;
  rows.forEach(({ text, start, end }, i) => {
    const letters = text.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
    const whole = text.match(/[\p{sc=Hangul}\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]/gu)?.length ?? 0;
    sung += whole + (letters - whole) * 0.36;
    seconds += Math.min((rows[i + 1]?.start ?? end) - start, 2); // not the rests
  });
  const nudge = SHARP.test(genre) ? 0.25 : SOFT.test(genre) ? -0.25 : 0;
  // most songs are sung at 2 to 3.8 a second, half of them under 2.7
  return (1 - clamp((sung / seconds - 1.8) / 1.4 + nudge, 0, 1)) ** 2;
}

// drawn in style.css under the same names
export const SHAPES = { plain: '기본', bolt: '번개', burst: '폭발', crown: '왕관', teeth: '톱니', cloud: '구름', ticket: '티켓', slant: '기울임', bevel: '깎임', scoop: '오목' };

// everything the user can change on the stage; without a unit or options it is a color
export const LOOK = [
  { group: '테두리 빛', key: 'light', label: '밝기', unit: '%', min: 0, max: 100, usual: 100 },
  { key: 'reach', label: '번짐', unit: '%', min: 0, max: 200, usual: 100 },
  { key: 'line', label: '선 굵기', unit: '%', min: 0, max: 400, usual: 100 },
  { key: 'speed', label: '속도', unit: '%', min: 0, max: 300, usual: 100 },
  { key: 'light1', label: '색 1' },
  { key: 'light2', label: '색 2' },
  { group: '가사', key: 'now', label: '부르는 단어 색' },
  { key: 'past', label: '지나간 단어 색' },
  { key: 'words', label: '글자 불투명도', unit: '%', min: 10, max: 100, usual: 100 },
  { key: 'size', label: '글자 크기', unit: '%', min: 50, max: 120, usual: 100 },
  { group: '가사 상자', key: 'shape', label: '상자 모양', options: SHAPES },
  { key: 'plate', label: '상자 색' },
  { key: 'plates', label: '상자 불투명도', unit: '%', min: 0, max: 100, usual: 100 },
  { key: 'corner', label: '모서리 곡률', unit: '%', min: 0, max: 100, usual: 0 },
];

// the saved look, without anything unknown or out of range
export function parseLook(stored) {
  let saved;
  try {
    saved = JSON.parse(stored) ?? {};
  } catch {
    return {};
  }
  const good = ({ key, unit, options, min, max }) => {
    if (options) return Object.hasOwn(options, saved[key]);
    return unit ? Number.isFinite(saved[key]) && saved[key] >= min && saved[key] <= max : /^#[0-9a-f]{6}$/.test(saved[key]);
  };
  return Object.fromEntries(LOOK.filter(good).map(({ key }) => [key, saved[key]]));
}
