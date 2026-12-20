// Turns a parsed score into the order it is played (repeats and endings
// unrolled), the list of key-strike events, section spans and timing.

import { TPQ } from "./abc.js";

function unroll(bars) {
  const order = [];
  const jumped = new Set();
  let i = 0;
  let start = 0;
  let pass = 1;
  let back = false;
  while (i < bars.length) {
    const b = bars[i];
    if (b.repeatStart && !back) {
      start = i;
      pass = 1;
    }
    back = false;
    if (b.ending && b.ending !== pass) {
      let j = i;
      while (j < bars.length && bars[j].ending === b.ending) j++;
      i = j;
      continue;
    }
    order.push(i);
    if (b.repeatEnd) {
      if (!jumped.has(i)) {
        jumped.add(i);
        pass += 1;
        i = start;
        back = true;
        continue;
      }
      pass = 1;
      start = i + 1;
    } else if (b.ending > 1 && !(bars[i + 1] && bars[i + 1].ending)) {
      pass = 1;
      start = i + 1;
    }
    i += 1;
  }
  return order;
}

// Adds `held` to every note: its length including any notes tied onto it.
function holdTies(notes) {
  const byVoice = new Map();
  for (const n of notes) {
    if (!byVoice.has(n.voice)) byVoice.set(n.voice, []);
    byVoice.get(n.voice).push(n);
  }
  for (const list of byVoice.values()) {
    list.sort((a, b) => a.tick - b.tick);
    for (let k = list.length - 1; k >= 0; k--) {
      const n = list[k];
      n.held = n.ticks;
      if (!n.tieOut) continue;
      const next = list.find((m, j) => j > k && m.tieIn && m.midi === n.midi && m.tick >= n.tick + n.ticks);
      if (next) n.held = next.tick + next.held - n.tick;
    }
  }
}

export function buildTimeline(score) {
  holdTies(score.notes);
  const notesByBar = score.bars.map(() => []);
  for (const n of score.notes) if (notesByBar[n.bar]) notesByBar[n.bar].push(n);

  const passes = [];
  let tick = 0;
  for (const index of unroll(score.bars)) {
    const bar = score.bars[index];
    passes.push({ bar: index, number: bar.number, tick });
    tick += bar.ticks;
  }
  const totalTicks = tick;

  const events = [];
  passes.forEach((p, passIndex) => {
    const bar = score.bars[p.bar];
    const groups = new Map();
    for (const n of notesByBar[p.bar]) {
      if (n.tieIn) continue;
      const t = p.tick + (n.tick - bar.tick);
      if (!groups.has(t)) groups.set(t, []);
      groups.get(t).push(n);
    }
    for (const t of [...groups.keys()].sort((a, b) => a - b)) {
      const notes = groups.get(t);
      const pick = (hand) => [...new Set(notes.filter((n) => n.hand === hand).map((n) => n.midi))].sort((a, b) => a - b);
      events.push({
        i: events.length,
        tick: t,
        endTick: t + Math.max(...notes.map((n) => n.held)),
        pass: passIndex,
        number: p.number,
        notes,
        right: pick("R"),
        left: pick("L"),
      });
    }
  });

  const tempoMarks = [];
  for (const m of score.tempoMarks) {
    passes.forEach((p) => {
      const bar = score.bars[p.bar];
      if (m.tick >= bar.tick && m.tick < bar.tick + bar.ticks) {
        tempoMarks.push({ tick: p.tick + (m.tick - bar.tick), bpm: m.bpm });
      }
    });
  }
  tempoMarks.sort((a, b) => a.tick - b.tick);

  const tl = { passes, events, totalTicks, sections: [], tempoMarks, baseTempo: score.meta.tempo };
  for (const s of score.meta.sections) {
    const span = spanOf(tl, s.from, s.to);
    if (span) tl.sections.push({ name: s.name, from: s.from, to: s.to, ...span });
  }
  return tl;
}

// The played stretch for written bars from..to: starts at the first time bar
// `from` is played and runs on while the bars stay inside the range, so a
// repeat inside the range is played both times.
export function spanOf(tl, from, to) {
  const { passes, events } = tl;
  const fromPass = passes.findIndex((p) => p.number === from);
  if (fromPass < 0) return null;
  let toPass = fromPass;
  while (toPass + 1 < passes.length && passes[toPass + 1].number >= from && passes[toPass + 1].number <= to) toPass++;
  const fromEvent = events.findIndex((e) => e.pass >= fromPass);
  let toEvent = -1;
  for (const e of events) if (e.pass <= toPass) toEvent = e.i;
  if (fromEvent < 0 || toEvent < fromEvent) return null;
  return { fromPass, toPass, fromEvent, toEvent };
}

function segments(tl) {
  const segs = [{ tick: 0, bpm: tl.baseTempo }];
  for (const m of tl.tempoMarks) {
    if (m.tick === segs[segs.length - 1].tick) segs[segs.length - 1].bpm = m.bpm;
    else segs.push({ tick: m.tick, bpm: m.bpm });
  }
  return segs;
}

export function secondsAt(tl, tick, speed = 1) {
  const segs = segments(tl);
  let sec = 0;
  for (let k = 0; k < segs.length; k++) {
    const from = segs[k].tick;
    if (tick <= from) break;
    const to = k + 1 < segs.length ? Math.min(segs[k + 1].tick, tick) : tick;
    sec += ((to - from) / TPQ) * (60 / (segs[k].bpm * speed));
  }
  return sec;
}

export function tickAt(tl, seconds, speed = 1) {
  const segs = segments(tl);
  let sec = 0;
  for (let k = 0; k < segs.length; k++) {
    const perTick = 60 / (segs[k].bpm * speed) / TPQ;
    const end = k + 1 < segs.length ? segs[k + 1].tick : Infinity;
    const span = (end - segs[k].tick) * perTick;
    if (seconds <= sec + span) return segs[k].tick + (seconds - sec) / perTick;
    sec += span;
  }
  return segs[segs.length - 1].tick;
}
