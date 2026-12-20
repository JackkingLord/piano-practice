// The room's noise level, for telling key strikes from background. It is the
// quiet end (20th percentile) of the last couple of seconds, but never more
// than twice the quietest level heard since listening began, so loud ringing
// music under the pedal cannot raise it.

export function createFloorTracker() {
  const levels = [];
  let quietest = Infinity;
  let floor = 0.0003;
  return {
    push(rms) {
      levels.push(rms);
      if (levels.length > 120) levels.shift();
      if (levels.length >= 20) {
        const sorted = [...levels].sort((a, b) => a - b);
        const quiet = sorted[Math.floor(sorted.length * 0.2)];
        quietest = Math.min(quietest, quiet);
        floor = Math.max(0.0002, Math.min(quiet, 2 * quietest));
      }
      return floor;
    },
    get floor() {
      return floor;
    },
  };
}
