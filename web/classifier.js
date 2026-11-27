// Nemuno episode classifier — feature-based, documented, no magic.
//
// Method: a hand-set logistic-style scoring ensemble. Every episode the
// detector found is described by eight acoustic features (below); four
// linear class scores (snore / voice-like / noise / movement) are built
// from those features with the weights written out in classScores(),
// then a softmax over the four scores gives the winning label and a
// confidence. The weights are constants in this file, chosen from the
// known acoustics of each sound class and verified against the
// synthetic cases in tests/test_analytics.mjs. Nothing here is a
// trained neural model and nothing is presented as one: unusual real
// sounds will still be misclassified, and the confidence says how
// close the call was.
//
// Scope limit, stated plainly: the classifier only ever sees episodes
// the detector already found, and the detector only finds
// low-frequency rhythmic bursts. A sound with almost no energy under
// 350 Hz never becomes an episode, so it is never classified at all.
//
// Features per episode:
// - centroid: spectral centroid (Hz) of the averaged episode spectrum
// - bandwidth: spectral spread (Hz) around the centroid
// - lowRatio: share of spectral energy at 60-350 Hz (as in the detector)
// - harmonicity: 0-1, energy on the harmonic comb of the strongest low
//   peak vs total — snores are strongly harmonic, noise is not
// - flatness: spectral flatness 0-1 — noise is flat, tones are not
// - zcr: zero-crossing rate of the episode waveform
// - riseTime: seconds for the envelope to climb from 10% to 90% of peak
//   (snores swell; knocks and chirps snap)
// - rhythm: 0-1 regularity of the gap to neighbouring episodes vs the
//   night median gap (breathing is regular; laughter is not)

import { frameSpectrum } from "./detector.js";

const FRAME_SEC = 0.1;

function clamp01(v) { return Math.max(0, Math.min(1, v)); }

export function episodeFeatures(samples, sr, episode, medianGap) {
  const from = Math.max(0, Math.floor(episode.startSec * sr));
  const to = Math.min(samples.length, Math.ceil(episode.endSec * sr));
  const seg = samples.slice(from, to);
  const frameLen = Math.max(16, Math.floor(sr * FRAME_SEC));
  const nFrames = Math.max(1, Math.floor(seg.length / frameLen));

  // Average magnitude spectrum over the episode frames
  let avgMags = null;
  let fftSize = 0;
  for (let f = 0; f < nFrames; f++) {
    const { mags, fftSize: size } = frameSpectrum(seg.slice(f * frameLen, (f + 1) * frameLen), sr);
    if (!avgMags) { avgMags = new Float64Array(mags.length); fftSize = size; }
    for (let b = 0; b < mags.length; b++) avgMags[b] += mags[b] / nFrames;
  }
  const binHz = sr / fftSize;
  let total = 1e-12, low = 0, weighted = 0;
  let peakMag = 0, peakFreq = 0, logSum = 0, bandCount = 0, bandSum = 0;
  for (let b = 0; b < avgMags.length; b++) {
    const freq = b * binHz;
    if (freq < 40 || freq > 1900) continue;
    const m = avgMags[b];
    total += m;
    weighted += freq * m;
    bandCount++; bandSum += m; logSum += Math.log(m + 1e-9);
    if (freq >= 60 && freq <= 350) low += m;
    if (m > peakMag) { peakMag = m; peakFreq = freq; }
  }
  const centroid = weighted / total;
  let varSum = 0;
  for (let b = 0; b < avgMags.length; b++) {
    const freq = b * binHz;
    if (freq < 40 || freq > 1900) continue;
    varSum += ((freq - centroid) ** 2) * avgMags[b];
  }
  const bandwidth = Math.sqrt(varSum / total);
  const lowRatio = low / total;
  const flatness = bandCount ? Math.exp(logSum / bandCount) / (bandSum / bandCount + 1e-12) : 0;

  // Harmonicity: energy near the harmonics of the strongest low peak
  let f0 = 0, f0Mag = 0;
  for (let b = 0; b < avgMags.length; b++) {
    const freq = b * binHz;
    if (freq >= 60 && freq <= 350 && avgMags[b] > f0Mag) { f0Mag = avgMags[b]; f0 = freq; }
  }
  let comb = 0;
  if (f0 > 0) {
    for (let k = 1; k <= 6; k++) {
      const target = f0 * k;
      if (target > 1900) break;
      const centre = Math.round(target / binHz);
      for (let b = Math.max(0, centre - 1); b <= Math.min(avgMags.length - 1, centre + 1); b++) {
        comb += avgMags[b] / 3;
      }
    }
  }
  const harmonicity = clamp01((comb / total) * 1.7);

  // Waveform features: ZCR and envelope rise time (10 ms windows)
  let crossings = 0, prev = Math.sign(seg[0] || 0);
  for (let n = 1; n < seg.length; n++) {
    const s = Math.sign(seg[n]);
    if (Math.abs(s - prev) > 0) crossings++;
    prev = s;
  }
  const zcr = seg.length > 1 ? crossings / (seg.length - 1) : 0;
  const winLen = Math.max(8, Math.floor(sr * 0.01));
  const env = [];
  for (let n = 0; n + winLen <= seg.length; n += winLen) {
    let sum = 0;
    for (let k = n; k < n + winLen; k++) sum += seg[k] * seg[k];
    env.push(Math.sqrt(sum / winLen));
  }
  const envPeak = env.length ? Math.max(...env) : 0;
  let t10 = 0, t90 = 0;
  if (envPeak > 0) {
    for (let i = 0; i < env.length; i++) if (env[i] >= 0.1 * envPeak) { t10 = i * 0.01; break; }
    for (let i = 0; i < env.length; i++) if (env[i] >= 0.9 * envPeak) { t90 = i * 0.01; break; }
  }
  const riseTime = Math.max(0, t90 - t10);

  return {
    centroid, bandwidth, lowRatio, harmonicity,
    flatness: clamp01(flatness), zcr, riseTime,
    duration: episode.duration,
    rhythm: 0.5, // filled in by classifyEpisodes, which sees the neighbours
    medianGap,
  };
}

export function classScores(f) {
  const centroidBand = (lo, hi) => clamp01(1 - Math.abs(f.centroid - (lo + hi) / 2) / ((hi - lo) / 2 + Math.abs(f.centroid - (lo + hi) / 2)));
  const bw01 = clamp01(f.bandwidth / 700);
  const steep = clamp01(1 - f.riseTime / 0.25); // 0 = slow swell, 1 = snap
  const durSweet = f.duration >= 0.4 && f.duration <= 3.0 ? 1 : 0.3;
  const scores = {
    // Snore: low, harmonic, narrow-ish, slow swell, rhythmic, low ZCR
    snore:
      2.3 * f.lowRatio +
      1.7 * f.harmonicity +
      1.1 * clamp01(1 - f.centroid / 1100) +
      0.9 * f.rhythm +
      0.7 * durSweet +
      0.8 * clamp01(1 - f.zcr * 3) -
      1.7,
    // Voice-like (speech, laughter): mid centroid, wide band, formant
    // energy above the low band, snappier onsets, shorter units
    "voice-like":
      1.9 * centroidBand(400, 1700) +
      1.2 * (1 - f.lowRatio) +
      1.0 * bw01 +
      0.8 * steep +
      0.5 * (f.duration < 0.8 ? 1 : 0.2) -
      1.8 * f.flatness -
      1.5,
    // Noise (fan wash, hiss, static bursts): flat spectrum, wide band,
    // little harmonic structure
    noise:
      2.0 * f.flatness +
      1.0 * bw01 +
      0.8 * (1 - f.harmonicity) -
      1.6,
    // Movement (knocks, rustle, bedding): broadband snap, very short,
    // no harmonic structure, irregular
    movement:
      1.8 * steep +
      1.1 * (f.duration < 0.55 ? 1 : 0) +
      1.0 * f.flatness +
      0.7 * (1 - f.rhythm) -
      2.0,
  };
  return scores;
}

export function classifyFeatures(f) {
  const scores = classScores(f);
  const labels = Object.keys(scores);
  let best = labels[0];
  for (const l of labels) if (scores[l] > scores[best]) best = l;
  // Softmax over the four scores → confidence in the winning label
  let denom = 0;
  const exps = {};
  for (const l of labels) { exps[l] = Math.exp(scores[l] - scores[best]); denom += exps[l]; }
  return { label: best, confidence: Math.round((exps[best] / denom) * 100) / 100, scores };
}

// Two-means over (peak dB, centroid) for snore-labelled episodes.
// A split counts as clean only when the two cluster means differ by at
// least 8 dB and both sides hold at least 2 episodes; the quieter side
// is labelled "distant" (possible partner). Anything else stays "near".
export function separatePartners(entries) {
  // entries: [{ index, peakDb, centroid }] for snore episodes only
  for (const e of entries) e.origin = "near";
  if (entries.length < 4) return { distant: [], splitDb: 0 };
  const xs = entries.map((e) => ({ e, x: e.peakDb / 10, y: e.centroid / 400 }));
  let lo = xs[0], hi = xs[0];
  for (const p of xs) { if (p.e.peakDb < lo.e.peakDb) lo = p; if (p.e.peakDb > hi.e.peakDb) hi = p; }
  let cA = { x: lo.x, y: lo.y }, cB = { x: hi.x, y: hi.y };
  let assign = new Array(xs.length).fill(0);
  for (let iter = 0; iter < 25; iter++) {
    let changed = false;
    xs.forEach((p, i) => {
      const dA = (p.x - cA.x) ** 2 + (p.y - cA.y) ** 2;
      const dB = (p.x - cB.x) ** 2 + (p.y - cB.y) ** 2;
      const a = dB < dA ? 1 : 0;
      if (a !== assign[i]) { assign[i] = a; changed = true; }
    });
    const groups = [[], []];
    xs.forEach((p, i) => groups[assign[i]].push(p));
    if (groups[0].length && groups[1].length) {
      cA = { x: groups[0].reduce((s, p) => s + p.x, 0) / groups[0].length, y: groups[0].reduce((s, p) => s + p.y, 0) / groups[0].length };
      cB = { x: groups[1].reduce((s, p) => s + p.x, 0) / groups[1].length, y: groups[1].reduce((s, p) => s + p.y, 0) / groups[1].length };
    }
    if (!changed) break;
  }
  const groups = [[], []];
  xs.forEach((p, i) => groups[assign[i]].push(p.e));
  if (groups[0].length < 2 || groups[1].length < 2) return { distant: [], splitDb: 0 };
  const meanDb = (g) => g.reduce((s, e) => s + e.peakDb, 0) / g.length;
  const diff = Math.abs(meanDb(groups[0]) - meanDb(groups[1]));
  if (diff < 8) return { distant: [], splitDb: diff };
  const quiet = meanDb(groups[0]) < meanDb(groups[1]) ? groups[0] : groups[1];
  for (const e of quiet) e.origin = "distant";
  return { distant: quiet, splitDb: diff };
}

export function classifyEpisodes(samples, sr, episodes) {
  // Rhythm context: median gap between consecutive episode starts
  const gaps = [];
  for (let k = 0; k + 1 < episodes.length; k++) gaps.push(episodes[k + 1].startSec - episodes[k].startSec);
  const sorted = [...gaps].sort((a, b) => a - b);
  const medianGap = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;

  const out = episodes.map((episode, i) => {
    const f = episodeFeatures(samples, sr, episode, medianGap);
    // Rhythm regularity from the nearer neighbouring gap vs the median
    const local = [];
    if (i > 0) local.push(episode.startSec - episodes[i - 1].startSec);
    if (i + 1 < episodes.length) local.push(episodes[i + 1].startSec - episode.startSec);
    if (local.length && medianGap > 0) {
      const nearest = local.reduce((a, b) => (Math.abs(b - medianGap) < Math.abs(a - medianGap) ? b : a));
      f.rhythm = clamp01(1 - Math.abs(nearest - medianGap) / medianGap);
    }
    const { label, confidence } = classifyFeatures(f);
    return { label, confidence, features: f, origin: "near" };
  });

  // Partner separation across the snore-labelled episodes only
  const snoreEntries = [];
  out.forEach((c, i) => {
    if (c.label === "snore") {
      snoreEntries.push({ index: i, peakDb: episodes[i].peakDb, centroid: c.features.centroid, origin: "near" });
    }
  });
  const { distant, splitDb } = separatePartners(snoreEntries);
  const byIndex = new Map(snoreEntries.map((e) => [e.index, e]));
  for (const e of distant) {
    const entry = byIndex.get(e.index);
    if (entry) out[e.index].origin = "distant";
  }
  return { classified: out, distantCount: distant.length, splitDb };
}
