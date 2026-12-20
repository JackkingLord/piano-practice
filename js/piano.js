// The Listen sound: a piano synthesised in the browser (no sample files).
// Each pitch is rendered once into a buffer; notes ring on like the pedal is
// down until the next left-hand note.

import { secondsAt, tickAt } from "./timeline.js";

function renderNote(ctx, midi) {
  const sr = ctx.sampleRate;
  const n = Math.ceil(2.6 * sr);
  const buf = ctx.createBuffer(1, n, sr);
  const x = buf.getChannelData(0);
  const f0 = 440 * 2 ** ((midi - 69) / 12);
  const B = midi > 60 ? 3e-4 * 2 ** ((midi - 60) / 20) : 3e-4;
  const tau = midi < 40 ? 4.5 : midi < 60 ? 3 : midi < 80 ? 1.8 : 1.1;
  const H = Math.min(14, Math.floor(10000 / f0));
  const attack = Math.round(0.004 * sr);
  for (let h = 1; h <= H; h++) {
    const fh = h * f0 * Math.sqrt(1 + B * h * h);
    if (fh > sr * 0.45) break;
    let a = h ** -1.25;
    if (h === 1 && midi < 48) a *= 0.6;
    const th = tau / (1 + 0.15 * (h - 1));
    for (const detune of [-0.0004, 0.0004]) {
      const w = (2 * Math.PI * fh * (1 + detune)) / sr;
      const c = Math.cos(w);
      const s = Math.sin(w);
      let re = 1;
      let im = 0;
      let e1 = 0.35 * a;
      let e2 = 0.15 * a;
      const d1 = Math.exp(-1 / (th * 0.3 * sr));
      const d2 = Math.exp(-1 / (th * sr));
      for (let i = 0; i < n; i++) {
        x[i] += (e1 + e2) * im * (i < attack ? i / attack : 1);
        const r = re * c - im * s;
        im = re * s + im * c;
        re = r;
        e1 *= d1;
        e2 *= d2;
      }
    }
  }
  // A soft thump from the hammer.
  let lp = 0;
  const hammer = Math.round(0.006 * sr);
  for (let i = 0; i < hammer; i++) {
    lp += 0.2 * (Math.random() * 2 - 1 - lp);
    x[i] += 0.15 * lp * (1 - i / hammer);
  }
  let peak = 0;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(x[i]));
  for (let i = 0; i < n; i++) x[i] /= peak || 1;
  return buf;
}

function roomImpulse(ctx, seconds) {
  const sr = ctx.sampleRate;
  const channels = Math.min(2, ctx.destination.channelCount || 1);
  const n = Math.ceil(seconds * sr);
  const ir = ctx.createBuffer(channels, n, sr);
  for (let ch = 0; ch < channels; ch++) {
    const d = ir.getChannelData(ch);
    for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.exp((-6.9 * i) / n);
  }
  return ir;
}

export function createPiano(ctx) {
  const buffers = new Map();
  const active = new Set();
  const bus = ctx.createGain();
  bus.gain.value = 0.8;
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -14;
  comp.ratio.value = 4;
  const reverb = ctx.createConvolver();
  reverb.buffer = roomImpulse(ctx, 1.6);
  const wet = ctx.createGain();
  wet.gain.value = 0.18;
  bus.connect(comp);
  bus.connect(reverb).connect(wet).connect(comp);
  comp.connect(ctx.destination);

  const bufferFor = (midi) => {
    if (!buffers.has(midi)) buffers.set(midi, renderNote(ctx, midi));
    return buffers.get(midi);
  };

  return {
    prepare(midis) {
      for (const m of midis) bufferFor(m);
    },
    play(midi, when, velocity, seconds) {
      const src = ctx.createBufferSource();
      src.buffer = bufferFor(midi);
      const g = ctx.createGain();
      const level = 0.3 * velocity;
      const off = when + Math.max(0.05, seconds);
      g.gain.setValueAtTime(level, when);
      g.gain.setValueAtTime(level, off);
      g.gain.linearRampToValueAtTime(0.0001, off + 0.12);
      src.connect(g).connect(bus);
      src.start(when);
      src.stop(off + 0.15);
      active.add(src);
      src.onended = () => active.delete(src);
    },
    stopAll() {
      for (const s of active) {
        try {
          s.stop();
        } catch {
          // already stopped
        }
      }
      active.clear();
    },
  };
}

// Plays events fromEvent..toEvent. hands: "both", "R" or "L".
export function createPlayer(ctx, piano, tl, { fromEvent = 0, toEvent = tl.events.length - 1, speed = 1, hands = "both" } = {}) {
  const events = tl.events;
  const leftTicks = events.filter((e) => e.left.length).map((e) => e.tick);
  const base = secondsAt(tl, events[fromEvent].tick, speed);
  const pedalEnd = (tick) => {
    let lo = 0;
    let hi = leftTicks.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (leftTicks[mid] < tick) lo = mid + 1;
      else hi = mid;
    }
    return lo < leftTicks.length ? leftTicks[lo] : tick;
  };
  let t0 = 0;
  let playing = false;

  return {
    start(at = ctx.currentTime + 0.1) {
      t0 = at;
      playing = true;
      const used = new Set();
      for (let i = fromEvent; i <= toEvent; i++) for (const n of events[i].notes) used.add(n.midi);
      piano.prepare(used);
      for (let i = fromEvent; i <= toEvent; i++) {
        const e = events[i];
        const when = at + secondsAt(tl, e.tick, speed) - base;
        for (const n of e.notes) {
          if ((hands === "R" && n.hand !== "R") || (hands === "L" && n.hand !== "L")) continue;
          const written = e.tick + n.held;
          const end = at + secondsAt(tl, Math.max(written, pedalEnd(written)), speed) - base;
          piano.play(n.midi, when, n.hand === "R" ? 0.75 : 0.6, Math.min(4, end - when));
        }
      }
    },
    stop() {
      playing = false;
      piano.stopAll();
    },
    // Where the music is now, in ticks.
    tick() {
      if (!playing) return events[fromEvent].tick;
      return tickAt(tl, base + Math.max(0, ctx.currentTime - t0), speed);
    },
    get endTime() {
      return t0 + secondsAt(tl, events[toEvent].endTick, speed) - base;
    },
  };
}
