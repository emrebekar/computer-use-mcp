// Cross-platform computer-use MCP server: screenshots, mouse, keyboard, batch actions,
// and OS UI tree inspection, with a visible on-screen indicator while in control.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import nut from "@nut-tree-fork/nut-js";
import sharp from "sharp";
import { Indicator, notify, askUserToResume } from "./indicator.mjs";
import { t, formatAction } from "./i18n.mjs";
import { parseCombo } from "./keys.mjs";
import { getUiTree, closeUiTreeWorker } from "./ui-tree.mjs";

const { mouse, keyboard, screen, clipboard, Button, Point, straightTo, ColorMode } = nut;
const log = (...a) => console.error("[computer-use]", ...a);

const MAX_W = Number(process.env.COMPUTER_USE_MAX_WIDTH || 1024);
const MAX_H = Number(process.env.COMPUTER_USE_MAX_HEIGHT || 512);
const JPEG_QUALITY = Math.max(30, Math.min(95, Number(process.env.COMPUTER_USE_JPEG_QUALITY || 65)));
const IDLE_MS = Number(process.env.COMPUTER_USE_IDLE_SECONDS || 120) * 1000;
const GEOM_TTL_MS = 5000;
const DIFF_W = 48;
const DIFF_H = 27;
const UNCHANGED_MAD = 0.7;

mouse.config.autoDelayMs = 8;
mouse.config.mouseSpeed = 3000;
keyboard.config.autoDelayMs = 5;

// ---------------------------------------------------------------------------
// Session state: indicator lifetime, Stop / fail-safe, idle timeout, screen cache.
// ---------------------------------------------------------------------------
const state = {
  active: false,
  stopped: false,
  stopReason: "",
  idleTimer: null,
  lastAgentPos: null, // last position the agent moved the mouse to (logical px)
  geomCache: null,
  geomAt: 0,
  lastThumb: null,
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
  state.lastThumb = null;
  indicator.hide();
}

class StoppedError extends Error {}

function assertNotStopped() {
  if (state.stopped) {
    throw new StoppedError(
      `Computer use is STOPPED by the user (${state.stopReason}). Do not try again on your own. ` +
      `Tell the user and wait for them to ask you to continue; only then call request_resume.`);
  }
}

async function beginAction() {
  assertNotStopped();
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
// Coordinates: model works in screenshot pixels; nut-js works in logical pixels.
// ---------------------------------------------------------------------------
async function geometry(force = false) {
  const now = Date.now();
  if (!force && state.geomCache && now - state.geomAt < GEOM_TTL_MS) return state.geomCache;
  const [w, h] = await Promise.all([screen.width(), screen.height()]);
  const s = Math.min(1, MAX_W / w, MAX_H / h);
  state.geomCache = { w, h, sw: Math.round(w * s), sh: Math.round(h * s) };
  state.geomAt = now;
  return state.geomCache;
}

async function toScreen(x, y, geom = null) {
  const g = geom || await geometry();
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x >= g.sw || y >= g.sh) {
    throw new Error(`Coordinate (${x}, ${y}) is outside the screenshot (0..${g.sw - 1}, 0..${g.sh - 1}).`);
  }
  return new Point(Math.round((x * g.w) / g.sw), Math.round((y * g.h) / g.sh));
}

async function toModel(p, geom = null) {
  const g = geom || await geometry();
  return { x: Math.round((p.x * g.sw) / g.w), y: Math.round((p.y * g.sh) / g.h) };
}

async function moveTo(x, y) {
  const g = await geometry();
  const from = await mouse.getPosition();
  const p = await toScreen(x, y, g);
  if (Math.hypot(p.x - from.x, p.y - from.y) >= 2) {
    indicator.showMove(from.x, from.y, p.x, p.y, g.w, g.h);
    await mouse.move(straightTo(p));
  } else {
    await mouse.setPosition(p);
  }
  state.lastAgentPos = p;
  return { p, g };
}

// ---------------------------------------------------------------------------
// Fast native Sharp screenshot capture, region crop, and unchanged-frame skip
// ---------------------------------------------------------------------------
function meanAbsDiff(a, b) {
  if (!a || !b || a.length !== b.length) return Infinity;
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}

async function captureScreen({ region = null, skipIfUnchanged = false } = {}) {
  const [g, grabbed, cursorPos] = await Promise.all([
    geometry(),
    screen.grab(),
    mouse.getPosition(),
  ]);
  const cursor = await toModel(cursorPos, g);
  const rawOpts = { raw: { width: grabbed.width, height: grabbed.height, channels: grabbed.channels || 4 } };
  const isBgr = grabbed.colorMode === ColorMode?.BGR;
  const makeBase = () => {
    const p = sharp(grabbed.data, rawOpts);
    return isBgr ? p.recomb([[0, 0, 1], [0, 1, 0], [1, 0, 0]]) : p;
  };

  if (region) {
    const rx = Math.max(0, Math.min(g.sw - 1, Math.round(region.x)));
    const ry = Math.max(0, Math.min(g.sh - 1, Math.round(region.y)));
    const rw = Math.max(1, Math.min(g.sw - rx, Math.round(region.width)));
    const rh = Math.max(1, Math.min(g.sh - ry, Math.round(region.height)));
    const left = Math.max(0, Math.min(grabbed.width - 1, Math.floor((rx * grabbed.width) / g.sw)));
    const top = Math.max(0, Math.min(grabbed.height - 1, Math.floor((ry * grabbed.height) / g.sh)));
    const width = Math.max(1, Math.min(grabbed.width - left, Math.ceil((rw * grabbed.width) / g.sw)));
    const height = Math.max(1, Math.min(grabbed.height - top, Math.ceil((rh * grabbed.height) / g.sh)));

    let pipe = makeBase().extract({ left, top, width, height });
    if (width > MAX_W || height > MAX_H) {
      pipe = pipe.resize(MAX_W, MAX_H, { fit: "inside", kernel: "linear" });
    }
    const buf = await pipe.jpeg({ quality: JPEG_QUALITY }).toBuffer();
    return {
      unchanged: false,
      image: { type: "image", data: buf.toString("base64"), mimeType: "image/jpeg" },
      note: `Region (${rx},${ry} ${rw}x${rh}) in ${g.sw}x${g.sh}. Cursor (${cursor.x},${cursor.y}).`,
    };
  }

  // Downscale once, then branch into 48x27 diff fingerprint and JPEG encode.
  let scaled = makeBase();
  if (grabbed.width !== g.sw || grabbed.height !== g.sh) {
    scaled = scaled.resize(g.sw, g.sh, { kernel: "linear" });
  }
  const thumb = await scaled.clone()
    .resize(DIFF_W, DIFF_H, { fit: "fill", kernel: "nearest" })
    .greyscale()
    .raw()
    .toBuffer();

  if (skipIfUnchanged && state.lastThumb && meanAbsDiff(thumb, state.lastThumb) < UNCHANGED_MAD) {
    return {
      unchanged: true,
      note: `Unchanged (${g.sw}x${g.sh}). Cursor (${cursor.x},${cursor.y}).`,
    };
  }
  state.lastThumb = thumb;

  const buf = await scaled.jpeg({ quality: JPEG_QUALITY }).toBuffer();
  return {
    unchanged: false,
    image: { type: "image", data: buf.toString("base64"), mimeType: "image/jpeg" },
    note: `Screen ${g.sw}x${g.sh}. Cursor (${cursor.x},${cursor.y}).`,
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BUTTONS = { left: Button.LEFT, right: Button.RIGHT, middle: Button.MIDDLE };

// ---------------------------------------------------------------------------
// Core action primitives (shared by single tools and batch)
// ---------------------------------------------------------------------------
async function execClick({ x, y, button = "left", clicks = 1, modifiers }) {
  const { p, g } = await moveTo(x, y);
  indicator.showClick(p.x, p.y, button, clicks, g.w, g.h);
  const mods = modifiers ? parseCombo(modifiers) : [];
  if (mods.length) await keyboard.pressKey(...mods);
  try {
    for (let i = 0; i < clicks; i++) await mouse.click(BUTTONS[button]);
  } finally {
    if (mods.length) await keyboard.releaseKey(...mods);
  }
  return `${clicks > 1 ? clicks + "x " : ""}${button} click (${x}, ${y})`;
}

async function execMove({ x, y }) {
  await moveTo(x, y);
  return `move (${x}, ${y})`;
}

async function execDrag({ from_x, from_y, to_x, to_y, button = "left" }) {
  const { p: start, g } = await moveTo(from_x, from_y);
  const target = await toScreen(to_x, to_y, g);
  indicator.showClick(start.x, start.y, button, 1, g.w, g.h);
  await mouse.pressButton(BUTTONS[button]);
  try {
    indicator.showMove(start.x, start.y, target.x, target.y, g.w, g.h);
    await mouse.move(straightTo(target));
    state.lastAgentPos = target;
  } finally {
    await mouse.releaseButton(BUTTONS[button]);
  }
  return `drag (${from_x}, ${from_y}) -> (${to_x}, ${to_y})`;
}

async function execScroll({ x, y, direction, amount = 3 }) {
  const fn = { up: "scrollUp", down: "scrollDown", left: "scrollLeft", right: "scrollRight" }[direction];
  if (!fn) throw new Error(`Invalid scroll direction: ${direction}`);
  await moveTo(x, y);
  const unit = process.platform === "win32" ? 120 : 1;
  for (let i = 0; i < amount; i++) await mouse[fn](unit);
  return `scroll ${direction} ${amount} (${x}, ${y})`;
}

async function execType({ text, method = "paste" }) {
  if (!text) throw new Error("type_text requires non-empty text.");
  if (method === "keys") {
    await keyboard.type(text);
    return `typed ${text.length} chars`;
  }
  let previous = null;
  try { previous = await clipboard.getContent(); } catch {}
  try {
    await clipboard.setContent(text);
  } catch (e) {
    // On minimal Linux installs without xclip/xsel, degrade cleanly to keystrokes.
    log("clipboard unavailable, falling back to keystrokes:", e.message);
    await keyboard.type(text);
    return `typed ${text.length} chars (clipboard fallback)`;
  }
  const paste = parseCombo(process.platform === "darwin" ? "cmd+v" : "ctrl+v");
  await keyboard.pressKey(...paste);
  await keyboard.releaseKey(...paste);
  await sleep(120);
  if (previous !== null) {
    try { await clipboard.setContent(previous); } catch {}
  }
  return `pasted ${text.length} chars`;
}

async function execKeys({ keys, repeat = 1 }) {
  if (!keys) throw new Error("press_keys requires keys.");
  const combo = parseCombo(keys);
  for (let i = 0; i < repeat; i++) {
    await keyboard.pressKey(...combo);
    await keyboard.releaseKey(...combo);
  }
  return `keys ${keys}${repeat > 1 ? ` x${repeat}` : ""}`;
}

async function execWait({ seconds }) {
  if (!Number.isFinite(seconds) || seconds < 0.05) throw new Error("wait requires seconds >= 0.05.");
  await sleep(seconds * 1000);
  return `wait ${seconds}s`;
}

/** Wrap a tool: session bookkeeping, live HUD log, errors as tool errors, smart post-action screenshot. */
function tool(name, fn, { autoShot = true, settleMs = 200, skipUnchanged = true } = {}) {
  return async (args = {}) => {
    try {
      await beginAction();
      indicator.logAction(formatAction(name, args));
      const text = await fn(args);
      const content = [{ type: "text", text }];
      if (autoShot && args.screenshot !== false) {
        if (settleMs > 0) await sleep(settleMs);
        const shot = await captureScreen({ region: args.region || null, skipIfUnchanged: skipUnchanged });
        if (shot.image) content.push(shot.image);
        content.push({ type: "text", text: shot.note });
      }
      return { content };
    } catch (e) {
      if (!(e instanceof StoppedError)) log(e.stack || e.message);
      return { isError: true, content: [{ type: "text", text: e.message }] };
    }
  };
}

const screenshotArg = z.boolean().optional();
const coord = z.number().int().nonnegative();
const buttonArg = z.enum(["left", "right", "middle"]).optional();
const regionArg = z.object({
  x: coord, y: coord,
  width: z.number().int().min(16),
  height: z.number().int().min(16),
}).optional();

// Compact flat schema cuts per-turn MCP tool-definition tokens by ~70% vs discriminatedUnion.
const batchStepSchema = z.object({
  type: z.enum(["click", "move_mouse", "drag", "scroll", "type_text", "press_keys", "wait"]),
  x: coord.optional(),
  y: coord.optional(),
  from_x: coord.optional(),
  from_y: coord.optional(),
  to_x: coord.optional(),
  to_y: coord.optional(),
  button: buttonArg,
  clicks: z.number().int().min(1).max(3).optional(),
  modifiers: z.string().optional(),
  direction: z.enum(["up", "down", "left", "right"]).optional(),
  amount: z.number().int().min(1).max(50).optional(),
  text: z.string().min(1).max(10000).optional(),
  method: z.enum(["paste", "keys"]).optional(),
  keys: z.string().min(1).optional(),
  repeat: z.number().int().min(1).max(50).optional(),
  seconds: z.number().min(0.05).max(30).optional(),
});

// ---------------------------------------------------------------------------
// MCP server and tools (concise schemas minimize per-turn input tokens)
// ---------------------------------------------------------------------------
const server = new McpServer({ name: "computer-use", version: "0.2.0" });

server.registerTool("ui_tree", {
  title: "UI tree",
  description: "Active window controls with exact (x,y) coords (~250 text tokens). Prefer over screenshot.",
  inputSchema: {
    filter: z.string().max(100).optional(),
    max_nodes: z.number().int().min(1).max(150).optional(),
    include_text: z.boolean().optional(),
  },
}, async ({ filter = "", max_nodes = 80, include_text = false } = {}) => {
  try {
    assertNotStopped();
    const g = await geometry();
    const text = await getUiTree({ sw: g.sw, sh: g.sh, screenW: g.w, screenH: g.h, filter, maxNodes: max_nodes, includeText: include_text });
    return { content: [{ type: "text", text }] };
  } catch (e) {
    if (!(e instanceof StoppedError)) log(e.stack || e.message);
    return { isError: true, content: [{ type: "text", text: e.message }] };
  }
});

server.registerTool("batch", {
  title: "Batch actions",
  description: "Run 1-20 steps (click/move_mouse/drag/scroll/type_text/press_keys/wait) in one turn with one final screenshot.",
  inputSchema: {
    actions: z.array(batchStepSchema).min(1).max(20),
    screenshot: screenshotArg,
    region: regionArg,
  },
}, async ({ actions, screenshot = true, region = null }) => {
  try {
    const done = [];
    const runners = {
      click: execClick,
      move_mouse: execMove,
      drag: execDrag,
      scroll: execScroll,
      type_text: execType,
      press_keys: execKeys,
      wait: execWait,
    };
    for (const step of actions) {
      await beginAction();
      indicator.logAction(formatAction(step.type, step));
      done.push(await runners[step.type](step));
    }
    const content = [{ type: "text", text: `Batch (${done.length}): ${done.join(" -> ")}` }];
    if (screenshot !== false) {
      await sleep(180);
      const shot = await captureScreen({ region, skipIfUnchanged: !region });
      if (shot.image) content.push(shot.image);
      content.push({ type: "text", text: shot.note });
    }
    return { content };
  } catch (e) {
    if (!(e instanceof StoppedError)) log(e.stack || e.message);
    return { isError: true, content: [{ type: "text", text: e.message }] };
  }
});

server.registerTool("screenshot", {
  title: "Screenshot",
  description: "Capture screen or cropped region as JPEG.",
  inputSchema: { region: regionArg },
}, tool("screenshot", async () => "Screenshot taken.", { settleMs: 0, skipUnchanged: false }));

server.registerTool("click", {
  title: "Click",
  description: "Click at (x,y).",
  inputSchema: {
    x: coord, y: coord, button: buttonArg,
    clicks: z.number().int().min(1).max(3).optional(),
    modifiers: z.string().optional(),
    screenshot: screenshotArg,
  },
}, tool("click", execClick, { settleMs: 180 }));

server.registerTool("move_mouse", {
  title: "Move mouse",
  description: "Move cursor to (x,y).",
  inputSchema: { x: coord, y: coord, screenshot: screenshotArg },
}, tool("move_mouse", execMove, { settleMs: 60 }));

server.registerTool("drag", {
  title: "Drag",
  description: "Drag (from_x,from_y) to (to_x,to_y).",
  inputSchema: { from_x: coord, from_y: coord, to_x: coord, to_y: coord, button: buttonArg, screenshot: screenshotArg },
}, tool("drag", execDrag, { settleMs: 180 }));

server.registerTool("scroll", {
  title: "Scroll",
  description: "Scroll at (x,y).",
  inputSchema: {
    x: coord, y: coord,
    direction: z.enum(["up", "down", "left", "right"]),
    amount: z.number().int().min(1).max(50).optional(),
    screenshot: screenshotArg,
  },
}, tool("scroll", execScroll, { settleMs: 140 }));

server.registerTool("type_text", {
  title: "Type text",
  description: "Type text (default clipboard paste; method='keys' if blocked).",
  inputSchema: {
    text: z.string().min(1).max(10000),
    method: z.enum(["paste", "keys"]).optional(),
    screenshot: screenshotArg,
  },
}, tool("type_text", execType, { settleMs: 120 }));

server.registerTool("press_keys", {
  title: "Press keys",
  description: "Press key/combo (enter, ctrl+c, cmd+space, alt+tab).",
  inputSchema: {
    keys: z.string().min(1),
    repeat: z.number().int().min(1).max(50).optional(),
    screenshot: screenshotArg,
  },
}, tool("press_keys", execKeys, { settleMs: 120 }));

server.registerTool("cursor_position", {
  title: "Cursor position",
  description: "Return cursor (x,y).",
  inputSchema: {},
}, tool("cursor_position", async () => {
  const p = await toModel(await mouse.getPosition());
  return `Cursor (${p.x},${p.y}).`;
}, { autoShot: false }));

server.registerTool("wait", {
  title: "Wait",
  description: "Wait 0.1-30s, screenshot if changed.",
  inputSchema: { seconds: z.number().min(0.1).max(30), screenshot: screenshotArg },
}, tool("wait", execWait, { settleMs: 0 }));

server.registerTool("end_session", {
  title: "End session",
  description: "End computer use and hide overlay.",
  inputSchema: {},
}, async () => {
  endSession();
  return { content: [{ type: "text", text: "Computer-use session ended; the indicator is hidden." }] };
});

server.registerTool("request_resume", {
  title: "Request resume",
  description: "Ask user via native dialog to resume after Stop.",
  inputSchema: { reason: z.string().min(1).max(300) },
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
  description: "Platform, screen/coord size, and state.",
  inputSchema: {},
}, async () => {
  const g = await geometry(true);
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

function cleanup() {
  endSession();
  closeUiTreeWorker();
}
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { cleanup(); process.exit(0); });
process.on("exit", cleanup);
process.stdin.on("close", () => { cleanup(); process.exit(0); });

await server.connect(new StdioServerTransport());
log(`ready on ${process.platform}`);
