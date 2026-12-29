# Computer Use MCP

[![npm version](https://img.shields.io/npm/v/@emrebekar/computer-use-mcp)](https://www.npmjs.com/package/@emrebekar/computer-use-mcp)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](https://github.com/emrebekar/computer-use-mcp/blob/main/LICENSE)

Cross-platform **Computer Use** MCP server and plugin for **Claude Desktop**, **Claude Code**, **Cursor**, **Windsurf**, **VS Code**, **Google Antigravity**, **OpenCode**, and any MCP-compatible host. Lets the AI agent view your primary display and control the mouse and keyboard — with a thin green on-screen indicator, Stop button, and live flowing action widget so you always know when your screen is being controlled.

![Computer Use MCP live demo](https://raw.githubusercontent.com/emrebekar/computer-use-mcp/main/assets/demo.gif)

*(Full 1080p video: [assets/demo.mp4](https://github.com/emrebekar/computer-use-mcp/blob/main/assets/demo.mp4))*

## Features

- **Visible On-Screen Indicator & Live Action Widget:** Draws a thin green border around your screen, a floating top-center banner (`AI Agent / Claude / Cursor / Antigravity / OpenCode is controlling your screen`) with a **Stop** button, and a compact click-through widget streaming each action in real time (localized automatically for English and Turkish).
- **Instant User Control:**
  - Click **Stop** on the banner (or tray menu on Windows) to halt the agent immediately.
  - Move the mouse to the **top-left corner `(0, 0)`** as a hardware fail-safe.
  - Once stopped, the agent cannot resume until you explicitly approve a native OS confirmation dialog.
  - Auto-ends after 120 seconds of inactivity.
- **Cross-Platform:** Works on **Windows**, **macOS**, and **Linux (X11)** using Node.js (`>= 18`) and prebuilt native bindings (`@nut-tree-fork/nut-js`).
- **Layout-Safe Typing:** Uses clipboard paste by default (restoring your previous clipboard text) so non-US keyboard layouts, punctuation, and Unicode/emoji work reliably.

## Installation

Requires **Node.js 18+**. Run directly via `npx` with no cloning required:

```bash
npx -y @emrebekar/computer-use-mcp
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
| **Linux (X11)** | X11 session required (Wayland blocks global capture/input) | `python3` + `tkinter` (`python3-tk`) + optional `notify-send` | `zenity` or `kdialog` |

## MCP Tools

- `screen_info` — Platform, logical screen size, screenshot coordinate space, and session state.
- `screenshot` — Capture primary display as JPEG with cursor coordinates.
- `click` — Single/double/triple click (`left`, `right`, `middle`) with optional modifiers.
- `move_mouse` — Move cursor without clicking.
- `drag` — Click-and-drag between two coordinates.
- `scroll` — Scroll `up`, `down`, `left`, or `right`.
- `type_text` — Layout-safe text entry (`paste` default, or `keys` for terminals/password fields).
- `press_keys` — Keystrokes and shortcuts (`enter`, `ctrl+c`, `cmd+space`, `alt+tab`, etc.).
- `cursor_position` — Current cursor coordinates in screenshot space.
- `wait` — Pause `0.1–30` seconds and return a screenshot.
- `end_session` — End the session and hide the on-screen indicator.
- `request_resume` — Ask the user via native dialog to resume after a Stop.

## Environment Variables

| Variable | Default | Description |
| :--- | :--- | :--- |
| `COMPUTER_USE_APP` | `AI Agent` | Host application name shown in the banner and dialogs (set to `Antigravity` / `OpenCode` automatically by each config). |
| `COMPUTER_USE_LANG` | System locale (`en` / `tr`) | Override indicator/dialog language (`en` or `tr`). |
| `COMPUTER_USE_MAX_WIDTH` | `1280` | Max screenshot width in pixels. |
| `COMPUTER_USE_MAX_HEIGHT` | `800` | Max screenshot height in pixels. |
| `COMPUTER_USE_IDLE_SECONDS` | `120` | Auto-hide indicator after this many idle seconds. |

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
