"""Local-only storage: SQLite history + text log points. No cloud.

Data model (parity with the web version): audio is never written to
disk. A night is kept as a summary row in `nights` plus one text log
point per episode in `log_points` (time, duration, peak dB, intensity).
Log points are kept forever; no retention pruning runs.
"""
from __future__ import annotations
import json, os, sqlite3
from pathlib import Path

def data_dir() -> Path:
    base = os.environ.get("APPDATA") or str(Path.home())
    d = Path(base) / "Nemuno"
    d.mkdir(parents=True, exist_ok=True)
    return d

def _db() -> sqlite3.Connection:
    con = sqlite3.connect(data_dir() / "nemuno.db")
    con.execute("""CREATE TABLE IF NOT EXISTS nights(
        id INTEGER PRIMARY KEY, started TEXT, duration_sec REAL,
        snore_score INTEGER, rating TEXT, snore_sec REAL, peak_db REAL,
        episodes INTEGER, breath_rate REAL, interruptions INTEGER,
        factors TEXT, remedy TEXT, notes TEXT, folder TEXT)""")
    con.execute("""CREATE TABLE IF NOT EXISTS log_points(
        night_id INTEGER, t_sec REAL, duration REAL,
        peak_db REAL, intensity TEXT)""")
    return con

def _insert_night(con: sqlite3.Connection, row: dict) -> int:
    cur = con.execute(
        """INSERT INTO nights(started,duration_sec,snore_score,rating,snore_sec,
           peak_db,episodes,breath_rate,interruptions,factors,remedy,notes,folder)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        (row["started"], row["duration_sec"], row["snore_score"], row["rating"],
         row["snore_sec"], row["peak_db"], row["episodes"], row["breath_rate"],
         row["interruptions"], json.dumps(row.get("factors", [])),
         row.get("remedy", ""), row.get("notes", ""), row.get("folder", "")))
    return int(cur.lastrowid)

def _insert_points(con: sqlite3.Connection, night_id: int, points: list[dict]):
    con.executemany(
        """INSERT INTO log_points(night_id,t_sec,duration,peak_db,intensity)
           VALUES(?,?,?,?,?)""",
        [(night_id, p["t_sec"], p["duration"], p["peak_db"], p["intensity"])
         for p in points])

def save_night(row: dict) -> int:
    con = _db()
    nid = _insert_night(con, row)
    con.commit(); con.close(); return nid

def save_log_points(night_id: int, points: list[dict]):
    """Write the text log points for one night (called at analysis time)."""
    con = _db()
    _insert_points(con, night_id, points)
    con.commit(); con.close()

def record_analysis(row: dict, points: list[dict]) -> int:
    """Persist a finished analysis: night summary + log points, atomically."""
    con = _db()
    nid = _insert_night(con, row)
    _insert_points(con, nid, points)
    con.commit(); con.close(); return nid

def update_night_details(night_id: int, factors: list, remedy: str, notes: str):
    """Fill in the factors / remedy / notes for an already-recorded night."""
    con = _db()
    con.execute("UPDATE nights SET factors=?, remedy=?, notes=? WHERE id=?",
                (json.dumps(factors), remedy, notes, night_id))
    con.commit(); con.close()

def list_nights(limit: int = 60) -> list[sqlite3.Row]:
    con = _db(); con.row_factory = sqlite3.Row
    rows = con.execute("SELECT * FROM nights ORDER BY id DESC LIMIT ?", (limit,)).fetchall()
    con.close(); return rows

def list_log_points(night_id: int) -> list[sqlite3.Row]:
    con = _db(); con.row_factory = sqlite3.Row
    rows = con.execute(
        "SELECT * FROM log_points WHERE night_id=? ORDER BY t_sec",
        (night_id,)).fetchall()
    con.close(); return rows

def list_all_log_points() -> list[sqlite3.Row]:
    """Every log point with its night's start time, oldest night first."""
    con = _db(); con.row_factory = sqlite3.Row
    rows = con.execute(
        """SELECT lp.night_id, n.started, lp.t_sec, lp.duration,
                  lp.peak_db, lp.intensity
           FROM log_points lp JOIN nights n ON n.id = lp.night_id
           ORDER BY lp.night_id, lp.t_sec""").fetchall()
    con.close(); return rows
