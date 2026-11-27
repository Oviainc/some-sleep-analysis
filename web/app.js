// Nemuno web app — local login, one-button recording, browser-side analysis.
// Everything runs on the device: microphone audio, snippets, login data and
// history never leave the browser.
import { SAMPLE_RATE, analyse, demoNight } from "./detector.js";

const FACTORS = ["Alcohol", "Congested", "Late meal", "Exercised", "Stressed",
  "Side sleeping", "Elevated pillow"];
const REMEDIES = ["None", "Nasal strips", "Nasal dilator", "Mouth tape",
  "Chin strap", "Positional pillow", "Humidifier", "Other"];
const INTENSITY_COLOURS = { Quiet: "#3a7d44", Light: "#7fb069", Loud: "#e0a458", Epic: "#d64545" };

const USERS_KEY = "nemuno.users.v1";
const SESSION_KEY = "nemuno.session.v1";

// ---------- tiny DOM helpers ----------
const $ = (id) => document.getElementById(id);
const authView = $("authView");
const appView = $("appView");
const sessionBox = $("sessionBox");

// ---------- local login ----------
// Storage shape: localStorage[nemuno.users.v1] = { "<name>": {salt, hash, created} }
// Passwords are hashed with SHA-256 (salted) through crypto.subtle when the
// browser exposes it (https pages and localhost do). The login exists to
// separate people sharing one browser and to gate the history view — with
// no server, a determined person with device access can clear it, and the
// UI copy says the login is local for exactly that reason.

function loadUsers() {
  try { return JSON.parse(localStorage.getItem(USERS_KEY) || "{}"); } catch { return {}; }
}
function saveUsers(users) {
  localStorage.setItem(USERS_KEY, JSON.stringify(users));
}
function randomHex(bytes) {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}
function bufferToHex(buf) {
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}
async function hashPassword(salt, password) {
  const text = `${salt}:${password}`;
  if (crypto.subtle && window.isSecureContext) {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return bufferToHex(digest);
  }
  // Fallback for non-secure contexts where subtle crypto is unavailable:
  // a plain FNV-1a style mix. Weaker, and used only so the flow still works
  // from a plain http LAN address; the login is a local gate either way.
  let h1 = 0x811c9dc5;
  let h2 = 0x1000193;
  for (let k = 0; k < text.length; k++) {
    h1 = Math.imul(h1 ^ text.charCodeAt(k), 0x01000193) >>> 0;
    h2 = Math.imul(h2 + text.charCodeAt(k), 0x85ebca6b) >>> 0;
  }
  return `fnv-${h1.toString(16)}-${h2.toString(16)}`;
}

let session = null; // { name, guest }

function setSession(next) {
  session = next;
  if (next) {
    localStorage.setItem(SESSION_KEY, JSON.stringify(next));
    authView.hidden = true;
    appView.hidden = false;
    sessionBox.hidden = false;
    $("sessionLabel").textContent = next.guest ? "Guest session" : `Logged in as ${next.name}`;
    renderHistory();
  } else {
    localStorage.removeItem(SESSION_KEY);
    authView.hidden = false;
    appView.hidden = true;
    sessionBox.hidden = true;
  }
}

function restoreSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (raw) setSession(JSON.parse(raw));
  } catch { /* corrupted session storage — stay on the login screen */ }
}

function authMessage(text, ok = false) {
  const el = $("authMessage");
  el.textContent = text;
  el.classList.toggle("ok", ok);
}

$("createAccountBtn").addEventListener("click", async () => {
  const name = $("loginName").value.trim();
  const password = $("loginPassword").value;
  if (!name || password.length < 4) {
    authMessage("Account needs a name and a password of at least 4 characters.");
    return;
  }
  const users = loadUsers();
  const key = name.toLowerCase();
  if (users[key]) {
    authMessage("A local account with that name already exists here. Log in instead.");
    return;
  }
  const salt = randomHex(16);
  users[key] = { display: name, salt, hash: await hashPassword(salt, password), created: new Date().toISOString() };
  saveUsers(users);
  authMessage("Local account created. Welcome to Nemuno.", true);
  setSession({ name, guest: false });
});

$("loginForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const name = $("loginName").value.trim();
  const password = $("loginPassword").value;
  const users = loadUsers();
  const record = users[name.toLowerCase()];
  if (!record) {
    authMessage("No local account with that name exists in this browser. Create one, or continue as guest.");
    return;
  }
  const hash = await hashPassword(record.salt, password);
  if (hash !== record.hash) {
    authMessage("Password does not match the local account.");
    return;
  }
  setSession({ name: record.display, guest: false });
});

$("guestBtn").addEventListener("click", () => setSession({ name: "Guest", guest: true }));
$("logoutBtn").addEventListener("click", () => {
  if (recording) stopRecording();
  setSession(null);
});

// ---------- factors & remedies ----------

const factorInputs = new Map();
{
  const list = $("factorList");
  for (const factor of FACTORS) {
    const label = document.createElement("label");
    const box = document.createElement("input");
    box.type = "checkbox";
    label.append(box, document.createTextNode(factor));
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

// ---------- WAV encoding (episode snippets + playback) ----------

function wavBlob(samples, sr = SAMPLE_RATE) {
  const pcm = new Int16Array(samples.length);
  for (let k = 0; k < samples.length; k++) {
    const v = Math.max(-1, Math.min(1, samples[k]));
    pcm[k] = Math.round(v * 32767);
  }
  const buffer = new ArrayBuffer(44 + pcm.length * 2);
  const view = new DataView(buffer);
  const writeText = (offset, text) => {
    for (let k = 0; k < text.length; k++) view.setUint8(offset + k, text.charCodeAt(k));
  };
  writeText(0, "RIFF");
  view.setUint32(4, 36 + pcm.length * 2, true);
  writeText(8, "WAVE");
  writeText(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sr, true);
  view.setUint32(28, sr * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeText(36, "data");
  view.setUint32(40, pcm.length * 2, true);
  for (let k = 0; k < pcm.length; k++) view.setInt16(44 + k * 2, pcm[k], true);
  return new Blob([buffer], { type: "audio/wav" });
}

function resampleTo16k(samples, fromSr) {
  if (fromSr === SAMPLE_RATE) return Float64Array.from(samples);
  const ratio = fromSr / SAMPLE_RATE;
  const outLen = Math.floor(samples.length / ratio);
  const out = new Float64Array(outLen);
  for (let n = 0; n < outLen; n++) {
    const pos = n * ratio;
    const lo = Math.floor(pos);
    const hi = Math.min(lo + 1, samples.length - 1);
    const frac = pos - lo;
    out[n] = samples[lo] * (1 - frac) + samples[hi] * frac;
  }
  return out;
}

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
  bigButton.textContent = "■ Stop & Analyse";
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
  bigButton.textContent = "● Start Recording";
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
  const samples16k = resampleTo16k(merged, nativeRate);
  const started = new Date(startedAt);
  // Yield once so the status line paints before the analysis pass runs
  setTimeout(() => finishNight(samples16k, started), 30);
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
let snippetUrls = [];

function finishNight(samples16k, started) {
  const sensitivity = Number($("sensitivity").value);
  const result = analyse(samples16k, SAMPLE_RATE, sensitivity);
  currentResult = result;
  currentStarted = started;
  renderResults(result, samples16k);
  setStatus(`Done. ${result.episodes.length} episode snippet(s) ready below. Save the night to keep the numbers in history.`);
}

function renderResults(result, samples16k) {
  const pct = result.durationSec > 0 ? (100 * result.snoreSec) / result.durationSec : 0;
  $("scoreLine").textContent = `Snore Score: ${result.snoreScore} — ${result.rating}`;
  $("detailLine").textContent =
    `Time snoring: ${pct.toFixed(1)}% (${(result.snoreSec / 60).toFixed(1)} min of ${(result.durationSec / 60).toFixed(1)} min)\n` +
    `Episodes: ${result.episodes.length}    Loudest: ${result.peakDb.toFixed(1)} dB (relative)\n` +
    `Breathing rate estimate: ${result.breathRatePerMin || "—"} /min\n` +
    `Possible breathing interruptions flagged: ${result.possibleInterruptions}`;
  drawTimeline(result);
  renderEpisodes(result, samples16k);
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

function renderEpisodes(result, samples16k) {
  for (const url of snippetUrls) URL.revokeObjectURL(url);
  snippetUrls = [];
  const list = $("episodeList");
  list.innerHTML = "";
  if (!result.episodes.length) {
    list.innerHTML = '<p class="muted">No snoring episodes detected in this recording.</p>';
    return;
  }
  result.episodes.forEach((e, index) => {
    const row = document.createElement("div");
    row.className = "episode";
    const pad = Math.floor(0.5 * SAMPLE_RATE);
    const from = Math.max(0, Math.floor(e.startSec * SAMPLE_RATE) - pad);
    const to = Math.min(samples16k.length, Math.floor(e.endSec * SAMPLE_RATE) + pad);
    const url = URL.createObjectURL(wavBlob(samples16k.slice(from, to)));
    snippetUrls.push(url);
    const audio = document.createElement("audio");
    audio.controls = true;
    audio.src = url;
    const badge = document.createElement("span");
    badge.className = `badge ${e.intensity}`;
    badge.textContent = e.intensity;
    const label = document.createElement("span");
    label.textContent = `#${index + 1} · ${(e.startSec / 60).toFixed(1)} min · ${e.duration.toFixed(1)}s · peak ${e.peakDb.toFixed(1)} dB`;
    row.append(badge, label, audio);
    list.appendChild(row);
  });
}

// ---------- demo night ----------

$("demoBtn").addEventListener("click", () => {
  if (recording) { setStatus("Stop the live recording before running the demo night."); return; }
  setStatus("Generating and analysing a simulated 3-minute night…");
  setTimeout(() => {
    const samples = demoNight(180);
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

// ---------- boot ----------
// Factor checkboxes and remedy options are built at startup in the block
// above; the remaining boot step is restoring any saved local session.
restoreSession();
