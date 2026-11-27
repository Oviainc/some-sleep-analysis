// Node tests for the analytics upgrade — classifier, partner
// separation, phases, disturbance index, vitals parsing.
// Run: node tests/test_analytics.mjs
import { analyse, demoNight, makeRng, disturbanceIndexFor } from "../detector.js";
import { classifyEpisodes, classifyFeatures, episodeFeatures } from "../classifier.js";
import { estimatePhases } from "../phases.js";
import { parseHeartRateMeasurement, summariseHrSamples } from "../vitals.js";

const SR = 4000;
let failures = 0;
function check(name, condition, detail = "") {
  if (condition) console.log(`${name} OK`);
  else { failures++; console.error(`${name} FAILED ${detail}`); }
}

function blank(seconds, noiseAmp = 0.003, seed = 11) {
  const rng = makeRng(seed);
  const audio = new Float64Array(Math.floor(seconds * SR));
  for (let n = 0; n < audio.length; n++) audio[n] = rng.normal(0, noiseAmp);
  return audio;
}

function snoreBurst(audio, start, dur = 0.9, scale = 0.35, f0 = 95) {
  const from = Math.floor(start * SR);
  const to = Math.floor((start + dur) * SR);
  for (let n = from; n < to && n < audio.length; n++) {
    const t = n / SR;
    const env = Math.sin((Math.PI * (t - start)) / dur) ** 2;
    audio[n] += scale * (Math.sin(2 * Math.PI * f0 * t) + 0.5 * Math.sin(2 * Math.PI * 2 * f0 * t) + 0.2 * Math.sin(2 * Math.PI * 3 * f0 * t)) * env;
  }
}

function fakeEpisode(startSec, duration, peakDb = -20) {
  return { startSec, endSec: startSec + duration, peakDb, meanDb: peakDb - 4, duration, intensity: "Loud" };
}

// ---- 1. classifier: real pipeline on the demo night → snore ----
{
  const samples = demoNight(180, SR);
  const r = analyse(samples, SR);
  const { classified, distantCount } = classifyEpisodes(samples, SR, r.episodes);
  const snore = classified.filter((c) => c.label === "snore").length;
  check("cls-demo-snore", snore >= Math.ceil(classified.length * 0.8),
    `${snore}/${classified.length} labelled snore`);
  check("cls-demo-single-cluster", distantCount === 0, `distant=${distantCount}`);
  console.log(`  demo classified: ${snore}/${classified.length} snore, distant ${distantCount}`);
}

// ---- 2. classifier: laugh-like chirp clusters are not snore ----
{
  const audio = blank(60);
  const starts = [5, 13, 22, 31, 47];
  for (const start of starts) {
    let phase = 0;
    for (let c = 0; c < 5; c++) {
      const chirpStart = start + c * 0.13;
      const from = Math.floor(chirpStart * SR);
      const to = Math.floor((chirpStart + 0.09) * SR);
      for (let n = from; n < to; n++) {
        const frac = (n - from) / (to - from);
        const freq = 800 + 800 * frac;
        phase += (2 * Math.PI * freq) / SR;
        const env = Math.sin(Math.PI * frac) ** 2;
        audio[n] += 0.3 * Math.sin(phase) * env;
      }
    }
  }
  const episodes = starts.map((s) => fakeEpisode(s, 0.61));
  const { classified } = classifyEpisodes(audio, SR, episodes);
  const notSnore = classified.filter((c) => c.label !== "snore").length;
  check("cls-laugh-not-snore", notSnore === classified.length,
    `labels: ${classified.map((c) => `${c.label}@${c.confidence}`).join(", ")}`);
}

// ---- 3. classifier: speech-like formant bursts are not snore ----
{
  const audio = blank(50);
  const starts = [4, 9, 15, 26, 38];
  for (const start of starts) {
    for (let syl = 0; syl < 3; syl++) {
      const s0 = start + syl * 0.25;
      const from = Math.floor(s0 * SR);
      const to = Math.floor((s0 + 0.18) * SR);
      for (let n = from; n < to; n++) {
        const t = n / SR;
        const frac = (n - from) / (to - from);
        const env = Math.min(1, frac / 0.06) * (1 - Math.max(0, (frac - 0.7) / 0.3));
        audio[n] += (0.35 * Math.sin(2 * Math.PI * 250 * t) + 0.9 * Math.sin(2 * Math.PI * 1100 * t) + 0.6 * Math.sin(2 * Math.PI * 2200 * t)) * 0.3 * env;
      }
    }
  }
  const episodes = starts.map((s) => fakeEpisode(s, 0.68));
  const { classified } = classifyEpisodes(audio, SR, episodes);
  const notSnore = classified.filter((c) => c.label !== "snore").length;
  check("cls-speech-not-snore", notSnore === classified.length,
    `labels: ${classified.map((c) => `${c.label}@${c.confidence}`).join(", ")}`);
}

// ---- 4. classifier: broadband noise bursts read as noise ----
{
  const rng = makeRng(5);
  const audio = blank(30);
  const starts = [3, 10, 20];
  for (const start of starts) {
    const from = Math.floor(start * SR);
    const to = Math.floor((start + 1.2) * SR);
    for (let n = from; n < to; n++) audio[n] += rng.normal(0, 0.25);
  }
  const episodes = starts.map((s) => fakeEpisode(s, 1.2));
  const { classified } = classifyEpisodes(audio, SR, episodes);
  check("cls-noise", classified.every((c) => c.label === "noise"),
    `labels: ${classified.map((c) => `${c.label}@${c.confidence}`).join(", ")}`);
}

// ---- 5. partner split: two loudness clusters → distant set ----
{
  const audio = blank(130, 0.004, 21);
  for (let k = 0; k < 13; k++) {
    snoreBurst(audio, 5 + k * 10, 0.9, 0.6);       // near, loud
    snoreBurst(audio, 10 + k * 10, 0.9, 0.075);    // far, quiet
  }
  const r = analyse(audio, SR);
  const { classified, distantCount } = classifyEpisodes(audio, SR, r.episodes);
  const snoreCount = classified.filter((c) => c.label === "snore").length;
  check("partner-episodes-found", r.episodes.length >= 16, `only ${r.episodes.length} episodes`);
  check("partner-snore-labels", snoreCount >= Math.ceil(classified.length * 0.7),
    `${snoreCount}/${classified.length} snore`);
  check("partner-distant-found", distantCount >= 5, `distant=${distantCount}`);
  console.log(`  partner detail: episodes=${r.episodes.length} snore=${snoreCount} distant=${distantCount}`);
}

// ---- 6. phases: quiet regular night reads Deep-like; active reads Awake-like ----
{
  const deepAudio = blank(600, 0.003, 31);
  for (let s = 10; s < 590; s += 4) snoreBurst(deepAudio, s, 0.9, 0.35);
  const rd = analyse(deepAudio, SR);
  const phDeep = estimatePhases(deepAudio, SR, rd.episodes);
  check("phases-deep", phDeep.breakdown.deep >= 50, `breakdown ${JSON.stringify(phDeep.breakdown)}`);

  const rng = makeRng(41);
  const activeAudio = blank(600, 0.01, 43);
  for (let t = 3; t < 595; t += 2 + rng.uniform() * 3) {
    const from = Math.floor(t * SR);
    const to = Math.floor((t + 0.4) * SR);
    for (let n = from; n < to && n < activeAudio.length; n++) activeAudio[n] += rng.normal(0, 0.3);
  }
  const ra = analyse(activeAudio, SR);
  const phActive = estimatePhases(activeAudio, SR, ra.episodes);
  check("phases-awake", phActive.breakdown.awake >= 50, `breakdown ${JSON.stringify(phActive.breakdown)}`);
  console.log(`  phases deep=${JSON.stringify(phDeep.breakdown)} active=${JSON.stringify(phActive.breakdown)}`);
}

// ---- 7. disturbance index math ----
check("disturbance-index-2", disturbanceIndexFor(14, 7 * 3600) === 2, `got ${disturbanceIndexFor(14, 7 * 3600)}`);
check("disturbance-index-6", disturbanceIndexFor(3, 1800) === 6, `got ${disturbanceIndexFor(3, 1800)}`);
check("disturbance-index-0", disturbanceIndexFor(0, 3600) === 0);

// ---- 8. vitals: BLE parsing + summary ----
{
  const v8 = new DataView(new Uint8Array([0, 72]).buffer);
  check("hr-parse-uint8", parseHeartRateMeasurement(v8) === 72);
  const v16 = new DataView(new Uint8Array([1, 80, 0]).buffer);
  check("hr-parse-uint16", parseHeartRateMeasurement(v16) === 80);
  const sum = summariseHrSamples([{ tSec: 0, hr: 60 }, { tSec: 1, hr: 70 }, { tSec: 2, hr: 80 }]);
  check("hr-summary", sum && sum.avg === 70 && sum.min === 60 && sum.max === 80 && sum.count === 3,
    JSON.stringify(sum));
  check("hr-summary-empty", summariseHrSamples([]) === null);
}

// ---- feature sanity: snore features point the right way ----
{
  const f = episodeFeatures(demoNight(60, SR), SR, fakeEpisode(20, 0.9), 4);
  check("feat-snore-lowband", f.lowRatio > 0.5 && f.centroid < 500,
    `lowRatio=${f.lowRatio.toFixed(2)} centroid=${f.centroid.toFixed(0)}`);
  const cls = classifyFeatures(f);
  check("feat-snore-class", cls.label === "snore", `${cls.label}@${cls.confidence}`);
}

if (failures > 0) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("All analytics tests passed");
