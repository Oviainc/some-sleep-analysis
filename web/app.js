// Nemuno web app — open to anyone (Guest by default, optional name profile),
// one-button recording, browser-side analysis.
// Everything runs on the device: microphone audio, snippets, login data and
// history never leave the browser.
import { SAMPLE_RATE, analyse, demoNight } from "./detector.js";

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


// ---------- clip storage (IndexedDB) — one month of nights ----------
// Only episode clips are stored, downsampled to 8 kHz WAV (~1 MB per
// minute of snoring). Raw all-night audio is never stored: at full
// quality a month of nights would run to gigabytes and no browser
// quota would hold it. Retention is 31 nights, pruned automatically.
const CLIP_DB = "nemuno-clips.v1";
const RETENTION_MS = 31 * 24 * 3600 * 1000;
let currentNightId = null;

function openClipDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(CLIP_DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      const store = db.createObjectStore("nights", { keyPath: "nightId" });
      store.createIndex("started", "started");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
function idbTx(db, mode, run) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction("nights", mode);
    const store = tx.objectStore("nights");
    const out = run(store);
    tx.oncomplete = () => resolve(out && out._value);
    tx.onerror = () => reject(tx.error);
  });
}
function idbGetAll(db) {
  return new Promise((resolve, reject) => {
    const req = db.transaction("nights").objectStore("nights").getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}
function downsample8k(samples) {
  const out = new Float64Array(Math.floor(samples.length / 2));
  for (let k = 0; k < out.length; k++) out[k] = (samples[2 * k] + samples[2 * k + 1]) / 2;
  return out;
}
async function persistClips(nightId, startedIso, result, samples16k) {
  if (!result.episodes.length) return 0;
  const clips = result.episodes.map((e, index) => {
    // Rolling-buffer pad: 2 s before and after every episode, cut from
    // the full night held in memory, so clips carry the lead-in breath
    // and the settle afterwards instead of starting mid-snore.
    const pad = Math.floor(2 * SAMPLE_RATE);
    const from = Math.max(0, Math.floor(e.startSec * SAMPLE_RATE) - pad);
    const to = Math.min(samples16k.length, Math.floor(e.endSec * SAMPLE_RATE) + pad);
    return {
      index, startSec: e.startSec, duration: e.duration, peakDb: e.peakDb,
      intensity: e.intensity,
      blob: wavBlob(downsample8k(samples16k.slice(from, to)), 8000),
    };
  });
  const bytes = clips.reduce((acc, c) => acc + c.blob.size, 0);
  const db = await openClipDb();
  await idbTx(db, "readwrite", (store) => store.put({
    nightId, started: startedIso,
    profile: session ? session.name : "Guest",
    snoreScore: result.snoreScore, rating: result.rating, clips,
  }));
  db.close();
  return bytes;
}
async function pruneOldClips() {
  try {
    const db = await openClipDb();
    const all = await idbGetAll(db);
    const cutoff = Date.now() - RETENTION_MS;
    const old = all.filter((n) => new Date(n.started).getTime() < cutoff);
    for (const n of old) {
      await idbTx(db, "readwrite", (store) => store.delete(n.nightId));
    }
    db.close();
    return old.length;
  } catch { return 0; }
}
async function clipStats() {
  try {
    const db = await openClipDb();
    const all = await idbGetAll(db);
    db.close();
    let bytes = 0, count = 0;
    for (const n of all) for (const c of n.clips) { bytes += c.blob.size; count++; }
    return { nights: all.length, clips: count, bytes,
             avgPerNight: all.length ? bytes / all.length : 0,
             nightsList: [...all].sort((a, b) => b.started.localeCompare(a.started)) };
  } catch { return { nights: 0, clips: 0, bytes: 0, avgPerNight: 0, nightsList: [] }; }
}
async function refreshStorage() {
  const el = $("storageInfo");
  if (!el) return;
  const stats = await clipStats();
  let quotaText = "";
  try {
    const est = await navigator.storage.estimate();
    const usedMb = (est.usage || 0) / 1048576;
    const quotaMb = (est.quota || 0) / 1048576;
    quotaText = ` Browser storage: ${usedMb.toFixed(0)} MB used of about ${quotaMb.toFixed(0)} MB available.`;
  } catch { /* estimate unsupported */ }
  let persistedText = "";
  try { persistedText = (await navigator.storage.persisted()) ? " Cleanup protection is ON." : " Cleanup protection is off — the browser may clear old data under storage pressure."; } catch { /* unsupported */ }
  const mb = (stats.bytes / 1048576).toFixed(1);
  const projection = stats.nights
    ? ` At the current average of ${(stats.avgPerNight / 1048576).toFixed(1)} MB per night, a full month projects to about ${(stats.avgPerNight * 31 / 1048576).toFixed(0)} MB.`
    : " Record a first night to see the month projection.";
  el.textContent = `Stored clips: ${stats.clips} across ${stats.nights} night(s), ${mb} MB.${projection}${quotaText}${persistedText}`;
}
$("persistBtn").addEventListener("click", async () => {
  try { await navigator.storage.persist(); } catch { /* unsupported */ }
  refreshStorage();
});
$("pruneBtn").addEventListener("click", async () => {
  await pruneOldClips();
  renderClipLibrary();
  refreshStorage();
});
async function renderClipLibrary() {
  const box = $("clipLibrary");
  if (!box) return;
  const stats = await clipStats();
  box.innerHTML = "";
  if (!stats.nights) { box.innerHTML = '<p class="hint">No stored clips yet.</p>'; return; }
  for (const night of stats.nightsList) {
    const bytes = night.clips.reduce((a, c) => a + c.blob.size, 0);
    const row = document.createElement("div");
    row.className = "episode";
    const label = document.createElement("span");
    label.textContent = `${night.started.slice(0, 10)} · score ${night.snoreScore} · ${night.clips.length} clips · ${(bytes / 1048576).toFixed(1)} MB`;
    const btn = document.createElement("button");
    btn.type = "button"; btn.className = "btn btn-soft"; btn.textContent = "Load clips";
    btn.style.width = "auto";
    const holder = document.createElement("div");
    btn.addEventListener("click", () => {
      holder.innerHTML = "";
      for (const clip of night.clips) {
        const wrap = document.createElement("div");
        wrap.className = "episode";
        const tag = document.createElement("span");
        tag.textContent = `#${clip.index + 1} · ${(clip.startSec / 60).toFixed(1)} min · ${clip.intensity}`;
        const audio = document.createElement("audio");
        audio.controls = true;
        audio.src = URL.createObjectURL(clip.blob);
        wrap.append(tag, audio);
        holder.appendChild(wrap);
      }
      btn.disabled = true; btn.textContent = "Loaded";
    });
    row.append(label, btn);
    box.append(row, holder);
  }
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
  currentNightId = `${(session ? session.name : "Guest").toLowerCase()}-${started.toISOString()}`;
  renderResults(result, samples16k);
  setStatus(`Done. ${result.episodes.length} episode snippet(s) ready below. Save the night to keep the numbers in history.`);
}

function renderResults(result, samples16k) {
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
    const pad = Math.floor(2 * SAMPLE_RATE); // rolling buffer: 2 s pre/post roll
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
  // Persist the night's clips for the month (IndexedDB), then refresh
  // the storage meter and the clip library.
  if (currentNightId && currentStarted) {
    persistClips(currentNightId, currentStarted.toISOString(), result, samples16k)
      .then(() => { refreshStorage(); renderClipLibrary(); })
      .catch(() => { /* storage full or blocked — session playback still works */ });
  }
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
pruneOldClips().then(() => { refreshStorage(); renderClipLibrary(); });
