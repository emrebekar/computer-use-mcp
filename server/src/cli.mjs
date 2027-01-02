// Ergonomic CLI front-end for computer-use-mcp.
// Talks to a lightweight auto-started loopback daemon so repeated commands run in ~40-60ms
// and keep the colored cursor, Stop button, and warm UI tree worker alive across steps.
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(fs.readFileSync(path.join(here, "..", "package.json"), "utf8"));
const daemonScript = path.join(here, "daemon.mjs");
const STATE_FILE = process.env.COMPUTER_USE_DAEMON_FILE
  || path.join(os.homedir(), ".computer-use-mcp", "daemon.json");

const HELP = `computer-use-mcp v${pkg.version} — Fast, low-token desktop control (MCP + CLI)

Run with no arguments to start the MCP stdio server.
Run with a subcommand to control the desktop from the terminal (auto-starts a warm local daemon):

  screen-info                         Show platform, screen/coord size, and session state
  windows                             List visible desktop windows and active window
  focus <title> [--shot] [--out f]    Focus a window by title/app name (restores if minimized)
  ui-tree [--filter S] [--max N] [--text] [--scope all|page]
                                      List active window controls with exact (x,y) coords
  browser <tabs|switch|navigate|new-tab|dom> [arg] [--tab T] [--filter S] [--max N]
                                      Control Chrome/Edge over local CDP (--remote-debugging-port)
  screenshot [out.jpg] [--region x,y,w,h] [--out file.jpg]
                                      Capture screen or cropped region to a JPEG file
  click <x> <y> [--button left|right|middle] [--clicks 1..3] [--mod ctrl] [--no-shot] [--out file.jpg]
  move <x> <y> [--no-shot] [--out file.jpg]
  drag <x1> <y1> <x2> <y2> [--button left] [--no-shot] [--out file.jpg]
  scroll <x> <y> <up|down|left|right> [amount] [--no-shot] [--out file.jpg]
  type <text> [--keys] [--no-shot] [--out file.jpg]   (use '--' before text starting with '-')
  keys <combo> [--repeat N] [--no-shot] [--out file.jpg]
  cursor                              Print current cursor (x,y)
  wait <seconds> [--no-shot] [--out file.jpg]
  batch <json-array | -> [--window T] [--no-shot] [--region x,y,w,h] [--out file.jpg]
  end                                 Hide overlay, restore cursor, and end active session
  resume <reason>                     Ask user via native OS dialog to resume after Stop
  daemon-stop                         Stop the background CLI daemon immediately

Global flags: --json (raw JSON), --base64 (inline data URI), --help (-h), --version (-v)`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function requestDaemon(state, method, urlPath, bodyObj = null, timeoutMs = 60_000) {
  return new Promise((resolve, reject) => {
    const body = bodyObj ? JSON.stringify(bodyObj) : null;
    const req = http.request({
      hostname: "127.0.0.1",
      port: state.port,
      path: urlPath,
      method,
      headers: {
        Authorization: `Bearer ${state.token}`,
        ...(body ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) } : {}),
      },
      timeout: timeoutMs,
    }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        try {
          resolve({ status: res.statusCode, data: JSON.parse(Buffer.concat(chunks).toString("utf8")) });
        } catch (e) {
          reject(new Error(`Bad daemon response (${res.statusCode}): ${e.message}`));
        }
      });
    });
    req.on("error", reject);
    req.on("timeout", () => { req.destroy(); reject(new Error("Daemon request timed out")); });
    if (body) req.write(body);
    req.end();
  });
}

function readState() {
  try {
    if (!fs.existsSync(STATE_FILE)) return null;
    const s = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
    return s && s.port && s.token ? s : null;
  } catch {
    return null;
  }
}

async function isAlive(state) {
  if (!state) return false;
  try {
    const r = await requestDaemon(state, "GET", "/health", null, 3_000);
    return r.status === 200 && r.data?.ok === true;
  } catch {
    return false;
  }
}

async function withStartLock(fn) {
  const lockFile = `${STATE_FILE}.lock`;
  fs.mkdirSync(path.dirname(lockFile), { recursive: true, mode: 0o700 });
  const deadline = Date.now() + 15_000;
  while (true) {
    try {
      fs.writeFileSync(lockFile, String(process.pid), { flag: "wx", mode: 0o600 });
      break;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      try {
        if (Date.now() - fs.statSync(lockFile).mtimeMs > 15_000) fs.unlinkSync(lockFile);
      } catch {}
      if (Date.now() > deadline) throw new Error("Timed out waiting for daemon startup lock.");
      await sleep(80);
    }
  }
  try { return await fn(); } finally { try { fs.unlinkSync(lockFile); } catch {} }
}

async function ensureDaemon() {
  const existing = readState();
  if (existing && existing.version === pkg.version && await isAlive(existing)) return existing;

  return withStartLock(async () => {
    const recheck = readState();
    if (recheck && await isAlive(recheck)) {
      if (recheck.version === pkg.version) return recheck;
      // Recycle older daemon after package upgrade so newly added tools are available.
      try { await requestDaemon(recheck, "POST", "/shutdown", null, 3_000); } catch {}
      await sleep(150);
    }

    const child = spawn(process.execPath, [daemonScript], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      env: process.env,
    });
    child.unref();

    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      await sleep(100);
      const s = readState();
      if (s && s.version === pkg.version && (!recheck || s.token !== recheck.token || s.pid !== recheck.pid) && await isAlive(s)) {
        return s;
      }
    }
    throw new Error("Timed out waiting for computer-use daemon to start.");
  });
}

const BOOL_FLAGS = new Set(["no-shot", "shot", "text", "keys", "json", "help", "version", "base64"]);
const VALUE_FLAGS = new Set(["filter", "max", "region", "button", "clicks", "mod", "out", "repeat", "scope", "window", "tab"]);

export function parseFlags(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") { pos.push(...argv.slice(i + 1)); break; }
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const key = eq > 0 ? a.slice(2, eq) : a.slice(2);
      if (BOOL_FLAGS.has(key)) {
        if (eq > 0) throw new Error(`Flag --${key} does not take a value.`);
        flags[key] = true;
      } else if (VALUE_FLAGS.has(key)) {
        if (eq > 0) {
          const val = a.slice(eq + 1);
          if (val === "") throw new Error(`Flag --${key} requires a non-empty value.`);
          flags[key] = val;
        } else {
          if (i + 1 >= argv.length) throw new Error(`Flag --${key} requires a value.`);
          flags[key] = argv[++i];
        }
      } else {
        throw new Error(`Unknown flag: --${key}. Run with --help for usage.`);
      }
    } else if (a === "-h") {
      flags.help = true;
    } else if (a === "-v") {
      flags.version = true;
    } else {
      pos.push(a);
    }
  }
  return { pos, flags };
}

function num(val, label) {
  if (val === undefined || val === null || val === "" || typeof val === "boolean") {
    throw new Error(`Expected number for ${label}, got: ${val}`);
  }
  const n = Number(val);
  if (!Number.isFinite(n)) throw new Error(`Expected number for ${label}, got: ${val}`);
  return n;
}

export function parseRegion(raw) {
  if (!raw) return undefined;
  const parts = String(raw).split(",").map((s) => (s.trim() === "" ? NaN : Number(s)));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n)) || parts[0] < 0 || parts[1] < 0 || parts[2] < 16 || parts[3] < 16) {
    throw new Error("--region must be x,y,width,height with x,y>=0 and width,height>=16 (e.g. 100,80,400,300)");
  }
  return { x: parts[0], y: parts[1], width: parts[2], height: parts[3] };
}

async function readStdinAll() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

async function buildCall(cmd, pos, flags) {
  const noShot = flags["no-shot"] === true;
  const shotOpt = noShot ? { screenshot: false } : {};
  const region = parseRegion(flags.region);

  switch (cmd) {
    case "screen-info":
    case "info":
      return { tool: "screen_info", args: {} };
    case "windows":
    case "list-windows":
      return { tool: "windows", args: { action: "list" } };
    case "focus":
    case "focus-window": {
      const wantShot = !noShot && (flags.shot === true || Boolean(flags.out));
      return {
        tool: "windows",
        args: { action: "focus", title: pos.join(" "), ...(wantShot ? { screenshot: true } : {}) },
        outFile: flags.out,
      };
    }
    case "ui-tree":
    case "tree":
      return {
        tool: "ui_tree",
        args: {
          ...(flags.filter !== undefined ? { filter: String(flags.filter) } : {}),
          ...(flags.max !== undefined ? { max_nodes: num(flags.max, "--max") } : {}),
          ...(flags.text ? { include_text: true } : {}),
          ...(flags.scope !== undefined ? { scope: String(flags.scope) } : {}),
        },
      };
    case "browser":
    case "cdp": {
      const rawSub = pos[0] || "tabs";
      const sub = rawSub === "new-tab" ? "new_tab" : rawSub;
      const arg = pos.slice(1).join(" ");
      const tabVal = flags.tab !== undefined ? flags.tab : (sub === "switch" ? arg : undefined);
      const urlVal = (sub === "navigate" || sub === "new_tab") ? arg : undefined;
      let parsedTab;
      if (tabVal !== undefined && String(tabVal).trim() !== "") {
        const s = String(tabVal).trim();
        const n = Number(s);
        parsedTab = /^\d+$/.test(s) && Number.isSafeInteger(n) ? n : s;
      }
      return {
        tool: "browser",
        args: {
          action: sub,
          ...(parsedTab !== undefined ? { tab: parsedTab } : {}),
          ...(urlVal ? { url: urlVal } : {}),
          ...(flags.filter !== undefined ? { filter: String(flags.filter) } : {}),
          ...(flags.max !== undefined ? { max_nodes: num(flags.max, "--max") } : {}),
          ...(process.env.COMPUTER_USE_CDP_URL ? { cdp_url: process.env.COMPUTER_USE_CDP_URL } : {}),
        },
      };
    }
    case "screenshot":
    case "shot":
      return { tool: "screenshot", args: region ? { region } : {}, outFile: pos[0] || flags.out };
    case "click":
      return {
        tool: "click",
        args: {
          x: num(pos[0], "x"),
          y: num(pos[1], "y"),
          ...(flags.button ? { button: String(flags.button) } : {}),
          ...(flags.clicks ? { clicks: num(flags.clicks, "--clicks") } : {}),
          ...(flags.mod ? { modifiers: String(flags.mod) } : {}),
          ...shotOpt,
        },
        outFile: flags.out,
      };
    case "move":
    case "move-mouse":
      return { tool: "move_mouse", args: { x: num(pos[0], "x"), y: num(pos[1], "y"), ...shotOpt }, outFile: flags.out };
    case "drag":
      return {
        tool: "drag",
        args: {
          from_x: num(pos[0], "x1"),
          from_y: num(pos[1], "y1"),
          to_x: num(pos[2], "x2"),
          to_y: num(pos[3], "y2"),
          ...(flags.button ? { button: String(flags.button) } : {}),
          ...shotOpt,
        },
        outFile: flags.out,
      };
    case "scroll":
      return {
        tool: "scroll",
        args: {
          x: num(pos[0], "x"),
          y: num(pos[1], "y"),
          direction: String(pos[2] || ""),
          ...(pos[3] !== undefined ? { amount: num(pos[3], "amount") } : {}),
          ...shotOpt,
        },
        outFile: flags.out,
      };
    case "type":
    case "type-text":
      return {
        tool: "type_text",
        args: {
          text: pos.join(" "),
          ...(flags.keys ? { method: "keys" } : {}),
          ...shotOpt,
        },
        outFile: flags.out,
      };
    case "keys":
    case "press-keys":
      return {
        tool: "press_keys",
        args: {
          keys: pos[0],
          ...(flags.repeat ? { repeat: num(flags.repeat, "--repeat") } : {}),
          ...shotOpt,
        },
        outFile: flags.out,
      };
    case "cursor":
    case "cursor-position":
      return { tool: "cursor_position", args: {} };
    case "wait": {
      const seconds = num(pos[0], "seconds");
      return {
        tool: "wait",
        args: { seconds, ...shotOpt },
        outFile: flags.out,
        timeoutMs: Math.max(60_000, Math.ceil(seconds * 1000) + 15_000),
      };
    }
    case "batch": {
      const raw = pos[0] === "-" ? await readStdinAll() : pos[0];
      if (!raw) throw new Error("batch requires a JSON array argument or '-' for stdin.");
      const actions = JSON.parse(raw);
      const waitMs = Array.isArray(actions)
        ? actions.reduce((sum, s) => sum + (s?.type === "wait" && Number.isFinite(s.seconds) ? s.seconds * 1000 : 0), 0)
        : 0;
      return {
        tool: "batch",
        args: {
          actions,
          ...(flags.window ? { window: String(flags.window) } : {}),
          ...shotOpt,
          ...(region ? { region } : {}),
        },
        outFile: flags.out,
        timeoutMs: Math.max(60_000, Math.ceil(waitMs) + 30_000),
      };
    }
    case "end":
    case "end-session":
      return { tool: "end_session", args: {} };
    case "resume":
    case "request-resume":
      return { tool: "request_resume", args: { reason: pos.join(" ") }, timeoutMs: 180_000 };
    default:
      throw new Error(`Unknown command: ${cmd}. Run with --help for usage.`);
  }
}

export async function runCli(argv = process.argv.slice(2)) {
  const sep = argv.indexOf("--");
  const flagSlice = sep >= 0 ? argv.slice(0, sep) : argv;
  const wantsJson = flagSlice.includes("--json");
  try {
    const { pos, flags } = parseFlags(argv);
    if (flags.version) {
      console.log(pkg.version);
      return;
    }
    if (flags.help || pos.length === 0) {
      console.log(HELP);
      return;
    }

    const [cmd, ...rest] = pos;
    if (cmd === "daemon-stop") {
      const s = readState();
      if (await isAlive(s)) {
        await requestDaemon(s, "POST", "/shutdown", null, 5_000);
        console.log(flags.json ? JSON.stringify({ ok: true, message: "Daemon stopped." }) : "Daemon stopped.");
      } else {
        if (s) { try { fs.unlinkSync(STATE_FILE); } catch {} }
        console.log(flags.json ? JSON.stringify({ ok: true, message: "Daemon is not running." }) : "Daemon is not running.");
      }
      return;
    }

    const spec = await buildCall(cmd, rest, flags);
    const daemon = await ensureDaemon();
    const res = await requestDaemon(daemon, "POST", "/call", { tool: spec.tool, args: spec.args }, spec.timeoutMs);
    const result = res.data;
    const failed = res.status >= 400 || Boolean(result?.isError);

    if (flags.json) {
      console.log(JSON.stringify(result));
      if (failed) process.exit(1);
      return;
    }

    const texts = [];
    for (const item of result?.content || []) {
      if (item.type === "text") {
        texts.push(item.text);
      } else if (item.type === "image" && !flags.base64) {
        const target = spec.outFile
          ? path.resolve(spec.outFile)
          : path.join(os.tmpdir(), `computer-use-${Date.now()}-${process.pid}.jpg`);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, Buffer.from(item.data, "base64"));
        texts.push(`Saved screenshot: ${target}`);
      } else if (item.type === "image" && flags.base64) {
        texts.push(`data:${item.mimeType};base64,${item.data}`);
      }
    }

    if (failed) {
      console.error(texts.join("\n") || `Command failed (HTTP ${res.status})`);
      process.exit(1);
    }
    console.log(texts.join("\n"));
  } catch (e) {
    if (wantsJson) {
      console.log(JSON.stringify({ isError: true, content: [{ type: "text", text: e.message }] }));
    } else {
      console.error(e.message);
    }
    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
