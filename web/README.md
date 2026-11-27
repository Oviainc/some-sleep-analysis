# Nemuno — Web Version

Snore recording and sleep analysis that runs **entirely in the browser**.
Same detection engine, Snore Score, ratings and demo night as the Windows
desktop version, ported from `nemuno/detector.py` to `detector.js`.
No build step, no backend, no account server.

Works in any modern browser: Chrome, Edge, Firefox, Safari.

## The flow

1. **Log in — locally.** First visit: create a local account with a name
   and a password, or choose **Continue as guest / demo**. Passwords are
   salted and hashed with SHA-256 (`crypto.subtle`) and stored only in
   the browser's localStorage, on the device, next to the history data.
   No server receives anything, so a lost local password cannot be
   recovered — the guest path covers that case. Log out from the header.
2. **Push the button.** One big button: **Start Recording**, then
   **Stop & Analyse** in the morning. The browser asks for microphone
   permission once. Keep the tab open and the device awake (a screen
   wake lock is requested automatically where the browser supports one).
3. **Read the morning report.** Snore Score, rating, % of the night
   snoring, loudest point, episode count, breathing-rate estimate and
   possible-interruption flags, plus a full-night timeline coloured by
   intensity and a playable audio snippet for every episode.
4. **Log factors and save.** Tick the night's factors, pick the remedy
   used, add notes, save to history. Trends chart, history table and
   CSV export live below. History is stored per local user in
   localStorage; episode audio stays in memory for the session only.

**Run demo night** generates a simulated 3-minute night and runs the
same detector over the result — the fastest way to see every screen
without sleeping first.

## Run locally

Any static file server works. From this folder:

```bash
python3 -m http.server 8000
```

Then open <http://localhost:8000> in the browser.

Microphone access requires a secure context: `https://` or `localhost`.
Opening `index.html` as a `file://` page still allows the login, the
demo night and the history screens, but browsers block the microphone
there — use the local server for real recording.

## Publish on GitHub Pages

Push the contents of this `web/` folder to a GitHub repository and
enable Pages (Settings → Pages → deploy from the branch holding
`index.html`). Pages serves over https, so the microphone flow works
there exactly as on localhost. Every visitor's data stays in that
visitor's own browser — Pages only hosts the static files.

## Files

- `index.html` — the single page: login view and app view
- `styles.css` — dark, sleep-friendly theme; no images, no webfonts
- `app.js` — login/session, recording, results, history, CSV export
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

- Recordings, snippets, login data and history never leave the device.
- Clearing browser site data deletes local accounts and history.
- Not a medical device. Possible-interruption flags are prompts to
  talk to a clinician, never a diagnosis.
