// Fast Fourier transform and magnitude spectra for the listening code.

const windows = new Map();

// Periodic Hann window of length n (cached).
export function hann(n) {
  let w = windows.get(n);
  if (!w) {
    w = new Float32Array(n);
    for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
    windows.set(n, w);
  }
  return w;
}

// In-place radix-2 FFT; re and im must have the same power-of-two length.
export function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const step = (-2 * Math.PI) / size;
    const wr = Math.cos(step);
    const wi = Math.sin(step);
    for (let start = 0; start < n; start += size) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < half; k++) {
        const a = start + k;
        const b = a + half;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
}

const scratch = new Map();

// Magnitudes (nfft/2 bins) of x[start .. start+len) under a Hann window,
// zero-padded to nfft and scaled so a sine of amplitude A peaks near A.
export function magSpectrum(x, start, len, nfft) {
  let buf = scratch.get(nfft);
  if (!buf) {
    buf = { re: new Float64Array(nfft), im: new Float64Array(nfft) };
    scratch.set(nfft, buf);
  }
  const { re, im } = buf;
  re.fill(0);
  im.fill(0);
  const w = hann(len);
  let sum = 0;
  for (let i = 0; i < len; i++) {
    const v = x[start + i];
    re[i] = (v === undefined ? 0 : v) * w[i];
    sum += w[i];
  }
  fft(re, im);
  const out = new Float32Array(nfft / 2);
  const k = 2 / (sum || 1);
  for (let i = 0; i < out.length; i++) out[i] = Math.hypot(re[i], im[i]) * k;
  return out;
}
