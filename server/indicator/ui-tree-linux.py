#!/usr/bin/env python3
"""Persistent Linux AT-SPI2 UI tree worker for computer-use-mcp.

Reads one JSON request line from stdin:
  {"sw":1024,"sh":576,"filter":"","maxNodes":80,"includeText":false}
Writes one compact JSON response line to stdout and exits cleanly on stdin EOF.
Prefers GI Atspi (preinstalled on most GNOME/Ubuntu/Fedora desktops), falls back to pyatspi.
"""
import collections
import json
import os
import sys

BACKEND = None
Atspi = None
Gio = None
pyatspi = None

try:
    import gi
    gi.require_version("Atspi", "2.0")
    from gi.repository import Atspi as _Atspi, Gio as _Gio
    Atspi = _Atspi
    Gio = _Gio
    BACKEND = "gi"
except Exception:
    try:
        import pyatspi as _pyatspi
        pyatspi = _pyatspi
        BACKEND = "pyatspi"
    except Exception:
        BACKEND = None

ROLE_MAP = {
    "push button": "Button",
    "toggle button": "Button",
    "button": "Button",
    "text": "Edit",
    "entry": "Edit",
    "password text": "Edit",
    "combo box": "ComboBox",
    "list item": "ListItem",
    "menu item": "MenuItem",
    "check menu item": "MenuItem",
    "radio menu item": "MenuItem",
    "page tab": "TabItem",
    "check box": "CheckBox",
    "radio button": "RadioButton",
    "link": "Hyperlink",
    "tree item": "TreeItem",
    "slider": "Slider",
    "spin button": "Spinner",
    "document web": "Document",
    "document frame": "Document",
    "table cell": "DataItem",
    "column header": "HeaderItem",
}
TEXT_ROLES = {"label", "static", "heading", "paragraph"}


def clean(text, limit=64):
    if not text:
        return ""
    s = " ".join(str(text).split())
    return (s[: limit - 1] + "\u2026") if len(s) > limit else s


def has_a11y_bus():
    # Guard against libatspi calling GLib g_error() (SIGTRAP abort) when no a11y bus is running.
    if os.environ.get("AT_SPI_BUS_ADDRESS"):
        return True
    if not os.environ.get("DBUS_SESSION_BUS_ADDRESS"):
        return False
    if Gio is None:
        return True
    try:
        bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
        res = bus.call_sync(
            "org.a11y.Bus", "/org/a11y/bus", "org.a11y.Bus", "GetAddress",
            None, None, Gio.DBusCallFlags.NONE, 1000, None,
        )
        return bool(res and res.unpack()[0])
    except Exception:
        return False


def find_active_window_gi():
    if not has_a11y_bus():
        return None
    desktop = Atspi.get_desktop(0)
    if desktop is None:
        return None
    for i in range(desktop.get_child_count()):
        app = desktop.get_child_at_index(i)
        if app is None:
            continue
        for j in range(app.get_child_count()):
            win = app.get_child_at_index(j)
            if win is None:
                continue
            try:
                states = win.get_state_set()
                if states and states.contains(Atspi.StateType.ACTIVE):
                    return win
            except Exception:
                pass
    return None


def query_gi(sw, sh, screen_w, screen_h, flt, max_nodes, include_text):
    win = find_active_window_gi()
    if win is None:
        return {"ok": False, "error": "No active accessible window found (enable desktop accessibility or use screenshot)."}

    scale_x = sw / max(1, screen_w)
    scale_y = sh / max(1, screen_h)
    flt_l = (flt or "").strip().lower()
    limit = max(1, min(150, int(max_nodes or 80)))
    title = clean(win.get_name() or "", 120)

    items = []
    seen = set()
    q = collections.deque([(win, 0)])
    visited = 0

    while q and len(items) < limit and visited < 1200:
        node, depth = q.popleft()
        visited += 1
        if depth > 0:
            try:
                states = node.get_state_set()
                if states and states.contains(Atspi.StateType.SHOWING) and states.contains(Atspi.StateType.VISIBLE):
                    raw_role = (node.get_role_name() or "").lower()
                    role = ROLE_MAP.get(raw_role)
                    if role is None and (include_text or flt_l) and raw_role in TEXT_ROLES:
                        role = "Text"
                    if role:
                        comp = node.get_component_iface()
                        if comp:
                            ext = comp.get_extents(Atspi.CoordType.SCREEN)
                            if ext.width >= 4 and ext.height >= 4:
                                name = clean(node.get_name() or "", 64)
                                if not name:
                                    try:
                                        ti = node.get_text_iface()
                                        if ti:
                                            name = clean(ti.get_text(0, min(64, ti.get_character_count())), 64)
                                    except Exception:
                                        pass
                                if name or role in ("Edit", "ComboBox"):
                                    if not flt_l or flt_l in name.lower() or flt_l in role.lower():
                                        cx = int(round((ext.x + ext.width * 0.5) * scale_x))
                                        cy = int(round((ext.y + ext.height * 0.5) * scale_y))
                                        if 0 <= cx < sw and 0 <= cy < sh:
                                            line = f'[{role}] "{name}" ({cx}, {cy})'
                                            if line not in seen:
                                                seen.add(line)
                                                items.append(line)
            except Exception:
                pass

        if depth < 9:
            try:
                n_children = min(80, node.get_child_count())
                for idx in range(n_children):
                    ch = node.get_child_at_index(idx)
                    if ch is not None:
                        q.append((ch, depth + 1))
            except Exception:
                pass

    return {"ok": True, "window": title, "items": items, "truncated": bool(q and len(items) >= limit)}


def query_pyatspi(sw, sh, screen_w, screen_h, flt, max_nodes, include_text):
    if not has_a11y_bus():
        return {"ok": False, "error": "AT-SPI2 accessibility bus is not running; use screenshot."}
    desktop = pyatspi.Registry.getDesktop(0)
    win = None
    for app in desktop:
        if app is None:
            continue
        for w in app:
            if w is None:
                continue
            try:
                if w.getState().contains(pyatspi.STATE_ACTIVE):
                    win = w
                    break
            except Exception:
                pass
        if win is not None:
            break
    if win is None:
        return {"ok": False, "error": "No active accessible window found."}

    scale_x = sw / max(1, screen_w)
    scale_y = sh / max(1, screen_h)
    flt_l = (flt or "").strip().lower()
    limit = max(1, min(150, int(max_nodes or 80)))
    title = clean(getattr(win, "name", "") or "", 120)

    items = []
    seen = set()
    q = collections.deque([(win, 0)])
    visited = 0

    while q and len(items) < limit and visited < 1200:
        node, depth = q.popleft()
        visited += 1
        if depth > 0:
            try:
                st = node.getState()
                if st.contains(pyatspi.STATE_SHOWING) and st.contains(pyatspi.STATE_VISIBLE):
                    raw_role = (node.getRoleName() or "").lower()
                    role = ROLE_MAP.get(raw_role)
                    if role is None and (include_text or flt_l) and raw_role in TEXT_ROLES:
                        role = "Text"
                    if role:
                        comp = node.queryComponent()
                        ext = comp.getExtents(pyatspi.DESKTOP_COORDS)
                        if ext.width >= 4 and ext.height >= 4:
                            name = clean(getattr(node, "name", "") or "", 64)
                            if name or role in ("Edit", "ComboBox"):
                                if not flt_l or flt_l in name.lower() or flt_l in role.lower():
                                    cx = int(round((ext.x + ext.width * 0.5) * scale_x))
                                    cy = int(round((ext.y + ext.height * 0.5) * scale_y))
                                    if 0 <= cx < sw and 0 <= cy < sh:
                                        line = f'[{role}] "{name}" ({cx}, {cy})'
                                        if line not in seen:
                                            seen.add(line)
                                            items.append(line)
            except Exception:
                pass

        if depth < 9:
            try:
                for idx, ch in enumerate(node):
                    if idx >= 80:
                        break
                    if ch is not None:
                        q.append((ch, depth + 1))
            except Exception:
                pass

    return {"ok": True, "window": title, "items": items, "truncated": bool(q and len(items) >= limit)}


def handle_request(req):
    if BACKEND is None:
        return {
            "ok": False,
            "error": "AT-SPI2 Python bindings missing (install gir1.2-atspi-2.0 / python3-gi or python3-pyatspi).",
        }
    sw = int(req.get("sw", 1024))
    sh = int(req.get("sh", 640))
    screen_w = int(req.get("screenW", sw))
    screen_h = int(req.get("screenH", sh))
    flt = req.get("filter") or ""
    max_nodes = int(req.get("maxNodes", 80))
    include_text = bool(req.get("includeText", False))
    if BACKEND == "gi":
        return query_gi(sw, sh, screen_w, screen_h, flt, max_nodes, include_text)
    return query_pyatspi(sw, sh, screen_w, screen_h, flt, max_nodes, include_text)


def main():
    for raw in sys.stdin:
        raw = raw.lstrip("\ufeff").strip()
        if not raw:
            continue
        try:
            req = json.loads(raw)
            res = handle_request(req)
        except Exception as exc:
            res = {"ok": False, "error": str(exc)}
        sys.stdout.write(json.dumps(res, ensure_ascii=False) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
