// Finds key strikes in a stream of samples: the log spectrum jumps up at a
// strike (spectral flux). Feed it one hop of samples at a time.

import { magSpectrum } from "../fft.js";

const GAMMA = 1000;
const DELTA = 0.06;
const MIN_GAP = 0.04;

export function createOnsetDetector({ sampleRate, hop = 512, win = 2048 }) {
  const frame = new Float32Array(win);
  const lo = Math.max(1, Math.floor((60 * win) / sampleRate));
  const hi = Math.min(win / 2 - 1, Math.ceil((6000 * win) / sampleRate));
  let prev = null;
  let floor = 0.0003;
  let received = 0;
  let lastOnset = -Infinity;
  const recent = []; // last frames: { flux, rms, end }
  const history = []; // flux values of frames already judged

  const median = (arr) => {
    if (!arr.length) return 0;
    const s = [...arr].sort((a, b) => a - b);
    return s[s.length >> 1];
  };

  return {
    setFloor(rms) {
      floor = Math.max(1e-5, rms);
    },
    push(samples) {
      frame.copyWithin(0, samples.length);
      frame.set(samples, win - samples.length);
      received += samples.length;
      const mag = magSpectrum(frame, 0, win, win);
      const log = new Float32Array(hi - lo);
      for (let k = lo; k < hi; k++) log[k - lo] = Math.log1p(GAMMA * mag[k]);
      let flux = 0;
      if (prev) {
        for (let k = 0; k < log.length; k++) {
          const d = log[k] - prev[k];
          if (d > 0) flux += d;
        }
        flux /= log.length;
      }
      prev = log;
      let sq = 0;
      for (let i = 0; i < win; i++) sq += frame[i] * frame[i];
      recent.push({ flux, rms: Math.sqrt(sq / win), end: received });
      if (recent.length < 5) return null;
      if (recent.length > 5) recent.shift();

      const c = recent[2];
      const threshold = median(history.slice(-20)) * 1.5 + DELTA;
      history.push(c.flux);
      if (history.length > 40) history.shift();
      const isPeak = c.flux > recent[0].flux && c.flux > recent[1].flux && c.flux >= recent[3].flux && c.flux >= recent[4].flux;
      if (!isPeak || c.flux < threshold || c.rms < 3 * floor) return null;
      const sample = c.end - win / 2;
      if ((sample - lastOnset) / sampleRate < MIN_GAP) return null;
      lastOnset = sample;
      return { sample, strength: c.flux };
    },
  };
}
