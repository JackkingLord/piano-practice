// Works out which notes explain the new sound after a key strike: the new
// energy (after minus before) on a log-frequency axis is fitted with piano
// note templates by non-negative least squares.

const PER_SEMI = 3;
const LOW = 21;
const HIGH = 136;
export const NBINS = (HIGH - LOW) * PER_SEMI + 1;
const SIGMA = 0.55;
const ITERATIONS = 80;
// Old notes fade a little between the two windows, so only 80% of the
// energy before the strike is taken away.
const DECAY = 0.8;
const PREFER_PENALTY = 0.2;
const MIN_RISE = 1.4;
const CONFIRM_RISE = 1.5;

const BINS_PER_LN = (12 * PER_SEMI) / Math.LN2;
const freqOf = (p) => 440 * 2 ** ((p - 69) / 12);
const binOf = (f) => (69 + 12 * Math.log2(f / 440) - LOW) * PER_SEMI;

const maps = new Map();
function logMap(sampleRate, nfft) {
  const key = `${sampleRate}/${nfft}`;
  let map = maps.get(key);
  if (map) return map;
  const df = sampleRate / nfft;
  map = [];
  for (let b = 0; b < NBINS; b++) {
    const fc = freqOf(LOW + b / PER_SEMI);
    const kLo = Math.ceil((fc * 2 ** (-1 / 72)) / df);
    const kHi = Math.floor((fc * 2 ** (1 / 72)) / df);
    if (kLo <= kHi) map.push({ kLo, kHi, k0: -1, frac: 0 });
    else map.push({ kLo: 0, kHi: -1, k0: Math.floor(fc / df), frac: fc / df - Math.floor(fc / df) });
  }
  maps.set(key, map);
  return map;
}

// Magnitudes on thirds of a semitone from MIDI 21 to 136.
export function logBands(mag, sampleRate, nfft) {
  const map = logMap(sampleRate, nfft);
  const out = new Float32Array(NBINS);
  for (let b = 0; b < NBINS; b++) {
    const m = map[b];
    let v = 0;
    if (m.k0 < 0) {
      for (let k = m.kLo; k <= m.kHi && k < mag.length; k++) if (mag[k] > v) v = mag[k];
    } else if (m.k0 + 1 < mag.length) {
      v = mag[m.k0] * (1 - m.frac) + mag[m.k0 + 1] * m.frac;
    }
    out[b] = v;
  }
  return out;
}

const partials = new Map();
// Log-axis bins of a note's partials (below 9 kHz, at most 12).
function partialBins(m) {
  let list = partials.get(m);
  if (list) return list;
  list = [];
  const f0 = freqOf(m);
  const B = m > 60 ? 4e-4 * 2 ** ((m - 60) / 30) : 4e-4;
  for (let h = 1; h <= Math.min(12, Math.floor(9000 / f0)); h++) {
    const j = Math.round(binOf(h * f0 * Math.sqrt(1 + B * h * h)));
    if (j >= 1 && j < NBINS - 1) list.push(j);
  }
  partials.set(m, list);
  return list;
}

// A note's template on the log axis. Each partial is a bump as wide as the
// analysis window blurs it (wide for low partials in short windows).
const templates = new Map();
export function template(m, resolutionHz = 0) {
  const key = `${m}/${Math.round(resolutionHz * 4)}`;
  let t = templates.get(key);
  if (t) return t;
  t = new Float32Array(NBINS);
  const f0 = freqOf(m);
  const B = m > 60 ? 4e-4 * 2 ** ((m - 60) / 30) : 4e-4;
  const H = Math.min(12, Math.floor(9000 / f0));
  for (let h = 1; h <= H; h++) {
    const f = h * f0 * Math.sqrt(1 + B * h * h);
    const b = binOf(f);
    if (b > NBINS - 1) break;
    let a = h ** -0.9;
    if (h === 1) a *= m < 45 ? 0.35 : m < 52 ? 0.6 : 1;
    const sigma = Math.max(SIGMA, ((1.2 * resolutionHz) / f) * BINS_PER_LN);
    const from = Math.max(0, Math.floor(b - 3 * sigma));
    const to = Math.min(NBINS - 1, Math.ceil(b + 3 * sigma));
    for (let j = from; j <= to; j++) t[j] += a * Math.exp(-0.5 * ((j - b) / sigma) ** 2);
  }
  let norm = 0;
  for (const v of t) norm += v * v;
  norm = Math.sqrt(norm) || 1;
  for (let j = 0; j < NBINS; j++) t[j] /= norm;
  templates.set(key, t);
  return t;
}

// after/before: magnitude spectra of equal windows of `len` samples just
// after and just before the strike. The new sound is taken as the energy that
// was added (after² − before²), which holds up when a ringing key is struck
// again and the old and new vibrations partly cancel.
// prefer: the notes the coach expects; other candidates pay a small penalty,
// so an expected note wins a close call (such as its own octave) but a clearly
// different wrong note still shows.
export function noteEvidence(after, before, sampleRate, nfft, candidates, len = nfft, prefer = null) {
  const a = logBands(after, sampleRate, nfft);
  const b = before ? logBands(before, sampleRate, nfft) : null;
  const x = new Float32Array(NBINS);
  let xx = 0;
  for (let j = 0; j < NBINS; j++) {
    const added = a[j] * a[j] - (b ? DECAY * b[j] * b[j] : 0);
    x[j] = added > 0 ? Math.sqrt(Math.sqrt(added)) : 0;
    xx += x[j] * x[j];
  }
  const acts = new Map();
  if (xx === 0 || !candidates.length) return { acts, fit: 0, energy: 0, flatness: 1, confirm: [] };

  // How noise-like the added sound is (1 = flat like a click, near 0 = a few
  // sharp partials like a struck string), over 150 Hz to 4 kHz.
  let logSum = 0;
  let sum = 0;
  let count = 0;
  for (let j = Math.round(binOf(150)); j <= Math.round(binOf(4000)); j++) {
    const v = x[j] * x[j] + 1e-9;
    logSum += Math.log(v);
    sum += v;
    count++;
  }
  const flatness = Math.exp(logSum / count) / (sum / count);

  const C = candidates.length;
  const resolution = sampleRate / len;
  const T = candidates.map((m) => template(m, resolution));
  const tx = new Float64Array(C);
  const tt = new Float64Array(C * C);
  for (let i = 0; i < C; i++) {
    let s = 0;
    for (let j = 0; j < NBINS; j++) s += T[i][j] * x[j];
    tx[i] = s;
    for (let k = 0; k <= i; k++) {
      let d = 0;
      const ti = T[i];
      const tk = T[k];
      for (let j = 0; j < NBINS; j++) d += ti[j] * tk[j];
      tt[i * C + k] = d;
      tt[k * C + i] = d;
    }
  }
  const penalty = prefer ? PREFER_PENALTY * Math.sqrt(xx) : 0;
  const lam = candidates.map((m) => (prefer && !prefer.includes(m) ? penalty : 0));
  const g = Float64Array.from(tx, (v) => Math.max(v, 1e-9));
  for (let it = 0; it < ITERATIONS; it++) {
    for (let i = 0; i < C; i++) {
      let den = 1e-12 + lam[i];
      for (let k = 0; k < C; k++) den += tt[i * C + k] * g[k];
      g[i] *= tx[i] / den;
    }
  }
  let gtx = 0;
  let gttg = 0;
  for (let i = 0; i < C; i++) {
    gtx += g[i] * tx[i];
    let row = 0;
    for (let k = 0; k < C; k++) row += tt[i * C + k] * g[k];
    gttg += g[i] * row;
  }
  const fit = 1 - Math.max(0, xx - 2 * gtx + gttg) / xx;

  let top = Math.max(...g);
  const act = (i) => (top > 0 ? g[i] / top : 0);
  // A note only counts as newly played if its own partials jumped: count the
  // strong partials whose energy rose. A note that was already ringing has
  // almost none; a fresh or re-struck note has a third or more, even when a
  // re-strike cancels some partials of the old vibration.
  const rise = (m) => {
    const peaks = partialBins(m).map((j) => {
      const pa = Math.max(a[j - 1] || 0, a[j], a[j + 1] || 0);
      const pb = Math.max(b[j - 1] || 0, b[j], b[j + 1] || 0);
      return [pa * pa, pb * pb];
    });
    const strongest = Math.max(...peaks.map(([pa]) => pa));
    let considered = 0;
    let rose = 0;
    let lowestRose = null;
    for (const [pa, pb] of peaks) {
      if (pa < 0.1 * strongest) continue;
      considered++;
      const up = pa > MIN_RISE * pb;
      if (up) rose++;
      if (lowestRose === null) lowestRose = up;
    }
    return { considered, rose, lowestRose };
  };
  if (b) {
    candidates.forEach((m, i) => {
      if (act(i) < 0.25) return;
      const r = rise(m);
      if (r.rose < Math.max(1, Math.ceil(0.34 * r.considered))) g[i] = 0;
    });
  }
  // An expected note that lost the fit to a neighbour (a re-strike under the
  // pedal, the top of an octave) is reported as a weak confirmation when its
  // own energy rose by half, its lowest strong partial jumped and at least
  // half of its strong partials jumped. The coach decides what that is worth.
  const confirm = [];
  if (b && prefer) {
    candidates.forEach((m, i) => {
      if (!prefer.includes(m) || act(i) >= 0.3) return;
      const r = rise(m);
      if (!(r.considered >= 2 && r.lowestRose && r.rose >= Math.ceil(0.5 * r.considered))) return;
      const t = T[i];
      let ea = 0;
      let eb = 0;
      for (let j = 0; j < NBINS; j++) {
        if (t[j] < 0.02) continue;
        ea += t[j] * a[j] * a[j];
        eb += t[j] * b[j] * b[j];
      }
      if (ea >= CONFIRM_RISE * eb) confirm.push(m);
    });
  }
  // The octave, octave-and-fifth and two octaves above an expected note are
  // its own partials: while the expected note is there, they are not notes.
  if (prefer) {
    const index = new Map(candidates.map((m, i) => [m, i]));
    for (const m of prefer) {
      const i = index.get(m);
      if (i === undefined || act(i) < 0.25) continue;
      for (const up of [12, 19, 24]) {
        const k = index.get(m + up);
        if (k !== undefined && !prefer.includes(m + up)) g[k] = 0;
      }
    }
  }
  top = Math.max(...g);
  candidates.forEach((m, i) => acts.set(m, act(i)));
  return { acts, fit, energy: Math.sqrt(xx), flatness, confirm };
}
