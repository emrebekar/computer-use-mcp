// Fast, token-efficient OS accessibility / UI tree reader.
// Windows: warm PowerShell UIAutomation worker (~25-60ms after first call).
// Linux: warm Python AT-SPI2 worker (~25-60ms after first call).
// macOS: System Events Accessibility via JXA.
import { spawn, spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const winWorkerScript = path.join(here, "..", "indicator", "ui-tree.ps1");
const linuxWorkerScript = path.join(here, "..", "indicator", "ui-tree-linux.py");

let worker = null;
let workerReady = false;
let workerBuf = "";
let nextReqId = 1;
const pending = new Map();
const cmdCache = new Map();

function failAllPending(err) {
  for (const job of pending.values()) {
    clearTimeout(job.timer);
    job.reject(err);
  }
  pending.clear();
}

function commandExists(cmd) {
  if (cmdCache.has(cmd)) return cmdCache.get(cmd);
  const probe = process.platform === "win32" ? "where" : "which";
  const ok = spawnSync(probe, [cmd], { stdio: "ignore" }).status === 0;
  cmdCache.set(cmd, ok);
  return ok;
}

function spawnWorkerSpec() {
  if (process.platform === "win32") {
    return {
      cmd: "powershell.exe",
      args: ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-STA", "-WindowStyle", "Hidden", "-File", winWorkerScript],
    };
  }
  const py = ["python3", "python"].find(commandExists);
  if (!py) return null;
  return { cmd: py, args: [linuxWorkerScript] };
}

function resetWorker(child, err) {
  if (worker === child) {
    worker = null;
    workerReady = false;
    workerBuf = "";
  }
  try { child.kill(); } catch {}
  if (err) failAllPending(err);
}

function ensureWorker() {
  if (worker && !worker.killed && worker.exitCode === null) return worker;
  const spec = spawnWorkerSpec();
  if (!spec) return null;
  // Ignore child stderr so verbose PowerShell/GLib warnings never fill the OS pipe buffer and deadlock.
  const child = spawn(spec.cmd, spec.args, { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
  worker = child;
  workerReady = false;
  workerBuf = "";

  child.stdin.on("error", (e) => resetWorker(child, e));
  child.stdout.on("data", (chunk) => {
    workerBuf += chunk.toString("utf8");
    let nl;
    while ((nl = workerBuf.indexOf("\n")) >= 0) {
      const line = workerBuf.slice(0, nl).trim();
      workerBuf = workerBuf.slice(nl + 1);
      if (!line) continue;
      workerReady = true;
      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch (e) {
        const firstKey = pending.keys().next().value;
        if (firstKey !== undefined) {
          const job = pending.get(firstKey);
          pending.delete(firstKey);
          clearTimeout(job.timer);
          job.reject(new Error(`Invalid UI tree JSON: ${e.message}`));
        }
        continue;
      }
      const key = parsed.id !== undefined ? parsed.id : pending.keys().next().value;
      const job = pending.get(key);
      if (!job) continue;
      pending.delete(key);
      clearTimeout(job.timer);
      job.resolve(parsed);
    }
  });
  child.on("error", (e) => resetWorker(child, e));
  child.on("exit", (code) => resetWorker(child, new Error(`UI tree worker exited (code ${code})`)));
  return child;
}

function queryWorker(payload) {
  return new Promise((resolve, reject) => {
    const child = ensureWorker();
    if (!child) {
      return resolve({ ok: false, error: "python3 not found for Linux AT-SPI2 UI tree." });
    }
    const id = nextReqId++;
    const timeoutMs = workerReady ? 8000 : 20000;
    const timer = setTimeout(() => {
      pending.delete(id);
      const err = new Error(`UI tree query timed out after ${timeoutMs / 1000}s.`);
      // Recycle wedged worker so late responses cannot desync subsequent callers.
      resetWorker(child, err);
      reject(err);
    }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    try {
      child.stdin.write(JSON.stringify({ id, ...payload }) + "\n", "utf8");
    } catch (e) {
      pending.delete(id);
      clearTimeout(timer);
      resetWorker(child, e);
      reject(e);
    }
  });
}

function queryMacOS({ sw, sh, screenW, screenH, filter = "", maxNodes = 80, includeText = false, scope = "all" }) {
  const script = `
    function run(argv) {
      const sw = Number(argv[0]), sh = Number(argv[1]);
      const screenW = Number(argv[2]), screenH = Number(argv[3]);
      const flt = (argv[4] || "").toLowerCase(), maxN = Number(argv[5]) || 80;
      const incText = argv[6] === "true";
      const pageOnly = (argv[7] || "all").toLowerCase() === "page";
      const se = Application("System Events");
      const procs = se.processes.whose({ frontmost: true })();
      const proc = procs.length ? procs[0] : null;
      if (!proc) return JSON.stringify({ ok: false, error: "No frontmost app." });
      const wins = proc.windows();
      const win = wins.length ? wins[0] : null;
      const title = win ? String(win.name() || proc.name()) : String(proc.name());
      if (!win) return JSON.stringify({ ok: true, window: title, scope: "all", items: [], truncated: false });
      let rootEl = win;
      let inPage = false;
      if (pageOnly) {
        // Shallow BFS for AXWebArea to avoid double entireContents() on large pages.
        const q = [[win, 0]];
        let bestArea = 0, bestWeb = null, seen = 0;
        while (q.length && seen < 150) {
          const cur = q.shift();
          seen++;
          try {
            const role = cur[0].role();
            if (role === "AXWebArea") {
              const sz = cur[0].size();
              const area = (sz[0] || 0) * (sz[1] || 0);
              if (area > bestArea) { bestArea = area; bestWeb = cur[0]; }
              continue;
            }
            if (cur[1] < 6) {
              const kids = cur[0].uiElements();
              for (let k = 0; k < kids.length && k < 30; k++) q.push([kids[k], cur[1] + 1]);
            }
          } catch (err) {}
        }
        if (bestWeb) { rootEl = bestWeb; inPage = true; }
      }
      const els = rootEl.entireContents();
      const items = [];
      const roles = { AXButton: "Button", AXTextField: "Edit", AXTextArea: "Edit", AXSearchField: "Edit",
        AXPopUpButton: "ComboBox", AXComboBox: "ComboBox", AXMenuButton: "Button",
        AXMenuItem: "MenuItem", AXRadioButton: "RadioButton", AXCheckBox: "CheckBox",
        AXTab: "TabItem", AXLink: "Hyperlink" };
      for (let i = 0; i < els.length && items.length < maxN; i++) {
        try {
          const e = els[i];
          const rawRole = e.role();
          let r = roles[rawRole];
          if (!r && (incText || flt) && rawRole === "AXStaticText") r = "Text";
          if (!r) continue;
          let val = "";
          if (rawRole !== "AXTextField" || String(e.subrole ? e.subrole() : "") !== "AXSecureTextField") {
            try { val = e.value() || ""; } catch (err) {}
          }
          const label = String(e.title() || e.description() || val || "").replace(/\\s+/g, " ").trim().slice(0, 64);
          if (!label && r !== "Edit" && r !== "ComboBox") continue;
          if (flt && !label.toLowerCase().includes(flt) && !r.toLowerCase().includes(flt)) continue;
          const pos = e.position(), sz = e.size();
          const cx = Math.round(((pos[0] + sz[0] / 2) * sw) / screenW);
          const cy = Math.round(((pos[1] + sz[1] / 2) * sh) / screenH);
          if (cx >= 0 && cy >= 0 && cx < sw && cy < sh) items.push("[" + r + '] "' + label + '" (' + cx + ", " + cy + ")");
        } catch (err) {}
      }
      return JSON.stringify({ ok: true, window: title, scope: inPage ? "page" : "all", items, truncated: items.length >= maxN });
    }
  `;
  const r = spawnSync("osascript", [
    "-l", "JavaScript", "-e", script, "--",
    String(sw), String(sh), String(screenW), String(screenH), filter, String(maxNodes),
    includeText ? "true" : "false", String(scope || "all"),
  ], { encoding: "utf8", timeout: 10000 });
  if (r.status !== 0) return { ok: false, error: (r.stderr || "osascript failed").trim() };
  try { return JSON.parse(r.stdout.trim()); } catch (e) { return { ok: false, error: e.message }; }
}

export function formatUiTree(res, sw, sh) {
  if (!res.ok) return `UI tree unavailable: ${res.error || "unknown error"}. Use screenshot instead.`;
  const items = Array.isArray(res.items) ? res.items : [];
  const scopeTag = res.scope === "page" ? ", page" : "";
  const header = `Window: ${res.window || "(untitled)"} (coords: ${sw}x${sh}${scopeTag}, ${items.length} items${res.truncated ? ", truncated — pass filter" : ""})`;
  if (items.length === 0) {
    return `${header}\nNo matching accessible controls found (may be canvas/WebGL). Use screenshot.`;
  }
  return `${header}\n${items.join("\n")}`;
}

export async function getUiTree(opts) {
  if (process.platform === "win32" || process.platform === "linux") {
    const res = await queryWorker({ cmd: "ui_tree", ...opts });
    return formatUiTree(res, opts.sw, opts.sh);
  }
  if (process.platform === "darwin") {
    const res = queryMacOS(opts);
    return formatUiTree(res, opts.sw, opts.sh);
  }
  return "UI tree is unsupported on this platform; use screenshot.";
}

function listWindowsMacOS() {
  const script = `
    function run() {
      const se = Application("System Events");
      const list = [];
      const procs = se.processes.whose({ backgroundOnly: false })();
      for (const p of procs) {
        try {
          const app = p.name();
          const front = p.frontmost();
          const wins = p.windows();
          for (let i = 0; i < wins.length && list.length < 60; i++) {
            const w = wins[i];
            const title = String(w.name() || app).trim().slice(0, 140);
            if (!title) continue;
            let minimized = false;
            try { minimized = Boolean(w.attributes["AXMinimized"].value()); } catch (e) {}
            list.push({ title, app, active: front && i === 0 && !minimized, minimized });
          }
        } catch (e) {}
        if (list.length >= 60) break;
      }
      return JSON.stringify({ ok: true, windows: list });
    }
  `;
  const r = spawnSync("osascript", ["-l", "JavaScript", "-e", script], { encoding: "utf8", timeout: 8000 });
  if (r.status !== 0) return { ok: false, error: (r.stderr || "osascript failed").trim() };
  try { return JSON.parse(r.stdout.trim()); } catch (e) { return { ok: false, error: e.message }; }
}

function focusWindowMacOS(query) {
  const script = `
    function run(argv) {
      const q = (argv[0] || "").trim().toLowerCase();
      if (!q) return JSON.stringify({ ok: false, error: "focus_window requires a non-empty title or app name." });
      const se = Application("System Events");
      const procs = se.processes.whose({ backgroundOnly: false })();
      let best = null, bestScore = -1;
      for (const p of procs) {
        try {
          const app = String(p.name() || "");
          const wins = p.windows();
          for (let i = 0; i < wins.length; i++) {
            const w = wins[i];
            const title = String(w.name() || app);
            const tl = title.toLowerCase(), al = app.toLowerCase();
            let score = -1;
            if (tl === q) score = 4;
            else if (tl.includes(q)) score = 3;
            else if (al === q) score = 2;
            else if (al.includes(q)) score = 1;
            if (score > bestScore) { bestScore = score; best = { p, w, title, app }; }
          }
        } catch (e) {}
      }
      if (!best) return JSON.stringify({ ok: false, error: 'No visible window matching "' + argv[0] + '".' });
      try { if (best.w.attributes["AXMinimized"].value()) best.w.attributes["AXMinimized"].value = false; } catch (e) {}
      best.p.frontmost = true;
      try { best.w.actions["AXRaise"].perform(); } catch (e) {}
      let focused = false;
      try { focused = Boolean(best.p.frontmost()); } catch (e) {}
      return JSON.stringify({ ok: true, title: best.title, app: best.app, focused });
    }
  `;
  const r = spawnSync("osascript", ["-l", "JavaScript", "-e", script, "--", String(query || "")], { encoding: "utf8", timeout: 8000 });
  if (r.status !== 0) return { ok: false, error: (r.stderr || "osascript failed").trim() };
  try { return JSON.parse(r.stdout.trim()); } catch (e) { return { ok: false, error: e.message }; }
}

function listWindowsLinux() {
  if (commandExists("wmctrl")) {
    const r = spawnSync("wmctrl", ["-lx"], { encoding: "utf8", timeout: 5000 });
    if (r.status === 0) {
      let activeId = "";
      if (commandExists("xdotool")) {
        const a = spawnSync("xdotool", ["getactivewindow"], { encoding: "utf8", timeout: 3000 });
        const trimmed = a.status === 0 ? a.stdout.trim() : "";
        if (trimmed) {
          const num = Number(trimmed);
          if (Number.isFinite(num) && num > 0) activeId = num.toString(16);
        }
      }
      const host = os.hostname();
      const windows = [];
      for (const line of r.stdout.split(/\r?\n/)) {
        const m = line.match(/^(0x[0-9a-f]+)\s+(-?\d+)\s+(.*)$/i);
        if (!m) continue;
        if (m[2] === "-1") continue; // Skip sticky panels/docks/overlays.
        const rest = m[3];
        // Split around hostname token when present so WM_CLASS names with spaces do not corrupt title.
        let app = "";
        let title = "";
        const hostToken = ` ${host} `;
        const hostIdx = rest.indexOf(hostToken);
        if (hostIdx > 0) {
          app = rest.slice(0, hostIdx).trim().split(".")[0];
          title = rest.slice(hostIdx + hostToken.length).trim();
        } else {
          const m2 = rest.match(/^(\S+)\s+\S+\s+(.*)$/);
          if (!m2) continue;
          app = m2[1].split(".")[0];
          title = m2[2].trim();
        }
        if (!title) continue;
        const idHex = m[1].slice(2).replace(/^0+/, "").toLowerCase();
        windows.push({ id: m[1], title, app, active: Boolean(activeId && idHex === activeId.toLowerCase()), minimized: false });
        if (windows.length >= 60) break;
      }
      return { ok: true, windows };
    }
  }
  if (commandExists("xdotool")) {
    const r = spawnSync("xdotool", ["search", "--onlyvisible", "--name", "."], { encoding: "utf8", timeout: 5000 });
    if (r.status === 0) {
      const a = spawnSync("xdotool", ["getactivewindow"], { encoding: "utf8", timeout: 3000 });
      const activeId = a.status === 0 ? a.stdout.trim() : "";
      const windows = [];
      for (const id of r.stdout.trim().split(/\r?\n/).slice(0, 60)) {
        if (!id) continue;
        const n = spawnSync("xdotool", ["getwindowname", id], { encoding: "utf8", timeout: 2000 });
        const title = (n.stdout || "").trim();
        if (!title) continue;
        windows.push({ id, title, app: "", active: id === activeId, minimized: false });
      }
      return { ok: true, windows };
    }
  }
  return { ok: false, error: "Window listing on Linux requires wmctrl or xdotool (sudo apt install wmctrl xdotool)." };
}

function focusWindowLinux(query) {
  const q = String(query || "").trim();
  if (!q) return { ok: false, error: "focus_window requires a non-empty title or app name." };
  const listed = listWindowsLinux();
  if (!listed.ok) return listed;
  const ql = q.toLowerCase();
  let best = null, bestScore = -1;
  for (const w of listed.windows) {
    const tl = w.title.toLowerCase(), al = (w.app || "").toLowerCase();
    let score = -1;
    if (tl === ql) score = 4;
    else if (tl.includes(ql)) score = 3;
    else if (al === ql) score = 2;
    else if (al.includes(ql)) score = 1;
    if (score > bestScore) { bestScore = score; best = w; }
  }
  if (!best) return { ok: false, error: `No visible window matching "${q}".` };
  if (commandExists("wmctrl") && best.id && best.id.startsWith("0x")) {
    const r = spawnSync("wmctrl", ["-ia", best.id], { encoding: "utf8", timeout: 5000 });
    if (r.status === 0) return { ok: true, title: best.title, app: best.app, focused: true };
  }
  if (commandExists("xdotool") && best.id) {
    const r = spawnSync("xdotool", ["windowactivate", "--sync", best.id], { encoding: "utf8", timeout: 5000 });
    if (r.status === 0) return { ok: true, title: best.title, app: best.app, focused: true };
  }
  return { ok: false, error: `Failed to focus window "${best.title}".` };
}

export function formatWindows(res) {
  if (!res.ok) return `Windows unavailable: ${res.error || "unknown error"}`;
  const list = Array.isArray(res.windows) ? res.windows : [];
  if (list.length === 0) return "No visible windows found.";
  return `Windows (${list.length}):\n` + list.map((w) => {
    const tags = [w.active ? "active" : "", w.minimized ? "minimized" : ""].filter(Boolean).join(", ");
    const app = w.app ? `[${w.app}] ` : "";
    return `- ${app}"${w.title}"${tags ? ` (${tags})` : ""}`;
  }).join("\n");
}

export async function listWindows() {
  if (process.platform === "win32") return queryWorker({ cmd: "list_windows" });
  if (process.platform === "darwin") return listWindowsMacOS();
  if (process.platform === "linux") return listWindowsLinux();
  return { ok: false, error: "Window listing is unsupported on this platform." };
}

export async function focusWindow(title) {
  if (process.platform === "win32") return queryWorker({ cmd: "focus_window", title: String(title || "") });
  if (process.platform === "darwin") return focusWindowMacOS(title);
  if (process.platform === "linux") return focusWindowLinux(title);
  return { ok: false, error: "Window focusing is unsupported on this platform." };
}

export function closeUiTreeWorker() {
  if (!worker) return;
  const child = worker;
  worker = null;
  try { child.stdin.end(); } catch {}
  setTimeout(() => { try { child.kill(); } catch {} }, 800).unref();
}
