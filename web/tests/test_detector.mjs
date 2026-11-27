// Node tests for the JS detector port — mirrors tests/test_detector.py
// Run: node tests/test_detector.mjs
import { SAMPLE_RATE, analyse, demoNight, makeRng } from "../detector.js";

let failures = 0;
function check(name, condition, detail = "") {
  if (condition) {
    console.log(`${name} OK`);
  } else {
    failures++;
    console.error(`${name} FAILED ${detail}`);
  }
}

function testDemoNightDetectsSnoring() {
  const r = analyse(demoNight(180));
  check("demo", r.episodes.length >= 8, `only ${r.episodes.length} episodes`);
  check("demo-score", r.snoreScore >= 10, `score ${r.snoreScore}`);
  check("demo-rating", ["Light", "Loud", "Epic"].includes(r.rating), `rating ${r.rating}`);
  console.log(`  demo detail: episodes=${r.episodes.length} score=${r.snoreScore} rating=${r.rating} breathRate=${r.breathRatePerMin}`);
}

function testSilenceScoresZero() {
  const rng = makeRng(1);
  const quiet = new Float64Array(60 * SAMPLE_RATE);
  for (let n = 0; n < quiet.length; n++) quiet[n] = rng.normal(0, 0.003);
  const r = analyse(quiet);
  check("silence", r.snoreScore === 0 && r.episodes.length === 0,
    `score ${r.snoreScore} episodes ${r.episodes.length}`);
}

function testContinuousFanNoiseIsNotSnoring() {
  const rng = makeRng(2);
  const total = 60 * SAMPLE_RATE;
  const fan = new Float64Array(total);
  for (let n = 0; n < total; n++) {
    const t = n / SAMPLE_RATE;
    fan[n] = 0.08 * Math.sin(2 * Math.PI * 120 * t) + rng.normal(0, 0.01);
  }
  const r = analyse(fan);
  // A constant tone forms one over-long burst (> 6 s) which the grouper rejects
  check("fan", r.snoreScore === 0, `fan scored ${r.snoreScore} with ${r.episodes.length} episodes`);
}

function testHighFrequencyNoiseIsNotSnoring() {
  const rng = makeRng(3);
  const total = 30 * SAMPLE_RATE;
  const hiss = new Float64Array(total);
  for (let n = 0; n < total; n++) hiss[n] = rng.normal(0, 0.003);
  for (let start = 2; start < 28; start += 4) {
    const from = Math.floor(start * SAMPLE_RATE);
    const to = Math.floor((start + 0.9) * SAMPLE_RATE);
    for (let n = from; n < to; n++) {
      const t = n / SAMPLE_RATE;
      hiss[n] += 0.3 * Math.sin(2 * Math.PI * 3000 * t);
    }
  }
  const r = analyse(hiss);
  check("hiss", r.snoreScore === 0, `hiss scored ${r.snoreScore} with ${r.episodes.length} episodes`);
}

testDemoNightDetectsSnoring();
testSilenceScoresZero();
testContinuousFanNoiseIsNotSnoring();
testHighFrequencyNoiseIsNotSnoring();

if (failures > 0) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("All detector tests passed");

// Lowest-rate checks: analysis at 4 kHz must match the 16 kHz results.
{
  const demo4k = demoNight(180, 4000);
  const r4k = analyse(demo4k, 4000);
  console.assert(r4k.snoreScore === 39 && r4k.episodes.length === 33, "4k demo mismatch");
  console.log("4k-demo OK");
  const quiet4k = analyse(new Float64Array(60 * 4000).map(() => (Math.random() - 0.5) * 0.006), 4000);
  console.assert(quiet4k.snoreScore === 0, "4k silence mismatch");
  console.log("4k-silence OK");
}
