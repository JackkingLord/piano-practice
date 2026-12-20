// The ear: takes microphone samples, finds key strikes and says which notes
// were just played. It only weighs the notes the coach expects plus their
// near misses, so it can name a wrong note without guessing from all 88.

import { createOnsetDetector } from "./onsets.js";
import { magSpectrum } from "../fft.js";
import { noteEvidence } from "./notes.js";

const HOP = 512;
const WIN = 2048;
const NFFT = 8192;
const ALL = Array.from({ length: 88 }, (_, i) => 21 + i);

export function expandCandidates(list) {
  if (!list || !list.length) return ALL;
  const lo = Math.max(21, Math.min(...list) - 5);
  const hi = Math.min(108, Math.max(...list) + 13);
  const set = new Set();
  for (let m = lo; m <= hi; m++) set.add(m);
  for (const m of list) if (m - 12 >= 21) set.add(m - 12);
  return [...set].sort((a, b) => a - b);
}

const MAX_FLATNESS = 0.5;

export function createEar({ sampleRate, candidates, debug = null }) {
  const sr = sampleRate;
  const det = createOnsetDetector({ sampleRate: sr, hop: HOP, win: WIN });
  const size = Math.ceil(3 * sr);
  const ring = new Float32Array(size);
  let total = 0;
  let carry = new Float32Array(0);
  const pending = [];
  let level = 0;

  const copy = (start, len) => {
    const out = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      const at = start + i;
      if (at >= 0 && at < total && at >= total - size) out[i] = ring[at % size];
    }
    return out;
  };

  const evaluate = (p, end) => {
    const start = p - Math.round(0.003 * sr);
    let len = Math.max(Math.round(0.04 * sr), end - start);
    len = Math.min(NFFT, Math.round(len / 256) * 256);
    const after = magSpectrum(copy(start, len), 0, len, NFFT);
    const bStart = p - Math.round(0.01 * sr) - len;
    const before = bStart >= total - size && bStart >= 0 ? magSpectrum(copy(bStart, len), 0, len, NFFT) : null;
    const want = candidates();
    const ev = noteEvidence(after, before, sr, NFFT, expandCandidates(want), len, want && want.length ? want : null);
    if (debug) debug({ time: p / sr, fit: ev.fit, flatness: ev.flatness, energy: ev.energy, top: [...ev.acts].sort((a, b) => b[1] - a[1]).slice(0, 4) });
    if (ev.fit < 0.4 || ev.flatness > MAX_FLATNESS) return null;
    const notes = [...ev.acts]
      .filter(([, s]) => s >= 0.2)
      .sort((a, b) => b[1] - a[1])
      .map(([midi, s]) => ({ midi, s }));
    if (!notes.length) return null;
    const confirm = ev.confirm.filter((m) => !notes.some((n) => n.midi === m));
    return { time: p / sr, notes, confirm, fit: ev.fit, energy: ev.energy };
  };

  return {
    get level() {
      return level;
    },
    setFloor(rms) {
      det.setFloor(rms);
    },
    push(x) {
      let sq = 0;
      for (let i = 0; i < x.length; i++) {
        ring[(total + i) % size] = x[i];
        sq += x[i] * x[i];
      }
      total += x.length;
      level = Math.sqrt(sq / Math.max(1, x.length));

      const feed = new Float32Array(carry.length + x.length);
      feed.set(carry);
      feed.set(x, carry.length);
      let i = 0;
      for (; i + HOP <= feed.length; i += HOP) {
        const o = det.push(feed.subarray(i, i + HOP));
        if (o) pending.push(o.sample);
      }
      carry = feed.slice(i);

      const out = [];
      while (pending.length) {
        const p = pending[0];
        const due = p + Math.round(0.12 * sr);
        const next = pending[1];
        let end;
        if (next !== undefined && next - Math.round(0.005 * sr) < due) end = next - Math.round(0.005 * sr);
        else if (total >= due + WIN + HOP) end = due;
        else break;
        pending.shift();
        const heard = evaluate(p, end);
        if (heard) out.push(heard);
      }
      return out;
    },
  };
}
