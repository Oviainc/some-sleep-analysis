// Nemuno web app — open to anyone (Guest by default, optional name profile),
// one-button recording, browser-side analysis.
// Everything runs on the device: microphone audio lives only in the
// buffer and is discarded after analysis; log points and history
// never leave the browser.
import { analyse, demoNight } from "./detector.js";

// Analysis runs at 4 kHz — the lowest sample rate with verified-identical
// detector results (snore energy lives at 60–350 Hz with harmonics under
// ~1 kHz; 2 kHz also matched on synthetic tests but leaves no headroom
// for real rooms). A night of 4 kHz audio is a quarter the size of the
// usual 16 kHz, and it is discarded after analysis regardless.
const ANALYSIS_RATE = 4000;

const FACTORS = ["Alcohol", "Congested", "Late meal", "Exercised", "Stressed",
  "Side sleeping", "Elevated pillow"];
const REMEDIES = ["None", "Nasal strips", "Nasal dilator", "Mouth tape",
  "Chin strap", "Positional pillow", "Humidifier", "Other"];
const INTENSITY_COLOURS = { Quiet: "#3a7d44", Light: "#7fb069", Loud: "#e0a458", Epic: "#d64545" };


// ---------- tiny DOM helpers ----------
const $ = (id) => document.getElementById(id);

// ---------- profile (open access) ----------
// Anyone can use Nemuno: the app boots straight into a Guest session, no
// gate, no password, no account server. A name is optional and only
// separates histories on a shared device. Names live in localStorage on
// this device; nothing is sent anywhere.

const SESSION_KEY = "nemuno.session.v2";
let session = null; // { name, guest }

function setSession(next) {
  session = next;
  localStorage.setItem(SESSION_KEY, JSON.stringify(next));
  $("sessionLabel").textContent = next.guest ? "Guest" : next.name;
  renderHistory();
}

function restoreSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (raw) { setSession(JSON.parse(raw)); return; }
  } catch { /* corrupted storage — fall through to Guest */ }
  setSession({ name: "Guest", guest: true });
}

function profileMessage(text, ok = false) {
  const el = $("authMessage");
  el.textContent = text;
  el.classList.toggle("ok", ok);
}

$("profileBtn").addEventListener("click", () => {
  const name = $("profileName").value.trim();
  if (!name) { profileMessage("Type a name first, or continue as Guest."); return; }
  setSession({ name, guest: false });
  profileMessage(`Profile set — history now saves under ${name}.`, true);
});

$("guestBtn").addEventListener("click", () => {
  setSession({ name: "Guest", guest: true });
  profileMessage("Guest profile active.", true);
});

// ---------- factors & remedies ----------

const factorInputs = new Map();
{
  const list = $("factorList");
  for (const factor of FACTORS) {
    const label = document.createElement("label");
    const box = document.createElement("input");
    box.type = "checkbox";
    const chipText = document.createElement("span");
    chipText.textContent = factor;
    label.className = "chip";
    label.append(box, chipText);
    list.appendChild(label);
    factorInputs.set(factor, box);
  }
  const select = $("remedySelect");
  for (const remedy of REMEDIES) {
    const opt = document.createElement("option");
    opt.value = remedy;
    opt.textContent = remedy;
    select.appendChild(opt);
  }
}

function resampleToAnalysis(samples, fromSr) {
  if (fromSr === ANALYSIS_RATE) return Float64Array.from(samples);
  if (fromSr > ANALYSIS_RATE) {
    // Box-average decimation: each output sample averages the source
    // window it covers, which low-passes before decimation (anti-alias).
    const ratio = fromSr / ANALYSIS_RATE;
    const outLen = Math.floor(samples.length / ratio);
    const out = new Float64Array(outLen);
    for (let n = 0; n < outLen; n++) {
      const lo = Math.floor(n * ratio);
      const hi = Math.min(samples.length, Math.floor((n + 1) * ratio));
      let sum = 0;
      for (let k = lo; k < hi; k++) sum += samples[k];
      out[n] = sum / Math.max(1, hi - lo);
    }
    return out;
  }
  const ratio = fromSr / ANALYSIS_RATE;
  const outLen = Math.floor(samples.length / ratio);
  const out = new Float64Array(outLen);
  for (let n = 0; n < outLen; n++) {
    const pos = n * ratio;
    const lo = Math.floor(pos);
    const hi = Math.min(lo + 1, samples.length - 1);
    out[n] = samples[lo] * (1 - (pos - lo)) + samples[hi] * (pos - lo);
  }
  return out;
}

// ---------- log points (text only) ----------
// Audio is never kept. The night's audio lives in the rolling buffer
// (rawChunks, then the resampled pass) and is discarded as soon as the
// analysis has produced its log points. What persists is text: one
// point per episode {t, dur, peak, intensity} plus the night summary
// in history. A night is a few KB, so points are kept forever.
// Retention: forever. Log points are a few KB per night, so no
// automatic pruning exists — points leave only when the user deletes
// them (button below) or clears the browser's site data.
let currentNightId = null;

function logKey() {
  const name = session ? session.name.toLowerCase() : "guest";
  return `nemuno.logpoints.${name}`;
}
function loadLogNights() {
  try { return JSON.parse(localStorage.getItem(logKey()) || "[]"); } catch { return []; }
}
function saveLogPoints(nightId, startedIso, result) {
  const nights = loadLogNights().filter((n) => n.nightId !== nightId);
  nights.push({
    nightId, started: startedIso,
    points: result.episodes.map((e) => ({
      t: Math.round(e.startSec * 10) / 10,
      dur: Math.round(e.duration * 10) / 10,
      peak: Math.round(e.peakDb * 10) / 10,
      intensity: e.intensity,
    })),
  });
  try { localStorage.setItem(logKey(), JSON.stringify(nights)); } catch { /* storage full — history summary still saved separately */ }
}
function refreshStorage() {
  const el = $("storageInfo");
  if (!el) return;
  const nights = loadLogNights();
  const points = nights.reduce((a, n) => a + n.points.length, 0);
  let bytes = 0;
  try { bytes = (localStorage.getItem(logKey()) || "").length; } catch { /* ignore */ }
  const kb = (bytes / 1024).toFixed(1);
  const perNight = nights.length ? bytes / nights.length : 0;
  const projection = nights.length
    ? ` At the current average of ${(perNight / 1024).toFixed(1)} KB per night, a month of nights is about ${(perNight * 31 / 1024).toFixed(0)} KB of text.`
    : " Record a first night to see the (tiny) text footprint.";
  el.textContent = `Log points stored: ${points} across ${nights.length} night(s), ${kb} KB of text. Audio stored: none — the buffer is discarded after every analysis.${projection}`;
}
$("persistBtn").addEventListener("click", async () => {
  try { await navigator.storage.persist(); } catch { /* unsupported */ }
  refreshStorage();
});
$("pruneBtn").addEventListener("click", () => {
  if (!window.confirm("Delete ALL stored log points for this profile? Night summaries in history stay.")) return;
  try { localStorage.removeItem(logKey()); } catch { /* ignore */ }
  renderLogLibrary(); refreshStorage();
});

function renderLogLibrary() {
  const box = $("logLibrary");
  if (!box) return;
  const nights = [...loadLogNights()].sort((a, b) => b.started.localeCompare(a.started));
  box.innerHTML = "";
  if (!nights.length) { box.innerHTML = '<p class="hint">No log points yet.</p>'; return; }
  for (const night of nights.slice(0, 31)) {
    const row = document.createElement("div");
    row.className = "episode";
    const label = document.createElement("span");
    label.textContent = `${night.started.slice(0, 10)} · ${night.points.length} points`;
    const btn = document.createElement("button");
    btn.type = "button"; btn.className = "btn btn-soft"; btn.textContent = "Show points";
    btn.style.width = "auto";
    const holder = document.createElement("div");
    btn.addEventListener("click", () => {
      holder.innerHTML = night.points.map((p) =>
        `<div class="episode"><span class="badge ${p.intensity}">${p.intensity}</span><span>${(p.t / 60).toFixed(1)} min · ${p.dur.toFixed(1)}s · peak ${p.peak.toFixed(1)} dB</span></div>`).join("");
      btn.disabled = true; btn.textContent = "Shown";
    });
    row.append(label, btn);
    box.append(row, holder);
  }
}
$("exportLogBtn").addEventListener("click", () => {
  const lines = [["night", "episode_min", "duration_sec", "peak_db", "intensity"].join(",")];
  for (const night of loadLogNights()) {
    for (const p of night.points) {
      lines.push([night.started, (p.t / 60).toFixed(2), p.dur, p.peak, p.intensity].join(","));
    }
  }
  const blob = new Blob([lines.join("\n")], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url; link.download = "nemuno-log-points.csv"; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
});

// ---------- recording ----------

let recording = false;
let audioCtx = null;
let mediaStream = null;
let captureNode = null;
let analyserNode = null;
let rawChunks = [];
let nativeRate = 44100;
let startedAt = null;
let timerId = null;
let meterId = null;
let wakeLock = null;

const bigButton = $("bigButton");
const statusLine = $("statusLine");

function setStatus(text) { statusLine.textContent = text; }

function formatElapsed(totalSec) {
  const h = String(Math.floor(totalSec / 3600)).padStart(2, "0");
  const m = String(Math.floor((totalSec % 3600) / 60)).padStart(2, "0");
  const s = String(Math.floor(totalSec % 60)).padStart(2, "0");
  return `${h}:${m}:${s}`;
}

async function startRecording() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    setStatus("Microphone access needs a secure page (https or localhost) in a modern browser.");
    return;
  }
  try {
    mediaStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
  } catch {
    setStatus("Microphone permission was denied. Allow mic access for this page, then push the button again.");
    return;
  }
  audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  nativeRate = audioCtx.sampleRate;
  const source = audioCtx.createMediaStreamSource(mediaStream);
  analyserNode = audioCtx.createAnalyser();
  analyserNode.fftSize = 2048;
  source.connect(analyserNode);
  rawChunks = [];

  try {
    await audioCtx.audioWorklet.addModule("recorder-worklet.js");
    captureNode = new AudioWorkletNode(audioCtx, "nemuno-recorder");
    captureNode.port.onmessage = (event) => rawChunks.push(event.data);
    const silentGain = audioCtx.createGain();
    silentGain.gain.value = 0;
    source.connect(captureNode);
    captureNode.connect(silentGain);
    silentGain.connect(audioCtx.destination);
  } catch {
    // Fallback for browsers without AudioWorklet module support
    captureNode = audioCtx.createScriptProcessor(4096, 1, 1);
    captureNode.onaudioprocess = (event) => {
      rawChunks.push(Float32Array.from(event.inputBuffer.getChannelData(0)));
    };
    source.connect(captureNode);
    captureNode.connect(audioCtx.destination);
  }

  try { wakeLock = await navigator.wakeLock.request("screen"); } catch { wakeLock = null; }

  recording = true;
  startedAt = Date.now();
  bigButton.querySelector(".rec-text").textContent = "Stop";
  bigButton.classList.add("recording");
  setStatus("Recording… keep this tab open and the device awake. Analysis runs when the button stops the night.");
  timerId = setInterval(() => {
    $("elapsedLabel").textContent = formatElapsed((Date.now() - startedAt) / 1000);
  }, 500);
  const meterData = new Float32Array(analyserNode.fftSize);
  meterId = setInterval(() => {
    analyserNode.getFloatTimeDomainData(meterData);
    let sumSq = 0;
    for (let k = 0; k < meterData.length; k++) sumSq += meterData[k] * meterData[k];
    const rms = Math.sqrt(sumSq / meterData.length);
    $("levelMeter").style.width = `${Math.min(100, rms * 240)}%`;
  }, 100);
}

async function stopRecording() {
  recording = false;
  clearInterval(timerId);
  clearInterval(meterId);
  $("levelMeter").style.width = "0%";
  bigButton.querySelector(".rec-text").textContent = "Start";
  bigButton.classList.remove("recording");
  if (captureNode) { try { captureNode.disconnect(); } catch { /* already closed */ } }
  if (mediaStream) for (const track of mediaStream.getTracks()) track.stop();
  if (audioCtx) { try { await audioCtx.close(); } catch { /* already closed */ } }
  if (wakeLock) { try { await wakeLock.release(); } catch { /* already released */ } wakeLock = null; }

  const totalLen = rawChunks.reduce((acc, chunk) => acc + chunk.length, 0);
  const merged = new Float32Array(totalLen);
  let offset = 0;
  for (const chunk of rawChunks) { merged.set(chunk, offset); offset += chunk.length; }
  rawChunks = [];
  if (totalLen === 0) {
    setStatus("No audio was captured. Check the microphone, then push the button again.");
    return;
  }
  setStatus("Analysing the night…");
  const samples = resampleToAnalysis(merged, nativeRate);
  const started = new Date(startedAt);
  // Yield once so the status line paints before the analysis pass runs
  setTimeout(() => finishNight(samples, started), 30);
}

bigButton.addEventListener("click", () => {
  if (recording) stopRecording(); else startRecording();
});

$("sensitivity").addEventListener("input", (event) => {
  $("sensitivityVal").textContent = Number(event.target.value).toFixed(1);
});

// ---------- results ----------

let currentResult = null;
let currentStarted = null;

function finishNight(samples, started) {
  const sensitivity = Number($("sensitivity").value);
  const result = analyse(samples, ANALYSIS_RATE, sensitivity);
  currentResult = result;
  currentStarted = started;
  currentNightId = `${(session ? session.name : "Guest").toLowerCase()}-${started.toISOString()}`;
  renderResults(result);
  setStatus(`Done. ${result.episodes.length} log point(s) below — audio discarded. Save the night to keep the summary in history.`);
}

function renderResults(result) {
  const pct = result.durationSec > 0 ? (100 * result.snoreSec) / result.durationSec : 0;
  $("scoreLine").textContent = `Snore Score: ${result.snoreScore} — ${result.rating}`;
  $("scoreDialNum").textContent = String(result.snoreScore);
  $("ratingBadge").textContent = result.rating;
  const ring = $("scoreDialRing");
  const frac = Math.min(result.snoreScore, 100) / 100;
  ring.style.strokeDashoffset = String(527.8 * (1 - frac));
  $("statSnoring").textContent = `${pct.toFixed(0)}%`;
  $("statEpisodes").textContent = String(result.episodes.length);
  $("statLoudest").textContent = `${result.peakDb.toFixed(0)} dB`;
  $("statBreath").textContent = result.breathRatePerMin ? String(result.breathRatePerMin) : "—";
  $("statFlags").textContent = result.possibleInterruptions
    ? `⚠ ${result.possibleInterruptions} possible breathing interruption(s) flagged — worth raising with a clinician.`
    : "";
  $("detailLine").textContent =
    `Time snoring: ${pct.toFixed(1)}% (${(result.snoreSec / 60).toFixed(1)} min of ${(result.durationSec / 60).toFixed(1)} min)\n` +
    `Episodes: ${result.episodes.length}    Loudest: ${result.peakDb.toFixed(1)} dB (relative)\n` +
    `Breathing rate estimate: ${result.breathRatePerMin || "—"} /min\n` +
    `Possible breathing interruptions flagged: ${result.possibleInterruptions}`;
  drawTimeline(result);
  renderEpisodes(result);
}

function drawTimeline(result) {
  const canvas = $("timelineCanvas");
  const width = canvas.clientWidth || 640;
  canvas.width = width;
  const height = canvas.height;
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = "#101418";
  ctx.fillRect(0, 0, width, height);
  if (!result || result.durationSec === 0) return;
  for (const e of result.episodes) {
    const x = (width * e.startSec) / result.durationSec;
    const barH = Math.min(height - 10, Math.max(8, (e.peakDb + 60) * 1.6));
    const barW = Math.max(2, (width * e.duration) / result.durationSec);
    ctx.fillStyle = INTENSITY_COLOURS[e.intensity];
    ctx.fillRect(x, height - barH, barW, barH);
  }
}

function renderEpisodes(result) {
  const list = $("episodeList");
  list.innerHTML = "";
  if (!result.episodes.length) {
    list.innerHTML = '<p class="muted">No snoring episodes detected in this recording.</p>';
  } else {
    result.episodes.forEach((e, index) => {
      const row = document.createElement("div");
      row.className = "episode";
      const badge = document.createElement("span");
      badge.className = `badge ${e.intensity}`;
      badge.textContent = e.intensity;
      const label = document.createElement("span");
      label.textContent = `#${index + 1} · ${(e.startSec / 60).toFixed(1)} min · ${e.duration.toFixed(1)}s · peak ${e.peakDb.toFixed(1)} dB`;
      row.append(badge, label);
      list.appendChild(row);
    });
  }
  // Keep the text, discard the audio: log points persist, the buffer goes.
  if (currentNightId && currentStarted) {
    saveLogPoints(currentNightId, currentStarted.toISOString(), result);
    refreshStorage();
    renderLogLibrary();
  }
}

// ---------- demo night ----------

$("demoBtn").addEventListener("click", () => {
  if (recording) { setStatus("Stop the live recording before running the demo night."); return; }
  setStatus("Generating and analysing a simulated 3-minute night…");
  setTimeout(() => {
    const samples = demoNight(180, ANALYSIS_RATE);
    const started = new Date(Date.now() - 180 * 1000);
    finishNight(samples, started);
  }, 30);
});

// ---------- history (localStorage, per local user) ----------

function historyKey() {
  const name = session ? session.name.toLowerCase() : "guest";
  return `nemuno.history.${name}`;
}
function loadHistory() {
  try { return JSON.parse(localStorage.getItem(historyKey()) || "[]"); } catch { return []; }
}
function saveHistory(rows) {
  try {
    localStorage.setItem(historyKey(), JSON.stringify(rows));
  } catch {
    $("saveMessage").textContent = "Browser storage is full — export the CSV and clear older nights.";
  }
}

$("saveNightBtn").addEventListener("click", () => {
  if (!currentResult) {
    $("saveMessage").textContent = "Record a night or run the demo first.";
    return;
  }
  const r = currentResult;
  const factors = FACTORS.filter((f) => factorInputs.get(f).checked);
  const rows = loadHistory();
  rows.push({
    started: (currentStarted || new Date()).toISOString(),
    durationSec: r.durationSec,
    snoreScore: r.snoreScore,
    rating: r.rating,
    snoreSec: r.snoreSec,
    peakDb: r.peakDb,
    episodes: r.episodes.length,
    breathRate: r.breathRatePerMin,
    interruptions: r.possibleInterruptions,
    factors,
    remedy: $("remedySelect").value,
    notes: $("notesField").value.trim(),
  });
  saveHistory(rows);
  renderHistory();
  $("saveMessage").textContent = "Night saved to local history.";
});

function renderHistory() {
  const rows = loadHistory();
  const body = $("historyBody");
  body.innerHTML = "";
  if (!rows.length) {
    body.innerHTML = '<tr><td colspan="8" class="muted">No saved nights yet.</td></tr>';
  } else {
    for (const row of [...rows].reverse()) {
      const pct = row.durationSec > 0 ? (100 * row.snoreSec) / row.durationSec : 0;
      const tr = document.createElement("tr");
      const cells = [
        row.started.slice(0, 16).replace("T", " "),
        String(row.snoreScore),
        row.rating,
        `${pct.toFixed(1)}%`,
        `${Number(row.peakDb).toFixed(0)} dB`,
        String(row.episodes),
        row.remedy || "None",
        (row.factors || []).join(", "),
      ];
      for (const cell of cells) {
        const td = document.createElement("td");
        td.textContent = cell;
        tr.appendChild(td);
      }
      body.appendChild(tr);
    }
  }
  const cards = $("historyCards");
  cards.innerHTML = "";
  if (!rows.length) {
    cards.innerHTML = '<p class="hint">No saved nights yet — saved nights appear here as cards.</p>';
  } else {
    for (const row of [...rows].reverse().slice(0, 14)) {
      const pct2 = row.durationSec > 0 ? (100 * row.snoreSec) / row.durationSec : 0;
      const card = document.createElement("div");
      card.className = "history-card";
      const score = document.createElement("div");
      score.className = "history-score";
      score.textContent = String(row.snoreScore);
      const meta = document.createElement("div");
      meta.className = "history-meta";
      const title = document.createElement("strong");
      title.textContent = `${row.started.slice(0, 10)} · ${row.rating}`;
      meta.append(title, document.createTextNode(
        `${pct2.toFixed(0)}% snoring · ${row.episodes} episodes · ${row.remedy || "No remedy"}`));
      card.append(score, meta);
      cards.appendChild(card);
    }
  }
  drawTrend(rows);
}

function drawTrend(rows) {
  const canvas = $("trendCanvas");
  const width = canvas.clientWidth || 640;
  canvas.width = width;
  const height = canvas.height;
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = "#101418";
  ctx.fillRect(0, 0, width, height);
  const recent = rows.slice(-30);
  if (recent.length < 2) return;
  const maxScore = Math.max(100, ...recent.map((r) => r.snoreScore));
  ctx.strokeStyle = "#7fb069";
  ctx.lineWidth = 2;
  ctx.beginPath();
  recent.forEach((row, index) => {
    const x = (index * width) / (recent.length - 1);
    const y = 65 - (55 * row.snoreScore) / maxScore;
    if (index === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  });
  ctx.stroke();
}

$("exportCsvBtn").addEventListener("click", () => {
  const rows = loadHistory();
  const escape = (value) => `"${String(value ?? "").replaceAll('"', '""')}"`;
  const lines = [["started", "snore_score", "rating", "snore_sec", "peak_db", "episodes", "remedy", "factors"].join(",")];
  for (const row of rows) {
    lines.push([
      row.started, row.snoreScore, row.rating, Number(row.snoreSec).toFixed(1),
      Number(row.peakDb).toFixed(1), row.episodes, escape(row.remedy || ""),
      escape((row.factors || []).join("; ")),
    ].join(","));
  }
  const blob = new Blob([lines.join("\n")], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "nemuno-history.csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
});

window.addEventListener("resize", () => {
  if (currentResult) drawTimeline(currentResult);
  renderHistory();
});


// ---------- tab navigation ----------
function gotoScreen(name) {
  for (const s of document.querySelectorAll(".screen")) {
    s.classList.toggle("active", s.dataset.screen === name);
  }
  for (const t of document.querySelectorAll(".tab")) {
    t.classList.toggle("active", t.dataset.goto === name);
  }
  window.scrollTo({ top: 0 });
  if (name === "trends") renderHistory();
  if (name === "results" && currentResult) drawTimeline(currentResult);
}
for (const el of document.querySelectorAll("[data-goto]")) {
  el.addEventListener("click", () => gotoScreen(el.dataset.goto));
}

// ---------- boot ----------
// Factor chips and remedy options are built at startup in the block
// above; boot restores the saved profile, or starts as Guest — the app
// is open to anyone, with no login gate.
restoreSession();
refreshStorage(); renderLogLibrary();
