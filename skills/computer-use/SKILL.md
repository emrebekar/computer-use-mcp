---
name: computer-use
description: See and control the user's desktop screen (screenshots, mouse, keyboard, scrolling) across Windows, macOS, and Linux (X11) with a live on-screen indicator and Stop button. Use when the user asks you to interact with native desktop apps or UI elements outside the browser.
---

# Computer Use

Controls the user's primary display through the `computer-use` MCP server. While a session is active, a thin green frame, a top-center banner with a **Stop** button, and a compact floating action log widget inform the user what the agent is doing on their screen.

## Workflow

1. **Inspect first:** Call `screen_info` (to check OS, coordinate space, and any platform notes) or `screenshot` (which starts the session and shows the on-screen indicator).
2. **Use screenshot coordinates:** Every `x, y` argument (`click`, `move_mouse`, `drag`, `scroll`) uses the pixel space of the returned screenshot (typically `1280x720` or scaled to fit `1280x800`), NOT raw physical monitor pixels.
3. **Act and verify:** Actions return a fresh screenshot by default after a short settle delay. Pass `"screenshot": false` only when chaining a short, predictable sequence (e.g., `click` an input field -> `type_text`), then take a screenshot to verify the result.
4. **End cleanly:** Call `end_session` as soon as the task no longer needs the screen so the green border, banner, and action widget disappear immediately. (The session also auto-ends after 120 seconds of inactivity.)

## Tool Reference

| Tool | Purpose |
| :--- | :--- |
| `screen_info` | Check OS, screen size, screenshot coordinate space, and session state without showing the banner. |
| `screenshot` | Capture the primary screen (JPEG) and report current cursor coordinates. |
| `click` | Single, double, or triple click (`left`, `right`, `middle`) with optional modifier keys (`ctrl`, `shift`, `cmd+shift`). |
| `move_mouse` | Hover or position the cursor without clicking. |
| `drag` | Press at `(from_x, from_y)`, drag to `(to_x, to_y)`, release. |
| `scroll` | Scroll `up`, `down`, `left`, or `right` at `(x, y)`. |
| `type_text` | Enter text. Uses layout-safe clipboard paste by default (restores previous clipboard text). Use `method: "keys"` only for terminals or password inputs that reject paste. |
| `press_keys` | Press a key or shortcut (`enter`, `esc`, `tab`, `ctrl+c`, `cmd+space`, `alt+tab`, `pagedown`). Use `cmd` on macOS and `ctrl` on Windows/Linux. |
| `cursor_position` | Return current cursor `(x, y)` in screenshot coordinates. |
| `wait` | Wait `0.1–30` seconds for UI animations or page loads, then screenshot. |
| `end_session` | Hide the on-screen indicator and end the active session. |
| `request_resume` | Show a native OS confirmation dialog asking the user to allow resuming after they stopped the session. |

## Stopping & Resuming

The user can stop computer use at any moment by:
- Clicking **Stop** (or **Durdur**) on the top banner, or
- Moving the mouse to the **top-left corner `(0, 0)`** (fail-safe).

When stopped, all GUI tools return an error. Do **not** retry. Inform the user and wait until they ask you to continue in chat, then call `request_resume` with a short reason.

## Platform Notes

- **Windows:** Works out of the box. Border, banner, tray icon, and balloon notification run via PowerShell + WinForms.
- **macOS:** Requires **Screen Recording** and **Accessibility** permissions for the host app in *System Settings > Privacy & Security*. Border and banner run via Cocoa (`osascript -l JavaScript`).
- **Linux:** Supports **X11** sessions (Wayland restricts global screenshots and synthetic input). Indicator uses `python3` + `tkinter` (`python3-tk`) with `notify-send` fallback; resume dialog uses `zenity` or `kdialog`.
