// Cross-platform computer-use MCP server: screenshots, mouse and keyboard control of the
// user's primary screen, with a visible on-screen indicator while the agent is in control.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import nut from "@nut-tree-fork/nut-js";
import Jimp from "jimp";
import { Indicator, notify, askUserToResume } from "./indicator.mjs";
import { t, formatAction } from "./i18n.mjs";
import { parseCombo } from "./keys.mjs";

const { mouse, keyboard, screen, clipboard, Button, Point, straightTo } = nut;
const log = (...a) => console.error("[computer-use]", ...a);

const MAX_W = Number(process.env.COMPUTER_USE_MAX_WIDTH || 1280);
const MAX_H = Number(process.env.COMPUTER_USE_MAX_HEIGHT || 800);
const IDLE_MS = Number(process.env.COMPUTER_USE_IDLE_SECONDS || 120) * 1000;
const SETTLE_MS = 400;

mouse.config.autoDelayMs = 30;
mouse.config.mouseSpeed = 2500;
keyboard.config.autoDelayMs = 8;

// ---------------------------------------------------------------------------
// Session state: indicator lifetime, Stop / fail-safe, idle timeout.
// ---------------------------------------------------------------------------
const state = {
  active: false,
  stopped: false,
  stopReason: "",
  idleTimer: null,
  lastAgentPos: null, // last position the agent moved the mouse to (logical px)
};

const indicator = new Indicator((reason) => stopSession(reason));

function stopSession(reason) {
  if (state.stopped) return;
  log("stopped:", reason);
  state.stopped = true;
  state.stopReason = reason;
  endSession();
  notify(t.notifyTitle, t.notifyStopped);
}

function endSession() {
  clearTimeout(state.idleTimer);
  state.idleTimer = null;
  state.active = false;
  indicator.hide();
}

class StoppedError extends Error {}

async function beginAction() {
  if (state.stopped) {
    throw new StoppedError(
      `Computer use is STOPPED by the user (${state.stopReason}). Do not try again on your own. ` +
      `Tell the user and wait for them to ask you to continue; only then call request_resume.`);
  }
  // Fail-safe: the user slammed the mouse into the top-left corner.
  const p = await mouse.getPosition();
  const agentPutItThere = state.lastAgentPos && state.lastAgentPos.x <= 2 && state.lastAgentPos.y <= 2;
  if (p.x <= 2 && p.y <= 2 && !agentPutItThere) {
    stopSession("mouse moved to the top-left corner (fail-safe)");
    return beginAction();
  }
  if (!state.active) {
    state.active = true;
    indicator.show();
  }
  clearTimeout(state.idleTimer);
  state.idleTimer = setTimeout(endSession, IDLE_MS);
  state.idleTimer.unref?.();
}

// ---------------------------------------------------------------------------
// Coordinates: the model works in screenshot pixels; nut-js works in logical pixels.
// ---------------------------------------------------------------------------
async function geometry() {
  const w = await screen.width();
  const h = await screen.height();
  const s = Math.min(1, MAX_W / w, MAX_H / h);
  return { w, h, sw: Math.round(w * s), sh: Math.round(h * s) };
}

async function toScreen(x, y) {
  const g = await geometry();
  if (x < 0 || y < 0 || x >= g.sw || y >= g.sh) {
    throw new Error(`Coordinate (${x}, ${y}) is outside the screenshot (0..${g.sw - 1}, 0..${g.sh - 1}).`);
  }
  return new Point(Math.round((x * g.w) / g.sw), Math.round((y * g.h) / g.sh));
}

async function toModel(p) {
  const g = await geometry();
  return { x: Math.round((p.x * g.sw) / g.w), y: Math.round((p.y * g.sh) / g.h) };
}

async function moveTo(x, y) {
  const p = await toScreen(x, y);
  await mouse.setPosition(p);
  state.lastAgentPos = p;
  return p;
}

// ---------------------------------------------------------------------------
// Screenshot
// ---------------------------------------------------------------------------
async function captureScreen() {
  const g = await geometry();
  const img = await (await screen.grab()).toRGB();
  const jimg = new Jimp({ data: img.data, width: img.width, height: img.height });
  if (jimg.bitmap.width !== g.sw || jimg.bitmap.height !== g.sh) {
    jimg.resize(g.sw, g.sh, Jimp.RESIZE_BILINEAR);
  }
  const data = (await jimg.quality(80).getBufferAsync(Jimp.MIME_JPEG)).toString("base64");
  const cursor = await toModel(await mouse.getPosition());
  return {
    image: { type: "image", data, mimeType: "image/jpeg" },
    note: `Screenshot is ${g.sw}x${g.sh}. Use these pixel coordinates for actions. Mouse cursor is at (${cursor.x}, ${cursor.y}).`,
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Wrap a tool: session bookkeeping, live action feed, errors as tool errors, optional screenshot after. */
function tool(name, fn, { autoShot = true } = {}) {
  return async (args) => {
    try {
      await beginAction();
      indicator.logAction(formatAction(name, args));
      const text = await fn(args);
      const content = [{ type: "text", text }];
      if (autoShot && args.screenshot !== false) {
        await sleep(SETTLE_MS);
        const shot = await captureScreen();
        content.push(shot.image, { type: "text", text: shot.note });
      }
      return { content };
    } catch (e) {
      if (!(e instanceof StoppedError)) log(e.stack || e.message);
      return { isError: true, content: [{ type: "text", text: e.message }] };
    }
  };
}

const screenshotArg = z.boolean().optional()
  .describe("Return a screenshot after the action (default true). Set false to chain quick actions.");
const coord = z.number().int().nonnegative();
const buttonArg = z.enum(["left", "right", "middle"]).optional().describe("Mouse button (default left).");
const BUTTONS = { left: Button.LEFT, right: Button.RIGHT, middle: Button.MIDDLE };

// ---------------------------------------------------------------------------
// MCP server and tools
// ---------------------------------------------------------------------------
const server = new McpServer({ name: "computer-use", version: "0.1.0" });

server.registerTool("screenshot", {
  title: "Take screenshot",
  description: "Capture the user's primary screen. Returns a JPEG; all other tools take coordinates in this image's pixel space. " +
    "Starts a computer-use session (an on-screen banner tells the user the agent is in control).",
  inputSchema: {},
}, tool("screenshot", async () => "Screenshot taken."));

server.registerTool("click", {
  title: "Click",
  description: "Move the mouse to (x, y) in screenshot coordinates and click.",
  inputSchema: {
    x: coord, y: coord, button: buttonArg,
    clicks: z.number().int().min(1).max(3).optional().describe("1 = single, 2 = double, 3 = triple click (default 1)."),
    modifiers: z.string().optional().describe("Keys held during the click, e.g. 'ctrl', 'shift', 'cmd+shift'."),
    screenshot: screenshotArg,
  },
}, tool("click", async ({ x, y, button = "left", clicks = 1, modifiers }) => {
  await moveTo(x, y);
  const mods = modifiers ? parseCombo(modifiers) : [];
  if (mods.length) await keyboard.pressKey(...mods);
  try {
    for (let i = 0; i < clicks; i++) await mouse.click(BUTTONS[button]);
  } finally {
    if (mods.length) await keyboard.releaseKey(...mods);
  }
  return `${clicks > 1 ? clicks + "x " : ""}${button} click at (${x}, ${y}).`;
}));

server.registerTool("move_mouse", {
  title: "Move mouse",
  description: "Move the mouse to (x, y) in screenshot coordinates without clicking (e.g. to hover).",
  inputSchema: { x: coord, y: coord, screenshot: screenshotArg },
}, tool("move_mouse", async ({ x, y }) => {
  await moveTo(x, y);
  return `Mouse moved to (${x}, ${y}).`;
}));

server.registerTool("drag", {
  title: "Drag",
  description: "Press a mouse button at (from_x, from_y), move to (to_x, to_y) and release.",
  inputSchema: { from_x: coord, from_y: coord, to_x: coord, to_y: coord, button: buttonArg, screenshot: screenshotArg },
}, tool("drag", async ({ from_x, from_y, to_x, to_y, button = "left" }) => {
  await moveTo(from_x, from_y);
  const target = await toScreen(to_x, to_y);
  await mouse.pressButton(BUTTONS[button]);
  try {
    await mouse.move(straightTo(target));
    state.lastAgentPos = target;
  } finally {
    await mouse.releaseButton(BUTTONS[button]);
  }
  return `Dragged from (${from_x}, ${from_y}) to (${to_x}, ${to_y}).`;
}));

server.registerTool("scroll", {
  title: "Scroll",
  description: "Scroll the mouse wheel at (x, y). Moves the mouse there first.",
  inputSchema: {
    x: coord, y: coord,
    direction: z.enum(["up", "down", "left", "right"]),
    amount: z.number().int().min(1).max(50).optional().describe("Wheel notches (default 3)."),
    screenshot: screenshotArg,
  },
}, tool("scroll", async ({ x, y, direction, amount = 3 }) => {
  await moveTo(x, y);
  // nut-js scroll units are platform specific; one call per notch keeps them comparable.
  const fn = { up: "scrollUp", down: "scrollDown", left: "scrollLeft", right: "scrollRight" }[direction];
  const unit = process.platform === "win32" ? 120 : 1;
  for (let i = 0; i < amount; i++) await mouse[fn](unit);
  return `Scrolled ${direction} ${amount} at (${x}, ${y}).`;
}));

server.registerTool("type_text", {
  title: "Type text",
  description: "Type text into the focused element. Uses clipboard paste by default so punctuation, non-US keyboard layouts, " +
    "and Unicode/emoji work reliably; the previous clipboard text is restored afterwards. Use method='keys' only for password " +
    "fields or terminals that block paste.",
  inputSchema: {
    text: z.string().min(1).max(10000),
    method: z.enum(["paste", "keys"]).optional()
      .describe("paste (default): layout-safe clipboard paste. keys: synthetic keystrokes (best for plain ASCII when paste is blocked)."),
    screenshot: screenshotArg,
  },
}, tool("type_text", async ({ text, method = "paste" }) => {
  if (method === "keys") {
    await keyboard.type(text);
    return `Typed ${text.length} characters.`;
  }
  let previous = null;
  try { previous = await clipboard.getContent(); } catch {}
  await clipboard.setContent(text);
  const paste = parseCombo(process.platform === "darwin" ? "cmd+v" : "ctrl+v");
  await keyboard.pressKey(...paste);
  await keyboard.releaseKey(...paste);
  await sleep(300);
  if (previous !== null) {
    try { await clipboard.setContent(previous); } catch {}
  }
  return `Pasted ${text.length} characters.`;
}));

server.registerTool("press_keys", {
  title: "Press keys",
  description: "Press a key or key combination, e.g. 'enter', 'ctrl+c', 'cmd+shift+t', 'alt+tab', 'pagedown'. " +
    "Use 'cmd' on macOS and 'ctrl' on Windows/Linux for shortcuts.",
  inputSchema: {
    keys: z.string().min(1),
    repeat: z.number().int().min(1).max(50).optional().describe("Press the combination this many times (default 1)."),
    screenshot: screenshotArg,
  },
}, tool("press_keys", async ({ keys, repeat = 1 }) => {
  const combo = parseCombo(keys);
  for (let i = 0; i < repeat; i++) {
    await keyboard.pressKey(...combo);
    await keyboard.releaseKey(...combo);
  }
  return `Pressed ${keys}${repeat > 1 ? ` x${repeat}` : ""}.`;
}));

server.registerTool("cursor_position", {
  title: "Cursor position",
  description: "Return the mouse position in screenshot coordinates.",
  inputSchema: {},
}, tool("cursor_position", async () => {
  const p = await toModel(await mouse.getPosition());
  return `Mouse cursor is at (${p.x}, ${p.y}).`;
}, { autoShot: false }));

server.registerTool("wait", {
  title: "Wait",
  description: "Wait for the UI to settle (e.g. a page or app loading), then take a screenshot.",
  inputSchema: { seconds: z.number().min(0.1).max(30), screenshot: screenshotArg },
}, tool("wait", async ({ seconds }) => {
  await sleep(seconds * 1000);
  return `Waited ${seconds}s.`;
}));

server.registerTool("end_session", {
  title: "End session",
  description: "Finish computer use: hides the on-screen banner. Call this as soon as the task no longer needs the screen.",
  inputSchema: {},
}, async () => {
  endSession();
  return { content: [{ type: "text", text: "Computer-use session ended; the indicator is hidden." }] };
});

server.registerTool("request_resume", {
  title: "Request resume",
  description: "After the user stopped computer use, ask them through a native confirmation dialog on their screen " +
    "whether you may continue. Only call this after the user asked you in chat to continue.",
  inputSchema: { reason: z.string().min(1).max(300).describe("Short reason shown to the user in the dialog.") },
}, async ({ reason }) => {
  if (!state.stopped) return { content: [{ type: "text", text: "Computer use is not stopped; nothing to resume." }] };
  const allowed = await askUserToResume(reason);
  if (!allowed) {
    return { isError: true, content: [{ type: "text", text: "The user denied the request. Do not use the screen." }] };
  }
  state.stopped = false;
  state.stopReason = "";
  return { content: [{ type: "text", text: "The user allowed computer use again." }] };
});

server.registerTool("screen_info", {
  title: "Screen info",
  description: "Report platform, screen size, screenshot size and known limitations. Does not start a session.",
  inputSchema: {},
}, async () => {
  const g = await geometry();
  const notes = [];
  if (process.platform === "linux" && (process.env.XDG_SESSION_TYPE === "wayland" || process.env.WAYLAND_DISPLAY)) {
    notes.push("Wayland session detected: screenshots and input only work for X11/XWayland apps, or not at all. Log in with an X11 session for full support.");
  }
  if (process.platform === "darwin") {
    notes.push("macOS needs Screen Recording and Accessibility permission for the app that runs this server (System Settings > Privacy & Security).");
  }
  notes.push("Only the primary display is captured and controlled.");
  const text = [
    `platform: ${process.platform} ${process.arch}`,
    `screen (logical px): ${g.w}x${g.h}`,
    `screenshot / coordinate space: ${g.sw}x${g.sh}`,
    `state: ${state.stopped ? "STOPPED (" + state.stopReason + ")" : state.active ? "session active" : "idle"}`,
    ...notes.map((n) => `note: ${n}`),
  ].join("\n");
  return { content: [{ type: "text", text }] };
});

for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { endSession(); process.exit(0); });
process.on("exit", () => indicator.hide());
process.stdin.on("close", () => { endSession(); process.exit(0); });

await server.connect(new StdioServerTransport());
log(`ready on ${process.platform}`);
