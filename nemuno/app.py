"""Nemuno for Windows — SnoreLab-style snore recording & sleep analysis.

Run:  python -m nemuno.app        (or Nemuno.exe after the PyInstaller build)

Features (all local, nothing leaves the PC):
  Start/stop overnight recording from any USB / laptop microphone
  Live level meter, elapsed timer, sensitivity control
  Samples-only mode (saves a WAV snippet per episode) or full-night mode
  Morning results: Snore Score, rating, % snoring, loudest, episode count,
  breathing-rate estimate, possible-interruption flags (not medical advice)
  Full-night timeline chart coloured by intensity + clickable episode list
  Playback of episode snippets
  Factors & remedies log per night (alcohol, congestion, nasal strip, ...)
  Trends: last-nights chart + history table + CSV export
  Demo night: generates a simulated night so the results screen can be
  seen and tested without sleeping first
"""
from __future__ import annotations
import csv, datetime as dt, math, os, threading, time, wave
from pathlib import Path
import numpy as np
import tkinter as tk
from tkinter import messagebox, ttk

try:
    from .detector import SAMPLE_RATE, analyse
    from .storage import data_dir, list_nights, save_night
except ImportError:  # running as a loose script
    from detector import SAMPLE_RATE, analyse
    from storage import data_dir, list_nights, save_night

FACTORS = ["Alcohol", "Congested", "Late meal", "Exercised", "Stressed",
           "Side sleeping", "Elevated pillow"]
REMEDIES = ["None", "Nasal strips", "Nasal dilator", "Mouth tape",
            "Chin strap", "Positional pillow", "Humidifier", "Other"]

class Recorder:
    """Microphone capture via sounddevice when present; demo-safe otherwise."""
    def __init__(self):
        self.frames: list[np.ndarray] = []
        self.running = False
        self.level = 0.0
        self._stream = None
    def available(self) -> bool:
        try:
            import sounddevice  # noqa
            return True
        except Exception:
            return False
    def start(self):
        import sounddevice as sd
        self.frames = []; self.running = True
        def cb(indata, frames, t, status):
            mono = indata[:, 0].copy()
            self.frames.append(mono)
            self.level = float(np.sqrt(np.mean(mono ** 2) + 1e-12))
        self._stream = sd.InputStream(samplerate=SAMPLE_RATE, channels=1,
                                      blocksize=int(SAMPLE_RATE * 0.1), callback=cb)
        self._stream.start()
    def stop(self) -> np.ndarray:
        self.running = False
        if self._stream:
            self._stream.stop(); self._stream.close(); self._stream = None
        return np.concatenate(self.frames) if self.frames else np.zeros(0)

def write_wav(path: Path, samples: np.ndarray, sr: int = SAMPLE_RATE):
    pcm = (np.clip(samples, -1, 1) * 32767).astype(np.int16)
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(sr)
        w.writeframes(pcm.tobytes())

def demo_night(seconds: int = 180) -> np.ndarray:
    """Simulated night: quiet breathing + rhythmic low snore bursts."""
    rng = np.random.default_rng(7)
    t = np.arange(seconds * SAMPLE_RATE) / SAMPLE_RATE
    audio = rng.normal(0, 0.004, len(t))  # room floor
    # quiet breathing, 4 s cycle, very low
    audio += 0.01 * np.sin(2 * np.pi * 0.25 * t) * (rng.random(len(t)) > 0.5)
    # snore bursts in clusters: 0.9 s burst every ~4 s, low freq + harmonics
    for start in list(range(20, 80, 4)) + list(range(100, 170, 4)):
        idx = (t >= start) & (t < start + 0.9)
        env = np.sin(np.pi * (t[idx] - start) / 0.9) ** 2
        burst = (0.35 * np.sin(2 * np.pi * 95 * t[idx])
                 + 0.18 * np.sin(2 * np.pi * 190 * t[idx])
                 + 0.06 * np.sin(2 * np.pi * 285 * t[idx])) * env
        audio[idx] += burst
    return audio.astype(np.float64)

class App(tk.Tk):
    def __init__(self):
        super().__init__()
        self.title("Nemuno — Sleep Analysis for Windows")
        self.geometry("980x680"); self.minsize(880, 600)
        self.rec = Recorder(); self.started_at = None; self.result = None
        self.samples = None; self._tick_id = None
        self._build()
    # ---------- UI ----------
    def _build(self):
        top = ttk.Frame(self, padding=12); top.pack(fill="x")
        ttk.Label(top, text="Nemuno", font=("Segoe UI", 22, "bold")).pack(side="left")
        ttk.Label(top, text="  Snore & sleep analysis — local only, no account, no cloud",
                  font=("Segoe UI", 10)).pack(side="left")
        ctl = ttk.LabelFrame(self, text="Tonight", padding=10); ctl.pack(fill="x", padx=12)
        self.btn = ttk.Button(ctl, text="●  Start recording", command=self.toggle)
        self.btn.grid(row=0, column=0, padx=4)
        ttk.Button(ctl, text="Run demo night", command=self.run_demo).grid(row=0, column=1, padx=4)
        ttk.Label(ctl, text="Sensitivity").grid(row=0, column=2, padx=(14, 2))
        self.sens = tk.DoubleVar(value=1.0)
        ttk.Scale(ctl, from_=0.5, to=2.0, variable=self.sens, length=110).grid(row=0, column=3)
        self.fullnight = tk.BooleanVar(value=False)
        ttk.Checkbutton(ctl, text="Full-night recording (off = snippets only)",
                        variable=self.fullnight).grid(row=0, column=4, padx=10)
        self.status = ttk.Label(ctl, text="Ready. Place the laptop / mic near the bed, screen can sleep — keep the PC awake.")
        self.status.grid(row=1, column=0, columnspan=5, sticky="w", pady=(8, 0))
        self.meter = ttk.Progressbar(ctl, maximum=0.5, length=420)
        self.meter.grid(row=2, column=0, columnspan=5, sticky="w", pady=4)
        mid = ttk.Frame(self, padding=(12, 6)); mid.pack(fill="both", expand=True)
        left = ttk.LabelFrame(mid, text="Results", padding=10); left.pack(side="left", fill="both", expand=True)
        self.score = ttk.Label(left, text="Snore Score: —", font=("Segoe UI", 18, "bold")); self.score.pack(anchor="w")
        self.detail = ttk.Label(left, text="", justify="left"); self.detail.pack(anchor="w", pady=4)
        self.canvas = tk.Canvas(left, height=110, bg="#101418", highlightthickness=0)
        self.canvas.pack(fill="x", pady=6)
        ttk.Label(left, text="Episodes (double-click to play snippet)").pack(anchor="w")
        self.episodes_box = tk.Listbox(left, height=8); self.episodes_box.pack(fill="both", expand=True)
        self.episodes_box.bind("<Double-Button-1>", self.play_episode)
        self.episode_files: list[Path] = []
        right = ttk.LabelFrame(mid, text="Factors & remedy tonight", padding=10)
        right.pack(side="right", fill="y", padx=(10, 0))
        self.factor_vars = {}
        for f in FACTORS:
            v = tk.BooleanVar(); self.factor_vars[f] = v
            ttk.Checkbutton(right, text=f, variable=v).pack(anchor="w")
        ttk.Label(right, text="Remedy used").pack(anchor="w", pady=(10, 2))
        self.remedy = tk.StringVar(value="None")
        ttk.Combobox(right, textvariable=self.remedy, values=REMEDIES, state="readonly", width=20).pack(anchor="w")
        ttk.Label(right, text="Notes").pack(anchor="w", pady=(10, 2))
        self.notes = tk.Text(right, width=24, height=4); self.notes.pack()
        ttk.Button(right, text="Save night to history", command=self.save).pack(pady=10)
        ttk.Button(right, text="Export history CSV", command=self.export_csv).pack()
        hist = ttk.LabelFrame(self, text="History & trends", padding=8)
        hist.pack(fill="both", padx=12, pady=(0, 12))
        self.trend = tk.Canvas(hist, height=70, bg="#101418", highlightthickness=0)
        self.trend.pack(fill="x")
        cols = ("date", "score", "rating", "snoring", "loudest", "episodes")
        self.tree = ttk.Treeview(hist, columns=cols, show="headings", height=5)
        for c, w in zip(cols, (150, 70, 80, 90, 90, 80)):
            self.tree.heading(c, text=c.title()); self.tree.column(c, width=w)
        self.tree.pack(fill="x", pady=4)
        ttk.Label(hist, text="Not a medical device. Flags for possible breathing interruptions are prompts to talk to a clinician, never a diagnosis.",
                  font=("Segoe UI", 8)).pack(anchor="w")
        self.refresh_history()
    # ---------- actions ----------
    def toggle(self):
        if not self.rec.running:
            if not self.rec.available():
                messagebox.showwarning("Microphone library missing",
                    "Install the requirements first (build_windows.bat does this), "
                    "or use Run demo night to see the full results flow.")
                return
            self.rec.start(); self.started_at = dt.datetime.now()
            self.btn.config(text="■  Stop & analyse"); self._tick()
        else:
            samples = self.rec.stop(); self.btn.config(text="●  Start recording")
            self.finish(samples)
    def _tick(self):
        if self.rec.running:
            elapsed = (dt.datetime.now() - self.started_at).seconds
            self.status.config(text=f"Recording… {elapsed//3600:02d}:{elapsed%3600//60:02d}:{elapsed%60:02d}")
            self.meter["value"] = self.rec.level
            self._tick_id = self.after(200, self._tick)
    def run_demo(self):
        self.status.config(text="Analysing demo night…")
        self.started_at = dt.datetime.now() - dt.timedelta(seconds=180)
        threading.Thread(target=lambda: self.after(10, lambda: self.finish(demo_night())), daemon=True).start()
    def finish(self, samples: np.ndarray):
        self.samples = samples
        self.result = analyse(samples, sensitivity=float(self.sens.get()))
        r = self.result
        folder = data_dir() / "nights" / dt.datetime.now().strftime("%Y%m%d-%H%M%S")
        folder.mkdir(parents=True, exist_ok=True); self.folder = folder
        if self.fullnight.get():
            write_wav(folder / "full-night.wav", samples)
        self.episode_files = []
        self.episodes_box.delete(0, "end")
        for i, e in enumerate(r.episodes):
            a = int(e.start_sec * SAMPLE_RATE); b = int(e.end_sec * SAMPLE_RATE)
            pad = int(0.5 * SAMPLE_RATE)
            f = folder / f"episode-{i+1:03d}.wav"
            write_wav(f, samples[max(a - pad, 0):b + pad]); self.episode_files.append(f)
            self.episodes_box.insert("end", f"{e.start_sec/60:6.1f} min   {e.duration:4.1f}s   peak {e.peak_db:5.1f} dB   {e.intensity}")
        pct = 100 * r.snore_sec / r.duration_sec if r.duration_sec else 0
        self.score.config(text=f"Snore Score: {r.snore_score}  —  {r.rating}")
        self.detail.config(text=(
            f"Time snoring: {pct:.1f}%  ({r.snore_sec/60:.1f} min of {r.duration_sec/60:.1f} min)\n"
            f"Episodes: {len(r.episodes)}    Loudest: {r.peak_db:.1f} dB (relative)\n"
            f"Breathing rate estimate: {r.breath_rate_per_min or '—'} /min\n"
            f"Possible breathing interruptions flagged: {r.possible_interruptions}"))
        self.draw_timeline(); self.status.config(text=f"Done. Snippets saved in {folder}")
    def draw_timeline(self):
        c = self.canvas; c.delete("all"); r = self.result
        if not r or r.duration_sec == 0: return
        w = max(c.winfo_width(), 600); h = 110
        colours = {"Quiet": "#3a7d44", "Light": "#7fb069", "Loud": "#e0a458", "Epic": "#d64545"}
        for e in r.episodes:
            x = w * e.start_sec / r.duration_sec
            bh = min(h - 10, max(8, (e.peak_db + 60) * 1.6))
            c.create_rectangle(x, h - bh, x + max(2, w * e.duration / r.duration_sec), h,
                               fill=colours[e.intensity], outline="")
    def play_episode(self, _event):
        sel = self.episodes_box.curselection()
        if not sel: return
        f = self.episode_files[sel[0]]
        try:
            os.startfile(f)  # Windows: opens in the default player
        except AttributeError:
            import subprocess; subprocess.Popen(["xdg-open", str(f)])
    def save(self):
        if not self.result:
            messagebox.showinfo("Nothing yet", "Record or run the demo first."); return
        r = self.result
        save_night({"started": (self.started_at or dt.datetime.now()).isoformat(),
            "duration_sec": r.duration_sec, "snore_score": r.snore_score, "rating": r.rating,
            "snore_sec": r.snore_sec, "peak_db": r.peak_db, "episodes": len(r.episodes),
            "breath_rate": r.breath_rate_per_min, "interruptions": r.possible_interruptions,
            "factors": [k for k, v in self.factor_vars.items() if v.get()],
            "remedy": self.remedy.get(), "notes": self.notes.get("1.0", "end").strip(),
            "folder": str(getattr(self, "folder", ""))})
        self.refresh_history(); messagebox.showinfo("Saved", "Night saved to local history.")
    def refresh_history(self):
        for i in self.tree.get_children(): self.tree.delete(i)
        rows = list_nights(30)
        for row in reversed(rows):
            pct = 100 * row["snore_sec"] / row["duration_sec"] if row["duration_sec"] else 0
            self.tree.insert("", 0, values=(row["started"][:16].replace("T", " "), row["snore_score"],
                row["rating"], f"{pct:.1f}%", f"{row['peak_db']:.0f} dB", row["episodes"]))
        c = self.trend; c.delete("all")
        scores = [row["snore_score"] for row in reversed(rows)][:30]
        if len(scores) >= 2:
            w = max(c.winfo_width(), 600); maxs = max(scores + [100])
            pts = []
            for i, s in enumerate(scores):
                pts += [i * w / (len(scores) - 1), 65 - 55 * s / maxs]
            c.create_line(*pts, fill="#7fb069", width=2)
    def export_csv(self):
        out = data_dir() / "history.csv"
        with open(out, "w", newline="") as f:
            wtr = csv.writer(f)
            wtr.writerow(["started", "snore_score", "rating", "snore_sec", "peak_db", "episodes", "remedy", "factors"])
            for row in list_nights(365):
                wtr.writerow([row["started"], row["snore_score"], row["rating"], row["snore_sec"],
                              row["peak_db"], row["episodes"], row["remedy"], row["factors"]])
        messagebox.showinfo("Exported", f"CSV saved to {out}")

if __name__ == "__main__":
    App().mainloop()
