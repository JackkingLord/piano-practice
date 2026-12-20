// Keeps the app on the device so it opens without internet. Bump VERSION
// whenever any of these files change.
const VERSION = "piano-practice-v3";
const FILES = [
  "./",
  "index.html",
  "manifest.webmanifest",
  "css/app.css",
  "js/app.js",
  "js/abc.js",
  "js/timeline.js",
  "js/score-view.js",
  "js/keys.js",
  "js/coach.js",
  "js/progress.js",
  "js/song-store.js",
  "js/mic-state.js",
  "js/piano.js",
  "js/fft.js",
  "js/wav.js",
  "js/listen/ear.js",
  "js/listen/notes.js",
  "js/listen/onsets.js",
  "js/listen/floor.js",
  "js/listen/mic.js",
  "js/listen/capture-worklet.js",
  "songs/warmup.abc",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/apple-touch-icon.png",
  "https://cdnjs.cloudflare.com/ajax/libs/abcjs/6.7.3/abcjs-basic-min.js",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(VERSION)
      .then((cache) => cache.addAll(FILES))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  event.respondWith(
    caches.match(event.request, { ignoreSearch: true }).then((hit) => hit || fetch(event.request)),
  );
});
