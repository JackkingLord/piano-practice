// Coaching rules. Learn waits for the right notes; Play along keeps time and
// scores hits, misses and wrong notes. Both take what the ear heard.

import { secondsAt } from "./timeline.js";

const HEARD = 0.3; // Learn: strength a note needs to count as played
const PLAY_HEARD = 0.2; // Play along: fainter notes can still be on-time hits
const CARRY = 0.5; // Learn: strength a note needs to count for the next event too
const WRONG = 0.5;
const LOW_LEFT = 52; // E3: lower left-hand notes are checked gently
const RINGING_EVENTS = 8; // Learn: notes this many events back are not wrong
const RINGING_MAX_S = 0.9; // Play: only a fainter repeat counts as ringing
const EARLY = 0.15; // Play: a note can be credited at most this early
const CONFIRM_WINDOW = 0.08; // Play: weak confirmations only match the note of the moment

// Needed and soft notes of an event for the chosen hands and level.
export function notesFor(e, hands, level = "normal") {
  if (hands === "R") return { need: [...e.right], soft: [] };
  if (hands === "L") return { need: [...e.left], soft: [] };
  if (level === "strict") return { need: [...new Set([...e.right, ...e.left])].sort((a, b) => a - b), soft: [] };
  if (level === "easy") return { need: [...e.right], soft: [...e.left] };
  const need = [...e.right, ...e.left.filter((m) => m >= LOW_LEFT)];
  return { need: [...new Set(need)].sort((a, b) => a - b), soft: e.left.filter((m) => m < LOW_LEFT) };
}

const notesOf = (e) => (e ? [...e.right, ...e.left] : []);

export function createLearnCoach(tl, { hands = "R", fromEvent = 0, toEvent = tl.events.length - 1, level = "normal" } = {}) {
  const events = tl.events;
  const relevant = (i) => {
    const { need, soft } = notesFor(events[i], hands, level);
    return need.length + soft.length > 0;
  };
  const nextFrom = (i) => {
    let k = i;
    while (k <= toEvent && !relevant(k)) k++;
    return k;
  };

  let index = nextFrom(fromEvent);
  let heardSet = new Set();
  let struck = false;
  const mistakes = new Map();
  const reachedBars = new Map();
  let reached = 0;
  const done = () => index > toEvent;
  const current = () => (done() ? null : notesFor(events[index], hands, level));

  const complete = (cleanStrike) => {
    const { need, soft } = current();
    if (!need.every((m) => heardSet.has(m))) return false;
    if (need.length === 0) return cleanStrike;
    return soft.length === 0 || struck;
  };

  const coach = {
    get index() {
      return index;
    },
    mistakes,
    need: () => (done() ? [] : current().need),
    soft: () => (done() ? [] : current().soft),
    candidates() {
      if (done()) return [];
      const set = new Set([...notesOf(events[index - 1]), ...notesOf(events[index]), ...notesOf(events[index + 1])]);
      return [...set].sort((a, b) => a - b);
    },
    hear(h) {
      const update = { advanced: 0, matched: [], wrong: [], done: done() };
      if (done()) return update;
      const notes = h.notes.filter((n) => n.s >= HEARD);
      // Notes of the last few events may still be ringing under the pedal.
      const allowed = new Set();
      for (let k = Math.max(0, index - RINGING_EVENTS); k <= Math.min(events.length - 1, index + 2); k++) {
        for (const m of notesOf(events[k])) allowed.add(m);
      }
      update.wrong = notes.filter((n) => n.s >= WRONG && !allowed.has(n.midi)).map((n) => n.midi);
      const bar = events[index].number;
      if (update.wrong.length) mistakes.set(bar, (mistakes.get(bar) || 0) + update.wrong.length);

      // A faint octave, twelfth or double octave above a clearly played note
      // is that note's own partials, unless both are meant to sound together.
      const here = notesOf(events[index]);
      const overtone = (n) =>
        n.s < 0.35 && notes.some((l) => l.s >= 0.5 && [12, 19, 24].includes(n.midi - l.midi) && !here.includes(l.midi));
      const take = (cur) =>
        notes.filter((n) => !overtone(n)).map((n) => n.midi).filter((m) => cur.need.includes(m) || cur.soft.includes(m));
      // Weak confirmations from the ear count only for the current event.
      const cur = current();
      const confirm = (h.confirm || []).filter((m) => cur.need.includes(m) || cur.soft.includes(m));
      let matched = [...new Set([...take(cur), ...confirm])];
      update.matched.push(...matched);
      for (const m of matched) heardSet.add(m);
      struck = true;
      const clean = update.wrong.length === 0;
      while (!done() && complete(clean)) {
        reached++;
        const b = events[index].number;
        reachedBars.set(b, (reachedBars.get(b) || 0) + 1);
        index = nextFrom(index + 1);
        update.advanced++;
        heardSet = new Set();
        struck = false;
        if (done()) break;
        // Only a clear strike carries over: a faint report of the next note
        // is usually that note still ringing from the last time it was played.
        const next = current();
        matched = notes.filter((n) => n.s >= CARRY && (next.need.includes(n.midi) || next.soft.includes(n.midi))).map((n) => n.midi);
        if (!matched.length) break;
        update.matched.push(...matched);
        for (const m of matched) heardSet.add(m);
        struck = true;
      }
      update.done = done();
      return update;
    },
    result() {
      let total = 0;
      for (let i = fromEvent; i <= toEvent; i++) if (relevant(i)) total++;
      const wrong = [...mistakes.values()].reduce((a, b) => a + b, 0);
      const bars = new Map();
      for (const b of new Set([...reachedBars.keys(), ...mistakes.keys()])) {
        bars.set(b, { hits: reachedBars.get(b) || 0, misses: 0, wrong: mistakes.get(b) || 0 });
      }
      return {
        hits: reached,
        misses: 0,
        wrong,
        total,
        accuracy: reached + wrong ? reached / (reached + wrong) : 0,
        meanOffsetMs: 0,
        bars: new Map([...bars].sort((a, b) => a[0] - b[0])),
      };
    },
  };
  return coach;
}

export function createPlayCoach(tl, { hands = "R", fromEvent = 0, toEvent = tl.events.length - 1, speed = 1, t0 = 0, window = 0.2, level = "normal" } = {}) {
  const events = tl.events;
  const win = Math.min(0.35, window / speed);
  const start = secondsAt(tl, events[fromEvent].tick, speed);
  const expected = [];
  for (let i = fromEvent; i <= toEvent; i++) {
    const e = events[i];
    const time = t0 + secondsAt(tl, e.tick, speed) - start;
    const { need, soft } = notesFor(e, hands, level);
    for (const midi of need) expected.push({ event: i, bar: e.number, midi, time, soft: false, hit: false, missed: false });
    for (const midi of soft) expected.push({ event: i, bar: e.number, midi, time, soft: true, hit: false, missed: false });
  }
  const offsets = [];
  const bars = new Map();
  let wrongCount = 0;
  const bump = (bar, key) => {
    if (!bars.has(bar)) bars.set(bar, { hits: 0, misses: 0, wrong: 0 });
    bars.get(bar)[key]++;
  };
  const nearestBar = (time) => {
    let best = expected[0];
    for (const x of expected) if (Math.abs(x.time - time) < Math.abs(best.time - time)) best = x;
    return best ? best.bar : events[fromEvent].number;
  };

  return {
    candidates(now) {
      const set = new Set(expected.filter((x) => Math.abs(x.time - now) <= 0.6).map((x) => x.midi));
      return [...set].sort((a, b) => a - b);
    },
    hear(h) {
      const hits = [];
      const wrong = [];
      // Weak confirmations can match an expected note but are never wrong.
      const strong = h.notes.filter((n) => n.s >= PLAY_HEARD).map((n) => ({ ...n, weak: false }));
      const weak = (h.confirm || []).filter((m) => !strong.some((n) => n.midi === m)).map((midi) => ({ midi, s: 0, weak: true }));
      for (const n of [...strong, ...weak]) {
        let best = null;
        const late = n.weak ? Math.min(win, CONFIRM_WINDOW) : win;
        const early = Math.min(late, EARLY);
        for (const x of expected) {
          if (x.hit || x.missed || x.midi !== n.midi) continue;
          const ahead = x.time - h.time;
          if (ahead > early || -ahead > late) continue;
          if (!best || Math.abs(ahead) < Math.abs(best.time - h.time)) best = x;
        }
        if (best) {
          best.hit = true;
          const offset = h.time - best.time;
          if (!best.soft) {
            offsets.push(offset);
            bump(best.bar, "hits");
          }
          hits.push({ event: best.event, midi: best.midi, offset });
          continue;
        }
        if (n.weak) continue;
        // A note that was played a moment ago may still be ringing, but only
        // a faint one: a clearly struck repeat that nothing expects is wrong.
        const ringing = n.s < RINGING_MAX_S && expected.some((x) => x.hit && x.midi === n.midi && x.time <= h.time && h.time - x.time <= 2);
        if (n.s >= WRONG && !ringing) {
          wrong.push(n.midi);
          wrongCount++;
          bump(nearestBar(h.time), "wrong");
        }
      }
      return { hits, wrong };
    },
    tick(now) {
      const missed = [];
      for (const x of expected) {
        if (x.hit || x.missed || x.time + win >= now) continue;
        x.missed = true;
        if (x.soft) continue;
        missed.push({ event: x.event, midi: x.midi });
        bump(x.bar, "misses");
      }
      return { missed };
    },
    result() {
      const need = expected.filter((x) => !x.soft);
      const hits = need.filter((x) => x.hit).length;
      const misses = need.filter((x) => x.missed).length;
      const total = need.length;
      return {
        hits,
        misses,
        wrong: wrongCount,
        total,
        accuracy: total + wrongCount ? hits / (total + wrongCount) : 0,
        meanOffsetMs: offsets.length ? (offsets.reduce((a, b) => a + b, 0) / offsets.length) * 1000 : 0,
        bars: new Map([...bars].sort((a, b) => a[0] - b[0])),
      };
    },
  };
}
