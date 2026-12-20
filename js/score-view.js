// Draws the whole song as one long line with abcjs and slides it under a
// fixed playhead. Notes can be coloured: now (blue), good (green), bad (red),
// missed (grey).

const STATES = ["now", "good", "bad", "missed"];
const CLASSES = STATES.map((s) => `pp-${s}`);

export function createScoreView(host, singleLineAbc, tl, opts = {}) {
  const barWidth = opts.barWidth || 220;
  const playheadAt = opts.playheadAt ?? 0.3;
  const view = document.createElement("div");
  view.className = "score-view";
  const strip = document.createElement("div");
  strip.className = "score-strip";
  const head = document.createElement("div");
  head.className = "score-playhead";
  head.style.left = `${playheadAt * 100}%`;
  view.append(strip, head);
  host.replaceChildren(view);

  const bars = new Set(tl.passes.map((p) => p.bar)).size;
  // Hide the title, composer and tempo lines (the app shows them elsewhere);
  // "T:" becomes "%T" so every character keeps its offset.
  const drawText = singleLineAbc.replace(/^([TCQ]):/gm, "%$1");
  const [tune] = ABCJS.renderAbc(strip, drawText, {
    add_classes: true,
    staffwidth: Math.max(600, bars * barWidth),
    paddingleft: 0,
    paddingright: 60,
    paddingtop: 4,
    paddingbottom: 4,
  });
  const svg = strip.querySelector("svg");

  // Each note gets its drawn group (whole note or chord) and its own notehead.
  const drawn = new Map();
  for (const e of tl.events) {
    for (const n of e.notes) {
      if (drawn.has(n)) continue;
      const el = tune.getElementFromChar(n.start);
      const abs = el && el.abselem;
      const group = abs && abs.elemset ? abs.elemset.filter(Boolean) : [];
      let noteHead = null;
      if (abs && abs.heads && abs.heads.length) {
        const chord = e.notes.filter((m) => m.start === n.start).sort((a, b) => a.midi - b.midi);
        const heads = [...abs.heads].sort((a, b) => a.pitch - b.pitch);
        const h = heads[chord.indexOf(n)];
        noteHead = (h && h.graphelem) || null;
      }
      drawn.set(n, { group, head: noteHead });
    }
  }

  // x of each event: left edge of its leftmost notehead, in unscaled strip px.
  const left0 = strip.getBoundingClientRect().left;
  const eventX = tl.events.map((e) => {
    let x = Infinity;
    for (const n of e.notes) {
      const d = drawn.get(n);
      const el = d.head || d.group[0];
      if (el) x = Math.min(x, el.getBoundingClientRect().left - left0);
    }
    return Number.isFinite(x) ? x : NaN;
  });
  for (let i = 0; i < eventX.length; i++) if (Number.isNaN(eventX[i])) eventX[i] = i ? eventX[i - 1] : 0;

  let scale = 1;
  let x = 0;
  const fit = () => {
    const h = svg ? svg.getBoundingClientRect().height / scale : 1;
    scale = Math.max(0.6, Math.min(1.7, (view.clientHeight * 0.96) / h));
    place(x, false);
  };
  const place = (stripX, smooth) => {
    x = stripX;
    const tx = view.clientWidth * playheadAt - stripX * scale;
    const h = svg ? svg.getBoundingClientRect().height : 0;
    const ty = (view.clientHeight - h * (svg ? 1 : scale)) / 2;
    strip.style.transition = smooth ? "transform 250ms ease-out" : "none";
    strip.style.transform = `translate(${tx}px, ${Math.max(0, ty)}px) scale(${scale})`;
  };
  if (typeof ResizeObserver !== "undefined") new ResizeObserver(fit).observe(view);
  fit();

  const setState = (els, state) => {
    for (const el of els) {
      if (!el) continue;
      el.classList.remove(...CLASSES);
      if (state) el.classList.add(`pp-${state}`);
    }
  };

  return {
    eventX,
    showEvent(i, smooth = true) {
      place(eventX[Math.max(0, Math.min(i, eventX.length - 1))], smooth);
    },
    // Smooth position for timed play: between events, by tick.
    showTick(tick) {
      const ev = tl.events;
      let lo = 0;
      let hi = ev.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (ev[mid].tick <= tick) lo = mid;
        else hi = mid - 1;
      }
      const a = ev[lo];
      const b = ev[lo + 1];
      if (!b || tick <= a.tick) return place(eventX[lo], false);
      const xb = eventX[lo + 1] > eventX[lo] ? eventX[lo + 1] : eventX[lo] + 60;
      place(eventX[lo] + ((xb - eventX[lo]) * (tick - a.tick)) / (b.tick - a.tick), false);
    },
    mark(i, state) {
      const e = tl.events[i];
      if (!e) return;
      for (const n of e.notes) setState(drawn.get(n).group, state);
    },
    markNote(i, midi, state) {
      const e = tl.events[i];
      if (!e) return;
      for (const n of e.notes) {
        if (n.midi !== midi) continue;
        const d = drawn.get(n);
        setState(d.head ? [d.head] : d.group, state);
      }
    },
    clearMarks() {
      for (const el of strip.querySelectorAll(CLASSES.map((c) => `.${c}`).join(","))) el.classList.remove(...CLASSES);
    },
    check() {
      const unmapped = tl.events.filter((e) => e.notes.some((n) => drawn.get(n).group.length === 0)).map((e) => e.i);
      return { unmapped };
    },
  };
}
