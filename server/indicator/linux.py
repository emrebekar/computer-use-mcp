#!/usr/bin/env python3
"""Computer-use indicator for Linux (X11, Tk).

Usage: linux.py <banner> <stop_label> <notify_title> <notify_text>
Shows a thin green border, a floating top banner (pulsing dot, elapsed timer, action
count, Stop button), and a compact bottom-right live action HUD card. Reads "LOG <text>"
lines from stdin; prints "STOP" to stdout when the user asks to stop. Exits on stdin EOF.
"""
import os
import queue
import shutil
import subprocess
import sys
import threading
import time

args = sys.argv[1:] + [""] * 4
BANNER = args[0] or "AI Agent is controlling your screen"
STOP_LABEL = args[1] or "Stop"
NOTIFY_TITLE = args[2] or "Computer use"
NOTIFY_TEXT = args[3] or "The AI agent started controlling your screen."
HUD_TITLE = os.environ.get("CU_HUD_TITLE", "LIVE ACTIONS")
FAILSAFE_HINT = os.environ.get("CU_FAILSAFE", "Corner (0,0) to stop")
ACTIONS_UNIT = os.environ.get("CU_ACTIONS_UNIT", "actions")

if shutil.which("notify-send"):
    subprocess.Popen(["notify-send", "-u", "critical", NOTIFY_TITLE, NOTIFY_TEXT],
                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

try:
    import tkinter as tk
except ImportError:
    sys.stderr.write("tkinter is not installed\n")
    sys.exit(2)

GREEN = "#22c55e"
GREEN_SOFT = "#4ade80"
BORDER = "#225438"
STOP_RED = "#dc2626"
DARK = "#121216"
DIVIDER = "#27272e"
TEXT_BRIGHT = "#f4fdf7"
TEXT_MUTED = "#a1a1aa"
TEXT_DIM = "#71717a"

root = tk.Tk()
root.withdraw()
stopped = False
log_queue = queue.Queue()
hud_entries = []
HUD_MAX_LINES = 5
action_count = 0
started_at = time.monotonic()
pulse = True


def elapsed_str():
    sec = max(0, int(time.monotonic() - started_at))
    return f"{sec // 60:02d}:{sec % 60:02d}"


def send_stop():
    global stopped
    if stopped:
        return
    stopped = True
    sys.stdout.write("STOP\n")
    sys.stdout.flush()


def watch_stdin():
    try:
        for line in sys.stdin:
            line = line.rstrip("\r\n")
            if line.startswith("LOG "):
                log_queue.put(line[4:])
    finally:
        os._exit(0)


def strip(x, y, w, h):
    win = tk.Toplevel(root)
    win.overrideredirect(True)
    win.attributes("-topmost", True)
    win.configure(bg=GREEN)
    win.geometry(f"{w}x{h}+{x}+{y}")
    return win


sw, sh = root.winfo_screenwidth(), root.winfo_screenheight()
thick = 2
strips = [
    strip(0, 0, sw, thick),
    strip(0, sh - thick, sw, thick),
    strip(0, thick, thick, sh - 2 * thick),
    strip(sw - thick, thick, thick, sh - 2 * thick),
]

# Floating top-center banner with live dot, elapsed time, action count, and Stop button.
banner = tk.Toplevel(root)
banner.overrideredirect(True)
banner.attributes("-topmost", True)
try:
    banner.attributes("-alpha", 0.93)
except tk.TclError:
    pass
banner.configure(bg=BORDER, padx=1, pady=1)
frame = tk.Frame(banner, bg=DARK, padx=12, pady=6)
frame.pack()
dot_lbl = tk.Label(frame, text="\u25cf", fg=GREEN, bg=DARK, font=("Sans", 10, "bold"))
dot_lbl.pack(side="left", padx=(0, 6))
tk.Label(frame, text=BANNER, fg=TEXT_BRIGHT, bg=DARK, font=("Sans", 9, "bold")).pack(side="left")
meta_lbl = tk.Label(frame, text=f"  |  00:00  \u00b7  0 {ACTIONS_UNIT}", fg=TEXT_MUTED, bg=DARK, font=("Monospace", 9))
meta_lbl.pack(side="left", padx=(4, 10))
tk.Button(frame, text="\u25a0 " + STOP_LABEL, command=send_stop, bg=STOP_RED, fg="white", activebackground="#ef4444",
          relief="flat", font=("Sans", 9, "bold"), padx=10, pady=2, takefocus=0).pack(side="left")
banner.update_idletasks()
bw = banner.winfo_reqwidth()
banner.geometry(f"+{(sw - bw) // 2}+{thick + 10}")

# Sleek bottom-right floating live action HUD card.
hud = tk.Toplevel(root)
hud.withdraw()
hud.overrideredirect(True)
hud.attributes("-topmost", True)
try:
    hud.attributes("-alpha", 0.88)
except tk.TclError:
    pass
hud.configure(bg=BORDER, padx=1, pady=1)
hud_outer = tk.Frame(hud, bg=DARK)
hud_outer.pack(fill="both", expand=True)
tk.Frame(hud_outer, bg=GREEN, width=3).pack(side="left", fill="y")
hud_body = tk.Frame(hud_outer, bg=DARK, padx=10, pady=7)
hud_body.pack(side="left", fill="both", expand=True)

hdr_row = tk.Frame(hud_body, bg=DARK)
hdr_row.pack(fill="x")
tk.Label(hdr_row, text=HUD_TITLE, fg=GREEN_SOFT, bg=DARK, font=("Sans", 8, "bold")).pack(side="left")
tk.Label(hdr_row, text=FAILSAFE_HINT, fg=TEXT_DIM, bg=DARK, font=("Sans", 8)).pack(side="right", padx=(14, 0))
tk.Frame(hud_body, bg=DIVIDER, height=1).pack(fill="x", pady=(4, 5))

rows_frame = tk.Frame(hud_body, bg=DARK)
rows_frame.pack(fill="both", expand=True)
hud_shown = False


def update_hud():
    global hud_shown
    for child in rows_frame.winfo_children():
        child.destroy()
    total = len(hud_entries)
    for i, (ts, text) in enumerate(hud_entries):
        is_latest = i == total - 1
        row = tk.Frame(rows_frame, bg=DARK)
        row.pack(fill="x", anchor="w")
        tk.Label(row, text=ts, fg=GREEN_SOFT if is_latest else TEXT_DIM, bg=DARK,
                 font=("Monospace", 8), width=6, anchor="w").pack(side="left")
        tk.Label(row, text="\u25b8" if is_latest else "\u203a", fg=GREEN if is_latest else TEXT_DIM, bg=DARK,
                 font=("Sans", 9)).pack(side="left", padx=(0, 4))
        tk.Label(row, text=text, fg=TEXT_BRIGHT if is_latest else TEXT_MUTED, bg=DARK,
                 font=("Sans", 9, "bold" if is_latest else "normal"),
                 anchor="w", justify="left", wraplength=260).pack(side="left", fill="x")
    hud.update_idletasks()
    hw = max(340, hud.winfo_reqwidth())
    hh = hud.winfo_reqheight()
    hud.geometry(f"{hw}x{hh}+{sw - hw - 14}+{sh - hh - 48}")
    if not hud_shown:
        hud.deiconify()
        hud_shown = True


tick = 0


def poll():
    global tick, action_count, pulse
    changed = False
    while True:
        try:
            msg = log_queue.get_nowait()
            action_count += 1
            hud_entries.append((elapsed_str(), msg))
            while len(hud_entries) > HUD_MAX_LINES:
                hud_entries.pop(0)
            changed = True
        except queue.Empty:
            break
    if changed:
        update_hud()
    tick += 1
    if tick % 4 == 0:
        pulse = not pulse
        dot_lbl.config(fg=GREEN if pulse else GREEN_SOFT)
        meta_lbl.config(text=f"  |  {elapsed_str()}  \u00b7  {action_count} {ACTIONS_UNIT}")
        for w in strips + [banner] + ([hud] if hud_shown else []):
            w.attributes("-topmost", True)
            w.lift()
    root.after(150, poll)


threading.Thread(target=watch_stdin, daemon=True).start()
poll()
root.mainloop()
