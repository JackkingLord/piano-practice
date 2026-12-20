// A strip of piano keys that lights the next notes (right hand blue, left
// hand orange) with their names, and flashes what was heard.

const BLACK = new Set([1, 3, 6, 8, 10]);

export function createKeys(host, low, high) {
  const lo = low - (low % 12);
  const hi = high + (11 - (high % 12));
  const wrap = document.createElement("div");
  wrap.className = "keys";
  const whites = [];
  for (let m = lo; m <= hi; m++) if (!BLACK.has(m % 12)) whites.push(m);
  const w = 100 / whites.length;
  const byMidi = new Map();
  let white = 0;
  for (let m = lo; m <= hi; m++) {
    const black = BLACK.has(m % 12);
    const key = document.createElement("div");
    key.className = `key ${black ? "black" : "white"}`;
    key.dataset.midi = String(m);
    if (black) {
      key.style.left = `${white * w - w * 0.3}%`;
      key.style.width = `${w * 0.6}%`;
    } else {
      key.style.left = `${white * w}%`;
      key.style.width = `${w}%`;
      white++;
    }
    const name = document.createElement("span");
    name.className = "name";
    key.append(name);
    wrap.append(key);
    byMidi.set(m, key);
  }
  host.replaceChildren(wrap);

  return {
    light(right, left, names) {
      for (const key of byMidi.values()) {
        key.classList.remove("r", "l");
        key.firstChild.textContent = "";
      }
      for (const [list, cls] of [[right, "r"], [left, "l"]]) {
        for (const m of list) {
          const key = byMidi.get(m);
          if (!key) continue;
          key.classList.add(cls);
          key.firstChild.textContent = (names.get(m) || "").replace(/\d+$/, "");
        }
      }
    },
    flash(midi, ok) {
      const key = byMidi.get(midi);
      if (!key) return;
      const cls = ok ? "ok" : "wrong";
      key.classList.remove("ok", "wrong");
      void key.offsetWidth;
      key.classList.add(cls);
      setTimeout(() => key.classList.remove(cls), 450);
    },
    showNames(on) {
      wrap.classList.toggle("no-names", !on);
    },
    show(on) {
      wrap.hidden = !on;
    },
  };
}
