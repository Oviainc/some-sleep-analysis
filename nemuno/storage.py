"""Local-only storage: SQLite history + WAV snippets on disk. No cloud."""
from __future__ import annotations
import json, os, sqlite3
from pathlib import Path

def data_dir() -> Path:
    base = os.environ.get("APPDATA") or str(Path.home())
    d = Path(base) / "Nemuno"
    (d / "nights").mkdir(parents=True, exist_ok=True)
    return d

def _db() -> sqlite3.Connection:
    con = sqlite3.connect(data_dir() / "nemuno.db")
    con.execute("""CREATE TABLE IF NOT EXISTS nights(
        id INTEGER PRIMARY KEY, started TEXT, duration_sec REAL,
        snore_score INTEGER, rating TEXT, snore_sec REAL, peak_db REAL,
        episodes INTEGER, breath_rate REAL, interruptions INTEGER,
        factors TEXT, remedy TEXT, notes TEXT, folder TEXT)""")
    return con

def save_night(row: dict) -> int:
    con = _db()
    cur = con.execute(
        """INSERT INTO nights(started,duration_sec,snore_score,rating,snore_sec,
           peak_db,episodes,breath_rate,interruptions,factors,remedy,notes,folder)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        (row["started"], row["duration_sec"], row["snore_score"], row["rating"],
         row["snore_sec"], row["peak_db"], row["episodes"], row["breath_rate"],
         row["interruptions"], json.dumps(row.get("factors", [])),
         row.get("remedy", ""), row.get("notes", ""), row.get("folder", "")))
    con.commit(); nid = int(cur.lastrowid); con.close(); return nid

def list_nights(limit: int = 60) -> list[sqlite3.Row]:
    con = _db(); con.row_factory = sqlite3.Row
    rows = con.execute("SELECT * FROM nights ORDER BY id DESC LIMIT ?", (limit,)).fetchall()
    con.close(); return rows
