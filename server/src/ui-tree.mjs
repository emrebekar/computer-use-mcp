// Fast, token-efficient OS accessibility / UI tree reader.
// Windows: warm PowerShell UIAutomation worker (~25-60ms after first call).
// Linux: warm Python AT-SPI2 worker (~25-60ms after first call).
// macOS: System Events Accessibility via JXA.
import { spawn, spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const winWorkerScript = path.join(here, "..", "indicator", "ui-tree.ps1");
const linuxWorkerScript = path.join(here, "..", "indicator", "ui-tree-linux.py");

let worker = null;
let workerReady = false;
let workerBuf = "";
const pending = [];

function failAllPending(err) {
  while (pending.length) pending.shift().reject(err);
}

function commandExists(cmd) {
  const probe = process.platform === "win32" ? "where" : "which";
  return spawnSync(probe, [cmd], { stdio: "ignore" }).status === 0;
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

function ensureWorker() {
  if (worker && !worker.killed && worker.exitCode === null) return worker;
  const spec = spawnWorkerSpec();
  if (!spec) return null;
  const child = spawn(spec.cmd, spec.args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  worker = child;
  workerReady = false;
  workerBuf = "";

  child.stdout.on("data", (chunk) => {
    workerBuf += chunk.toString("utf8");
    let nl;
    while ((nl = workerBuf.indexOf("\n")) >= 0) {
      const line = workerBuf.slice(0, nl).trim();
      workerBuf = workerBuf.slice(nl + 1);
      if (!line || !pending.length) continue;
      workerReady = true;
      const job = pending.shift();
      clearTimeout(job.timer);
      try {
        job.resolve(JSON.parse(line));
      } catch (e) {
        job.reject(new Error(`Invalid UI tree JSON: ${e.message}`));
      }
    }
  });
  child.on("error", (e) => {
    if (worker === child) { worker = null; workerReady = false; }
    failAllPending(e);
  });
  child.on("exit", (code) => {
    if (worker === child) { worker = null; workerReady = false; }
    failAllPending(new Error(`UI tree worker exited (code ${code})`));
  });
  return child;
}

function queryWorker(payload) {
  return new Promise((resolve, reject) => {
    const child = ensureWorker();
    if (!child) {
      return resolve({ ok: false, error: "python3 not found for Linux AT-SPI2 UI tree." });
    }
    const timeoutMs = workerReady ? 8000 : 20000;
    const timer = setTimeout(() => {
      const idx = pending.findIndex((p) => p.resolve === resolve);
      if (idx >= 0) pending.splice(idx, 1);
      reject(new Error(`UI tree query timed out after ${timeoutMs / 1000}s.`));
    }, timeoutMs);
    pending.push({ resolve, reject, timer });
    child.stdin.write(JSON.stringify(payload) + "\n", "utf8");
  });
}

function queryMacOS({ sw, sh, screenW, screenH, filter = "", maxNodes = 80 }) {
  const script = `
    function run(argv) {
      const sw = Number(argv[0]), sh = Number(argv[1]);
      const screenW = Number(argv[2]), screenH = Number(argv[3]);
      const flt = (argv[4] || "").toLowerCase(), maxN = Number(argv[5]) || 80;
      const se = Application("System Events");
      const proc = se.processes.whose({ frontmost: true })[0];
      if (!proc) return JSON.stringify({ ok: false, error: "No frontmost app." });
      const win = proc.windows[0];
      const title = win ? (win.name() || proc.name()) : proc.name();
      const items = [];
      const els = win ? win.entireContents() : [];
      const roles = { AXButton: "Button", AXTextField: "Edit", AXTextArea: "Edit", AXPopUpButton: "ComboBox",
        AXMenuItem: "MenuItem", AXRadioButton: "RadioButton", AXCheckBox: "CheckBox", AXTab: "TabItem", AXLink: "Hyperlink" };
      for (let i = 0; i < els.length && items.length < maxN; i++) {
        try {
          const e = els[i];
          const r = roles[e.role()];
          if (!r) continue;
          const label = String(e.title() || e.description() || e.value() || "").replace(/\\s+/g, " ").trim().slice(0, 64);
          if (!label && r !== "Edit") continue;
          if (flt && !label.toLowerCase().includes(flt) && !r.toLowerCase().includes(flt)) continue;
          const pos = e.position(), sz = e.size();
          const cx = Math.round(((pos[0] + sz[0] / 2) * sw) / screenW);
          const cy = Math.round(((pos[1] + sz[1] / 2) * sh) / screenH);
          if (cx >= 0 && cy >= 0 && cx < sw && cy < sh) items.push("[" + r + '] "' + label + '" (' + cx + ", " + cy + ")");
        } catch (err) {}
      }
      return JSON.stringify({ ok: true, window: title, items, truncated: items.length >= maxN });
    }
  `;
  const r = spawnSync("osascript", [
    "-l", "JavaScript", "-e", script, "--",
    String(sw), String(sh), String(screenW), String(screenH), filter, String(maxNodes),
  ], { encoding: "utf8", timeout: 8000 });
  if (r.status !== 0) return { ok: false, error: (r.stderr || "osascript failed").trim() };
  try { return JSON.parse(r.stdout.trim()); } catch (e) { return { ok: false, error: e.message }; }
}

export function formatUiTree(res, sw, sh) {
  if (!res.ok) return `UI tree unavailable: ${res.error || "unknown error"}. Use screenshot instead.`;
  const items = Array.isArray(res.items) ? res.items : [];
  const header = `Window: ${res.window || "(untitled)"} (coords: ${sw}x${sh}, ${items.length} items${res.truncated ? ", truncated — pass filter" : ""})`;
  if (items.length === 0) {
    return `${header}\nNo matching accessible controls found (may be canvas/WebGL). Use screenshot.`;
  }
  return `${header}\n${items.join("\n")}`;
}

export async function getUiTree(opts) {
  if (process.platform === "win32" || process.platform === "linux") {
    const res = await queryWorker(opts);
    return formatUiTree(res, opts.sw, opts.sh);
  }
  if (process.platform === "darwin") {
    const res = queryMacOS(opts);
    return formatUiTree(res, opts.sw, opts.sh);
  }
  return "UI tree is unsupported on this platform; use screenshot.";
}

export function closeUiTreeWorker() {
  if (!worker) return;
  const child = worker;
  worker = null;
  try { child.stdin.end(); } catch {}
  setTimeout(() => { try { child.kill(); } catch {} }, 800).unref();
}
