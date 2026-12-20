// The practice screen: loads a song, shows it, and runs Listen, Learn and
// Play along with the microphone.

import { parseAbc, toSingleLine } from "./abc.js";
import { buildTimeline, secondsAt, spanOf, tickAt } from "./timeline.js";
import { createScoreView } from "./score-view.js";
import { createKeys } from "./keys.js";
import { createEar } from "./listen/ear.js";
import { startMic } from "./listen/mic.js";
import { micState, micUsable } from "./mic-state.js";
import { createFloorTracker } from "./listen/floor.js";
import { createLearnCoach, createPlayCoach, notesFor } from "./coach.js";
import { createPiano, createPlayer } from "./piano.js";
import { bestFor, emptyProgress, recordRun, troubleSpots } from "./progress.js";
import { loadText, saveText } from "./song-store.js";
import { encodeWav } from "./wav.js";

const $ = (id) => document.getElementById(id);
const DEV = ["localhost", "127.0.0.1"].includes(location.hostname);
const FLATS = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];

const settings = { hands: "R", speed: 50, level: "normal", names: true, keys: true, tempo: 0, loop: false, from: 1, to: 0 };
let song = null;
let progress = emptyProgress();
let ctx = null;
let piano = null;
let mic = null;
let mic$ = { state: "off", message: "" };
let mode = null;
let feed = null;
let simulate = null;
let wake = null;
let floorTracker = createFloorTracker();
let floor = 0.0003;

// ---------- small helpers

const pretty = (name) => name.replace(/^([A-G])bb/, "$1𝄫").replace(/^([A-G])b/, "$1♭").replace(/^([A-G])##/, "$1𝄪").replace(/^([A-G])#/, "$1♯");
const nameOf = (m) => (song && song.names.get(m)) || FLATS[m % 12] + (Math.floor(m / 12) - 1);
const say = (text, kind = "") => {
  const el = $("message");
  el.textContent = text;
  el.className = kind;
};
const save = () => {
  if (song) {
    settings.songs = settings.songs || {};
    settings.songs[song.title] = { tempo: settings.tempo, from: settings.from, to: settings.to };
  }
  saveText("settings", JSON.stringify(settings));
};
const saveProgress = () => song && saveText(`progress:${song.title}`, JSON.stringify(progress));

function ensureCtx() {
  if (!ctx) {
    ctx = new AudioContext({ latencyHint: "interactive" });
    ctx.onstatechange = () => {
      if (ctx.state !== "running" && mode && mode.kind !== "listen") pause();
    };
  }
  return ctx.resume().catch(() => {});
}

async function keepAwake(on) {
  try {
    if (on && !wake && navigator.wakeLock) {
      wake = await navigator.wakeLock.request("screen");
      wake.addEventListener("release", () => (wake = null));
    } else if (!on && wake) {
      await wake.release();
      wake = null;
    }
  } catch {
    // wake lock is a nicety
  }
}

// ---------- microphone

function showMic(next) {
  mic$ = next;
  const btn = $("mic");
  btn.dataset.state = next.state;
  $("mic-label").textContent = { off: "Mic off", asking: "Starting…", on: "Listening", denied: "Mic blocked", interrupted: "Mic paused" }[next.state];
  if (next.state === "denied" || next.state === "interrupted") say(next.message, "bad");
}

async function ensureMic() {
  await ensureCtx();
  if (DEV && window.__ppNoMic) {
    showMic({ state: "on", message: "" });
    return true;
  }
  // Reuse the open microphone only if it is really still live.
  if (mic && mic$.state === "on" && micUsable({ ctxState: ctx.state, trackState: mic.track.readyState, muted: mic.track.muted })) return true;
  showMic(micState(mic$.state === "on" ? "interrupted" : mic$.state, "tap"));
  try {
    if (mic) mic.stop();
    mic = await startMic(ctx);
    floorTracker = createFloorTracker();
    mic.onSamples((x) => {
      let sq = 0;
      for (let i = 0; i < x.length; i++) sq += x[i] * x[i];
      const rms = Math.sqrt(sq / x.length);
      floor = floorTracker.push(rms);
      const db = 20 * Math.log10(rms + 1e-9);
      $("level").style.width = `${Math.max(0, Math.min(100, ((db + 70) / 60) * 100))}%`;
      if (feed) feed(x);
    });
    mic.track.onended = () => {
      showMic(micState(mic$.state, "ended"));
      pause();
    };
    mic.track.onmute = () => {
      if (mode && mode.kind !== "listen") pause();
    };
    showMic(micState(mic$.state, "granted"));
    return true;
  } catch {
    showMic(micState(mic$.state, "denied"));
    return false;
  }
}

function stopMic() {
  if (mic) mic.stop();
  mic = null;
  showMic({ state: "off", message: "" });
  $("level").style.width = "0";
}

// ---------- song

function songNames(score) {
  const names = new Map();
  for (const n of score.notes) if (!names.has(n.midi)) names.set(n.midi, n.name);
  return names;
}

async function openSong(text, { remember = true } = {}) {
  stopMode();
  let single;
  let score;
  let tl;
  try {
    single = toSingleLine(text);
    score = parseAbc(single);
    tl = score.notes.length ? buildTimeline(score) : null;
  } catch (e) {
    showErrors([`this file could not be read as a song (${e.message})`]);
    showWelcome(true);
    return;
  }
  showErrors(score.errors);
  if (!score.bars.length || !score.notes.length) {
    showWelcome(true);
    return;
  }
  showWelcome(false);
  let view;
  try {
    view = createScoreView($("score"), single, tl);
  } catch (e) {
    showErrors([...score.errors, `the sheet could not be drawn (${e.message})`]);
    showWelcome(true);
    return;
  }
  const midis = score.notes.map((n) => n.midi);
  const keys = createKeys($("keys"), Math.min(...midis), Math.max(...midis));
  song = { text, score, tl, view, keys, names: songNames(score), title: score.title || "Song", bars: score.bars.length };
  $("title").textContent = song.title;
  try {
    progress = JSON.parse((await loadText(`progress:${song.title}`)) || "null") || emptyProgress();
  } catch {
    progress = emptyProgress();
  }
  // Full-speed tempo and chosen bars are kept per song.
  settings.songs = settings.songs || {};
  const saved = settings.songs[song.title] || {};
  settings.tempo = saved.tempo || score.meta.tempo;
  settings.from = saved.from || 1;
  settings.to = saved.to || song.bars;
  if (settings.to > song.bars || settings.from > settings.to) {
    settings.from = 1;
    settings.to = song.bars;
  }
  $("opt-tempo").value = String(settings.tempo);
  fillSections();
  applyDisplay();
  showRange();
  if (remember) await saveText("song", text);
}

function showErrors(errors) {
  const b = $("banner");
  if (!errors.length) {
    b.hidden = true;
    return;
  }
  b.hidden = false;
  b.textContent = `This song file has ${errors.length} problem${errors.length > 1 ? "s" : ""}: ${errors.slice(0, 4).join(" · ")}${errors.length > 4 ? " …" : ""}`;
}

function showWelcome(on) {
  $("welcome").hidden = !on;
  for (const id of ["score", "message", "keys"]) $(id).hidden = on;
  for (const id of ["listen", "learn", "play"]) $(id).disabled = on;
}

function fillSections() {
  const sel = $("section");
  const opts = [`<option value="all">Whole song (1–${song.bars})</option>`];
  song.tl.sections.forEach((s, k) => opts.push(`<option value="${k}">${escapeHtml(s.name)} (${s.from}–${s.to})</option>`));
  opts.push(`<option value="custom">Chosen bars</option>`);
  sel.innerHTML = opts.join("");
  syncSectionPicker();
}

function syncSectionPicker() {
  const k = song.tl.sections.findIndex((s) => s.from === settings.from && s.to === settings.to);
  $("section").value = k >= 0 ? String(k) : settings.from === 1 && settings.to === song.bars ? "all" : "custom";
  $("from").value = String(settings.from);
  $("to").value = String(settings.to);
  $("from").max = $("to").max = String(song.bars);
}

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function span() {
  return spanOf(song.tl, settings.from, settings.to) || spanOf(song.tl, 1, song.bars);
}

function sectionName() {
  const s = song.tl.sections.find((x) => x.from === settings.from && x.to === settings.to);
  if (s) return s.name;
  return settings.from === 1 && settings.to === song.bars ? "Whole song" : `Bars ${settings.from}–${settings.to}`;
}

function speedFactor() {
  return (settings.speed / 100) * (settings.tempo / (song.score.meta.tempo || settings.tempo || 120));
}

// Shows the start of the chosen bars, lit and ready.
function showRange() {
  const sp = span();
  song.view.clearMarks();
  song.view.showEvent(sp.fromEvent, false);
  markHands(sp.fromEvent, "now");
  light(sp.fromEvent);
  say(`${sectionName()} · press Learn to start, Listen to hear it`);
}

// Colours only the notes of the hand(s) being practised.
function markHands(i, state) {
  const e = song.tl.events[i];
  if (!e) return;
  for (const n of e.notes) if (settings.hands === "both" || n.hand === settings.hands) song.view.markNote(i, n.midi, state);
}

function light(i) {
  const e = song.tl.events[i];
  if (!e) return;
  const { need, soft } = notesFor(e, settings.hands, settings.level);
  const all = [...need, ...soft];
  song.keys.light(e.right.filter((m) => all.includes(m)), e.left.filter((m) => all.includes(m)), new Map([...song.names].map(([m, n]) => [m, pretty(n)])));
}

function prompt(i) {
  const e = song.tl.events[i];
  const { need, soft } = notesFor(e, settings.hands, settings.level);
  const list = need.map((m) => pretty(nameOf(m))).join(" + ");
  const extra = soft.length ? `  (left: ${soft.map((m) => pretty(nameOf(m))).join(" + ")})` : "";
  return `Bar ${e.number}: play ${list || "the left hand"}${extra}`;
}

function wrongText(wrong, need) {
  const w = pretty(nameOf(wrong));
  if (!need.length) return `You played ${w}`;
  const near = need.reduce((a, b) => (Math.abs(b - wrong) < Math.abs(a - wrong) ? b : a));
  return `You played ${w} — it's ${pretty(nameOf(near))}`;
}

// ---------- modes

// Runs step() every screen frame until it returns false; a 100 ms timer
// keeps it going if frames stop (a hidden or throttled page).
function loop(step) {
  let stopped = false;
  let raf = 0;
  let timer = 0;
  const tick = () => {
    if (stopped) return;
    cancelAnimationFrame(raf);
    clearTimeout(timer);
    if (step() === false) {
      stopped = true;
      return;
    }
    raf = requestAnimationFrame(tick);
    timer = setTimeout(tick, 100);
  };
  tick();
  return () => {
    stopped = true;
    cancelAnimationFrame(raf);
    clearTimeout(timer);
  };
}

function stopMode() {
  if (mode) mode.stop();
  mode = null;
  feed = null;
  simulate = null;
  document.body.dataset.mode = "";
  for (const id of ["listen", "learn", "play"]) $(id).classList.remove("on");
  keepAwake(false);
}

function pause() {
  if (!mode) return;
  stopMode();
  showMic(micState(mic$.state === "on" ? "on" : mic$.state, "interrupted"));
}

function begin(kind, stop) {
  mode = { kind, stop };
  document.body.dataset.mode = kind;
  $(kind).classList.add("on");
  keepAwake(true);
}

async function startListen() {
  stopMode();
  if (mic) stopMic();
  await ensureCtx();
  if (!piano) piano = createPiano(ctx);
  const sp = span();
  const speed = speedFactor();
  const player = createPlayer(ctx, piano, song.tl, { fromEvent: sp.fromEvent, toEvent: sp.toEvent, speed, hands: settings.hands });
  song.view.clearMarks();
  player.start();
  let shown = -1;
  const halt = loop(() => {
    const tick = player.tick();
    song.view.showTick(tick);
    const i = eventAt(tick, sp);
    if (i !== shown) {
      if (shown >= 0) markHands(shown, null);
      markHands(i, "now");
      light(i);
      say(`Listening · bar ${song.tl.events[i].number}`);
      shown = i;
    }
    if (ctx.currentTime > player.endTime + 0.3) {
      setTimeout(() => {
        if (settings.loop) startListen();
        else {
          stopMode();
          showRange();
        }
      });
      return false;
    }
    return true;
  });
  begin("listen", () => {
    halt();
    player.stop();
  });
}

function eventAt(tick, sp) {
  const ev = song.tl.events;
  let i = sp.fromEvent;
  while (i < sp.toEvent && ev[i + 1].tick <= tick) i++;
  return i;
}

async function startLearn() {
  stopMode();
  if (!(await ensureMic())) return;
  const sp = span();
  const coach = createLearnCoach(song.tl, { hands: settings.hands, fromEvent: sp.fromEvent, toEvent: sp.toEvent, level: settings.level });
  const ear = createEar({ sampleRate: ctx.sampleRate, candidates: () => coach.candidates() });
  const slips = new Set();
  song.view.clearMarks();
  const show = () => {
    const i = coach.index;
    markHands(i, "now");
    song.view.showEvent(i, true);
    light(i);
    say(prompt(i));
  };
  show();
  const handle = (h) => {
    const before = coach.index;
    const need = coach.need();
    const u = coach.hear(h);
    for (const m of u.matched) song.keys.flash(m, true);
    if (u.wrong.length) {
      for (const m of u.wrong) song.keys.flash(m, false);
      slips.add(before);
      say(wrongText(u.wrong[0], need), "bad");
    }
    if (!u.advanced) return;
    for (let i = before; i < Math.min(coach.index, sp.toEvent + 1); i++) {
      const { need: n, soft: s } = notesFor(song.tl.events[i], settings.hands, settings.level);
      if (n.length + s.length) markHands(i, slips.has(i) ? "bad" : "good");
    }
    if (u.done) {
      progress = recordRun(progress, { section: sectionName(), speed: null, result: coach.result() });
      saveProgress();
      if (settings.loop) {
        startLearn();
        return;
      }
      const r = coach.result();
      stopMode();
      say(r.wrong ? `Done! ${r.wrong} slip${r.wrong > 1 ? "s" : ""} — try it again, or Play along at ${settings.speed}%.` : "Done, no slips! Try Play along next.", "good");
      return;
    }
    if (!u.wrong.length) show();
    else {
      const i = coach.index;
      markHands(i, "now");
      song.view.showEvent(i, true);
      light(i);
    }
  };
  let tick = 0;
  feed = (x) => {
    if (++tick % 40 === 0) ear.setFloor(floor);
    for (const h of ear.push(x)) handle(h);
  };
  simulate = (midis) => handle({ time: 0, notes: midis.map((midi) => ({ midi, s: 1 })), fit: 1, energy: 1 });
  begin("learn", () => {});
}

async function startPlay() {
  stopMode();
  if (!(await ensureMic())) return;
  const sp = span();
  const speed = speedFactor();
  const tl = song.tl;
  const beat = 60 / (tl.baseTempo * speed);
  const t0 = ctx.currentTime + 4 * beat + 0.3;
  const coach = createPlayCoach(tl, { hands: settings.hands, fromEvent: sp.fromEvent, toEvent: sp.toEvent, speed, t0, window: 0.2, level: settings.level });
  const ear = createEar({ sampleRate: ctx.sampleRate, candidates: () => coach.candidates(ctx.currentTime) });
  const latency = (ctx.baseLatency || 0) + 0.02;
  let streamStart = null;
  song.view.clearMarks();
  const heard = (h) => {
    const r = coach.hear(h);
    for (const hit of r.hits) {
      song.view.markNote(hit.event, hit.midi, "good");
      song.keys.flash(hit.midi, true);
    }
    for (const w of r.wrong) {
      song.keys.flash(w, false);
      say(`You played ${pretty(nameOf(w))}`, "bad");
    }
  };
  let ticks = 0;
  feed = (x) => {
    if (streamStart === null) streamStart = ctx.currentTime - x.length / ctx.sampleRate - latency;
    if (++ticks % 40 === 0) ear.setFloor(floor);
    for (const h of ear.push(x)) heard({ ...h, time: h.time + streamStart });
  };
  simulate = (midis, time = ctx.currentTime) => heard({ time, notes: midis.map((midi) => ({ midi, s: 1 })), fit: 1, energy: 1 });
  if (DEV) window.__pp.t0 = t0;
  const base = secondsAt(tl, tl.events[sp.fromEvent].tick, speed);
  const end = t0 + secondsAt(tl, tl.events[sp.toEvent].endTick, speed) - base;
  let shown = -1;
  const halt = loop(() => {
    const now = ctx.currentTime;
    if (now < t0) {
      song.view.showEvent(sp.fromEvent, false);
      say(`Get ready… ${Math.ceil((t0 - now) / beat)}`);
    } else {
      const tick = tickAt(tl, base + (now - t0), speed);
      song.view.showTick(tick);
      const i = eventAt(tick, sp);
      if (i !== shown) {
        light(i);
        if (shown < 0) say(`${sectionName()} · go!`);
        shown = i;
      }
    }
    for (const m of coach.tick(now).missed) song.view.markNote(m.event, m.midi, "missed");
    if (now > end + 0.6) {
      setTimeout(() => finishPlay(coach.result()));
      return false;
    }
    return true;
  });
  begin("play", () => halt());
}

function finishPlay(result) {
  stopMode();
  progress = recordRun(progress, { section: sectionName(), speed: settings.speed, result });
  saveProgress();
  const pct = Math.round(result.accuracy * 100);
  const off = result.meanOffsetMs;
  const timing = Math.abs(off) < 40 ? "right on time" : off < 0 ? `a little early (${Math.round(-off)} ms)` : `a little late (${Math.round(off)} ms)`;
  const worst = [...result.bars].map(([bar, s]) => [bar, s.misses + s.wrong]).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([bar]) => bar);
  $("card-title").textContent = `${pct}% at ${settings.speed}% speed`;
  $("card-text").textContent =
    `${result.hits} of ${result.total} notes, ${result.wrong} wrong, ${timing}.` +
    (worst.length ? ` Most slips in bar${worst.length > 1 ? "s" : ""} ${worst.join(", ")}.` : " No slips!");
  $("card-faster").hidden = !(result.accuracy >= 0.9 && settings.speed < 100);
  $("card-slower").hidden = settings.speed <= 25;
  $("card").hidden = false;
  showRange();
}

async function startMicTest() {
  stopMode();
  if (!(await ensureMic())) return;
  const ear = createEar({ sampleRate: ctx.sampleRate, candidates: () => [] });
  feed = (x) => {
    for (const h of ear.push(x)) {
      const top = h.notes[0];
      $("mic-test-out").textContent = `Heard ${pretty(nameOf(top.midi))}`;
      song && song.keys.flash(top.midi, true);
    }
  };
  $("mic-test-out").textContent = "Play any key…";
  begin("mictest", () => ($("mic-test-out").textContent = ""));
}

// Records 10 s from the microphone so the clip can be checked on a computer.
async function recordClip() {
  stopMode();
  if (!(await ensureMic())) return;
  const out = $("mic-test-out");
  const chunks = [];
  let total = 0;
  const need = Math.round(10 * ctx.sampleRate);
  out.textContent = "Recording 10 s… play a few bars.";
  await new Promise((done) => {
    feed = (x) => {
      chunks.push(x);
      total += x.length;
      if (total >= need) done();
    };
    begin("mictest", done);
  });
  stopMode();
  const all = new Float32Array(total);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.length;
  }
  const file = new File([encodeWav(all, ctx.sampleRate)], "piano-clip.wav", { type: "audio/wav" });
  const send = document.createElement("button");
  send.type = "button";
  send.textContent = "Send the clip";
  send.onclick = async () => {
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: "Piano clip" });
        out.textContent = "Clip sent.";
        return;
      } catch {
        // fall back to saving it
      }
    }
    const a = document.createElement("a");
    a.href = URL.createObjectURL(file);
    a.download = file.name;
    a.textContent = "Save piano-clip.wav";
    out.replaceChildren(a);
  };
  out.replaceChildren(send);
}

// ---------- side sheet

function fillSheet() {
  if (!song) return;
  const spots = troubleSpots(progress, song.score.meta.trouble);
  $("trouble").innerHTML = spots.length
    ? spots.map((s) => `<button type="button" data-bar="${s.bar}">Bar ${s.bar}${s.bar < song.bars ? `–${s.bar + 1}` : ""}</button>`).join("")
    : "<p>No trouble spots yet.</p>";
  const parts = [{ name: "Whole song", from: 1, to: song.bars }, ...song.tl.sections];
  $("parts").innerHTML = parts
    .map((s) => {
      const best = bestFor(progress, s.name);
      const note = best ? `best ${Math.round(best.accuracy * 100)}% at ${best.speed}%` : "not played yet";
      return `<button type="button" data-from="${s.from}" data-to="${s.to}"><b>${escapeHtml(s.name)}</b> <span>${s.from}–${s.to} · ${note}</span></button>`;
    })
    .join("");
}

function setRange(from, to) {
  settings.from = Math.max(1, Math.min(from, song.bars));
  settings.to = Math.max(settings.from, Math.min(to, song.bars));
  syncSectionPicker();
  save();
  stopMode();
  showRange();
}

function applyDisplay() {
  if (!song) return;
  song.keys.showNames(settings.names);
  song.keys.show(settings.keys);
  $("keys").hidden = !settings.keys;
  for (const b of document.querySelectorAll("[data-hands]")) b.classList.toggle("on", b.dataset.hands === settings.hands);
  $("speed").value = String(settings.speed);
  $("speed-out").textContent = `${settings.speed}%`;
  $("loop").setAttribute("aria-pressed", String(settings.loop));
  $("opt-names").checked = settings.names;
  $("opt-keys").checked = settings.keys;
  $("opt-level").value = settings.level;
}

// ---------- wiring

function wire() {
  $("listen").onclick = () => (mode && mode.kind === "listen" ? (stopMode(), showRange()) : startListen());
  $("learn").onclick = () => (mode && mode.kind === "learn" ? (stopMode(), showRange()) : startLearn());
  $("play").onclick = () => (mode && mode.kind === "play" ? (stopMode(), showRange()) : startPlay());
  $("mic").onclick = async () => {
    if (mic$.state === "on" && !mode) {
      stopMic();
      return;
    }
    await ensureMic();
  };
  for (const b of document.querySelectorAll("[data-hands]")) {
    b.onclick = () => {
      settings.hands = b.dataset.hands;
      save();
      applyDisplay();
      if (song && !mode) showRange();
    };
  }
  $("speed").oninput = () => {
    settings.speed = Number($("speed").value);
    $("speed-out").textContent = `${settings.speed}%`;
    save();
  };
  $("loop").onclick = () => {
    settings.loop = !settings.loop;
    save();
    applyDisplay();
  };
  $("section").onchange = () => {
    const v = $("section").value;
    if (v === "all") setRange(1, song.bars);
    else if (v !== "custom") {
      const s = song.tl.sections[Number(v)];
      setRange(s.from, s.to);
    }
  };
  $("from").onchange = () => setRange(Number($("from").value) || 1, Math.max(Number($("from").value) || 1, settings.to));
  $("to").onchange = () => setRange(settings.from, Number($("to").value) || settings.from);
  $("menu").onclick = () => {
    fillSheet();
    $("sheet").hidden = false;
  };
  $("sheet-close").onclick = () => ($("sheet").hidden = true);
  $("trouble").onclick = (e) => {
    const b = e.target.closest("[data-bar]");
    if (!b) return;
    const bar = Number(b.dataset.bar);
    settings.loop = true;
    applyDisplay();
    setRange(bar, Math.min(song.bars, bar + 1));
    $("sheet").hidden = true;
  };
  $("parts").onclick = (e) => {
    const b = e.target.closest("[data-from]");
    if (!b) return;
    setRange(Number(b.dataset.from), Number(b.dataset.to));
    $("sheet").hidden = true;
  };
  $("opt-names").onchange = () => {
    settings.names = $("opt-names").checked;
    save();
    applyDisplay();
  };
  $("opt-keys").onchange = () => {
    settings.keys = $("opt-keys").checked;
    save();
    applyDisplay();
  };
  $("opt-level").onchange = () => {
    settings.level = $("opt-level").value;
    save();
    if (song && !mode) showRange();
  };
  $("opt-tempo").onchange = () => {
    const v = Number($("opt-tempo").value);
    if (v >= 30 && v <= 240) settings.tempo = v;
    $("opt-tempo").value = String(settings.tempo);
    save();
  };
  $("mic-test").onclick = () => (mode && mode.kind === "mictest" ? stopMode() : startMicTest());
  $("record").onclick = () => recordClip();
  const pick = () => $("file").click();
  $("load").onclick = pick;
  $("welcome-load").onclick = pick;
  $("file").onchange = async () => {
    const f = $("file").files[0];
    if (!f) return;
    try {
      await openSong(await f.text());
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    } catch (e) {
      showErrors([`this file could not be opened (${e.message})`]);
    } finally {
      $("file").value = "";
      $("sheet").hidden = true;
    }
  };
  const warmup = async () => {
    await openSong(await (await fetch("songs/warmup.abc")).text());
    $("sheet").hidden = true;
  };
  $("warmup").onclick = warmup;
  $("welcome-warmup").onclick = warmup;
  $("card-again").onclick = () => {
    $("card").hidden = true;
    startPlay();
  };
  $("card-slower").onclick = () => {
    settings.speed = Math.max(25, settings.speed - 10);
    save();
    applyDisplay();
    $("card").hidden = true;
  };
  $("card-faster").onclick = () => {
    settings.speed = Math.min(100, settings.speed + 10);
    save();
    applyDisplay();
    $("card").hidden = true;
  };
  $("card-close").onclick = () => ($("card").hidden = true);
  // Leaving the app (lock screen, another app) stops listening and lets the
  // microphone go; the next Learn or Play along opens it again.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "hidden") return;
    const wasListening = !!mode && mode.kind !== "listen";
    if (mode) stopMode();
    if (mic) stopMic();
    if (wasListening) showMic(micState("on", "interrupted"));
  });
}

async function start() {
  wire();
  try {
    Object.assign(settings, JSON.parse((await loadText("settings")) || "{}"));
  } catch {
    // keep defaults
  }
  applyDisplay();
  const text = await loadText("song");
  if (text) await openSong(text, { remember: false });
  else showWelcome(true);
  if (DEV) {
    window.__pp = {
      simulate: (midis, time) => simulate && simulate(midis, time),
      get mode() {
        return mode && mode.kind;
      },
      get song() {
        return song;
      },
      get ctx() {
        return ctx;
      },
      settings,
      openSong,
    };
  }
}

start();

// Offline copy of the app (on localhost only with ?sw=1, so development
// always sees fresh files).
if ("serviceWorker" in navigator && (!DEV || new URLSearchParams(location.search).has("sw"))) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}
