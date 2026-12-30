import { LOOK, parseLook } from './logic.js';

const panel = document.getElementById('look');

function stored() {
  try {
    return localStorage.getItem('look');
  } catch {
    return null; // storage can be blocked
  }
}

export const look = parseLook(stored()); // only what the user changed; the rest is automatic

// builds the panel; automatic() gives the values in use now, changed() redraws the stage.
// returns a function that shows the automatic values again after a song change
export function buildLook(automatic, changed) {
  const rows = [];

  function apply() {
    for (const { key, unit } of LOOK) {
      const value = unit ? look[key] / 100 : look[key];
      if (key in look) document.documentElement.style.setProperty(`--look-${key}`, value);
      else document.documentElement.style.removeProperty(`--look-${key}`);
    }
  }

  function refresh() {
    const now = automatic();
    for (const { key, unit, usual, input, output, auto } of rows) {
      input.value = look[key] ?? now[key] ?? usual;
      output.textContent = unit ? `${input.value}${unit}` : '';
      auto.disabled = !(key in look);
    }
  }

  function update() {
    try {
      if (Object.keys(look).length) localStorage.setItem('look', JSON.stringify(look));
      else localStorage.removeItem('look');
    } catch {} // blocked: the look lasts until the page is closed
    apply();
    refresh();
    changed();
  }

  for (const setting of LOOK) {
    const { key, group, label, unit, min, max } = setting;
    if (group) panel.append(Object.assign(document.createElement('h3'), { textContent: group }));
    const row = Object.assign(document.createElement('div'), { className: 'setting' });
    const name = Object.assign(document.createElement('label'), { htmlFor: `look-${key}`, textContent: label });
    const input = Object.assign(document.createElement('input'), { id: `look-${key}`, type: unit ? 'range' : 'color' });
    if (unit) Object.assign(input, { min, max, step: 5 });
    const output = document.createElement('output');
    const auto = Object.assign(document.createElement('button'), { type: 'button', textContent: '자동', ariaLabel: `${label} 자동으로` });
    input.oninput = () => {
      look[key] = unit ? Number(input.value) : input.value;
      update();
    };
    auto.onclick = () => {
      delete look[key];
      input.focus(); // the button is about to be disabled, and would drop the focus
      update();
    };
    row.append(name, input, output, auto);
    panel.append(row);
    rows.push({ ...setting, input, output, auto });
  }

  const reset = Object.assign(document.createElement('button'), { type: 'button', className: 'reset', textContent: '모두 처음으로' });
  reset.onclick = () => {
    for (const key of Object.keys(look)) delete look[key];
    update();
  };
  panel.append(reset);
  apply();
  refresh();
  return refresh;
}
