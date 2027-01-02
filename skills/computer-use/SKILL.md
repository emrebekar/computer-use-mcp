---
name: computer-use
description: See and control the user's desktop screen and open browsers (window focus, browser-aware UI tree, optional CDP bridge, batched actions, screenshots, mouse, keyboard, scrolling) across Windows, macOS, and Linux (X11) with a live on-screen indicator and Stop button.
---

# Computer Use

Controls the user's primary display through the `computer-use` MCP server. While a session is active, a thin green frame, a top-center pill banner with a **Stop** button, a colored live cursor glow with expanding click ripples, and a compact floating action HUD inform the user what the agent is doing on their screen.

## Fast & Low-Token Workflow

1. **Focus the right window first:** Call `windows` (`action: "list"` / `"focus"`) or pass `window: "Chrome"` to `batch` so clicks/typing never land on the wrong app.
2. **Inspect with `ui_tree` first:** Call `ui_tree` (with optional `filter`; use `scope: "page"` in browsers/Electron to skip toolbar noise and read web page controls directly) to get exact `(x, y)` coordinates in ~250 text tokens. If Chrome/Edge runs with `--remote-debugging-port`, `browser` (`tabs`, `switch`, `navigate`, `new_tab`, `dom`) pierces Shadow DOM with zero screenshots.
3. **Batch predictable sequences:** Use `batch` to run multi-step chains (`click` -> `type_text` -> `press_keys`) in **one** MCP turn with optional `window` focus lock and a single final screenshot.
4. **Zoom with `region` when verifying small UI:** Pass `region: { x, y, width, height }` to `screenshot` or `batch` for native-sharp cropped views at a fraction of the token cost. Always pass full-screen screenshot coordinates to click/drag tools.
5. **Use screenshot coordinates:** Every `x, y` argument uses the coordinate space reported by `screen_info` / `ui_tree` / `screenshot` (default capped at `1024x512`), NOT raw physical monitor pixels. Post-action screenshots are automatically skipped when the screen did not visually change.
6. **End cleanly:** Call `end_session` as soon as the task no longer needs the screen so the overlay disappears immediately. (Auto-ends after 120 seconds of inactivity.)

## Tool Reference

| Tool | Purpose |
| :--- | :--- |
| `windows` | List visible desktop windows (`action: "list"`) or focus/restore a window by title/app (`action: "focus"`). |
| `ui_tree` | Fast, low-token list of interactive controls in the active window with exact `(x, y)` coords. Use `scope: "page"` for browser/Electron web content only. |
| `browser` | Optional zero-dependency CDP bridge (`tabs`, `switch`, `navigate`, `new_tab`, `dom`) when Chrome/Edge exposes `--remote-debugging-port`. |
| `batch` | Execute up to 20 GUI steps (`click`, `move_mouse`, `drag`, `scroll`, `type_text`, `press_keys`, `wait`) in one turn with optional `window` focus lock and one final screenshot. |
| `screen_info` | Check OS, screen size, coordinate space, and session state without showing the banner. |
| `screenshot` | Capture primary screen (or optional `region` crop) as JPEG with cursor coordinates. |
| `click` | Single, double, or triple click (`left`, `right`, `middle`) with optional modifiers (`ctrl`, `shift`, `cmd+shift`). |
| `move_mouse` | Move cursor without clicking. |
| `drag` | Press at `(from_x, from_y)`, drag to `(to_x, to_y)`, release. |
| `scroll` | Scroll `up`, `down`, `left`, or `right` at `(x, y)`. |
| `type_text` | Layout-safe clipboard paste by default (restores previous clipboard text). Use `method: "keys"` only if paste is blocked. |
| `press_keys` | Press key or shortcut (`enter`, `esc`, `tab`, `ctrl+c`, `cmd+space`, `alt+tab`). Use `cmd` on macOS and `ctrl` on Windows/Linux. |
| `cursor_position` | Return current cursor `(x, y)` in screenshot coordinates. |
| `wait` | Wait `0.1–30` seconds, then screenshot (skipped if unchanged). |
| `end_session` | Hide the on-screen indicator and end the active session. |
| `request_resume` | Show a native OS confirmation dialog asking the user to allow resuming after Stop. |

## CLI Mode (Zero MCP Config / Zero Schema Tokens)

When MCP tools are not configured (e.g. Claude Code, Codex CLI, shell agents, or `npx skills add emrebekar/computer-use-mcp`), invoke the exact same engine via the CLI (`computer-use` when installed globally, or `npx -y @emrebekar/computer-use-mcp`). The first CLI command auto-starts a warm loopback daemon (~40–60 ms on subsequent commands, auto-exits when idle):

```bash
computer-use screen-info
computer-use windows
computer-use focus "Chrome"
computer-use ui-tree --scope page --filter "Submit"
computer-use browser tabs
computer-use batch '[{"type":"click","x":420,"y":260},{"type":"type_text","text":"hello"},{"type":"press_keys","keys":"enter"}]' --window "Chrome"
computer-use screenshot out.jpg --region 100,80,400,300
computer-use end
computer-use resume "Continuing requested task"
```

All safety rules (colored cursor, Stop button, `(0, 0)` corner fail-safe, `end` when done, `resume` only after user confirmation) apply identically in CLI mode.

## Stopping & Resuming

The user can stop computer use at any moment by:
- Clicking **Stop** on the top banner, or
- Moving the mouse to the **top-left corner `(0, 0)`** (fail-safe).

When stopped, all GUI tools return an error. Do **not** retry. Inform the user and wait until they ask you to continue in chat, then call `request_resume` with a short reason.

## Platform Notes

- **Windows:** Works out of the box (including warm UI Automation `ui_tree` and per-pixel alpha cursor glow, click ripples, and glass HUD).
- **macOS:** Requires **Screen Recording** and **Accessibility** permissions for the host app in *System Settings > Privacy & Security*.
- **Linux:** Supports **X11** sessions (Wayland restricts global screenshots and synthetic input). Uses GTK3 + Cairo (`python3-gi`) for per-pixel alpha cursor glow, click ripples, and glass HUD with click-through Tkinter fallback, warm AT-SPI2 (`gir1.2-atspi-2.0` / `python3-pyatspi`) for `ui_tree`, and `wmctrl`/`xdotool` for `windows`/`focus`. Resume dialog uses `zenity` or `kdialog`.
- **Browser CDP (`browser` tool):** Connects to localhost Chrome/Edge with `--remote-debugging-port=9222` (or `COMPUTER_USE_CDP_URL`); `navigate` and `dom` require Node.js 22+. `browser dom` returns viewport CSS coordinates — use `ui_tree` (`scope: "page"`) for OS click coordinates.
