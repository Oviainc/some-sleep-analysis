// Nemuno detector — JavaScript port of nemuno/detector.py
//
// Faithfulness notes:
// - Same constants: 100 ms frames, low band 60-350 Hz, candidate rules
//   (dB above adaptive floor + 12 / sensitivity, dB > -50, low ratio > 0.45,
//   zero-crossing rate < 0.25), same burst grouping (bridge gaps <= 0.4 s,
//   keep bursts 0.3-6.0 s), same Snore Score formula and rating bands,
//   same interruption flags and breath-rate estimate.
// - Spectrum: Python uses a Hann-windowed real FFT at the native frame
//   length. The JS version zero-pads the Hann-windowed frame to the next
//   power of two and runs a radix-2 FFT. Bin frequencies shift slightly,
//   the band ratio method and thresholds stay identical.
// - Percentile and median use linear interpolation, matching numpy defaults.

export const SAMPLE_RATE = 16000;
export const FRAME_SEC = 0.1;

// ---------- small numeric helpers ----------

function percentile(values, p) {
  const sorted = Float64Array.from(values).sort();
  if (sorted.length === 0) return 0;
  const rank = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  if (lo === hi) return sorted[lo];
  const frac = rank - lo;
  return sorted[lo] * (1 - frac) + sorted[hi] * frac;
}

function median(values) {
  return percentile(values, 50);
}

// ---------- FFT (radix-2, iterative) ----------

function fftMagnitudes(frame) {
  // frame: Float64Array (already Hann-windowed). Zero-pads to next pow2.
  let n = 1;
  while (n < frame.length) n *= 2;
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  re.set(frame);
  // Bit-reversal permutation
  for (let a = 1, b = 0; a < n; a++) {
    let bit = n >> 1;
    for (; b & bit; bit >>= 1) b ^= bit;
    b ^= bit;
    if (a < b) {
      const tr = re[a]; re[a] = re[b]; re[b] = tr;
      const ti = im[a]; im[a] = im[b]; im[b] = ti;
    }
  }
  // Butterfly passes
  for (let size = 2; size <= n; size *= 2) {
    const half = size / 2;
    const angStep = (-2 * Math.PI) / size;
    for (let base = 0; base < n; base += size) {
      for (let k = 0; k < half; k++) {
        const ang = angStep * k;
        const wr = Math.cos(ang);
        const wi = Math.sin(ang);
        const even = base + k;
        const odd = even + half;
        const tr = re[odd] * wr - im[odd] * wi;
        const ti = re[odd] * wi + im[odd] * wr;
        re[odd] = re[even] - tr;
        im[odd] = im[even] - ti;
        re[even] += tr;
        im[even] += ti;
      }
    }
  }
  const mags = new Float64Array(n / 2 + 1);
  for (let k = 0; k < mags.length; k++) {
    mags[k] = Math.hypot(re[k], im[k]);
  }
  return { mags, fftSize: n };
}

// ---------- frame features ----------

export function frameFeatures(samples, sr = SAMPLE_RATE) {
  const len = samples.length;
  if (len === 0) return { dbfs: -90, lowRatio: 0, zcr: 0 };
  let sumSq = 0;
  for (let k = 0; k < len; k++) sumSq += samples[k] * samples[k];
  const rms = Math.sqrt(sumSq / len) + 1e-12;
  const dbfs = 20 * Math.log10(rms);
  // Hann window, same shape as numpy.hanning
  const windowed = new Float64Array(len);
  for (let k = 0; k < len; k++) {
    const w = len > 1 ? 0.5 - 0.5 * Math.cos((2 * Math.PI * k) / (len - 1)) : 1;
    windowed[k] = samples[k] * w;
  }
  const { mags, fftSize } = fftMagnitudes(windowed);
  let total = 1e-12;
  let low = 0;
  for (let bin = 0; bin < mags.length; bin++) {
    const freq = (bin * sr) / fftSize;
    total += mags[bin];
    if (freq >= 60 && freq <= 350) low += mags[bin];
  }
  const lowRatio = low / total;
  // Zero-crossing rate: mean(|diff(sign(x))| > 0), matching the numpy form
  let crossings = 0;
  let prevSign = Math.sign(samples[0]);
  for (let k = 1; k < len; k++) {
    const s = Math.sign(samples[k]);
    if (Math.abs(s - prevSign) > 0) crossings++;
    prevSign = s;
  }
  const zcr = len > 1 ? crossings / (len - 1) : 0;
  return { dbfs, lowRatio, zcr };
}

export function frameSpectrum(samples, sr = SAMPLE_RATE) {
  // Hann-windowed magnitude spectrum of one frame — the same window and
  // FFT the detector uses internally, exposed for the classifier.
  const len = samples.length;
  const windowed = new Float64Array(len);
  for (let k = 0; k < len; k++) {
    const w = len > 1 ? 0.5 - 0.5 * Math.cos((2 * Math.PI * k) / (len - 1)) : 1;
    windowed[k] = samples[k] * w;
  }
  const { mags, fftSize } = fftMagnitudes(windowed);
  return { mags, fftSize };
}

export function disturbanceIndexFor(interruptions, durationSec) {
  // Breathing disturbances per hour of recording. An index for
  // discussion with a clinician — only a sleep study diagnoses apnea.
  if (!durationSec || durationSec <= 0) return 0;
  return Math.round((interruptions / (durationSec / 3600)) * 10) / 10;
}

// ---------- episodes and scoring ----------

export function intensityFor(peakDb) {
  if (peakDb >= -18) return "Epic";
  if (peakDb >= -28) return "Loud";
  if (peakDb >= -38) return "Light";
  return "Quiet";
}

function makeEpisode(startSec, endSec, peakDb, meanDb) {
  return {
    startSec,
    endSec,
    peakDb,
    meanDb,
    duration: endSec - startSec,
    intensity: intensityFor(peakDb),
  };
}

export function snoreScoreFor(durationSec, snoreSec, episodes) {
  if (durationSec <= 0) return 0;
  if (!episodes || episodes.length === 0) return 0;
  const pct = (100 * snoreSec) / durationSec;
  const weights = { Quiet: 0.5, Light: 1.0, Loud: 1.8, Epic: 3.0 };
  let weighted = 0;
  for (const e of episodes) weighted += weights[e.intensity] * e.duration;
  const w = weighted / Math.max(snoreSec, 0.1);
  return Math.round(pct * w);
}

export function ratingFor(score) {
  if (score < 10) return "Quiet";
  if (score < 25) return "Light";
  if (score < 50) return "Loud";
  return "Epic";
}

export function analyse(samples, sr = SAMPLE_RATE, sensitivity = 1.0) {
  const frameLen = Math.floor(sr * FRAME_SEC);
  const nFrames = Math.floor(samples.length / frameLen);
  const durationSec = samples.length / sr;
  if (nFrames === 0) {
    return {
      durationSec, episodes: [], snoreSec: 0, peakDb: -90,
      possibleInterruptions: 0, breathRatePerMin: 0,
      snoreScore: 0, rating: "Quiet",
    };
  }
  const dbs = new Float64Array(nFrames);
  const candidates = new Array(nFrames).fill(false);
  const feats = new Array(nFrames);
  for (let f = 0; f < nFrames; f++) {
    const seg = samples.slice(f * frameLen, (f + 1) * frameLen);
    const feat = frameFeatures(seg, sr);
    feats[f] = feat;
    dbs[f] = feat.dbfs;
  }
  const floor = percentile(dbs, 20);
  const threshold = floor + 12.0 / Math.max(sensitivity, 0.2);
  for (let f = 0; f < nFrames; f++) {
    const { dbfs, lowRatio, zcr } = feats[f];
    candidates[f] = dbfs > threshold && dbfs > -50 && lowRatio > 0.45 && zcr < 0.25;
  }
  // Group consecutive candidates into bursts, bridge gaps <= 0.4 s
  const episodes = [];
  let idx = 0;
  while (idx < nFrames) {
    if (!candidates[idx]) { idx++; continue; }
    const start = idx;
    let lastOn = idx;
    let j = idx;
    while (j < nFrames && (candidates[j] || j - lastOn <= 4)) {
      if (candidates[j]) lastOn = j;
      j++;
    }
    const end = lastOn;
    const dur = (end - start + 1) * FRAME_SEC;
    if (dur >= 0.3 && dur <= 6.0) {
      let peak = -Infinity;
      let sum = 0;
      for (let k = start; k <= end; k++) {
        if (dbs[k] > peak) peak = dbs[k];
        sum += dbs[k];
      }
      episodes.push(makeEpisode(start * FRAME_SEC, (end + 1) * FRAME_SEC, peak, sum / (end - start + 1)));
    }
    idx = Math.max(j, idx + 1);
  }
  let snoreSec = 0;
  for (const e of episodes) snoreSec += e.duration;
  // Possible breathing interruptions: gap 10-40 s after an episode,
  // followed by a Loud or Epic resumption. Flag only — never a diagnosis.
  let interruptions = 0;
  for (let k = 0; k + 1 < episodes.length; k++) {
    const gap = episodes[k + 1].startSec - episodes[k].endSec;
    if (gap >= 10.0 && gap <= 40.0 &&
        (episodes[k + 1].intensity === "Loud" || episodes[k + 1].intensity === "Epic")) {
      interruptions++;
    }
  }
  // Breath rate: median inter-episode start interval inside clusters
  let breathRate = 0;
  if (episodes.length >= 4) {
    const gaps = [];
    for (let k = 0; k + 1 < episodes.length; k++) {
      const g = episodes[k + 1].startSec - episodes[k].startSec;
      if (g >= 1.5 && g <= 12.0) gaps.push(g);
    }
    if (gaps.length > 0) breathRate = Math.round((60.0 / median(gaps)) * 10) / 10;
  }
  let peakDb = -90;
  for (let k = 0; k < nFrames; k++) if (dbs[k] > peakDb) peakDb = dbs[k];
  const snoreScore = snoreScoreFor(durationSec, snoreSec, episodes);
  return {
    durationSec,
    episodes,
    snoreSec,
    peakDb,
    possibleInterruptions: interruptions,
    breathRatePerMin: breathRate,
    snoreScore,
    rating: ratingFor(snoreScore),
  };
}

// ---------- seeded random (demo + tests) ----------

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function makeRng(seed) {
  const uniform = mulberry32(seed);
  let spare = null;
  function normal(mean = 0, std = 1) {
    // Box-Muller, mirroring the role of numpy default_rng normal draws
    if (spare !== null) {
      const v = spare;
      spare = null;
      return mean + std * v;
    }
    let u = 0;
    let v = 0;
    while (u === 0) u = uniform();
    v = uniform();
    const mag = Math.sqrt(-2 * Math.log(u));
    spare = mag * Math.sin(2 * Math.PI * v);
    return mean + std * mag * Math.cos(2 * Math.PI * v);
  }
  return { uniform, normal };
}

// ---------- demo night (port of demo_night in app.py) ----------

export function demoNight(seconds = 180, sr = SAMPLE_RATE) {
  const rng = makeRng(7);
  const total = Math.floor(seconds * sr);
  const audio = new Float64Array(total);
  for (let n = 0; n < total; n++) {
    const t = n / sr;
    let v = rng.normal(0, 0.004); // room floor
    if (rng.uniform() > 0.5) v += 0.01 * Math.sin(2 * Math.PI * 0.25 * t);
    audio[n] = v;
  }
  const starts = [];
  for (let s = 20; s < 80; s += 4) starts.push(s);
  for (let s = 100; s < 170; s += 4) starts.push(s);
  for (const start of starts) {
    const from = Math.floor(start * sr);
    const to = Math.floor((start + 0.9) * sr);
    for (let n = from; n < to && n < total; n++) {
      const t = n / sr;
      const env = Math.sin((Math.PI * (t - start)) / 0.9) ** 2;
      audio[n] += (
        0.35 * Math.sin(2 * Math.PI * 95 * t) +
        0.18 * Math.sin(2 * Math.PI * 190 * t) +
        0.06 * Math.sin(2 * Math.PI * 285 * t)
      ) * env;
    }
  }
  return audio;
}
