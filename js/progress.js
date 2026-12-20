// Practice progress: best score at each speed per section, and the bars
// missed most (older misses fade by a fifth with every run).

const FADE = 0.8;

export function emptyProgress() {
  return { sections: {}, bars: {}, runs: 0 };
}

export function recordRun(p, { section, speed, result }) {
  const next = {
    sections: Object.fromEntries(Object.entries(p.sections).map(([k, v]) => [k, v.map((x) => ({ ...x }))])),
    bars: {},
    runs: p.runs + 1,
  };
  for (const [bar, misses] of Object.entries(p.bars)) next.bars[bar] = misses * FADE;
  for (const [bar, s] of result.bars) next.bars[bar] = (next.bars[bar] || 0) + s.misses + s.wrong;

  if (section && speed !== null && speed !== undefined) {
    const list = next.sections[section] || (next.sections[section] = []);
    const same = list.find((x) => x.speed === speed);
    if (!same) list.push({ speed, accuracy: result.accuracy });
    else if (result.accuracy > same.accuracy) same.accuracy = result.accuracy;
    list.sort((a, b) => a.speed - b.speed);
  }
  return next;
}

// The bars to work on, most missed first. Seed bars (marked on the sheet)
// count as 1 miss until they have been played.
export function troubleSpots(p, seed = [], n = 5) {
  const spots = Object.entries(p.bars)
    .map(([bar, misses]) => ({ bar: Number(bar), misses }))
    .filter((s) => s.misses > 0.05);
  for (const bar of seed) if (!(String(bar) in p.bars)) spots.push({ bar, misses: 1 });
  return spots.sort((a, b) => b.misses - a.misses || a.bar - b.bar).slice(0, n);
}

// The fastest speed played at 90% or better, else the most accurate run.
export function bestFor(p, section) {
  const list = p.sections[section];
  if (!list || !list.length) return null;
  const good = list.filter((x) => x.accuracy >= 0.9);
  const pick = good.length
    ? good.reduce((a, b) => (b.speed > a.speed ? b : a))
    : list.reduce((a, b) => (b.accuracy > a.accuracy ? b : a));
  return { speed: pick.speed, accuracy: pick.accuracy };
}
