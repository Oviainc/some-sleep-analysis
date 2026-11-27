# Nemuno — Web Version

Snore recording and sleep analysis that runs **entirely in the browser**.
Same detection engine, Snore Score, ratings and demo night as the Windows
desktop version, ported from `nemuno/detector.py` to `detector.js`.
No build step, no backend, no account server.

Works in any modern browser: Chrome, Edge, Firefox, Safari.

## Design

App-shell layout in the style of the leading snore apps: deep-night navy,
a phone-width column, **bottom tab bar** (Record · Results · Trends ·
Remedies · Profile), a **giant circular record button** on the Record
tab, and a **gradient score dial** with stat tiles on the Results tab.
Original Nemuno branding and copy throughout.

## The flow — open to anyone

1. **Open the page. Done.** Nemuno boots straight in as **Guest** — no
   login gate, no password, nothing to create. An optional name on the
   Profile tab keeps a separate history on a shared device; names live
   in localStorage on the device and nothing is sent anywhere.
2. **Push the button.** One big button: **Start**, then **Stop** in the
   morning. The browser asks for microphone permission once. Keep the
   tab open and the device awake (a screen wake lock is requested
   automatically where the browser supports one).
3. **Read the morning report** on the Results tab: Snore Score dial,
   rating, % of the night snoring, loudest point, episode count,
   breathing-rate estimate and possible-interruption flags, plus a
   full-night chart coloured by intensity and a playable audio snippet
   for every episode.
4. **Log factors and save** on the Remedies tab: tap the night's factor
   chips, pick the remedy used, add notes, save. Trends shows score
   cards, the trend chart, the full table and CSV export.

## Analytics depth — and its honest limits

- **Episode classifier** (`classifier.js`): every detected episode is
  labelled snore / voice-like / noise / movement by a documented
  feature-scoring ensemble (spectral centroid, bandwidth, low-band
  ratio, harmonicity, flatness, ZCR, onset rise, rhythm). Only snore
  episodes count toward the score. A hand-set scoring ensemble is not
  a trained model: unusual sounds will still be misclassified, and
  each log point carries the label plus a confidence so the call can
  be judged. The classifier only sees episodes the detector found —
  sounds with almost no energy under 350 Hz never become episodes.
- **Partner separation**: snore episodes are clustered by loudness
  and centroid; a clean split (cluster means 8+ dB apart) marks the
  quieter cluster "distant" (possible partner) and excludes it from
  the score by default. One snorer at two loudness levels (rolled
  toward / away from the mic) can look like two clusters — the count
  is always reported on screen so the exclusion is visible.
- **Sleep phases** (`phases.js`): 5-minute epochs labelled
  Awake-like / Light-like / Deep-like from movement, room sound and
  breathing rhythm. Sound-based estimate — not EEG sleep staging.
- **Heart rate**: only from a real Bluetooth LE heart-rate strap via
  Web Bluetooth (`vitals.js`), summarised into the night. **Oxygen
  cannot be measured by the app at all** — SpO2 and resting HR are
  morning fields typed in from a watch or oximeter, saved as entered.
- **Loudness calibration** (Profile tab): a 10-second capture plus a
  reading from a separate meter app/device at the same spot sets an
  offset; displayed values then read "dB (calibrated)" instead of
  "dB (relative)". Calibration is only as good as that meter and the
  steady sound used.
- **Breathing disturbance index**: flagged interruptions per hour,
  with a clinician prompt at 5/hr and up. An index for discussion —
  only a sleep study can diagnose apnea.

## Data model — buffer + log points only

- Analysis runs at **4 kHz**, the lowest sample rate with
  verified-identical detector results (tests cover 16 kHz and 4 kHz).
- Audio exists **only in the rolling buffer** during the night and the
  analysis pass, then it is **discarded**. Nothing audio is ever stored.
- What is kept is **text**: the night summary (history) plus one log
  point per episode (time, duration, peak dB, intensity). A night is a
  few KB; log points are kept forever (no automatic pruning) and
  export to CSV from Trends.

**Try a demo night** (Record tab) generates a simulated 3-minute night
and runs the same detector over the result — the fastest way to see a
morning report without sleeping first.

## Run locally

Any static file server works. From this folder:

```bash
python3 -m http.server 8000
```

Then open <http://localhost:8000> in the browser.

Microphone access requires a secure context: `https://` or `localhost`.
Opening `index.html` as a `file://` page still allows the demo night
and the history screens, but browsers block the microphone there —
use the local server or the published Pages site for real recording.

## Live site

Published with GitHub Pages from this repository:
<https://oviainc.github.io/some-sleep-analysis/web/>

## Files

- `index.html` — the app shell: five tab screens
- `styles.css` — deep-night theme, dial, chips, tab bar; no images, no webfonts
- `app.js` — profile/session, recording, results, history, CSV export, tab navigation
- `detector.js` — the detection engine (pure, importable, tested)
- `recorder-worklet.js` — AudioWorklet processor feeding mic samples to the app
- `tests/test_detector.mjs` — node tests for the detector port

## Tests

```bash
node tests/test_detector.mjs
```

Covers synthetic snoring (demo night), silence, continuous fan noise
and high-frequency hiss, mirroring `tests/test_detector.py` for the
desktop version.

## Privacy and limits

- Recordings, snippets, profile names and history never leave the device.
- Clearing browser site data deletes profiles and history.
- Not a medical device. Possible-interruption flags are prompts to
  talk to a clinician, never a diagnosis.
