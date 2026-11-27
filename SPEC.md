# Spec — SnoreLab feature map for Windows

Source feature list checked 2026-11-27 from SnoreLab's public store
listings. Functionality is replicated; no SnoreLab name, branding,
copy, graphics or code is used. Product name follows the akagu
flow rule: **Nemuno**.

## In v0.1 (built)
- [x] Overnight recording from PC microphone, live level + timer
- [x] Snore detection (adaptive floor, low-frequency ratio, rhythm grouping)
- [x] Snore Score + Quiet/Light/Loud/Epic rating
- [x] Episode snippets (WAV), double-click playback
- [x] Optional full-night recording mode
- [x] Full-night timeline chart by intensity
- [x] Breathing-rate estimate + possible-interruption flags (disclaimer shown)
- [x] Remedy log + lifestyle factors per night
- [x] Night-to-night comparison: history table + trend chart + CSV export
- [x] Demo night for instant testing
- [x] Windows .exe build script (PyInstaller, one file, windowed)

## Later candidates
- [ ] Start delay / stop alarm, scheduled recording
- [ ] Remedy A/B report (mean score with vs without a remedy, auto-computed)
- [ ] Factor impact report (e.g. alcohol nights vs clean nights)
- [ ] Export a one-page PDF morning report for a clinician visit
- [ ] Optional ML classifier (train on labelled snippets) to cut false positives
- [ ] Multi-mic / partner-snore separation
