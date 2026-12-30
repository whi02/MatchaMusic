import { apartAt, COVER, ease } from './logic.js';

const stage = document.getElementById('stage');
const art = document.getElementById('art');
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const GRID = 240; // points along one side of the cover
const REACH = 1.8; // the canvas side, in cover sides
const MAX = 1400; // drawing buffer side, so that 4K stays cheap
const START = COVER.rest - 4; // the first rest is short, or most breaks would end before the cover moves
const LEAVE = 0.6; // seconds to gather when singing is about to start

// p is a point's home on the cover, -1..1 with y up; all motion is a function of time and apart
const VERTEX = `
precision highp float;
attribute vec2 p;
uniform sampler2D cover;
uniform float time, apart, size, radius, dark, roof;
varying vec4 color;
float hash(vec2 v) { return fract(sin(dot(v, vec2(127.1, 311.7))) * 43758.5453); }
void main() {
  float h = hash(p), k = hash(p.yx + 7.0);
  // the cover lets go in slow patches, not all at once
  float wave = 0.5 + 0.25 * (sin(2.3 * p.x + 1.7 * p.y + time * 0.11) + sin(3.1 * p.y - 1.3 * p.x - time * 0.07));
  float gone = smoothstep(0.0, 1.0, (apart * 1.7 - wave * 0.6 - h * 0.1));
  // most grains close ranks into strands, the rest stay loose dust
  vec2 q = p;
  q.y -= step(k, 0.72) * 0.85 * sin(q.y * 17.0 + 2.2 * sin(1.9 * q.x + time * 0.09)) / 17.0;
  // shears in turn keep the area, so the current bends the strands without piling them up
  float far = 0.82 + 0.36 * h; // each grain travels its own distance, which blurs the outline
  q.x += far * 0.24 * sin(2.1 * q.y + time * 0.23);
  q.y += far * 0.17 * sin(2.6 * q.x - time * 0.19);
  q.x += far * 0.13 * sin(4.3 * q.y - time * 0.31 + 2.0);
  q.y += far * 0.10 * sin(4.9 * q.x + time * 0.27 + 4.0);
  q.x += far * 0.04 * sin(9.0 * q.y + time * 0.41);
  q.y += far * 0.03 * sin(8.0 * q.x - time * 0.37);
  q += (0.02 + 0.11 * k * k * k) * vec2(sin(time * (0.2 + 0.3 * h) + k * 40.0), cos(time * (0.17 + 0.3 * k) + h * 40.0));
  // wider than tall: there is room at the sides, not above or below
  q *= vec2(1.06, 0.84);
  q = mix(p, q, gone);

  vec3 rgb = texture2D(cover, vec2(p.x, -p.y) * 0.5 + 0.5).rgb;
  // the same rounded corners and dark-edge mask as the img
  vec2 corner = max(abs(p) - 1.0 + radius, 0.0);
  float a = step(length(corner), radius);
  vec2 edge = clamp((1.0 - abs(p)) / 0.24, 0.0, 1.0);
  a *= mix(1.0, edge.x * edge.y, dark);

  // small bright motes over soft grains, and a few wide faint halos
  float mote = step(0.955, h), halo = step(0.994, k);
  float glint = 0.5 + 0.5 * sin(time * (0.5 + k) + h * 400.0);
  float thin = smoothstep(0.55, 1.0, max(abs(p.x), abs(p.y))); // a feathered rim
  float lit = 0.34 + 0.2 * k + mote * glint * 0.75;
  float loose = gone * gone; // grains thin out late, so the parting cover does not look like noise
  a *= mix(1.0, mix(lit * (1.0 - 0.6 * thin), 0.07, halo), loose);
  // gone before the canvas edge, the top of the screen and the title below
  float away = (1.0 - smoothstep(1.25, ${(REACH - 0.1).toFixed(2)}, abs(q.x)))
    * (1.0 - smoothstep(min(roof, 1.6) - 0.28, min(roof, 1.6), q.y)) * (1.0 - smoothstep(0.86, 1.09, -q.y));
  a *= mix(1.0, away, smoothstep(0.0, 0.3, apart)) * smoothstep(0.0, 0.08, apart);

  rgb *= 1.0 + gone * (0.18 + mote * glint * 0.5);
  // less alpha than colour turns paint into light
  color = vec4(rgb * a, a * (1.0 - 0.7 * gone));
  gl_Position = vec4(q / ${REACH.toFixed(2)}, 0.0, 1.0);
  gl_PointSize = size * mix(1.9, mix(1.5 + 0.9 * k * k + mote * 0.8, 9.0, halo), loose);
}`;
const FRAGMENT = `
precision mediump float;
varying vec4 color;
void main() {
  vec2 d = gl_PointCoord * 2.0 - 1.0;
  gl_FragColor = color * (1.0 - smoothstep(0.15, 1.0, dot(d, d)));
}`;

const canvas = Object.assign(document.createElement('canvas'), { id: 'cover', hidden: true });
canvas.ariaHidden = 'true';
art.after(canvas);
const gl = canvas.getContext('webgl', { antialias: false, depth: false, stencil: false, powerPreference: 'low-power' });

let uniforms; // set while the program is usable
let loaded; // the src whose picture is in the texture
let clock = START; // seconds into the cycle
let since; // when the clock last started; undefined while it stands
let apart = 0;
let leaving; // { from, at } while gathering for the words
let frame;
let timer;
let drawn = 0;

function build() {
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return; // the plain cover stays
  gl.useProgram(program);
  const points = new Float32Array(GRID * GRID * 2);
  for (let i = 0; i < GRID * GRID; i++) {
    points[2 * i] = (((i % GRID) + 0.5) / GRID) * 2 - 1;
    points[2 * i + 1] = ((Math.floor(i / GRID) + 0.5) / GRID) * 2 - 1;
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, points, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  for (const axis of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, axis, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  uniforms = Object.fromEntries(['time', 'apart', 'size', 'radius', 'dark', 'roof'].map((name) => [name, gl.getUniformLocation(program, name)]));
}

// the middle square, as object-fit: cover shows it
function upload() {
  const context = Object.assign(document.createElement('canvas'), { width: 256, height: 256 }).getContext('2d');
  const { naturalWidth: w, naturalHeight: h } = art;
  const side = Math.min(w, h);
  context.drawImage(art, (w - side) / 2, (h - side) / 2, side, side, 0, 0, 256, 256);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, context.canvas);
  loaded = art.src;
}

function plain() {
  clock = START;
  apart = 0;
  leaving = undefined;
  canvas.hidden = true;
  art.style.filter = '';
}

function draw() {
  canvas.hidden = !apart;
  // filter, not opacity: the paused dimming of the img still applies
  art.style.filter = apart ? `opacity(${1 - ease((apart - 0.04) / 0.4)})` : '';
  if (!apart) return;
  const side = art.offsetWidth;
  const css = side * REACH;
  const pixels = Math.min(MAX, Math.round(css * devicePixelRatio));
  if (canvas.width !== pixels) canvas.width = canvas.height = pixels;
  // beside the img in the same box, so the move aside carries both; breathe is copied
  Object.assign(canvas.style, {
    width: `${css}px`,
    height: `${css}px`,
    left: `${art.offsetLeft - (css - side) / 2}px`,
    top: `${art.offsetTop - (css - side) / 2}px`,
    transform: getComputedStyle(art).transform,
  });
  gl.viewport(0, 0, pixels, pixels);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.uniform1f(uniforms.time, clock);
  gl.uniform1f(uniforms.apart, apart);
  gl.uniform1f(uniforms.size, pixels / REACH / GRID);
  gl.uniform1f(uniforms.radius, (2 * parseFloat(getComputedStyle(art).borderTopLeftRadius)) / side);
  gl.uniform1f(uniforms.dark, art.classList.contains('dark') ? 1 : 0);
  gl.uniform1f(uniforms.roof, (2 * art.offsetTop) / side + 1);
  gl.drawArrays(gl.POINTS, 0, GRID * GRID);
}

function tick() {
  const now = performance.now();
  if (leaving) {
    const left = (now - leaving.at) / (1000 * LEAVE);
    apart = leaving.from * (1 - ease(left));
    clock += 1 / 60;
    if (left >= 1) return plain();
  } else {
    clock += (now - since) / 1000;
    since = now;
    apart = apartAt(clock);
  }
  // half the frame rate is enough for a slow current, and halves the cost
  if (leaving || !apart || now - drawn > 30) {
    drawn = now;
    draw();
  }
  schedule();
}

// while the cover rests there are no frames, only one timer
function schedule() {
  const u = clock % (COVER.rest + COVER.open + COVER.drift + COVER.close);
  if (!leaving && !apart && u < COVER.rest) timer = setTimeout(tick, (COVER.rest - u) * 1000 + 20);
  else frame = requestAnimationFrame(tick);
}

function sync() {
  cancelAnimationFrame(frame);
  clearTimeout(timer);
  const now = performance.now();
  if (since !== undefined) clock += (now - since) / 1000;
  since = undefined;

  const ready = !art.hidden && art.getAttribute('src') && art.naturalWidth;
  if (!ready || calm.matches || !uniforms || gl.isContextLost()) {
    if (!ready) loaded = undefined;
    return plain();
  }
  if (loaded !== art.src) {
    plain();
    upload();
  }
  const moving = document.body.dataset.status === 'playing' && !stage.inert && !document.hidden;
  if (!stage.classList.contains('quiet')) {
    if (!apart || !moving) return plain();
    leaving ??= { from: apart, at: now };
    return schedule();
  }
  if (leaving) plain();
  if (!moving) return; // frozen as it is
  since = now;
  schedule();
}

if (gl) {
  build();
  const watch = new MutationObserver(sync);
  watch.observe(stage, { attributeFilter: ['class', 'inert'] });
  watch.observe(document.body, { attributeFilter: ['data-status'] });
  watch.observe(art, { attributeFilter: ['src', 'hidden'] });
  calm.addEventListener('change', sync);
  document.addEventListener('visibilitychange', sync);
  // a new size clears the buffer, and a paused picture has no next frame
  addEventListener('resize', () => apart && draw());
  canvas.addEventListener('webglcontextlost', (event) => {
    event.preventDefault();
    uniforms = loaded = undefined;
    sync();
  });
  canvas.addEventListener('webglcontextrestored', () => {
    build();
    sync();
  });
  sync();
}
