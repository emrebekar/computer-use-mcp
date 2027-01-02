// Shared cross-platform computer-use engine used by both the MCP server and the CLI daemon.
import nut from "@nut-tree-fork/nut-js";
import sharp from "sharp";
import { Indicator, notify, askUserToResume } from "./indicator.mjs";
import { t, formatAction } from "./i18n.mjs";
import { parseCombo } from "./keys.mjs";
import { getUiTree, listWindows, formatWindows, focusWindow, closeUiTreeWorker } from "./ui-tree.mjs";
import { runBrowserAction, validateHttpUrl } from "./cdp.mjs";

const { mouse, keyboard, screen, clipboard, Button, Point, straightTo, ColorMode } = nut;
const log = (...a) => console.error("[computer-use]", ...a);

function positiveNum(raw, fallback) {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}
function intInRange(val, min, max, label) {
  if (!Number.isInteger(val) || val < min || val > max) {
    throw new Error(`${label} must be an integer between ${min} and ${max}.`);
  }
  return val;
}

const MAX_W = positiveNum(process.env.COMPUTER_USE_MAX_WIDTH, 1024);
const MAX_H = positiveNum(process.env.COMPUTER_USE_MAX_HEIGHT, 512);
const JPEG_QUALITY = Math.max(30, Math.min(95, positiveNum(process.env.COMPUTER_USE_JPEG_QUALITY, 65)));
export const IDLE_MS = positiveNum(process.env.COMPUTER_USE_IDLE_SECONDS, 120) * 1000;
const GEOM_TTL_MS = 5000;
const DIFF_W = 48;
const DIFF_H = 27;
const UNCHANGED_MAD = 0.7;

mouse.config.autoDelayMs = 8;
mouse.config.mouseSpeed = 3000;
keyboard.config.autoDelayMs = 5;

const state = {
  active: false,
  stopped: false,
  stopReason: "",
  idleTimer: null,
  lastAgentPos: null,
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

export function endSession() {
  clearTimeout(state.idleTimer);
  state.idleTimer = null;
  state.active = false;
  state.lastThumb = null;
  indicator.hide();
}

export class StoppedError extends Error {}

function assertNotStopped() {
  if (state.stopped) {
    throw new StoppedError(
      `Computer use is STOPPED by the user (${state.stopReason}). Do not try again on your own. ` +
      `Tell the user and wait for them to ask you to continue; only then call request_resume.`);
  }
}

async function beginAction() {
  assertNotStopped();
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
    if (!Number.isFinite(region.x) || !Number.isFinite(region.y) ||
        !Number.isFinite(region.width) || !Number.isFinite(region.height) ||
        region.x < 0 || region.y < 0 || region.width < 16 || region.height < 16) {
      throw new Error("region requires non-negative x,y and width,height >= 16.");
    }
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
const SCROLL_FNS = { up: "scrollUp", down: "scrollDown", left: "scrollLeft", right: "scrollRight" };

async function execClick({ x, y, button = "left", clicks = 1, modifiers }) {
  if (!Object.hasOwn(BUTTONS, button)) throw new Error(`Invalid button: ${button}`);
  intInRange(clicks, 1, 3, "clicks");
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
  if (!Object.hasOwn(BUTTONS, button)) throw new Error(`Invalid button: ${button}`);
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
  if (!Object.hasOwn(SCROLL_FNS, direction)) throw new Error(`Invalid scroll direction: ${direction}`);
  intInRange(amount, 1, 50, "amount");
  const fn = SCROLL_FNS[direction];
  await moveTo(x, y);
  const unit = process.platform === "win32" ? 120 : 1;
  for (let i = 0; i < amount; i++) await mouse[fn](unit);
  return `scroll ${direction} ${amount} (${x}, ${y})`;
}

async function execType({ text, method = "paste" }) {
  if (typeof text !== "string" || text.length < 1 || text.length > 10000) {
    throw new Error("type_text requires text of length 1..10000.");
  }
  if (method !== "paste" && method !== "keys") {
    throw new Error(`Invalid type method: ${method}`);
  }
  if (method === "keys") {
    await keyboard.type(text);
    return `typed ${text.length} chars`;
  }
  let previous = null;
  try { previous = await clipboard.getContent(); } catch {}
  try {
    await clipboard.setContent(text);
  } catch (e) {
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
  if (typeof keys !== "string" || !keys) throw new Error("press_keys requires keys.");
  intInRange(repeat, 1, 50, "repeat");
  const combo = parseCombo(keys);
  for (let i = 0; i < repeat; i++) {
    await keyboard.pressKey(...combo);
    await keyboard.releaseKey(...combo);
  }
  return `keys ${keys}${repeat > 1 ? ` x${repeat}` : ""}`;
}

async function execWait({ seconds }) {
  if (!Number.isFinite(seconds) || seconds < 0.05 || seconds > 30) {
    throw new Error("wait requires seconds between 0.05 and 30.");
  }
  await sleep(seconds * 1000);
  return `wait ${seconds}s`;
}

function wrapAction(name, fn, { autoShot = true, settleMs = 180, skipUnchanged = true } = {}) {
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

const batchRunners = {
  click: execClick,
  move_mouse: execMove,
  drag: execDrag,
  scroll: execScroll,
  type_text: execType,
  press_keys: execKeys,
  wait: execWait,
};

export const handlers = {
  ui_tree: async ({ filter = "", max_nodes = 80, include_text = false, scope = "all" } = {}) => {
    try {
      assertNotStopped();
      if (typeof filter !== "string" || filter.length > 100) throw new Error("filter must be a string <= 100 chars.");
      if (scope !== "all" && scope !== "page") throw new Error('scope must be "all" or "page".');
      intInRange(max_nodes, 1, 150, "max_nodes");
      const g = await geometry();
      const text = await getUiTree({
        sw: g.sw, sh: g.sh, screenW: g.w, screenH: g.h,
        filter, maxNodes: max_nodes, includeText: Boolean(include_text), scope,
      });
      return { content: [{ type: "text", text }] };
    } catch (e) {
      if (!(e instanceof StoppedError)) log(e.stack || e.message);
      return { isError: true, content: [{ type: "text", text: e.message }] };
    }
  },

  windows: async ({ action = "list", title = "", screenshot = false } = {}) => {
    try {
      assertNotStopped();
      if (action === "list") {
        const res = await listWindows();
        if (!res.ok) return { isError: true, content: [{ type: "text", text: res.error || "Failed to list windows." }] };
        return { content: [{ type: "text", text: formatWindows(res) }] };
      }
      if (action === "focus") {
        if (typeof title !== "string" || !title.trim() || title.length > 200) {
          throw new Error("windows focus requires a non-empty title (1..200 chars).");
        }
        await beginAction();
        indicator.logAction(`Focus: ${title.trim().slice(0, 32)}`);
        const res = await focusWindow(title.trim());
        if (!res.ok) return { isError: true, content: [{ type: "text", text: res.error || `Could not focus "${title}".` }] };
        const content = [{
          type: "text",
          text: `Focused: "${res.title}"${res.app ? ` [${res.app}]` : ""}${res.focused === false ? " (requested; verify foreground)" : ""}`,
        }];
        if (screenshot === true) {
          await sleep(150);
          const shot = await captureScreen({ skipIfUnchanged: false });
          if (shot.image) content.push(shot.image);
          content.push({ type: "text", text: shot.note });
        }
        return { content };
      }
      throw new Error(`Invalid windows action: ${action}. Use "list" or "focus".`);
    } catch (e) {
      if (!(e instanceof StoppedError)) log(e.stack || e.message);
      return { isError: true, content: [{ type: "text", text: e.message }] };
    }
  },

  browser: async ({ action = "tabs", tab, url, filter = "", max_nodes = 60, cdp_url } = {}) => {
    try {
      assertNotStopped();
      const validActions = new Set(["tabs", "switch", "navigate", "new_tab", "dom"]);
      if (typeof action !== "string" || !validActions.has(action)) {
        throw new Error(`Invalid browser action: ${action}. Use tabs, switch, navigate, new_tab, or dom.`);
      }
      if (typeof filter !== "string" || filter.length > 100) throw new Error("filter must be a string <= 100 chars.");
      intInRange(max_nodes, 1, 150, "max_nodes");
      if (tab !== undefined && tab !== null) {
        if (typeof tab !== "number" && typeof tab !== "string") throw new Error("tab must be an index or string.");
        if (typeof tab === "string" && tab.length > 200) throw new Error("tab must be <= 200 chars.");
      }
      if (action === "switch" && (tab === undefined || tab === null || String(tab).trim() === "")) {
        throw new Error("browser switch requires tab (index or title/URL substring).");
      }
      if (action === "navigate" || action === "new_tab") {
        validateHttpUrl(url);
      }
      const mutating = action === "switch" || action === "navigate" || action === "new_tab";
      if (mutating) {
        await beginAction();
        indicator.logAction(`Browser: ${action}`);
      }
      const text = await runBrowserAction({ action, tab, url, filter, max_nodes, cdp_url });
      return { content: [{ type: "text", text }] };
    } catch (e) {
      if (!(e instanceof StoppedError)) log(e.stack || e.message);
      return { isError: true, content: [{ type: "text", text: e.message }] };
    }
  },

  batch: async ({ actions, window: targetWindow, screenshot = true, region = null } = {}) => {
    try {
      if (!Array.isArray(actions) || actions.length < 1 || actions.length > 20) {
        throw new Error("batch requires an array of 1..20 actions.");
      }
      // Validate step types before focusing targetWindow so malformed calls never steal focus.
      for (const step of actions) {
        const type = step?.type;
        if (typeof type !== "string" || !Object.hasOwn(batchRunners, type)) {
          throw new Error(`Unknown batch action type: ${type}`);
        }
      }
      const done = [];
      if (targetWindow !== undefined && targetWindow !== null && targetWindow !== "") {
        if (typeof targetWindow !== "string" || !targetWindow.trim() || targetWindow.length > 200) {
          throw new Error("window must be a non-empty string (<= 200 chars).");
        }
        await beginAction();
        indicator.logAction(`Focus: ${targetWindow.trim().slice(0, 32)}`);
        const focused = await focusWindow(targetWindow.trim());
        if (!focused.ok) throw new Error(focused.error || `Could not focus window "${targetWindow}".`);
        if (focused.focused === false) {
          throw new Error(`Window "${focused.title}" did not come to foreground; aborting batch to avoid clicking wrong window.`);
        }
        done.push(`focus "${focused.title}"`);
      }
      for (const step of actions) {
        const type = step.type;
        const runner = batchRunners[type];
        await beginAction();
        indicator.logAction(formatAction(type, step));
        done.push(await runner(step));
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
  },

  screenshot: wrapAction("screenshot", async () => "Screenshot taken.", { settleMs: 0, skipUnchanged: false }),
  click: wrapAction("click", execClick, { settleMs: 180 }),
  move_mouse: wrapAction("move_mouse", execMove, { settleMs: 60 }),
  drag: wrapAction("drag", execDrag, { settleMs: 180 }),
  scroll: wrapAction("scroll", execScroll, { settleMs: 140 }),
  type_text: wrapAction("type_text", execType, { settleMs: 120 }),
  press_keys: wrapAction("press_keys", execKeys, { settleMs: 120 }),
  cursor_position: wrapAction("cursor_position", async () => {
    const p = await toModel(await mouse.getPosition());
    return `Cursor (${p.x},${p.y}).`;
  }, { autoShot: false }),
  wait: wrapAction("wait", execWait, { settleMs: 0 }),

  end_session: async () => {
    endSession();
    return { content: [{ type: "text", text: "Computer-use session ended; the indicator is hidden." }] };
  },

  request_resume: async ({ reason = "" } = {}) => {
    try {
      if (typeof reason !== "string" || !reason.trim() || reason.length > 300) {
        return { isError: true, content: [{ type: "text", text: "request_resume requires a short reason (1..300 chars)." }] };
      }
      if (!state.stopped) return { content: [{ type: "text", text: "Computer use is not stopped; nothing to resume." }] };
      const allowed = await askUserToResume(reason);
      if (!allowed) {
        return { isError: true, content: [{ type: "text", text: "The user denied the request. Do not use the screen." }] };
      }
      state.stopped = false;
      state.stopReason = "";
      return { content: [{ type: "text", text: "The user allowed computer use again." }] };
    } catch (e) {
      log(e.stack || e.message);
      return { isError: true, content: [{ type: "text", text: e.message }] };
    }
  },

  screen_info: async () => {
    try {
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
    } catch (e) {
      log(e.stack || e.message);
      return { isError: true, content: [{ type: "text", text: e.message }] };
    }
  },
};

export function cleanup() {
  endSession();
  closeUiTreeWorker();
}
