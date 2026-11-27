import os, sys, tempfile
from pathlib import Path
import numpy as np
sys.path.insert(0, str(Path(__file__).parent.parent))

# Point storage at a throwaway folder before any storage call happens.
_TMP = tempfile.mkdtemp(prefix="nemuno-test-")
os.environ["APPDATA"] = _TMP

from nemuno.detector import analyse
from nemuno.app import App, demo_night
from nemuno import storage

def _row(started="2026-11-27T23:00:00"):
    return {"started": started, "duration_sec": 180.0, "snore_score": 39,
            "rating": "Loud", "snore_sec": 23.0, "peak_db": -11.1,
            "episodes": 3, "breath_rate": 15.0, "interruptions": 1,
            "factors": [], "remedy": "", "notes": "", "folder": ""}

_POINTS = [
    {"t_sec": 12.0, "duration": 0.9, "peak_db": -20.5, "intensity": "Loud"},
    {"t_sec": 16.0, "duration": 0.8, "peak_db": -15.2, "intensity": "Epic"},
    {"t_sec": 20.5, "duration": 1.1, "peak_db": -30.0, "intensity": "Light"},
]

def test_log_points_round_trip():
    nid = storage.record_analysis(_row(), _POINTS)
    back = storage.list_log_points(nid)
    assert len(back) == len(_POINTS), f"{len(back)} points, expected {len(_POINTS)}"
    for got, want in zip(back, _POINTS):
        assert abs(got["t_sec"] - want["t_sec"]) < 1e-9
        assert abs(got["duration"] - want["duration"]) < 1e-9
        assert abs(got["peak_db"] - want["peak_db"]) < 1e-9
        assert got["intensity"] == want["intensity"]
        assert got["night_id"] == nid
    joined = [r for r in storage.list_all_log_points() if r["night_id"] == nid]
    assert len(joined) == len(_POINTS)
    assert joined[0]["started"] == "2026-11-27T23:00:00"
    # Kept forever: a second night adds points, nothing gets pruned.
    nid2 = storage.record_analysis(_row("2026-11-28T23:00:00"), _POINTS[:1])
    assert len(storage.list_log_points(nid)) == len(_POINTS)
    assert len(storage.list_log_points(nid2)) == 1

def test_analysis_writes_no_wav_files():
    result = analyse(demo_night(180))
    assert len(result.episodes) >= 8
    points = App._points(result)  # the exact conversion app.finish() uses
    assert len(points) == len(result.episodes)
    nid = storage.record_analysis(_row("2026-11-29T23:00:00"), points)
    assert len(storage.list_log_points(nid)) == len(points)
    wavs = [p for p in Path(_TMP).rglob("*") if p.suffix.lower() == ".wav"]
    assert not wavs, f"analysis wrote WAV files: {wavs}"
    # The WAV code paths are gone from the app module entirely.
    import nemuno.app as app_module
    assert not hasattr(app_module, "write_wav")

if __name__ == "__main__":
    test_log_points_round_trip(); print("log points round-trip OK")
    test_analysis_writes_no_wav_files(); print("no WAV files OK")
