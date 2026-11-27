"""Snore detection engine — pure numpy, no audio hardware needed to test.

How detection works (original implementation, SnoreLab-style in function):
- Audio is cut into 100 ms frames.
- Each frame gets: RMS loudness (dBFS estimate), low-frequency energy ratio
  (60-350 Hz, where snore energy concentrates), and zero-crossing rate.
- A frame is a *snore candidate* when it is loud enough above the night's
  noise floor, most of its energy is low-frequency, and it is not
  high-frequency hiss/speech-like (zero-crossing check).
- Candidates are grouped into *episodes*: bursts 0.3-4.0 s long separated
  by quiet gaps. Isolated clicks and continuous fan noise do not form
  rhythmic episodes, so they score near zero.
"""
from __future__ import annotations
import math
from dataclasses import dataclass, field
import numpy as np

SAMPLE_RATE = 16000
FRAME_SEC = 0.1

def frame_features(samples: np.ndarray, sr: int = SAMPLE_RATE) -> tuple[float, float, float]:
    """Return (dbfs, low_ratio, zcr) for one frame."""
    x = samples.astype(np.float64)
    if len(x) == 0:
        return -90.0, 0.0, 0.0
    rms = float(np.sqrt(np.mean(x * x)) + 1e-12)
    dbfs = 20.0 * math.log10(rms)
    # Low-frequency ratio via FFT
    spec = np.abs(np.fft.rfft(x * np.hanning(len(x))))
    freqs = np.fft.rfftfreq(len(x), 1.0 / sr)
    total = float(spec.sum() + 1e-12)
    low = float(spec[(freqs >= 60) & (freqs <= 350)].sum())
    low_ratio = low / total
    zcr = float(np.mean(np.abs(np.diff(np.sign(x))) > 0))
    return dbfs, low_ratio, zcr

@dataclass
class Episode:
    start_sec: float
    end_sec: float
    peak_db: float
    mean_db: float
    @property
    def duration(self) -> float:
        return self.end_sec - self.start_sec
    @property
    def intensity(self) -> str:
        # Relative bands, calibrated to typical bedroom mic distance
        if self.peak_db >= -18: return "Epic"
        if self.peak_db >= -28: return "Loud"
        if self.peak_db >= -38: return "Light"
        return "Quiet"

@dataclass
class NightResult:
    duration_sec: float
    episodes: list[Episode] = field(default_factory=list)
    snore_sec: float = 0.0
    peak_db: float = -90.0
    possible_interruptions: int = 0
    breath_rate_per_min: float = 0.0
    @property
    def snore_score(self) -> int:
        """Snore Score 0-100+: % of night snoring, weighted by loudness.

        Mirrors the public idea of the SnoreLab score (time x intensity)
        with an original formula: score = snore_percent * loudness_factor.
        """
        if self.duration_sec <= 0:
            return 0
        pct = 100.0 * self.snore_sec / self.duration_sec
        # loudness factor: quiet episodes count less, epic count more
        if not self.episodes:
            return 0
        weights = {"Quiet": 0.5, "Light": 1.0, "Loud": 1.8, "Epic": 3.0}
        w = sum(weights[e.intensity] * e.duration for e in self.episodes)
        w = w / max(self.snore_sec, 0.1)
        return int(round(pct * w))
    @property
    def rating(self) -> str:
        s = self.snore_score
        if s < 10: return "Quiet"
        if s < 25: return "Light"
        if s < 50: return "Loud"
        return "Epic"

def analyse(samples: np.ndarray, sr: int = SAMPLE_RATE,
            sensitivity: float = 1.0) -> NightResult:
    """Analyse a full recording (mono float in [-1, 1])."""
    frame_len = int(sr * FRAME_SEC)
    n_frames = len(samples) // frame_len
    if n_frames == 0:
        return NightResult(duration_sec=len(samples) / sr)
    feats = []
    for i in range(n_frames):
        seg = samples[i * frame_len:(i + 1) * frame_len]
        feats.append(frame_features(seg, sr))
    dbs = np.array([f[0] for f in feats])
    # Adaptive noise floor: quietest 20% of the night
    floor = float(np.percentile(dbs, 20))
    threshold = floor + 12.0 / max(sensitivity, 0.2)
    candidates = []
    for i, (db, low_ratio, zcr) in enumerate(feats):
        is_snore = (db > threshold and db > -50 and low_ratio > 0.45
                    and zcr < 0.25)
        candidates.append(is_snore)
    # Group consecutive candidates into bursts, bridge gaps <= 0.4 s
    episodes: list[Episode] = []
    i = 0
    while i < n_frames:
        if not candidates[i]:
            i += 1
            continue
        start = i
        last_on = i
        j = i
        while j < n_frames and (candidates[j] or j - last_on <= 4):
            if candidates[j]:
                last_on = j
            j += 1
        end = last_on
        dur = (end - start + 1) * FRAME_SEC
        if 0.3 <= dur <= 6.0:
            seg_db = dbs[start:end + 1]
            episodes.append(Episode(start * FRAME_SEC, (end + 1) * FRAME_SEC,
                                    float(seg_db.max()), float(seg_db.mean())))
        i = max(j, i + 1)
    snore_sec = sum(e.duration for e in episodes)
    # Possible breathing interruptions: silence >10 s right after an episode,
    # followed by a loud resumption burst. Flag only — NOT a diagnosis.
    interruptions = 0
    for a, b in zip(episodes, episodes[1:]):
        gap = b.start_sec - a.end_sec
        if 10.0 <= gap <= 40.0 and b.intensity in ("Loud", "Epic"):
            interruptions += 1
    # Breath rate: median inter-episode interval during episode clusters
    breath_rate = 0.0
    if len(episodes) >= 4:
        gaps = [b.start_sec - a.start_sec for a, b in zip(episodes, episodes[1:])]
        gaps = [g for g in gaps if 1.5 <= g <= 12.0]
        if gaps:
            breath_rate = round(60.0 / float(np.median(gaps)), 1)
    return NightResult(duration_sec=len(samples) / sr, episodes=episodes,
                       snore_sec=snore_sec,
                       peak_db=float(dbs.max()) if len(dbs) else -90.0,
                       possible_interruptions=interruptions,
                       breath_rate_per_min=breath_rate)
