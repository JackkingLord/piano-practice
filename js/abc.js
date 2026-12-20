// Reads the subset of ABC notation that the app's song files use and works
// out exact pitches (MIDI numbers), timing (960 ticks per quarter note),
// bars, repeats and endings. abcjs draws the same text; this module is what
// the listening and coaching trust.

export const TPQ = 960;

const NATURAL = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const SHARP_ORDER = "FCGDAEB";
const FLAT_ORDER = "BEADGCF";
const MAJOR = { C: 0, G: 1, D: 2, A: 3, E: 4, B: 5, "F#": 6, "C#": 7, F: -1, Bb: -2, Eb: -3, Ab: -4, Db: -5, Gb: -6, Cb: -7 };
const MINOR = { A: 0, E: 1, B: 2, "F#": 3, "C#": 4, "G#": 5, "D#": 6, "A#": 7, D: -1, G: -2, C: -3, F: -4, Bb: -5, Eb: -6, Ab: -7 };
const DEFAULT_Q = { 2: 3, 3: 2, 4: 3 };

// "Eb" -> { B: -1, E: -1, A: -1 }; null if the key is not understood.
export function keySignature(spec) {
  const tok = (spec || "").trim().split(/\s+/)[0] || "C";
  const sig = { C: 0, D: 0, E: 0, F: 0, G: 0, A: 0, B: 0 };
  if (/^none$/i.test(tok)) return sig;
  const m = /^([A-G])([#b]?)(.*)$/.exec(tok);
  if (!m) return null;
  const mode = m[3].toLowerCase();
  const minor = mode === "m" || mode.startsWith("min");
  if (!minor && mode !== "" && !mode.startsWith("maj")) return null;
  const count = (minor ? MINOR : MAJOR)[m[1] + m[2]];
  if (count === undefined) return null;
  for (let i = 0; i < count; i++) sig[SHARP_ORDER[i]] = 1;
  for (let i = 0; i < -count; i++) sig[FLAT_ORDER[i]] = -1;
  return sig;
}

function fraction(spec, fallback) {
  const m = /(\d+)\s*\/\s*(\d+)/.exec(spec || "");
  return m ? [Number(m[1]), Number(m[2])] : fallback;
}

function meterTicks(spec) {
  const s = (spec || "").trim();
  if (s === "C") return 4 * TPQ;
  if (s === "C|") return 2 * TPQ;
  const [num, den] = fraction(s, [4, 4]);
  return Math.round((num * 4 * TPQ) / den);
}

function unitTicksOf(spec) {
  const [num, den] = fraction(spec, [1, 8]);
  return Math.round((4 * TPQ * num) / den);
}

// "1/4=80" -> 80 quarter notes a minute; "3/8=60" -> 90.
function tempoOf(spec) {
  const m = /(\d+)\s*\/\s*(\d+)\s*=\s*(\d+(?:\.\d+)?)/.exec(spec || "");
  if (m) return (Number(m[3]) * 4 * Number(m[1])) / Number(m[2]);
  const n = /(\d+(?:\.\d+)?)/.exec(spec || "");
  return n ? Number(n[1]) : 0;
}

function beats(ticks) {
  const b = ticks / TPQ;
  return Number.isInteger(b) ? String(b) : String(Number(b.toFixed(3)));
}

const isField = (line) => /^[A-Za-z]:/.test(line);

export function parseAbc(text) {
  const score = {
    title: "",
    meta: { tempo: 0, sections: [], trouble: [] },
    tpq: TPQ,
    barTicks: 4 * TPQ,
    tempoMarks: [],
    bars: [],
    notes: [],
    errors: [],
  };
  const err = (msg) => score.errors.push(msg);
  let unitTicks = unitTicksOf("1/8");
  let key = keySignature("C");
  let headerTempo = 0;
  const voices = new Map();
  const order = [];
  let current = null;
  const marks = [];

  const voice = (id) => {
    if (!voices.has(id)) {
      voices.set(id, {
        id,
        hand: id.startsWith("L") ? "L" : "R",
        bars: [],
        tick: 0,
        content: false,
        acc: new Map(),
        tuplet: null,
        ties: [],
        last: [],
        open: { repeatStart: false, endingStart: 0 },
      });
      order.push(id);
    }
    return voices.get(id);
  };

  const closeBar = (v, flags) => {
    if (v.content) {
      v.bars.push({
        ticks: v.tick,
        repeatStart: v.open.repeatStart,
        endingStart: v.open.endingStart,
        repeatEnd: !!flags.repeatEnd,
      });
      v.tick = 0;
      v.content = false;
      v.acc.clear();
      v.open = { repeatStart: false, endingStart: 0 };
    } else if (flags.repeatEnd && v.bars.length) {
      v.bars[v.bars.length - 1].repeatEnd = true;
    }
    if (flags.repeatStart) v.open.repeatStart = true;
    if (flags.ending) v.open.endingStart = flags.ending;
  };

  const ticksFor = (v, num, den) => {
    let t = (unitTicks * num) / den;
    if (v.tuplet) {
      t *= v.tuplet.mult;
      v.tuplet.left -= 1;
      if (v.tuplet.left <= 0) v.tuplet = null;
    }
    return Math.round(t);
  };

  // Reads a length like 2, /2, 3/2, / or // starting at line[i].
  const readLength = (line, i) => {
    let j = i;
    let digits = "";
    while (j < line.length && /\d/.test(line[j])) digits += line[j++];
    const num = digits ? Number(digits) : 1;
    let den = 1;
    while (line[j] === "/") {
      j++;
      let d = "";
      while (j < line.length && /\d/.test(line[j])) d += line[j++];
      den *= d ? Number(d) : 2;
    }
    return { num, den, next: j };
  };

  // Reads one pitch (accidental, letter, octave marks) at line[i].
  const readPitch = (v, line, i) => {
    const m = /^(\^\^|\^|__|_|=)?([A-Ga-g])([,']*)/.exec(line.slice(i));
    if (!m) return null;
    const letter = m[2].toUpperCase();
    let octave = m[2] === letter ? 4 : 5;
    for (const ch of m[3]) octave += ch === "," ? -1 : 1;
    const slot = letter + octave;
    let acc;
    if (m[1] !== undefined) {
      acc = { "^^": 2, "^": 1, "__": -2, "_": -1, "=": 0 }[m[1]];
      v.acc.set(slot, acc);
    } else {
      const tied = v.ties.find((t) => t.slot === slot);
      if (tied) acc = tied.acc;
      else if (v.acc.has(slot)) acc = v.acc.get(slot);
      else acc = key[letter];
    }
    const midi = 12 * (octave + 1) + NATURAL[letter] + acc;
    const mark = { 2: "##", 1: "#", 0: "", "-1": "b", "-2": "bb" }[acc];
    return { midi, name: letter + mark + octave, slot, acc, next: i + m[0].length };
  };

  const addEvent = (v, pitches, ticks, start, end) => {
    const made = pitches.map((p) => {
      const note = {
        midi: p.midi,
        name: p.name,
        hand: v.hand,
        voice: v.id,
        bar: v.bars.length,
        offset: v.tick,
        tick: 0,
        ticks,
        tieIn: v.ties.some((t) => t.midi === p.midi),
        tieOut: false,
        start,
        end,
        slot: p.slot,
        acc: p.acc,
      };
      score.notes.push(note);
      return note;
    });
    v.ties = [];
    v.last = made;
    v.tick += ticks;
    v.content = true;
  };

  const parseMusic = (line, base) => {
    const v = current || (current = voice("R1"));
    const unknown = (k) => err(`Unknown symbol '${line[k]}' at ${base + k} near "${line.slice(Math.max(0, k - 12), k + 13).trim()}"`);
    let i = 0;
    while (i < line.length) {
      const c = line[i];
      const at = base + i;
      if (c === " " || c === "\t" || c === "\r" || c === "\\") { i++; continue; }
      if (c === "%") break;
      if (c === '"' || c === "!" || c === "{") {
        const close = c === "{" ? "}" : c;
        const j = line.indexOf(close, i + 1);
        if (j < 0) { err(`Unclosed '${c}' at ${at}`); break; }
        i = j + 1;
        continue;
      }
      if (c === "(") {
        const m = /^\((\d+)(?::(\d*))?(?::(\d*))?/.exec(line.slice(i));
        if (m) {
          const p = Number(m[1]);
          const q = m[2] ? Number(m[2]) : DEFAULT_Q[p];
          if (!q) err(`Write (${p}:q:${p} with the length it fits into, at ${at}`);
          else v.tuplet = { left: m[3] ? Number(m[3]) : p, mult: q / p };
          i += m[0].length;
          continue;
        }
        i++;
        continue;
      }
      if (c === ")" || c === ".") { i++; continue; }
      if (c === "-") {
        for (const n of v.last) {
          n.tieOut = true;
          v.ties.push({ midi: n.midi, slot: n.slot, acc: n.acc });
        }
        i++;
        continue;
      }
      if (c === "[" && /^\[[A-Za-z]:/.test(line.slice(i))) {
        const j = line.indexOf("]", i);
        if (j < 0) { err(`Unclosed '[' at ${at}`); break; }
        const field = line[i + 1];
        const value = line.slice(i + 3, j);
        if (field === "Q") marks.push({ voice: v, bar: v.bars.length, offset: v.tick, bpm: tempoOf(value) });
        else if (field === "K") key = keySignature(value) || key;
        else if (field === "L") unitTicks = unitTicksOf(value);
        else if (field !== "V") err(`Unsupported field [${field}:] at ${at}`);
        i = j + 1;
        continue;
      }
      if (c === "[" && /^\[\d/.test(line.slice(i))) {
        closeBar(v, { ending: Number(line[i + 1]) });
        i += 2;
        continue;
      }
      if (c === "|" || c === ":" || (c === "[" && line[i + 1] === "|")) {
        let j = i;
        if (c === "[") j++;
        while (j < line.length && (line[j] === "|" || line[j] === ":" || (line[j] === "]" && line[j - 1] === "|"))) j++;
        const run = line.slice(i, j);
        if (!run.includes("|") && run !== "::") { unknown(i); i++; continue; }
        let ending = 0;
        if (/\d/.test(line[j] || "")) ending = Number(line[j++]);
        const plain = run.replace(/^\[/, "");
        closeBar(v, {
          repeatEnd: plain.startsWith(":"),
          repeatStart: plain.endsWith(":") && plain.length > 1,
          ending,
        });
        i = j;
        continue;
      }
      if (c === "[") {
        const j = line.indexOf("]", i);
        if (j < 0) { err(`Unclosed chord at ${at}`); break; }
        const pitches = [];
        let k = i + 1;
        let inner = null;
        while (k < j) {
          if (line[k] === " ") { k++; continue; }
          const p = readPitch(v, line, k);
          if (!p) { unknown(k); k++; continue; }
          pitches.push(p);
          const len = readLength(line, p.next);
          if (!inner) inner = len;
          k = len.next;
          if (line[k] === "-") k++;
        }
        const outer = readLength(line, j + 1);
        const num = (inner ? inner.num : 1) * outer.num;
        const den = (inner ? inner.den : 1) * outer.den;
        addEvent(v, pitches, ticksFor(v, num, den), at, base + outer.next);
        i = outer.next;
        continue;
      }
      if (/[_^=A-Ga-g]/.test(c)) {
        const p = readPitch(v, line, i);
        if (!p) { unknown(i); i++; continue; }
        const len = readLength(line, p.next);
        addEvent(v, [p], ticksFor(v, len.num, len.den), at, base + len.next);
        i = len.next;
        continue;
      }
      if (c === "z" || c === "x") {
        const len = readLength(line, i + 1);
        v.tick += ticksFor(v, len.num, len.den);
        v.content = true;
        v.ties = [];
        v.last = [];
        i = len.next;
        continue;
      }
      unknown(i);
      i++;
    }
  };

  const readMeta = (line) => {
    const m = /^%@\s*(\w+)\s*(.*)$/.exec(line.trim());
    if (!m) return;
    const [, what, rest] = m;
    if (what === "tempo") score.meta.tempo = Number(rest);
    else if (what === "section") {
      const s = /^(\d+)\s*-\s*(\d+)\s+(.+)$/.exec(rest.trim());
      if (s) score.meta.sections.push({ from: Number(s[1]), to: Number(s[2]), name: s[3].trim() });
      else err(`Bad section line: ${line.trim()}`);
    } else if (what === "trouble") score.meta.trouble = rest.trim().split(/\s+/).filter(Boolean).map(Number);
    else err(`Unknown %@ line: ${line.trim()}`);
  };

  let offset = 0;
  let inBody = false;
  for (const raw of text.split("\n")) {
    const base = offset;
    offset += raw.length + 1;
    const line = raw.replace(/\r$/, "");
    const trimmed = line.trim();
    if (trimmed === "") continue;
    if (trimmed.startsWith("%@")) { readMeta(trimmed); continue; }
    if (trimmed.startsWith("%")) continue;
    if (isField(line)) {
      const field = line[0];
      const value = line.slice(2).trim();
      if (field === "T" && !score.title) score.title = value;
      else if (field === "M") score.barTicks = meterTicks(value);
      else if (field === "L") unitTicks = unitTicksOf(value);
      else if (field === "Q") {
        if (inBody && current) marks.push({ voice: current, bar: current.bars.length, offset: current.tick, bpm: tempoOf(value) });
        else headerTempo = tempoOf(value);
      } else if (field === "K") {
        const k = keySignature(value);
        if (k) key = k;
        else err(`Unknown key '${value}'`);
        inBody = true;
      } else if (field === "V") current = voice(value.split(/\s+/)[0]);
      continue;
    }
    inBody = true;
    const prefix = /^\s*\[V:\s*([^\]\s]+)[^\]]*\]/.exec(line);
    if (prefix) {
      current = voice(prefix[1]);
      parseMusic(line.slice(prefix[0].length), base + prefix[0].length);
    } else parseMusic(line, base);
  }

  for (const v of voices.values()) closeBar(v, {});

  const refId = order.find((id) => voices.get(id).hand === "R") || order[0];
  const ref = refId ? voices.get(refId) : null;
  if (ref) {
    let tick = 0;
    score.bars = ref.bars.map((b, index) => {
      const bar = {
        index,
        number: index + 1,
        tick,
        ticks: b.ticks,
        repeatStart: b.repeatStart,
        repeatEnd: b.repeatEnd,
        ending: 0,
      };
      tick += b.ticks;
      return bar;
    });
    ref.bars.forEach((b, i) => {
      if (!b.endingStart) return;
      let end = i;
      for (let j = i; j < ref.bars.length; j++) {
        if (j > i && (ref.bars[j].endingStart || ref.bars[j].repeatStart)) break;
        if (ref.bars[j].repeatEnd) { end = j; break; }
      }
      for (let j = i; j <= end; j++) score.bars[j].ending = b.endingStart;
    });
  }

  for (const id of order) {
    const v = voices.get(id);
    if (ref && v !== ref && v.bars.length !== ref.bars.length) {
      err(`${id} has ${v.bars.length} bars, ${refId} has ${ref.bars.length}`);
    }
    v.bars.forEach((b, i) => {
      const last = i === v.bars.length - 1;
      if (b.ticks > score.barTicks || (!last && b.ticks !== score.barTicks)) {
        err(`bar ${i + 1} (${id}): ${beats(b.ticks)} ${b.ticks === TPQ ? "beat" : "beats"}, expected ${beats(score.barTicks)}`);
      }
    });
  }

  const barStart = (index) => {
    if (index < score.bars.length) return score.bars[index].tick;
    const lastBar = score.bars[score.bars.length - 1];
    const end = lastBar ? lastBar.tick + lastBar.ticks : 0;
    return end + (index - score.bars.length) * score.barTicks;
  };
  for (const n of score.notes) {
    n.tick = barStart(n.bar) + n.offset;
    delete n.offset;
    delete n.slot;
    delete n.acc;
  }

  const seen = new Set();
  score.tempoMarks = marks
    .map((m) => ({ tick: barStart(m.bar) + m.offset, bpm: m.bpm }))
    .filter((m) => (seen.has(m.tick) ? false : (seen.add(m.tick), true)))
    .sort((a, b) => a.tick - b.tick);
  score.meta.tempo = score.meta.tempo || headerTempo || 120;
  if (!score.notes.length) score.errors.push("No notes found in this file.");
  return score;
}

// Joins every voice's music into one line per voice so abcjs draws the whole
// song as one long system. Systems where a voice is missing get invisible
// whole-bar rests so the voices stay lined up.
export function toSingleLine(text) {
  const lines = text.split("\n").map((l) => l.replace(/\r$/, ""));
  const header = [];
  const meta = [];
  const declared = [];
  const systems = [];
  let refId = null;
  let current = null;
  let started = false;

  const note = (id) => {
    if (!declared.includes(id)) declared.push(id);
    if (!refId && id.startsWith("R")) refId = id;
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === "") continue;
    if (trimmed.startsWith("%@")) { meta.push(trimmed); continue; }
    if (trimmed.startsWith("%%")) { header.push(line); continue; }
    if (trimmed.startsWith("%")) { if (!started) header.push(line); continue; }
    if (isField(line)) {
      if (line[0] === "V") {
        current = line.slice(2).trim().split(/\s+/)[0];
        note(current);
      }
      if (!started) header.push(line);
      continue;
    }
    started = true;
    let music = line;
    const prefix = /^\s*\[V:\s*([^\]\s]+)[^\]]*\]/.exec(line);
    if (prefix) {
      current = prefix[1];
      music = line.slice(prefix[0].length);
    }
    if (!current) current = "R1";
    note(current);
    if (current === refId || systems.length === 0) systems.push(new Map());
    const sys = systems[systems.length - 1];
    const clean = music.replace(/%.*$/, "").replace(/\\\s*$/, "").trim();
    sys.set(current, sys.has(current) ? `${sys.get(current)} ${clean}` : clean);
  }

  const head = header.join("\n");
  const unit = unitTicksOf((header.find((l) => /^L:/.test(l)) || "L:1/8").slice(2));
  const bar = meterTicks((header.find((l) => /^M:/.test(l)) || "M:4/4").slice(2));
  const rest = `x${bar / unit}|`;
  const barsIn = (sys) => {
    const music = sys.get(refId);
    if (!music) return 0;
    return parseAbc(`${head}\n[V:${refId}] ${music}\n`).bars.length;
  };

  const out = [head, ...meta];
  for (const id of declared) {
    const parts = systems.map((sys) => sys.get(id) ?? rest.repeat(barsIn(sys)));
    out.push(`[V:${id}] ${parts.join(" ")}`);
  }
  return out.join("\n") + "\n";
}
