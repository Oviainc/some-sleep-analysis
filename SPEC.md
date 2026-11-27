# Spec — SnoreLab feature map for Windows

Source feature list checked 2026-11-27 from SnoreLab's public store
listings. Functionality is replicated; no SnoreLab name, branding,
copy, graphics or code is used. Product name follows the akagu
flow rule: **Nemuno**.

## Windows desktop v0.2.0 (built)
- [x] Overnight recording from PC microphone, live level + timer
- [x] Snore detection (adaptive floor, low-frequency ratio, rhythm grouping)
- [x] Snore Score + Quiet/Light/Loud/Epic rating
- [x] Buffer-only audio: samples held in memory, analysed at stop, then discarded. No WAV snippets, no full-night WAV mode, no playback (removed in v0.2.0 for parity with the web data model)
- [x] Text log points per episode (time, duration, peak dB, intensity), written at analysis time, kept forever
- [x] Full-night timeline chart by intensity
- [x] Breathing-rate estimate + possible-interruption flags (disclaimer shown)
- [x] Remedy log + lifestyle factors per night
- [x] Night-to-night comparison: history table + trend chart + CSV export (history and log points)
- [x] Demo night for instant testing
- [x] Windows .exe build script (PyInstaller, one file, windowed)

## Web version (built Nov 27, 2026 — Ja's pivot)
- [x] Pure static web app in `web/` — any modern browser, no build, no backend
- [x] Login screen first: local login (salted SHA-256 in localStorage), guest/demo path, logout
- [x] One big push button: Start Recording → Stop & Analyse
- [x] JS port of the detector with the same constants, scoring and ratings (node tests pass, demo: 33 episodes, score 39, Loud)
- [x] Buffer-only audio discarded after analysis; text log points per episode, timeline, factors/remedies, history + trends + CSV in localStorage
- [x] Ready for GitHub Pages (https gives the mic permission a secure context)

## Later candidates
- [ ] Start delay / stop alarm, scheduled recording
- [ ] Remedy A/B report (mean score with vs without a remedy, auto-computed)
- [ ] Factor impact report (e.g. alcohol nights vs clean nights)
- [ ] Export a one-page PDF morning report for a clinician visit
- [ ] Optional ML classifier (train on labelled snippets) to cut false positives
- [ ] Multi-mic / partner-snore separation
