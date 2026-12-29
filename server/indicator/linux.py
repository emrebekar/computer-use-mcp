#!/usr/bin/env python3
"""Computer-use indicator for Linux (X11).

Usage: linux.py <banner> <stop_label> <notify_title> <notify_text>
Primary backend: GTK3 + Cairo (per-pixel alpha RGBA: colored live cursor glow,
expanding/fading circular click ripples, anti-aliased rounded glass HUD, click-through).
Fallback backend: Tkinter with X11 libXext ShapeInput click-through (never steals clicks).
Reads "LOG <text>", "MOVE ...", "CLICK ..." from stdin; prints "STOP" to stdout; exits on EOF.
"""
import ctypes
import math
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

stopped = False
log_queue = queue.Queue()
fx_queue = queue.Queue()
started_at = time.monotonic()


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
            elif line.startswith("MOVE ") or line.startswith("CLICK "):
                fx_queue.put(line)
    finally:
        os._exit(0)


# ---------------------------------------------------------------------------
# Primary backend: GTK3 + Cairo (true per-pixel alpha, circular ripples,
# colored live cursor glow, rounded glass HUD, 100% click-through).
# ---------------------------------------------------------------------------
def try_run_gtk():
    try:
        import cairo
        import gi
        gi.require_version("Gtk", "3.0")
        gi.require_version("Gdk", "3.0")
        from gi.repository import Gdk, GLib, Gtk
    except Exception:
        return False

    screen = Gdk.Screen.get_default()
    if screen is None:
        return False
    visual = screen.get_rgba_visual()
    if visual is None or not screen.is_composited():
        return False

    display = Gdk.Display.get_default()
    mon = display.get_primary_monitor() or display.get_monitor(0)
    geo = mon.get_geometry() if mon else None
    sx, sy = (geo.x, geo.y) if geo else (0, 0)
    sw, sh = (geo.width, geo.height) if geo else (screen.get_width(), screen.get_height())
    seat = display.get_default_seat() if display else None
    pointer = seat.get_pointer() if seat else None

    state = {
        "action_count": 0,
        "entries": [],
        "clicks": [],
        "boost_until": 0.0,
        "pulse": True,
        "tick": 0,
        "last_cur": (-9999, -9999),
        "last_boost": False,
        "had_clicks": False,
    }

    def rounded_rect(cr, x, y, w, h, r):
        r = max(1.0, min(r, w / 2.0, h / 2.0))
        cr.new_sub_path()
        cr.arc(x + w - r, y + r, r, -math.pi / 2, 0)
        cr.arc(x + w - r, y + h - r, r, 0, math.pi / 2)
        cr.arc(x + r, y + h - r, r, math.pi / 2, math.pi)
        cr.arc(x + r, y + r, r, math.pi, 3 * math.pi / 2)
        cr.close_path()

    def make_overlay(click_through=True):
        win = Gtk.Window(type=Gtk.WindowType.POPUP)
        win.set_visual(visual)
        win.set_app_paintable(True)
        win.set_decorated(False)
        win.set_keep_above(True)
        win.set_skip_taskbar_hint(True)
        win.set_skip_pager_hint(True)
        win.set_accept_focus(False)
        win.stick()
        if click_through:
            win.connect("realize", lambda w: w.input_shape_combine_region(cairo.Region()))
        return win

    # 1. Fullscreen click-through canvas: green 2px border + colored live cursor glow + click ripples + glass HUD.
    overlay = make_overlay(click_through=True)
    overlay.move(sx, sy)
    overlay.resize(sw, sh)

    def draw_overlay(_w, cr):
        cr.set_operator(cairo.OPERATOR_SOURCE)
        cr.set_source_rgba(0, 0, 0, 0)
        cr.paint()
        cr.set_operator(cairo.OPERATOR_OVER)

        # Thin 2px green frame around primary display.
        cr.set_source_rgba(0.133, 0.773, 0.369, 0.85)
        cr.set_line_width(4.0)
        cr.rectangle(0, 0, sw, sh)
        cr.stroke()

        now = time.monotonic()
        boosted = now < state["boost_until"]

        # Colored emerald cursor arrow + subtle glow while moving (no drag line).
        cx, cy = state["last_cur"]
        rx, ry = cx - sx, cy - sy
        if -40 <= rx <= sw + 40 and -40 <= ry <= sh + 40:
            if boosted:
                pat = cairo.RadialGradient(rx, ry, 1.0, rx, ry, 16.0)
                pat.add_color_stop_rgba(0.0, 0.133, 0.773, 0.369, 0.42)
                pat.add_color_stop_rgba(1.0, 0.133, 0.773, 0.369, 0.0)
                cr.set_source(pat)
                cr.arc(rx, ry, 16.0, 0, 2 * math.pi)
                cr.fill()
            arrow = [(0, 0), (0, 22), (6, 16.5), (10.5, 25.5), (13.8, 24), (9.4, 15.2), (17, 15.2)]
            cr.new_path()
            cr.move_to(rx + arrow[0][0], ry + arrow[0][1])
            for ax, ay in arrow[1:]:
                cr.line_to(rx + ax, ry + ay)
            cr.close_path()
            grad = cairo.LinearGradient(rx, ry, rx + 18, ry + 26)
            grad.add_color_stop_rgba(0.0, 0.290, 0.871, 0.502, 1.0)
            grad.add_color_stop_rgba(1.0, 0.086, 0.639, 0.290, 1.0)
            cr.set_source(grad)
            cr.fill_preserve()
            cr.set_source_rgba(0.020, 0.180, 0.086, 1.0)
            cr.set_line_width(1.6)
            cr.set_line_join(cairo.LINE_JOIN_ROUND)
            cr.stroke()

        # Expanding & fading circular click ripples.
        for c in state["clicks"]:
            age = now - c["start"]
            overall = max(0.0, 1.0 - age / c["dur"])
            br, bg, bb = c["base"]
            lr, lg, lb = c["light"]
            for k in range(c["clicks"]):
                r_age = age - k * 0.12
                if r_age < 0.0 or r_age >= 0.65:
                    continue
                rt = r_age / 0.65
                ease = 1.0 - (1.0 - rt) ** 3
                alpha = (1.0 - rt) ** 1.45
                rad = 6.0 + 38.0 * ease
                if rt < 0.35:
                    flash = 1.0 - rt / 0.35
                    cr.set_source_rgba(br, bg, bb, 0.45 * flash)
                    cr.arc(c["x"], c["y"], 6.0 + 12.0 * ease, 0, 2 * math.pi)
                    cr.fill()
                cr.set_source_rgba(br, bg, bb, 0.35 * alpha)
                cr.set_line_width(6.0)
                cr.arc(c["x"], c["y"], rad, 0, 2 * math.pi)
                cr.stroke()
                cr.set_source_rgba(lr, lg, lb, 0.98 * alpha)
                cr.set_line_width(2.4)
                cr.arc(c["x"], c["y"], rad, 0, 2 * math.pi)
                cr.stroke()
            if c["badge"] and overall > 0.05:
                ba = overall ** 1.2
                cr.select_font_face("Sans", cairo.FONT_SLANT_NORMAL, cairo.FONT_WEIGHT_BOLD)
                cr.set_font_size(11.0)
                ext = cr.text_extents(c["badge"])
                bw, bh = ext.width + 12, ext.height + 8
                bx = c["x"] + 18
                by = c["y"] - bh - 10
                if bx + bw > sw - 6:
                    bx = c["x"] - bw - 18
                if by < 6:
                    by = c["y"] + 18
                rounded_rect(cr, bx, by, bw, bh, bh / 2.0)
                cr.set_source_rgba(0.059, 0.067, 0.090, 0.86 * ba)
                cr.fill_preserve()
                cr.set_source_rgba(lr, lg, lb, 0.9 * ba)
                cr.set_line_width(1.3)
                cr.stroke()
                cr.set_source_rgba(lr, lg, lb, 0.96 * ba)
                cr.move_to(bx + 6, by + bh - 4)
                cr.show_text(c["badge"])

        # Polished bottom-right Live Actions glass HUD card.
        if state["entries"]:
            entries = state["entries"]
            cr.select_font_face("Sans", cairo.FONT_SLANT_NORMAL, cairo.FONT_WEIGHT_BOLD)
            cr.set_font_size(10.5)
            hdr_w = cr.text_extents(HUD_TITLE).width
            cr.select_font_face("Sans", cairo.FONT_SLANT_NORMAL, cairo.FONT_WEIGHT_NORMAL)
            cr.set_font_size(10.0)
            hint_ext = cr.text_extents(FAILSAFE_HINT)
            card_w = max(370.0, hdr_w + hint_ext.width + 68.0)
            header_h, row_h, pad_x = 34.0, 26.0, 14.0
            card_h = header_h + 6.0 + len(entries) * row_h + 10.0
            cx0 = sw - card_w - 18.0
            cy0 = sh - card_h - 46.0

            # Soft drop shadow.
            for i in (3, 2, 1):
                exp = i * 2.5
                rounded_rect(cr, cx0 - exp * 0.5, cy0 + exp * 0.6, card_w + exp, card_h + exp, 13.0 + exp * 0.3)
                cr.set_source_rgba(0, 0, 0, 0.09 * (4 - i))
                cr.fill()

            # Dark glass body + emerald border.
            rounded_rect(cr, cx0, cy0, card_w, card_h, 13.0)
            bg_grad = cairo.LinearGradient(cx0, cy0, cx0, cy0 + card_h)
            bg_grad.add_color_stop_rgba(0.0, 0.078, 0.090, 0.122, 0.93)
            bg_grad.add_color_stop_rgba(1.0, 0.051, 0.059, 0.078, 0.94)
            cr.set_source(bg_grad)
            cr.fill_preserve()
            cr.set_source_rgba(0.290, 0.871, 0.502, 0.42)
            cr.set_line_width(1.1)
            cr.stroke()

            # Header dot + title + fail-safe pill.
            dot_x, dot_y = cx0 + pad_x + 4.0, cy0 + header_h * 0.5
            cr.set_source_rgba(0.133, 0.773, 0.369, 0.28)
            cr.arc(dot_x, dot_y, 7.0, 0, 2 * math.pi)
            cr.fill()
            cr.set_source_rgba(0.290, 0.871, 0.502, 1.0)
            cr.arc(dot_x, dot_y, 3.5, 0, 2 * math.pi)
            cr.fill()

            cr.select_font_face("Sans", cairo.FONT_SLANT_NORMAL, cairo.FONT_WEIGHT_BOLD)
            cr.set_font_size(10.5)
            cr.set_source_rgba(0.525, 0.937, 0.675, 1.0)
            cr.move_to(dot_x + 11.0, cy0 + header_h * 0.5 + 4.0)
            cr.show_text(HUD_TITLE)

            pw, ph = hint_ext.width + 14.0, 18.0
            px, py = cx0 + card_w - pad_x - pw, cy0 + (header_h - ph) * 0.5
            rounded_rect(cr, px, py, pw, ph, ph / 2.0)
            cr.set_source_rgba(0.153, 0.169, 0.220, 0.65)
            cr.fill()
            cr.select_font_face("Sans", cairo.FONT_SLANT_NORMAL, cairo.FONT_WEIGHT_NORMAL)
            cr.set_font_size(10.0)
            cr.set_source_rgba(0.631, 0.659, 0.722, 0.88)
            cr.move_to(px + 7.0, py + 12.5)
            cr.show_text(FAILSAFE_HINT)

            cr.set_source_rgba(1, 1, 1, 0.14)
            cr.set_line_width(1.0)
            cr.move_to(cx0 + pad_x, cy0 + header_h)
            cr.line_to(cx0 + card_w - pad_x, cy0 + header_h)
            cr.stroke()

            # Action rows.
            y = cy0 + header_h + 6.0
            total = len(entries)
            for idx, (ts, text) in enumerate(entries):
                is_latest = idx == total - 1
                alpha = 1.0 if is_latest else max(0.36, 0.78 - (total - 1 - idx) * 0.14)
                if is_latest:
                    rounded_rect(cr, cx0 + 8.0, y + 1.0, card_w - 16.0, row_h - 2.0, 7.0)
                    cr.set_source_rgba(0.133, 0.773, 0.369, 0.16)
                    cr.fill_preserve()
                    cr.set_source_rgba(0.290, 0.871, 0.502, 0.28)
                    cr.set_line_width(1.0)
                    cr.stroke()
                    rounded_rect(cr, cx0 + 12.0, y + 6.0, 3.0, row_h - 12.0, 1.5)
                    cr.set_source_rgba(0.290, 0.871, 0.502, 1.0)
                    cr.fill()

                cr.select_font_face("Monospace", cairo.FONT_SLANT_NORMAL, cairo.FONT_WEIGHT_NORMAL)
                cr.set_font_size(10.5)
                if is_latest:
                    cr.set_source_rgba(0.525, 0.937, 0.675, 0.95)
                else:
                    cr.set_source_rgba(0.580, 0.639, 0.722, 0.78 * alpha)
                cr.move_to(cx0 + 21.0, y + row_h * 0.65)
                cr.show_text(ts)

                cr.select_font_face("Sans", cairo.FONT_SLANT_NORMAL,
                                    cairo.FONT_WEIGHT_BOLD if is_latest else cairo.FONT_WEIGHT_NORMAL)
                cr.set_font_size(11.5 if is_latest else 11.0)
                if is_latest:
                    cr.set_source_rgba(0.973, 0.980, 0.988, 1.0)
                else:
                    cr.set_source_rgba(0.796, 0.835, 0.882, 0.92 * alpha)
                clipped = text if len(text) <= 38 else (text[:37] + "\u2026")
                cr.move_to(cx0 + 68.0, y + row_h * 0.66)
                cr.show_text(clipped)
                y += row_h
        return False

    overlay.connect("draw", draw_overlay)

    # 2. Floating top-center interactive pill banner with Stop button.
    banner_win = make_overlay(click_through=False)
    css = Gtk.CssProvider()
    css.load_from_data(b"""
      window { background: transparent; }
      .pill { background: rgba(18, 18, 22, 0.93); border: 1px solid rgba(74, 222, 128, 0.4); border-radius: 999px; padding: 5px 10px 5px 14px; }
      .title { color: #f4fdf7; font-weight: 600; font-size: 12px; }
      .meta { color: #a1a1aa; font-family: monospace; font-size: 11px; }
      .stop { background: #dc2626; color: #ffffff; border: none; border-radius: 999px; padding: 3px 12px; font-weight: 700; font-size: 11px; }
      .stop:hover { background: #ef4444; }
    """)
    Gtk.StyleContext.add_provider_for_screen(screen, css, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)

    box = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=10)
    box.get_style_context().add_class("pill")
    dot_lbl = Gtk.Label(label="\u25cf")
    dot_lbl.set_markup('<span foreground="#22c55e">\u25cf</span>')
    title_lbl = Gtk.Label(label=BANNER)
    title_lbl.get_style_context().add_class("title")
    meta_lbl = Gtk.Label(label=f"00:00  \u00b7  0 {ACTIONS_UNIT}")
    meta_lbl.get_style_context().add_class("meta")
    stop_btn = Gtk.Button(label="\u25a0 " + STOP_LABEL)
    stop_btn.get_style_context().add_class("stop")
    stop_btn.connect("clicked", lambda _b: send_stop())
    for w in (dot_lbl, title_lbl, meta_lbl, stop_btn):
        box.pack_start(w, False, False, 0)
    banner_win.add(box)
    banner_win.show_all()
    bw, _bh = banner_win.get_size()
    banner_win.move(sx + max(0, (sw - bw) // 2), sy + 12)
    overlay.show_all()

    def push_fx(line):
        p = line.split()
        now = time.monotonic()
        if p[0] == "MOVE" and len(p) >= 5:
            state["boost_until"] = max(state["boost_until"], now + 0.95)
        elif p[0] == "CLICK" and len(p) >= 5:
            x, y, btn = float(p[1]), float(p[2]), p[3].lower()
            clicks = max(1, int(p[4]))
            lw = float(p[5]) if len(p) >= 7 and float(p[5]) > 0 else sw
            lh = float(p[6]) if len(p) >= 7 and float(p[6]) > 0 else sh
            base = (0.133, 0.773, 0.369)
            light = (0.290, 0.871, 0.502)
            badge = f"{clicks}x" if clicks > 1 else ""
            if btn == "right":
                base, light = (0.961, 0.620, 0.043), (0.984, 0.749, 0.141)
                badge = f"R {clicks}x" if clicks > 1 else "R"
            elif btn == "middle":
                base, light = (0.220, 0.741, 0.973), (0.490, 0.827, 0.988)
                badge = f"M {clicks}x" if clicks > 1 else "M"
            state["clicks"].append({
                "x": x * sw / lw, "y": y * sh / lh,
                "base": base, "light": light, "clicks": clicks, "badge": badge,
                "start": now, "dur": 0.68 + (clicks - 1) * 0.12,
            })
            if len(state["clicks"]) > 12:
                state["clicks"].pop(0)
            state["boost_until"] = max(state["boost_until"], now + 0.95)

    def tick():
        redraw = False
        while True:
            try:
                msg = log_queue.get_nowait()
                state["action_count"] += 1
                state["entries"].append((elapsed_str(), msg))
                while len(state["entries"]) > 5:
                    state["entries"].pop(0)
                meta_lbl.set_text(f"{elapsed_str()}  \u00b7  {state['action_count']} {ACTIONS_UNIT}")
                redraw = True
            except queue.Empty:
                break
        while True:
            try:
                push_fx(fx_queue.get_nowait())
                redraw = True
            except queue.Empty:
                break

        now = time.monotonic()
        state["clicks"] = [c for c in state["clicks"] if now - c["start"] < c["dur"]]
        cur = state["last_cur"]
        if pointer is not None:
            try:
                _, px, py = pointer.get_position()
                cur = (px, py)
            except Exception:
                pass
        boosted = now < state["boost_until"]
        has_clicks = bool(state["clicks"])
        if redraw or has_clicks or state["had_clicks"] or cur != state["last_cur"] or boosted != state["last_boost"]:
            state["last_cur"] = cur
            state["last_boost"] = boosted
            state["had_clicks"] = has_clicks
            overlay.queue_draw()

        state["tick"] += 1
        if state["tick"] % 20 == 0:
            state["pulse"] = not state["pulse"]
            col = "#22c55e" if state["pulse"] else "#4ade80"
            dot_lbl.set_markup(f'<span foreground="{col}">\u25cf</span>')
            meta_lbl.set_text(f"{elapsed_str()}  \u00b7  {state['action_count']} {ACTIONS_UNIT}")
        return True

    threading.Thread(target=watch_stdin, daemon=True).start()
    GLib.timeout_add(30, tick)
    Gtk.main()
    return True


# ---------------------------------------------------------------------------
# Fallback backend: Tkinter + X11 libXext ShapeInput click-through.
# ---------------------------------------------------------------------------
def make_x11_click_through_helper():
    try:
        x11 = ctypes.cdll.LoadLibrary("libX11.so.6")
        xext = ctypes.cdll.LoadLibrary("libXext.so.6")
        x11.XOpenDisplay.argtypes = [ctypes.c_char_p]
        x11.XOpenDisplay.restype = ctypes.c_void_p
        dpy = x11.XOpenDisplay(None)
        if not dpy:
            return lambda _win: None
        # XShapeCombineRectangles(dpy, win, ShapeInput=2, 0, 0, NULL, 0, ShapeSet=0, Unsorted=0)
        xext.XShapeCombineRectangles.argtypes = [
            ctypes.c_void_p, ctypes.c_ulong, ctypes.c_int,
            ctypes.c_int, ctypes.c_int, ctypes.c_void_p,
            ctypes.c_int, ctypes.c_int, ctypes.c_int,
        ]
        x11.XFlush.argtypes = [ctypes.c_void_p]

        def apply(tk_win):
            try:
                tk_win.update_idletasks()
                wid = tk_win.winfo_id()
                xext.XShapeCombineRectangles(dpy, wid, 2, 0, 0, None, 0, 0, 0)
                x11.XFlush(dpy)
            except Exception:
                pass
        return apply
    except Exception:
        return lambda _win: None


def run_tk():
    try:
        import tkinter as tk
    except ImportError:
        sys.stderr.write("Neither GTK3 nor tkinter is installed\n")
        sys.exit(2)

    GREEN = "#22c55e"
    GREEN_SOFT = "#4ade80"
    BORDER = "#225438"
    STOP_RED = "#dc2626"
    DARK = "#12151d"
    ACTIVE_BG = "#163024"
    DIVIDER = "#272b38"
    TEXT_BRIGHT = "#f8fafc"
    TEXT_MUTED = "#94a3b8"
    TEXT_DIM = "#64748b"

    click_through = make_x11_click_through_helper()
    root = tk.Tk()
    root.withdraw()
    hud_entries = []
    action_count = 0
    pulse = True

    def strip(x, y, w, h):
        win = tk.Toplevel(root)
        win.overrideredirect(True)
        win.attributes("-topmost", True)
        win.configure(bg=GREEN)
        win.geometry(f"{w}x{h}+{x}+{y}")
        click_through(win)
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
    banner.geometry(f"+{(sw - banner.winfo_reqwidth()) // 2}+{thick + 10}")

    hud = tk.Toplevel(root)
    hud.withdraw()
    hud.overrideredirect(True)
    hud.attributes("-topmost", True)
    try:
        hud.attributes("-alpha", 0.92)
    except tk.TclError:
        pass
    hud.configure(bg=BORDER, padx=1, pady=1)
    hud_body = tk.Frame(hud, bg=DARK, padx=12, pady=9)
    hud_body.pack(fill="both", expand=True)

    hdr_row = tk.Frame(hud_body, bg=DARK)
    hdr_row.pack(fill="x")
    tk.Label(hdr_row, text="\u25cf " + HUD_TITLE, fg=GREEN_SOFT, bg=DARK, font=("Sans", 8, "bold")).pack(side="left")
    tk.Label(hdr_row, text=FAILSAFE_HINT, fg=TEXT_MUTED, bg="#1f2433", font=("Sans", 8), padx=6, pady=1).pack(side="right", padx=(14, 0))
    tk.Frame(hud_body, bg=DIVIDER, height=1).pack(fill="x", pady=(6, 6))

    rows_frame = tk.Frame(hud_body, bg=DARK)
    rows_frame.pack(fill="both", expand=True)
    hud_shown = False

    def update_hud():
        nonlocal hud_shown
        for child in rows_frame.winfo_children():
            child.destroy()
        total = len(hud_entries)
        for i, (ts, text) in enumerate(hud_entries):
            is_latest = i == total - 1
            rbg = ACTIVE_BG if is_latest else DARK
            row = tk.Frame(rows_frame, bg=rbg, padx=6, pady=3)
            row.pack(fill="x", anchor="w", pady=1)
            if is_latest:
                tk.Frame(row, bg=GREEN_SOFT, width=3).pack(side="left", fill="y", padx=(0, 6))
            tk.Label(row, text=ts, fg=GREEN_SOFT if is_latest else TEXT_DIM, bg=rbg,
                     font=("Monospace", 8), width=6, anchor="w").pack(side="left")
            tk.Label(row, text=text, fg=TEXT_BRIGHT if is_latest else TEXT_MUTED, bg=rbg,
                     font=("Sans", 9, "bold" if is_latest else "normal"),
                     anchor="w", justify="left", wraplength=270).pack(side="left", fill="x")
        hud.update_idletasks()
        hw = max(360, hud.winfo_reqwidth())
        hh = hud.winfo_reqheight()
        hud.geometry(f"{hw}x{hh}+{sw - hw - 16}+{sh - hh - 48}")
        if not hud_shown:
            hud.deiconify()
            click_through(hud)
            hud_shown = True

    def spawn_ripple(cx, cy, max_r, color):
        win = tk.Toplevel(root)
        win.overrideredirect(True)
        win.attributes("-topmost", True)
        win.configure(bg=color)
        click_through(win)

        def step(frame_i=0, total=14):
            if frame_i >= total:
                win.destroy()
                return
            t = frame_i / total
            r = int(6 + (max_r - 6) * (1 - (1 - t) ** 3))
            d = r * 2
            win.geometry(f"{d}x{d}+{max(0, cx - r)}+{max(0, cy - r)}")
            try:
                win.attributes("-alpha", max(0.05, ((1 - t) ** 1.45) * 0.80))
            except tk.TclError:
                pass
            root.after(40, lambda: step(frame_i + 1, total))
        step()

    def show_fx(line):
        parts = line.split()
        if parts[0] == "CLICK" and len(parts) >= 5:
            x, y, btn = float(parts[1]), float(parts[2]), parts[3].lower()
            clicks = max(1, int(parts[4]))
            lw = float(parts[5]) if len(parts) >= 7 and float(parts[5]) > 0 else sw
            lh = float(parts[6]) if len(parts) >= 7 and float(parts[6]) > 0 else sh
            px, py = int(x * sw / lw), int(y * sh / lh)
            col = "#f59e0b" if btn == "right" else ("#38bdf8" if btn == "middle" else GREEN)
            for i in range(clicks):
                root.after(i * 110, lambda r=36 + i * 6, c=col: spawn_ripple(px, py, r, c))

    tick_n = 0

    def poll():
        nonlocal tick_n, action_count, pulse
        changed = False
        while True:
            try:
                msg = log_queue.get_nowait()
                action_count += 1
                hud_entries.append((elapsed_str(), msg))
                while len(hud_entries) > 5:
                    hud_entries.pop(0)
                changed = True
            except queue.Empty:
                break
        while True:
            try:
                show_fx(fx_queue.get_nowait())
            except queue.Empty:
                break
        if changed:
            update_hud()
        tick_n += 1
        if tick_n % 4 == 0:
            pulse = not pulse
            dot_lbl.config(fg=GREEN if pulse else GREEN_SOFT)
            meta_lbl.config(text=f"  |  {elapsed_str()}  \u00b7  {action_count} {ACTIONS_UNIT}")
            for w in strips + ([hud] if hud_shown else []) + [banner]:
                w.attributes("-topmost", True)
                w.lift()
        root.after(150, poll)

    threading.Thread(target=watch_stdin, daemon=True).start()
    poll()
    root.mainloop()


if not try_run_gtk():
    run_tk()
