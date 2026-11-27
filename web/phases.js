// Nemuno sleep-phase estimate — sound-based only.
//
// A microphone hears movement, room noise and breathing rhythm; it
// does not read brain waves. These labels are therefore an estimate
// built from sound alone and are named as such everywhere the app
// shows them ("Awake-like / Light-like / Deep-like") with the line
// "sound-based estimate — not EEG sleep staging" beside the strip.
//
// Method: the night is cut into 5-minute epochs. Per epoch:
// - movement: seconds that are loud but are NOT part of a snore
//   episode (rolling over, bedding, getting up, room events), plus
//   the loudness variance of the quiet (non-episode) seconds
// - breathing regularity: coefficient of variation of the gaps
//   between snore-episode starts inside the epoch
// - snore presence: seconds covered by episodes
// High movement → Awake-like. Low movement with regular breathing (or
// near-silence) → Deep-like. Everything between → Light-like.

export const EPOCH_SEC = 300;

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

export function estimatePhases(samples, sr, episodes) {
  const durationSec = samples.length / sr;
  if (durationSec <= 0) return { epochs: [], breakdown: { awake: 0, light: 0, deep: 0 } };

  // One loudness value per second
  const nSec = Math.floor(durationSec);
  const secDb = new Float64Array(nSec);
  for (let s = 0; s < nSec; s++) {
    const from = s * sr;
    const to = Math.min(samples.length, from + sr);
    let sum = 0;
    for (let n = from; n < to; n++) sum += samples[n] * samples[n];
    const rms = Math.sqrt(sum / Math.max(1, to - from)) + 1e-12;
    secDb[s] = 20 * Math.log10(rms);
  }
  const floor = percentile(secDb, 20);

  // Seconds covered by a snore episode
  const inEpisode = new Uint8Array(nSec);
  for (const e of episodes) {
    const a = Math.max(0, Math.floor(e.startSec));
    const b = Math.min(nSec, Math.ceil(e.endSec));
    for (let s = a; s < b; s++) inEpisode[s] = 1;
  }

  const nEpochs = Math.max(1, Math.ceil(durationSec / EPOCH_SEC));
  const epochs = [];
  for (let ep = 0; ep < nEpochs; ep++) {
    const startSec = ep * EPOCH_SEC;
    const endSec = Math.min(durationSec, startSec + EPOCH_SEC);
    const a = Math.floor(startSec);
    const b = Math.min(nSec, Math.ceil(endSec));

    let loudNonSnore = 0, quietSecs = 0, snoreSecs = 0;
    const quietDbs = [];
    for (let s = a; s < b; s++) {
      if (inEpisode[s]) { snoreSecs++; continue; }
      quietSecs++;
      quietDbs.push(secDb[s]);
      if (secDb[s] > floor + 14) loudNonSnore++;
    }
    let std = 0;
    if (quietDbs.length > 1) {
      const mean = quietDbs.reduce((x, y) => x + y, 0) / quietDbs.length;
      std = Math.sqrt(quietDbs.reduce((x, y) => x + (y - mean) ** 2, 0) / quietDbs.length);
    }
    const loudFrac = quietSecs ? loudNonSnore / quietSecs : 0;
    const movement = loudFrac * 1.2 + Math.min(std / 18, 0.6);

    // Breathing regularity from episode-start gaps inside the epoch
    const starts = episodes
      .filter((e) => e.startSec >= startSec && e.startSec < endSec)
      .map((e) => e.startSec);
    let rhythmCv = null;
    if (starts.length >= 4) {
      const gaps = [];
      for (let k = 0; k + 1 < starts.length; k++) gaps.push(starts[k + 1] - starts[k]);
      const mean = gaps.reduce((x, y) => x + y, 0) / gaps.length;
      if (mean > 0) {
        const sd = Math.sqrt(gaps.reduce((x, y) => x + (y - mean) ** 2, 0) / gaps.length);
        rhythmCv = sd / mean;
      }
    }

    let label;
    if (movement >= 0.4) {
      label = "Awake-like";
    } else if ((rhythmCv !== null && rhythmCv <= 0.45) || (snoreSecs === 0 && std < 3.5)) {
      label = "Deep-like";
    } else {
      label = "Light-like";
    }
    epochs.push({
      startSec, label, movement: Math.round(movement * 100) / 100,
      snoreFrac: (b - a) ? Math.round((snoreSecs / (b - a)) * 100) / 100 : 0,
    });
  }

  const counts = { awake: 0, light: 0, deep: 0 };
  for (const e of epochs) {
    if (e.label === "Awake-like") counts.awake++;
    else if (e.label === "Deep-like") counts.deep++;
    else counts.light++;
  }
  const total = Math.max(1, epochs.length);
  return {
    epochs,
    breakdown: {
      awake: Math.round((counts.awake / total) * 100),
      light: Math.round((counts.light / total) * 100),
      deep: Math.round((counts.deep / total) * 100),
    },
  };
}
