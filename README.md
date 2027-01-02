# Computer Use MCP

[![npm version](https://img.shields.io/npm/v/@emrebekar/computer-use-mcp)](https://www.npmjs.com/package/@emrebekar/computer-use-mcp)
[![CI](https://github.com/emrebekar/computer-use-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/emrebekar/computer-use-mcp/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](https://github.com/emrebekar/computer-use-mcp/blob/main/LICENSE)

**Fast, low-token, cross-platform Computer Use MCP server and plugin** for **Claude Desktop**, **Claude Code**, **Cursor**, **Windsurf**, **VS Code**, **Google Antigravity**, **OpenCode**, and any MCP-compatible host. Combines warm OS accessibility inspection (`ui_tree`), single-turn batched actions (`batch`), and a native `sharp` capture pipeline with a colored live cursor, expanding click ripples, a glass action HUD in 16 OS languages, and an instant **Stop** button.

![Computer Use MCP live demo](https://raw.githubusercontent.com/emrebekar/computer-use-mcp/main/assets/demo.gif)

*(Full 1080p video: [assets/demo.mp4](https://github.com/emrebekar/computer-use-mcp/blob/main/assets/demo.mp4))*

## Features

- **Colored Live Cursor, Click Ripples & Glass Action HUD:** Tints the live cursor emerald green while in control (auto-restored on exit/Stop), renders smooth expanding/fading color-coded click ripples (`left` emerald, `right` amber `R`, `middle` sky `M`, staggered `2x`/`3x`), and displays a thin green frame, a top-center pill banner with a **Stop** button, and a drop-shadow glass HUD card (auto-localized to your OS language across 16 languages).
- **Instant User Control:**
  - Click **Stop** on the banner (or tray menu on Windows) to halt the agent immediately.
  - Move the mouse to the **top-left corner `(0, 0)`** as a hardware fail-safe.
  - Once stopped, the agent cannot resume until you explicitly approve a native OS confirmation dialog.
  - Auto-ends after 120 seconds of inactivity.
- **Fast & Low-Token Engine:** Native `sharp` image pipeline (~30 ms/frame), `batch` multi-step execution in a single turn, automatic unchanged-frame skipping (`0` vision tokens when idle), cropped `region` screenshots, `910×512` default tile-aligned sizing, and a warm **`ui_tree`** tool (Windows UI Automation, macOS Accessibility, Linux AT-SPI2) that returns exact `(x, y)` control coordinates in ~65–300 text tokens — eliminating pixel guessing and cutting token usage 3×–10×.
- **Cross-Platform:** Works on **Windows**, **macOS**, and **Linux (X11)** using Node.js (`>= 18`) and prebuilt native bindings (`@nut-tree-fork/nut-js`, `sharp`).
- **Layout-Safe Typing:** Uses clipboard paste by default (restoring your previous clipboard text, with automatic keystroke fallback if Linux clipboard utilities are absent) so non-US keyboard layouts, punctuation, and Unicode/emoji work reliably.

## Speed & Token Benchmark

Measured on Windows 11 (`1920×1080` @ 125% DPI) comparing classic pure-vision computer use (`1280×720` JPEG q80, 1 action per turn, pure-JS image resize) vs `v0.2.0` (`ui_tree` + `batch` + `sharp` + `910×512` q65 + `region` + diff-skip):

| Metric | Classic pure-vision (`1280×720` q80) | `computer-use-mcp` v0.2.0 | Savings |
| :--- | :---: | :---: | :---: |
| **Resize + JPEG encode** | `199 ms` (JS `jimp`) | **`28–30 ms`** (native `sharp`) | **~6.6× faster** |
| **Full screenshot** | `~260–320 ms` / `75 KB` | **`152 ms`** / **`33 KB`** | **~2× faster, −56% size** |
| **Cropped `region` (`300×200`)** | Full screen only | **`61 ms`** / **`20 KB`** | **~4.5× faster, −73% size** |
| **Unchanged screen (`wait`)** | Full screenshot resent | **Skipped (`0` vision tokens)** | **−100% vision tokens** |
| **Locate control (`ui_tree`)** | Full screenshot (`1,105–1,229` tok) | **`46 ms`** (warm), **`~65–300` text tok** | **4×–18× fewer tokens** |
| **Single frame (Claude)** | `1,229` tokens | **`622`** (`910×512`) / **`80`** (`region`) | **−49% / −93%** |
| **Single frame (OpenAI / Codex)** | `1,105` tokens (6 tiles) | **`425`** (2 tiles) / **`255`** (1 tile) | **−62% / −77%** |
| **5-step task (find→click→type→enter→verify)** | 5 LLM turns (`5,525–6,145` tok, ~14s) | **2 LLM turns (`~340–880` tok, ~5s)** | **~2.7× faster, ~7×–10× fewer tokens** |

## Installation

Requires **Node.js 18+**. Run as an **MCP server** (no arguments) or directly as a **CLI** (with subcommands, zero MCP config):

```bash
npx -y @emrebekar/computer-use-mcp              # MCP stdio server
npx -y @emrebekar/computer-use-mcp --help       # CLI mode
```

### CLI & Skill Mode (Zero MCP Config, Zero Schema Tokens)

Install globally (or invoke via `npx -y @emrebekar/computer-use-mcp`) and optionally install the agent skill for Claude Code, Codex, Cursor, Windsurf, or Antigravity:

```bash
npm install -g @emrebekar/computer-use-mcp
npx skills add emrebekar/computer-use-mcp
```

The first CLI command automatically starts a secure localhost-only warm daemon (Bearer token authenticated, auto-exits when idle) so subsequent commands run in ~40–60 ms while keeping the colored cursor, Stop button, and warm `ui_tree` worker alive:

```bash
computer-use screen-info
computer-use ui-tree --filter "Save"
computer-use batch '[{"type":"click","x":420,"y":260},{"type":"type_text","text":"hello"},{"type":"press_keys","keys":"enter"}]'
computer-use screenshot out.jpg --region 100,80,400,300
computer-use end
```

### Claude Code

```bash
claude mcp add computer-use -e COMPUTER_USE_APP="Claude Code" -- npx -y @emrebekar/computer-use-mcp
```

### Claude Desktop

Add to your `claude_desktop_config.json` (macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`, Windows: `%APPDATA%\Claude\claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "computer-use": {
      "command": "npx",
      "args": ["-y", "@emrebekar/computer-use-mcp"],
      "env": {
        "COMPUTER_USE_APP": "Claude"
      }
    }
  }
}
```

### Cursor

Add to `~/.cursor/mcp.json` (global) or `.cursor/mcp.json` (project):

```json
{
  "mcpServers": {
    "computer-use": {
      "command": "npx",
      "args": ["-y", "@emrebekar/computer-use-mcp"],
      "env": {
        "COMPUTER_USE_APP": "Cursor"
      }
    }
  }
}
```

### Windsurf

Add to `~/.codeium/windsurf/mcp_config.json`:

```json
{
  "mcpServers": {
    "computer-use": {
      "command": "npx",
      "args": ["-y", "@emrebekar/computer-use-mcp"],
      "env": {
        "COMPUTER_USE_APP": "Windsurf"
      }
    }
  }
}
```

### VS Code (GitHub Copilot)

Add to `.vscode/mcp.json` (or your user `mcp.json`):

```json
{
  "servers": {
    "computer-use": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@emrebekar/computer-use-mcp"],
      "env": {
        "COMPUTER_USE_APP": "VS Code"
      }
    }
  }
}
```

### Google Antigravity

Install as a full Antigravity plugin (includes MCP server, `SKILL.md`, and safety rules) directly from GitHub:

```bash
agy plugin install https://github.com/emrebekar/computer-use-mcp
```

Or copy/clone this repository into your Antigravity plugins folder:

- **Windows:** `%USERPROFILE%\.gemini\config\plugins\computer-use`
- **macOS / Linux:** `~/.gemini/config/plugins/computer-use`

Then enable **Computer Use** in Antigravity's **Plugins** panel (restart Antigravity if it does not appear immediately).

### OpenCode

Quick install via `npx` in `~/.config/opencode/opencode.jsonc`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "computer-use": {
        "type": "local",
        "command": ["npx", "-y", "@emrebekar/computer-use-mcp"],
        "environment": { "COMPUTER_USE_APP": "OpenCode" },
        "timeout": { "startup": 120000 }
      }
    }
  }
}
```

Or run the included setup script from a cloned repository to also register `SKILL.md` and safety rules:

```bash
node scripts/setup-opencode.mjs
opencode mcp list
```

Flags: `--project` (write to `./opencode.json` in the current repo instead of global config), `--remove` (cleanly uninstall).

### Runtime Bootstrap

When installed via `npx` or `npm`, dependencies are resolved directly from npm's package tree. When installed as an Antigravity plugin from GitHub (which ships without `node_modules`), `server/launch.mjs` automatically installs runtime dependencies on first launch into a writable data directory (`PLUGIN_DATA`, or `~/.computer-use-mcp` as fallback). Requires **Node.js 18+** and `npm` on `PATH`.

## Platform Requirements & Permissions

| OS | Screen & Input | On-Screen Indicator | Resume Dialog |
| :--- | :--- | :--- | :--- |
| **Windows 10/11** | Works out of the box | Built-in PowerShell + WinForms (frame, banner, tray icon) | Built-in WinForms dialog |
| **macOS** | Grant **Screen Recording** and **Accessibility** in *System Settings → Privacy & Security* | Built-in Cocoa via `osascript` | Built-in `osascript` dialog |
| **Linux (X11)** | X11 session required (Wayland blocks global capture/input); optional `xclip`/`xsel` for paste, `wmctrl`/`xdotool` for `windows`/`focus` | GTK3 + Cairo (`python3-gi` + `gir1.2-gtk-3.0`, per-pixel alpha) or `python3-tk` (`libXext` click-through) + AT-SPI2 `ui_tree` (`gir1.2-atspi-2.0`) | `zenity` or `kdialog` |

## MCP Tools

- `windows` — List visible desktop windows or focus/restore a target window by title or app name.
- `ui_tree` — Fast, low-token interactive control list of the active window with exact `(x, y)` coordinates (Windows UIA, macOS AX, Linux AT-SPI2); pierces browser `Document`/`AXWebArea` nodes (`scope: "page"` skips toolbar/bookmark noise).
- `browser` — Optional zero-dependency Chrome DevTools Protocol (CDP) bridge (`tabs`, `switch`, `new_tab`, `navigate`, Shadow-DOM-piercing `dom`) for Chrome/Edge with `--remote-debugging-port` (`navigate`/`dom` require Node.js 22+).
- `batch` — Execute up to 20 GUI steps (`click`, `type_text`, `press_keys`, etc.) in a single turn with optional `window` focus lock and one final screenshot.
- `screen_info` — Platform, logical screen size, screenshot coordinate space, and session state.
- `screenshot` — Capture primary display (or optional `region` crop) as JPEG with cursor coordinates.
- `click` — Single/double/triple click (`left`, `right`, `middle`) with optional modifiers.
- `move_mouse` — Move cursor without clicking.
- `drag` — Click-and-drag between two coordinates.
- `scroll` — Scroll `up`, `down`, `left`, or `right`.
- `type_text` — Layout-safe text entry (`paste` default, or `keys` for terminals/password fields).
- `press_keys` — Keystrokes and shortcuts (`enter`, `ctrl+c`, `cmd+space`, `alt+tab`, etc.).
- `cursor_position` — Current cursor coordinates in screenshot space.
- `wait` — Pause `0.1–30` seconds and return a screenshot (skipped if unchanged).
- `end_session` — End the session and hide the on-screen indicator.
- `request_resume` — Ask the user via native dialog to resume after a Stop.

## Environment Variables

| Variable | Default | Description |
| :--- | :--- | :--- |
| `COMPUTER_USE_APP` | `AI Agent` | Host application name shown in the banner and dialogs (set to `Antigravity` / `OpenCode` automatically by each config). |
| `COMPUTER_USE_LANG` | OS language (16 languages, fallback `en`) | Override indicator/dialog language (`en`, `tr`, `es`, `de`, `fr`, `pt`, `it`, `ru`, `ja`, `ko`, `zh`, `zh-tw`, `ar`, `nl`, `pl`, `uk`). |
| `COMPUTER_USE_MAX_WIDTH` | `1024` | Max screenshot width in pixels. |
| `COMPUTER_USE_MAX_HEIGHT` | `512` | Max screenshot height in pixels (fits 2x1 OpenAI 512px vision tiles cleanly). |
| `COMPUTER_USE_JPEG_QUALITY` | `65` | Screenshot JPEG quality (`30–95`). |
| `COMPUTER_USE_IDLE_SECONDS` | `120` | Auto-hide indicator after this many idle seconds. |
| `COMPUTER_USE_DAEMON_IDLE_SECONDS` | `180` | Auto-exit background CLI daemon after this many idle seconds. |
| `COMPUTER_USE_DAEMON_FILE` | `~/.computer-use-mcp/daemon.json` | Override path of the CLI daemon state file (`0600`). |
| `COMPUTER_USE_CDP_URL` | `http://127.0.0.1:9222` | Localhost Chrome/Edge DevTools endpoint for the `browser` tool. |

## Known Limitations

- Captures and controls the **primary display** only.
- On **Linux Wayland**, global screenshots and synthetic input are restricted by the compositor; use an X11 session for full support.
- Clipboard-based typing restores plain text clipboard contents; non-text clipboard items (e.g., images) are not preserved during paste.

## Development & Testing

```bash
cd server
npm install
npm test
```

## License

MIT
