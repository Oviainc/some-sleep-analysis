import sys
from pathlib import Path
import numpy as np
sys.path.insert(0, str(Path(__file__).parent.parent))
from nemuno.detector import SAMPLE_RATE, analyse
from nemuno.app import demo_night

def test_demo_night_detects_snoring():
    r = analyse(demo_night(180))
    assert len(r.episodes) >= 8, f"only {len(r.episodes)} episodes"
    assert r.snore_score >= 10, f"score {r.snore_score}"
    assert r.rating in ("Light", "Loud", "Epic")

def test_silence_scores_zero():
    rng = np.random.default_rng(1)
    quiet = rng.normal(0, 0.003, 60 * SAMPLE_RATE)
    r = analyse(quiet)
    assert r.snore_score == 0 and len(r.episodes) == 0

def test_continuous_fan_noise_is_not_snoring():
    # steady broadband-ish hum, no rhythmic bursts -> no episodes should survive grouping as snore rhythm
    t = np.arange(60 * SAMPLE_RATE) / SAMPLE_RATE
    fan = 0.08 * np.sin(2 * np.pi * 120 * t) + np.random.default_rng(2).normal(0, 0.01, len(t))
    r = analyse(fan)
    # A constant tone forms one over-long burst (>6 s) which the grouper rejects
    assert r.snore_score == 0, f"fan scored {r.snore_score} with {len(r.episodes)} episodes"

def test_high_frequency_noise_is_not_snoring():
    rng = np.random.default_rng(3)
    t = np.arange(30 * SAMPLE_RATE) / SAMPLE_RATE
    hiss = np.zeros(len(t))
    for start in range(2, 28, 4):
        idx = (t >= start) & (t < start + 0.9)
        hiss[idx] += 0.3 * np.sin(2 * np.pi * 3000 * t[idx])
    r = analyse(hiss + rng.normal(0, 0.003, len(t)))
    assert r.snore_score == 0

if __name__ == "__main__":
    test_demo_night_detects_snoring(); print("demo OK")
    test_silence_scores_zero(); print("silence OK")
    test_continuous_fan_noise_is_not_snoring(); print("fan OK")
    test_high_frequency_noise_is_not_snoring(); print("hiss OK")
