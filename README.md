# Nemuno: Sleep Analysis (Web + Windows)

Nemuno records a night of sleep from a laptop microphone and scores the snoring by morning, for anyone who wants a snore report without a phone app, an account or a cloud service.

The repository carries no screenshot. What a morning report shows, quoted from `web/README.md`:

```
Morning report (Results tab): Snore Score dial, rating, % of the night
snoring, loudest point, episode count, breathing-rate estimate and
possible-interruption flags, plus a full-night chart coloured by
intensity and a playable audio snippet for every episode.
```

Snore Score, from the table below: a 0 to 100+ score, the percent of the night snoring weighted by loudness (Quiet / Light / Loud / Epic).

**Try it:** the web version runs in any browser at https://oviainc.github.io/some-sleep-analysis/ and the Windows version runs from this repository, see Run without building below.

All processing is **local**. No account server, no cloud, no
subscription. Recordings and history never leave the device.

## Web version: any browser (primary)

Open `web/index.html` via GitHub Pages or a local server
(`python3 -m http.server` inside `web/`), **log in** (a local login
created in the browser, nothing is sent anywhere), then push the one
big **Start Recording** button. Stop in the morning for the full
report. A Demo Night button shows everything without recording.
Details: `web/README.md`. Note: browsers only allow the microphone
on https or localhost pages, not `file://`.

## What it does

| SnoreLab concept | Nemuno on Windows |
|---|---|
| Snore detection | Low-frequency rhythmic burst detection, adaptive to the room's noise floor |
| Snore Score | 0–100+ score: % of night snoring weighted by loudness (Quiet / Light / Loud / Epic) |
| Sound samples | None kept. Audio is analysed from the in-memory buffer and discarded; one text log point per episode (time, duration, peak dB, intensity) is kept instead |
| Timeline | Full-night chart coloured by episode intensity, with a text log-point list |
| Breathing analysis | Breathing-rate estimate from episode rhythm + flags for possible long interruptions* |
| Remedy testing | Log a remedy per night and compare scores across nights in Trends |
| Lifestyle factors | Alcohol, congestion, late meal, side sleeping, etc. logged per night |
| Trends & history | Score chart, history table, CSV export (history and log points) |
| Phone by the bed | Replaced by the PC already in the house, bigger mic choice, unlimited storage, screen can be off |

\* Not a medical device. Interruption flags are a prompt to speak with a
clinician, never a diagnosis of sleep apnea or any other condition.

## Run without building (Windows)

```bat
python -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
python run_nemuno.py
```

Press **Run demo night** first, a simulated 3-minute night shows the
full results, timeline, log points and history flow.

## Build a single .exe (Windows)

Double-click `build_windows.bat`. Output: `dist\Nemuno.exe`.
Copy that file anywhere and run it. Data is stored in `%APPDATA%\Nemuno`
(SQLite history + text log points; no audio files).

## Tips for a good recording

- Mic 30–100 cm from the pillow, not under bedding, away from a fan pointed at it.
- Keep the PC awake: Settings → Power → Sleep = Never (screen can turn off).
- Sensitivity: raise it in a quiet room, lower it with a partner / TV in earshot.

## Project layout

- `nemuno/detector.py`, detection, scoring, breathing estimates (pure numpy, fully testable)
- `nemuno/app.py`, Windows GUI (Tkinter), recording, log points, trends
- `nemuno/storage.py`, local SQLite history + text log points
- `tests/test_detector.py`, synthetic snore / silence / fan / hiss tests
- `tests/test_storage.py`, log-point round-trip + no-WAV-written tests

## Tests

```bash
pip install numpy
python tests/test_detector.py
python tests/test_storage.py
```
