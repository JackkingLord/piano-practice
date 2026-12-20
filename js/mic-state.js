// What the microphone is doing, and what to tell Jack about it.
// States: off, asking, on, denied, interrupted.

const MESSAGES = {
  off: "Microphone off.",
  asking: "Starting the microphone… allow it if Safari asks.",
  on: "Listening.",
  denied:
    "The microphone is blocked. On the iPad open Settings › Safari › Microphone (or Settings › Apps › Safari › Microphone), allow it, then tap the mic button again.",
  interrupted: "Listening stopped (the lock screen or another app took the sound). Tap Learn or Play along to start again.",
};

const NEXT = {
  tap: { off: "asking", denied: "asking", interrupted: "asking" },
  granted: { off: "on", asking: "on", interrupted: "on", denied: "on", on: "on" },
  denied: { asking: "denied", off: "denied", interrupted: "denied" },
  interrupted: { on: "interrupted", asking: "interrupted" },
  ended: { on: "interrupted", asking: "interrupted" },
};

export function micState(state, event) {
  const next = (NEXT[event] && NEXT[event][state]) || state;
  return { state: next, message: MESSAGES[next] };
}

// Whether an open microphone can be used again: iPad Safari can leave a
// stream ended or muted after the screen locks or a call comes in.
export function micUsable({ ctxState, trackState, muted }) {
  return ctxState === "running" && trackState === "live" && !muted;
}
