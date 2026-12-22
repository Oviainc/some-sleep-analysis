// Nemuno web app — open to anyone (Guest by default, optional name profile),
// one-button recording, browser-side analysis.
// Everything runs on the device: microphone audio lives only in the
// buffer and is discarded after analysis; log points and history
// never leave the browser.
import { analyse, demoNight, snoreScoreFor, ratingFor, disturbanceIndexFor, frameFeatures } from "./detector.js?v=11";
import { classifyEpisodes } from "./classifier.js?v=11";
import { estimatePhases } from "./phases.js?v=11";
import { connectHeartRate, summariseHrSamples } from "./vitals.js?v=11";

// Analysis runs at 4 kHz — the lowest sample rate with verified-identical
// detector results (snore energy lives at 60–350 Hz with harmonics under
// ~1 kHz; 2 kHz also matched on synthetic tests but leaves no headroom
// for real rooms). A night of 4 kHz audio is a quarter the size of the
// usual 16 kHz, and it is discarded after analysis regardless.
// Build stamp — shown on screen so any device can be checked at a
// glance. Every release bumps BUILD and the ?v= on the imports above
// and on the script tag in index.html, so phones fetch fresh code
// instead of running a cached old build (the silent cause of more
// than one "still not working" report).
const BUILD = "2026-12-22.11";

const ANALYSIS_RATE = 4000;

const FACTORS = ["Alcohol", "Congested", "Late meal", "Exercised", "Stressed",
  "Side sleeping", "Elevated pillow"];
const REMEDIES = ["None", "Nasal strips", "Nasal dilator", "Mouth tape",
  "Chin strap", "Positional pillow", "Humidifier", "Other"];
const INTENSITY_COLOURS = { Quiet: "#3a7d44", Light: "#7fb069", Loud: "#e0a458", Epic: "#d64545" };

// ---------- loudness calibration ----------
// Stored raw values are always relative dBFS. A calibration offset
// (meter reading minus measured relative peak, from the Profile
// capture) is added at display time only, and displays say which
// world the number lives in: "dB (calibrated)" or "dB (relative)".
const CALIB_KEY = "nemuno.calib";
let calib = null;
try { calib = JSON.parse(localStorage.getItem(CALIB_KEY) || "null"); } catch { calib = null; }
function calibOffsetDb() { return calib && Number.isFinite(calib.offsetDb) ? calib.offsetDb : 0; }
function dbTag() { return calibOffsetDb() !== 0 ? "calibrated" : "relative"; }
function fmtDb(v, digits = 0) { return `${(v + calibOffsetDb()).toFixed(digits)} dB (${dbTag()})`; }

// ---------- heart-rate strap state ----------
let hrConnection = null;
let hrSamplesRaw = []; // [{ tMs, hr }] during a night
let currentHrSummary = null;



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
  if ($("recName")) $("recName").value = next.guest ? "" : next.name;
  if ($("profileName")) $("profileName").value = next.guest ? "" : next.name;
  refreshFollowList();
  renderHistory();
  if (typeof renderLogLibrary === "function") renderLogLibrary();
  if (typeof refreshStorage === "function") refreshStorage();
}

// Every name that already has data on this device, plus the current one.
function knownNames() {
  const names = new Set(["guest"]);
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i) || "";
      const m = k.match(/^nemuno\.(?:history|logs)\.(.+)$/);
      if (m) names.add(m[1]);
    }
  } catch { /* storage unavailable */ }
  if (session) names.add(session.name.toLowerCase());
  return [...names];
}

function refreshFollowList() {
  const sel = $("followSelect");
  if (!sel) return;
  const current = session ? session.name.toLowerCase() : "guest";
  sel.innerHTML = "";
  for (const n of knownNames()) {
    const opt = document.createElement("option");
    opt.value = n;
    opt.textContent = n === "guest" ? "Guest" : n.charAt(0).toUpperCase() + n.slice(1);
    if (n === current) opt.selected = true;
    sel.appendChild(opt);
  }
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


// ---------- record-screen name + follow + mic test ----------

$("recNameBtn").addEventListener("click", () => {
  const name = $("recName").value.trim();
  if (!name) { $("recNameMsg").textContent = "Type a name first, or keep sleeping as Guest."; return; }
  setSession({ name, guest: false });
  $("recNameMsg").textContent = `Saving under ${name} — every night from Start now lands in that history.`;
});

$("followSelect").addEventListener("change", () => {
  const n = $("followSelect").value;
  if (n === "guest") setSession({ name: "Guest", guest: true });
  else setSession({ name: n.charAt(0).toUpperCase() + n.slice(1), guest: false });
});

$("micTestBtn").addEventListener("click", async () => {
  const out = $("micTestStatus");
  if (recording) { out.textContent = "A recording is running — the microphone is already working."; return; }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    out.textContent = iosAltBrowser() ? IOS_MIC_MSG
      : "This browser cannot reach a microphone at all (common inside in-app browsers — open the link in the full browser). Start cannot work here.";
    return;
  }
  out.textContent = "Listening for 3 seconds — speak or tap near the mic…";
  let stream = null, ctx = null;
  try {
    // Same iOS rule as Start: the audio engine must be created and
    // resumed inside the tap, before the await — created after it, the
    // context stays suspended, the analyser reads zeros, and a working
    // microphone falsely reports "heard almost nothing".
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    if (ctx.state === "suspended") { try { await ctx.resume(); } catch { /* retried after connect */ } }
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (ctx.state === "suspended") { try { await ctx.resume(); } catch { /* verdict below names it */ } }
    const srcNode = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    srcNode.connect(analyser);
    const buf = new Float32Array(analyser.fftSize);
    let peak = 0;
    const t0 = performance.now();
    await new Promise((resolve) => {
      const tick = () => {
        analyser.getFloatTimeDomainData(buf);
        for (const v of buf) peak = Math.max(peak, Math.abs(v));
        if (performance.now() - t0 < 3000) requestAnimationFrame(tick); else resolve();
      };
      tick();
    });
    const db = peak > 0 ? (20 * Math.log10(peak)).toFixed(1) : "-inf";
    out.textContent = ctx.state === "suspended"
      ? "The microphone opened, but the browser kept the audio engine suspended — tap the test button once more; if it repeats, close the tab and reopen the link."
      : peak > 0.01
      ? `Microphone works — loudest moment ${db} dB (relative). Start will record.`
      : "Microphone opened but heard almost nothing — check the mic is not muted or covered, then test again.";
  } catch (err) {
    out.textContent = err && err.name === "NotAllowedError"
      ? "Microphone permission is denied for this site — allow the microphone in the browser site settings, then test again. That denial is what makes Start look dead."
      : err && err.name === "NotFoundError"
        ? "No microphone found on this device."
        : "Microphone is busy or unavailable — close other apps using it (calls, recorders), then test again.";
  } finally {
    if (stream) for (const t of stream.getTracks()) t.stop();
    if (ctx) ctx.close();
  }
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
    hr: result.hrSummary || null,
    hrSamples: result.hrSamplesText || [],
    points: result.episodes.map((e) => ({
      t: Math.round(e.startSec * 10) / 10,
      dur: Math.round(e.duration * 10) / 10,
      peak: Math.round(e.peakDb * 10) / 10,
      intensity: e.intensity,
      cls: e.cls || "snore",
      conf: e.conf ?? 1,
      origin: e.origin || "near",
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
      holder.innerHTML = night.points.map((p) => {
        const cls = p.cls || "snore";
        const clsBadge = cls === "snore" && (p.origin || "near") === "near"
          ? "" : ` <span class="badge ${p.origin === "distant" ? "cls-distant" : "cls-" + cls.split("-")[0]}">${p.origin === "distant" ? "distant" : cls} ${Math.round((p.conf ?? 1) * 100)}%</span>`;
        return `<div class="episode"><span class="badge ${p.intensity}">${p.intensity}</span><span>${(p.t / 60).toFixed(1)} min · ${p.dur.toFixed(1)}s · peak ${fmtDb(p.peak, 1)}</span>${clsBadge}</div>`;
      }).join("");
      btn.disabled = true; btn.textContent = "Shown";
    });
    row.append(label, btn);
    box.append(row, holder);
  }
}
$("exportLogBtn").addEventListener("click", () => {
  const peakHeader = calibOffsetDb() !== 0 ? "peak_db_calibrated" : "peak_db_relative";
  const lines = [["night", "episode_min", "duration_sec", peakHeader, "intensity", "class", "confidence", "origin"].join(",")];
  for (const night of loadLogNights()) {
    for (const p of night.points) {
      lines.push([night.started, (p.t / 60).toFixed(2), p.dur, (p.peak + calibOffsetDb()).toFixed(1), p.intensity, p.cls || "snore", p.conf ?? "", p.origin || "near"].join(","));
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

// ---------- device environment ----------
// Three shells on iPhone cannot record, each for a named reason:
// Chrome/Firefox/Edge iOS (Apple gives them no mic API), and in-app
// webviews (a link opened inside a chat or mail app — the host app
// decides, and most hosts block the mic). Real Safari records fine.
function detectEnv() {
  const ua = navigator.userAgent || "";
  const ios = /iPhone|iPad|iPod/.test(ua);
  const altShell = /CriOS|FxiOS|EdgiOS|OPiOS/.test(ua);
  const webview = ios && /AppleWebKit/.test(ua) && !/Safari\//.test(ua) && !altShell;
  const safari = ios && /Version\//.test(ua) && /Safari\//.test(ua);
  return { ios, altShell, webview, safari,
           secure: window.isSecureContext === true,
           micApi: !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia) };
}

function renderDeviceCheck() {
  const box = $("deviceCheck");
  if (!box) return;
  const env = detectEnv();
  const rows = [];
  rows.push([env.secure, env.secure ? "Page is secure (https) — mic allowed by the browser" : "Page is NOT secure — mic blocked until the page is https"]);
  if (env.ios && env.altShell) rows.push([false, "Browser shell: Chrome/Firefox/Edge on iPhone — Apple gives these no microphone. Open the link in Safari."]);
  else if (env.webview) rows.push([false, "Opened inside another app (in-app browser) — the host app controls the mic and most block it. Use the share / open-in-Safari action, then record there."]);
  else if (env.ios) rows.push([true, "Browser shell: Safari on iPhone — microphone supported"]);
  else rows.push([true, "Browser shell: full browser — microphone supported"]);
  rows.push([env.micApi, env.micApi ? "Microphone API present in this browser" : "Microphone API missing in this browser — Start cannot work here"]);
  box.innerHTML = "";
  for (const [ok, text] of rows) {
    const p = document.createElement("p");
    p.className = "hint";
    p.textContent = `${ok ? "OK —" : "BLOCKED —"} ${text}`;
    box.appendChild(p);
  }
  if (env.ios && (env.altShell || env.webview) && !recording) {
    setStatus("This browser cannot record on iPhone. Open this link in Safari — the Device check below names the blocker.");
  }
}

// iOS: every non-Safari browser (Chrome/Firefox/Edge on iPhone) is a
// WebKit shell, and Apple does not give those shells microphone access
// via getUserMedia. Detect them so the message can name the real fix.
function iosAltBrowser() {
  return /CriOS|FxiOS|EdgiOS|OPiOS/.test(navigator.userAgent || "");
}
const IOS_MIC_MSG = "This browser cannot reach the microphone on iPhone — Apple limits mic access to Safari. Open this same link in Safari and the button works.";

async function startRecording() {
  try { await startRecordingInner(); }
  catch (err) {
    setStatus(`Start hit a problem (${err && err.name ? err.name : "error"}${err && err.message ? `: ${err.message}` : ""}). The Device check below may name the cause.`);
  }
}

async function startRecordingInner() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    setStatus(iosAltBrowser() ? IOS_MIC_MSG
      : "Microphone access needs a secure page (https or localhost) in a browser that supports it.");
    return;
  }
  // iOS pattern: create and resume the AudioContext inside the tap,
  // before any await — after an await, Safari no longer counts the tap
  // as a user gesture and the context can stay suspended forever.
  audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  if (audioCtx.state === "suspended") { try { await audioCtx.resume(); } catch { /* retried below */ } }
  try {
    // Processing-off first (cleanest snore signal); iOS Safari rejects
    // those constraints on some versions while accepting a plain
    // request — the microphone test uses plain, so fall back to plain.
    try {
      mediaStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
    } catch {
      mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    }
  } catch (err) {
    setStatus(err && err.name === "NotAllowedError"
      ? "Microphone permission was denied. Allow mic access for this page, then push the button again."
      : iosAltBrowser() ? IOS_MIC_MSG
      : `Microphone could not open (${err && err.name ? err.name : "error"}). It may be busy in another app — close calls/recorders, then push again.`);
    try { audioCtx.close(); } catch { /* ignore */ }
    audioCtx = null;
    return;
  }
  if (audioCtx.state === "suspended") { try { await audioCtx.resume(); } catch { /* meter shows silence; status warns below */ } }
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

  hrSamplesRaw = [];
  currentHrSummary = null;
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

$("hrBtn").addEventListener("click", async () => {
  const status = $("hrStatus");
  if (hrConnection) {
    hrConnection.disconnect();
    hrConnection = null;
    $("hrBtn").textContent = "Connect heart-rate strap";
    status.textContent = "Strap disconnected. Samples already collected this night are kept.";
    return;
  }
  status.textContent = "Waiting for the browser device chooser… pick the heart-rate strap.";
  try {
    hrConnection = await connectHeartRate((bpm) => {
      hrSamplesRaw.push({ tMs: Date.now(), hr: bpm });
      status.textContent = `Strap connected — live heart rate ${bpm} bpm · ${hrSamplesRaw.length} sample(s) this session.`;
    });
    $("hrBtn").textContent = "Disconnect heart-rate strap";
  } catch (err) {
    hrConnection = null;
    status.textContent = err && err.name === "NotFoundError"
      ? "No strap was chosen — the chooser was closed. Nothing was connected."
      : `Strap connection failed: ${err && err.message ? err.message : err}`;
  }
});

// ---------- results ----------

let currentResult = null;
let currentStarted = null;

function finishNight(samples, started) {
  const sensitivity = Number($("sensitivity").value);
  const result = analyse(samples, ANALYSIS_RATE, sensitivity);

  // Classifier pass: label every episode, separate a possible partner,
  // then rescore from the near snore episodes only. Non-snore and
  // distant episodes stay in the log points with their labels — they
  // are excluded from the score, never deleted.
  const { classified, distantCount } = classifyEpisodes(samples, ANALYSIS_RATE, result.episodes);
  result.episodes.forEach((e, i) => {
    e.cls = classified[i].label;
    e.conf = classified[i].confidence;
    e.origin = classified[i].origin;
  });
  const scored = result.episodes.filter((e) => e.cls === "snore" && e.origin === "near");
  result.scoredEpisodes = scored;
  result.rawSnoreScore = result.snoreScore;
  result.snoreSec = scored.reduce((a, e) => a + e.duration, 0);
  result.snoreScore = snoreScoreFor(result.durationSec, result.snoreSec, scored);
  result.rating = ratingFor(result.snoreScore);
  result.distantCount = distantCount;
  result.excludedCount = result.episodes.length - scored.length;

  // Sound-based phase estimate (labelled estimate wherever shown)
  result.phases = estimatePhases(samples, ANALYSIS_RATE, scored);

  // Heart-rate strap summary (real samples only — never estimated)
  const hrSeries = hrSamplesRaw
    .map((s) => ({ tSec: Math.round(((s.tMs - started.getTime()) / 1000) * 10) / 10, hr: s.hr }))
    .filter((s) => s.tSec >= -5 && s.tSec <= result.durationSec + 5);
  const thinned = hrSeries.filter((_, i) => i % 5 === 0);
  result.hrSummary = summariseHrSamples(hrSeries);
  result.hrSamplesText = thinned;
  currentHrSummary = result.hrSummary;

  currentResult = result;
  currentStarted = started;
  currentNightId = `${(session ? session.name : "Guest").toLowerCase()}-${started.toISOString()}`;
  renderResults(result);
  setStatus(`Done. ${result.episodes.length} log point(s) below — audio discarded. Save the night to keep the summary in history.`);
}

const PHASE_COLOURS = { "Awake-like": "#e8b34b", "Light-like": "#8ab6ff", "Deep-like": "#2dd4bf" };

function drawPhaseStrip(result) {
  const canvas = $("phaseCanvas");
  if (!canvas || !result || !result.phases) return;
  const width = canvas.clientWidth || 640;
  canvas.width = width;
  const height = canvas.height;
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = "#0a0e28";
  ctx.fillRect(0, 0, width, height);
  const eps = result.phases.epochs;
  if (!eps.length) return;
  const w = width / eps.length;
  eps.forEach((ep, i) => {
    ctx.fillStyle = PHASE_COLOURS[ep.label];
    ctx.fillRect(i * w + 0.5, 3, Math.max(1, w - 1), height - 6);
  });
  const b = result.phases.breakdown;
  $("phaseLine").innerHTML =
    `Deep-like ${b.deep}% · Light-like ${b.light}% · Awake-like ${b.awake}%` +
    `<span class="phase-legend"><span><i style="background:#2dd4bf"></i>Deep-like</span><span><i style="background:#8ab6ff"></i>Light-like</span><span><i style="background:#e8b34b"></i>Awake-like</span></span>`;
}

function renderResults(result) {
  const scored = result.scoredEpisodes || result.episodes;
  const pct = result.durationSec > 0 ? (100 * result.snoreSec) / result.durationSec : 0;
  $("scoreLine").textContent = `Snore Score: ${result.snoreScore} — ${result.rating}`;
  $("scoreDialNum").textContent = String(result.snoreScore);
  $("ratingBadge").textContent = result.rating;
  const ring = $("scoreDialRing");
  const frac = Math.min(result.snoreScore, 100) / 100;
  ring.style.strokeDashoffset = String(527.8 * (1 - frac));
  $("statSnoring").textContent = `${pct.toFixed(0)}%`;
  $("statEpisodes").textContent = String(scored.length);
  $("statLoudest").textContent = fmtDb(result.peakDb, 0);
  $("statBreath").textContent = result.breathRatePerMin ? String(result.breathRatePerMin) : "—";
  const di = disturbanceIndexFor(result.possibleInterruptions, result.durationSec);
  result.disturbanceIndex = di;
  const shortNight = result.durationSec > 0 && result.durationSec < 3600
    ? " Short night (under an hour): per-hour rates run high, read them with care." : "";
  $("statFlags").textContent =
    `Breathing disturbance index: ${di.toFixed(1)}/hr (${result.possibleInterruptions} flagged)` +
    (di >= 5 ? " — above the range usually discussed with a clinician — only a sleep study can diagnose apnea." : "") + shortNight;
  const clsLine = result.excludedCount
    ? `\nClassifier: ${scored.length} snore episode(s) scored · ${result.excludedCount} excluded (${result.episodes.filter((e) => e.cls !== "snore").length} not snore${result.distantCount ? ` · ${result.distantCount} distant — possible partner` : ""})`
    : `\nClassifier: all ${scored.length} episode(s) classified as snore, none excluded`;
  const hrLine = result.hrSummary
    ? `\nHeart rate (strap): avg ${result.hrSummary.avg} · min ${result.hrSummary.min} · max ${result.hrSummary.max} bpm (${result.hrSummary.count} samples)`
    : "";
  $("detailLine").textContent =
    `Time snoring: ${pct.toFixed(1)}% (${(result.snoreSec / 60).toFixed(1)} min of ${(result.durationSec / 60).toFixed(1)} min)\n` +
    `Episodes scored: ${scored.length} of ${result.episodes.length}    Loudest: ${fmtDb(result.peakDb, 1)}\n` +
    `Breathing rate estimate: ${result.breathRatePerMin || "—"} /min\n` +
    `Breathing disturbance index: ${di.toFixed(1)}/hr (${result.possibleInterruptions} flagged)` + shortNight +
    clsLine + hrLine;
  drawTimeline(result);
  drawPhaseStrip(result);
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
  for (const e of result.scoredEpisodes || result.episodes) {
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
  const scored = result.scoredEpisodes || result.episodes;
  const excluded = result.episodes.filter((e) => !scored.includes(e));
  const clsBadgeClass = (e) => e.origin === "distant" ? "cls-distant" : `cls-${(e.cls || "snore").split("-")[0]}`;
  const clsText = (e) => e.origin === "distant" ? `distant ${Math.round((e.conf ?? 1) * 100)}%` : `${e.cls || "snore"} ${Math.round((e.conf ?? 1) * 100)}%`;
  if (!result.episodes.length) {
    list.innerHTML = '<p class="muted">No snoring episodes detected in this recording.</p>';
  } else {
    scored.forEach((e, index) => {
      const row = document.createElement("div");
      row.className = "episode";
      const badge = document.createElement("span");
      badge.className = `badge ${e.intensity}`;
      badge.textContent = e.intensity;
      const label = document.createElement("span");
      label.textContent = `#${index + 1} · ${(e.startSec / 60).toFixed(1)} min · ${e.duration.toFixed(1)}s · peak ${fmtDb(e.peakDb, 1)}`;
      row.append(badge, label);
      list.appendChild(row);
    });
    if (excluded.length) {
      const head = document.createElement("p");
      head.className = "excluded-head";
      head.textContent = result.distantCount
        ? `Excluded from the score — not snore, or distant (${result.distantCount} distant episode(s) excluded — possible partner):`
        : "Excluded from the score — classified as not snore:";
      list.appendChild(head);
      for (const e of excluded) {
        const row = document.createElement("div");
        row.className = "episode";
        const badge = document.createElement("span");
        badge.className = `badge ${clsBadgeClass(e)}`;
        badge.textContent = clsText(e);
        const label = document.createElement("span");
        label.textContent = `${(e.startSec / 60).toFixed(1)} min · ${e.duration.toFixed(1)}s · peak ${fmtDb(e.peakDb, 1)}`;
        row.append(badge, label);
        list.appendChild(row);
      }
    }
  }
  // Take the user straight to the results — a finished night that
  // leaves the Record screen unchanged reads as a dead button.
  gotoScreen("results");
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
  const spo2Raw = Number($("spo2Input").value);
  const restingRaw = Number($("restingHrInput").value);
  rows.push({
    started: (currentStarted || new Date()).toISOString(),
    durationSec: r.durationSec,
    snoreScore: r.snoreScore,
    rating: r.rating,
    snoreSec: r.snoreSec,
    peakDb: r.peakDb,
    episodes: (r.scoredEpisodes || r.episodes).length,
    episodesTotal: r.episodes.length,
    breathRate: r.breathRatePerMin,
    interruptions: r.possibleInterruptions,
    disturbanceIndex: r.disturbanceIndex ?? disturbanceIndexFor(r.possibleInterruptions, r.durationSec),
    distantCount: r.distantCount || 0,
    phases: r.phases ? r.phases.breakdown : null,
    hrAvg: r.hrSummary ? r.hrSummary.avg : null,
    hrMin: r.hrSummary ? r.hrSummary.min : null,
    hrMax: r.hrSummary ? r.hrSummary.max : null,
    spo2: Number.isFinite(spo2Raw) && spo2Raw >= 50 && spo2Raw <= 100 ? spo2Raw : null,
    restingHr: Number.isFinite(restingRaw) && restingRaw >= 30 && restingRaw <= 200 ? restingRaw : null,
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
        fmtDb(Number(row.peakDb), 0),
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
      const vitals = [];
      if (row.spo2) vitals.push(`SpO2 ${row.spo2}% (entered)`);
      if (row.restingHr) vitals.push(`resting HR ${row.restingHr} (entered)`);
      if (row.hrAvg) vitals.push(`strap HR avg ${row.hrAvg} (${row.hrMin}–${row.hrMax})`);
      if (row.phases) vitals.push(`deep-like ${row.phases.deep}%`);
      if (row.distantCount) vitals.push(`${row.distantCount} distant excluded`);
      meta.append(title, document.createTextNode(
        `${pct2.toFixed(0)}% snoring · ${row.episodes} episodes · ${row.remedy || "No remedy"}` +
        (vitals.length ? ` · ${vitals.join(" · ")}` : "")));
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
  if (recent.length < 2) {
    ctx.fillStyle = "#9aa7b4";
    ctx.font = "13px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(recent.length === 1
      ? "One night recorded — the trend line starts at two nights."
      : "No nights yet — record a night to start the trend.", width / 2, height / 2 + 4);
    ctx.textAlign = "left";
    return;
  }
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
  const peakHeader = calibOffsetDb() !== 0 ? "peak_db_calibrated" : "peak_db_relative";
  const lines = [["started", "snore_score", "rating", "snore_sec", peakHeader, "episodes", "disturbance_index_per_hr", "spo2_entered", "resting_hr_entered", "hr_avg_strap", "remedy", "factors"].join(",")];
  for (const row of rows) {
    lines.push([
      row.started, row.snoreScore, row.rating, Number(row.snoreSec).toFixed(1),
      (Number(row.peakDb) + calibOffsetDb()).toFixed(1), row.episodes,
      row.disturbanceIndex ?? "", row.spo2 ?? "", row.restingHr ?? "", row.hrAvg ?? "",
      escape(row.remedy || ""), escape((row.factors || []).join("; ")),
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
  if (currentResult) { drawTimeline(currentResult); drawPhaseStrip(currentResult); }
  renderHistory();
});


// ---------- calibration capture ----------
let calibMeasuredDb = null;

function refreshCalibInfo() {
  const el = $("calibInfo");
  if (!el) return;
  el.textContent = calib
    ? `Calibration stored: offset ${calib.offsetDb >= 0 ? "+" : ""}${calib.offsetDb.toFixed(1)} dB (meter ${calib.meterDb.toFixed(1)} dB vs measured ${calib.measuredDb.toFixed(1)} dB relative, ${String(calib.at).slice(0, 10)}). Loudness values now read as dB (calibrated).`
    : "No calibration stored — loudness values are relative dB, not meter readings.";
}

$("calibBtn").addEventListener("click", async () => {
  const status = $("calibStatus");
  if (recording) { status.textContent = "Calibration runs on its own — stop the night recording first."; return; }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    status.textContent = "Microphone access needs a secure page (https or localhost).";
    return;
  }
  let stream = null, ctx = null;
  try {
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
    } catch {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    }
  } catch {
    status.textContent = "Microphone permission was denied — allow access, then start the capture again.";
    return;
  }
  status.textContent = "Capturing 10 seconds — keep the steady sound playing beside the mic and read the meter now…";
  $("calibBtn").disabled = true;
  try {
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    if (ctx.state === "suspended") { try { await ctx.resume(); } catch { /* capture reads empty and says so */ } }
    const source = ctx.createMediaStreamSource(stream);
    const proc = ctx.createScriptProcessor(4096, 1, 1);
    const chunks = [];
    proc.onaudioprocess = (event) => chunks.push(Float32Array.from(event.inputBuffer.getChannelData(0)));
    source.connect(proc);
    proc.connect(ctx.destination);
    await new Promise((resolve) => setTimeout(resolve, 10000));
    proc.disconnect();
    const total = chunks.reduce((a, c) => a + c.length, 0);
    const merged = new Float32Array(total);
    let off = 0;
    for (const c of chunks) { merged.set(c, off); off += c.length; }
    const samples = resampleToAnalysis(merged, ctx.sampleRate);
    const frameLen = Math.floor(ANALYSIS_RATE * 0.1);
    let peak = -90;
    for (let f = 0; f + frameLen <= samples.length; f += frameLen) {
      const d = frameFeatures(samples.slice(f, f + frameLen), ANALYSIS_RATE).dbfs;
      if (d > peak) peak = d;
    }
    calibMeasuredDb = Math.round(peak * 10) / 10;
    $("calibMeasured").textContent = `Measured relative peak: ${calibMeasuredDb.toFixed(1)} dB. Enter the meter reading from the same moments, then save.`;
    status.textContent = "Capture done. Nothing was stored — the calibration audio is discarded.";
  } finally {
    if (stream) for (const t of stream.getTracks()) t.stop();
    if (ctx) { try { await ctx.close(); } catch { /* already closed */ } }
    $("calibBtn").disabled = false;
  }
});

$("calibSaveBtn").addEventListener("click", () => {
  const meter = Number($("meterInput").value);
  if (calibMeasuredDb === null) { $("calibStatus").textContent = "Run the 10-second capture first, then save."; return; }
  if (!Number.isFinite(meter)) { $("calibStatus").textContent = "Enter the meter reading (a number, in dB) before saving."; return; }
  calib = {
    offsetDb: Math.round((meter - calibMeasuredDb) * 10) / 10,
    meterDb: meter, measuredDb: calibMeasuredDb, at: new Date().toISOString(),
  };
  try { localStorage.setItem(CALIB_KEY, JSON.stringify(calib)); } catch { /* storage full — calibration stays for the session */ }
  refreshCalibInfo();
  if (currentResult) renderResults(currentResult);
  renderHistory();
  $("calibStatus").textContent = "Calibration saved. Displayed loudness values now use the offset and are labelled dB (calibrated).";
});

$("calibClearBtn").addEventListener("click", () => {
  calib = null;
  calibMeasuredDb = null;
  try { localStorage.removeItem(CALIB_KEY); } catch { /* ignore */ }
  $("calibMeasured").textContent = "";
  refreshCalibInfo();
  if (currentResult) renderResults(currentResult);
  renderHistory();
  $("calibStatus").textContent = "Calibration cleared. Loudness values are relative dB again.";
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
  if (name === "results" && currentResult) { drawTimeline(currentResult); drawPhaseStrip(currentResult); }
}
for (const el of document.querySelectorAll("[data-goto]")) {
  el.addEventListener("click", () => gotoScreen(el.dataset.goto));
}

// ---------- boot ----------
// Factor chips and remedy options are built at startup in the block
// above; boot restores the saved profile, or starts as Guest — the app
// is open to anyone, with no login gate.
restoreSession();
refreshStorage(); renderLogLibrary(); refreshCalibInfo();
renderDeviceCheck();
if ($("buildStamp")) $("buildStamp").textContent = `Build ${BUILD} · analysis at 4 kHz · audio discarded after analysis`;
setStatus(`Ready when the room is quiet. (Build ${BUILD})`);
if ("serviceWorker" in navigator && window.isSecureContext) {
  navigator.serviceWorker.register("sw.js").catch(() => { /* app runs fine without it */ });
}
fetch("version.json", { cache: "no-store" })
  .then((r) => (r.ok ? r.json() : null))
  .then((v) => {
    if (v && v.build && v.build !== BUILD) {
      setStatus(`A newer build (${v.build}) is published — this device is running ${BUILD} from cache. Close this tab completely and reopen the link.`);
    }
  })
  .catch(() => { /* offline or local file — the stamp alone still helps */ });
