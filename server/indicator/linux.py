#!/usr/bin/env python3
"""Antigravity computer-use indicator for Linux (X11, Tk).

Usage: linux.py <banner> <stop_label> <notify_title> <notify_text>
Shows a thin green border, a floating banner with a Stop button, and a compact
floating text widget streaming live actions. Reads "LOG <text>" lines from stdin;
prints "STOP" to stdout when the user asks to stop. Exits when stdin closes.
"""
import os
import queue
import shutil
import subprocess
import sys
import threading

args = sys.argv[1:] + [""] * 4
BANNER = args[0] or "Antigravity is controlling your screen"
STOP_LABEL = args[1] or "Stop"
NOTIFY_TITLE = args[2] or "Antigravity computer use"
NOTIFY_TEXT = args[3] or "The AI agent started controlling your screen."

if shutil.which("notify-send"):
    subprocess.Popen(["notify-send", "-u", "critical", NOTIFY_TITLE, NOTIFY_TEXT],
                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

try:
    import tkinter as tk
except ImportError:
    sys.stderr.write("tkinter is not installed\n")
    sys.exit(2)

GREEN = "#22c55e"
STOP_RED = "#ef4444"
DARK = "#18181b"
HUD_TEXT = "#dcfce7"

root = tk.Tk()
root.withdraw()
stopped = False
log_queue = queue.Queue()
hud_lines = []
HUD_MAX_LINES = 5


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

banner = tk.Toplevel(root)
banner.overrideredirect(True)
banner.attributes("-topmost", True)
banner.configure(bg=DARK)
frame = tk.Frame(banner, bg=DARK, padx=10, pady=5)
frame.pack()
tk.Label(frame, text="\u25cf  " + BANNER, fg=GREEN, bg=DARK, font=("Sans", 10, "bold")).pack(side="left")
tk.Button(frame, text=STOP_LABEL, command=send_stop, bg=STOP_RED, fg="white", activebackground="#f87171",
          relief="flat", font=("Sans", 10, "bold"), padx=8, takefocus=0).pack(side="left", padx=(10, 0))
banner.update_idletasks()
bw = banner.winfo_reqwidth()
banner.geometry(f"+{(sw - bw) // 2}+{thick}")

# Compact floating widget streaming live actions (bottom-right).
hud = tk.Toplevel(root)
hud.withdraw()
hud.overrideredirect(True)
hud.attributes("-topmost", True)
try:
    hud.attributes("-alpha", 0.82)
except tk.TclError:
    pass
hud.configure(bg=DARK)
hud_label = tk.Label(hud, text="", fg=HUD_TEXT, bg=DARK, font=("Monospace", 9),
                     justify="left", anchor="w", wraplength=284, padx=8, pady=6)
hud_label.pack()
hud_shown = False


def update_hud():
    global hud_shown
    hud_label.config(text="\n".join("\u203a " + l for l in hud_lines))
    hud.update_idletasks()
    hw = max(300, hud.winfo_reqwidth())
    hh = hud.winfo_reqheight()
    hud.geometry(f"{hw}x{hh}+{sw - hw - 14}+{sh - hh - 48}")
    if not hud_shown:
        hud.deiconify()
        hud_shown = True


tick = 0


def poll():
    global tick
    changed = False
    while True:
        try:
            hud_lines.append(log_queue.get_nowait())
            while len(hud_lines) > HUD_MAX_LINES:
                hud_lines.pop(0)
            changed = True
        except queue.Empty:
            break
    if changed:
        update_hud()
    tick += 1
    if tick % 5 == 0:
        for w in strips + [banner] + ([hud] if hud_shown else []):
            w.attributes("-topmost", True)
            w.lift()
    root.after(150, poll)


threading.Thread(target=watch_stdin, daemon=True).start()
poll()
root.mainloop()
