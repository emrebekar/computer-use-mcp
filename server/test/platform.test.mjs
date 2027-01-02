import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { formatUiTree, formatWindows } from "../src/ui-tree.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.join(here, "..");
const indDir = path.join(serverDir, "indicator");

function findPython() {
  for (const cmd of ["python3", "python"]) {
    const r = spawnSync(cmd, ["-B", "-c", "import sys; print(sys.version_info[0])"], {
      encoding: "utf8",
    });
    if (!r.error && r.status === 0 && r.stdout.trim() === "3") return cmd;
  }
  if (process.platform === "win32") {
    const w = spawnSync("where.exe", ["python3"], { encoding: "utf8" });
    const lines = (w.stdout || "").split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.includes("WindowsApps"));
    const match = lines.find((l) => /\.(exe|bat|cmd)$/i.test(l));
    if (match) return match;
  }
  return null;
}

function runPython(py, args, opts = {}) {
  if (process.platform === "win32" && /\.(bat|cmd)$/i.test(py)) {
    return spawnSync(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", py, ...args], opts);
  }
  return spawnSync(py, args, opts);
}

test("macOS indicator (macos.js) parses with valid JavaScript syntax", () => {
  const src = fs.readFileSync(path.join(indDir, "macos.js"), "utf8");
  assert.doesNotThrow(() => new vm.Script(src, { filename: "macos.js" }));
  assert.match(src, /function run\(argv\)/);
  assert.match(src, /showRipple/);
  assert.match(src, /hudW = Math\.max/);
});

test("Linux indicator and AT-SPI2 worker pass Python AST syntax check and JSON worker protocol", () => {
  const py = findPython();
  if (!py) return; // Skip only if Python 3 is absent on host.

  for (const file of ["linux.py", "ui-tree-linux.py"]) {
    const full = path.join(indDir, file);
    const r = runPython(py, ["-B", "-c", "import ast, sys; ast.parse(open(sys.argv[1], encoding='utf-8').read())", full], {
      encoding: "utf8",
    });
    assert.equal(r.status, 0, `${file} syntax error: ${r.stderr}`);
  }

  // Exercise ui-tree-linux.py over real stdin/stdout JSON (valid, UTF-8 BOM, invalid JSON, EOF).
  const workerPath = path.join(indDir, "ui-tree-linux.py");
  const payload = [
    JSON.stringify({ sw: 1024, sh: 576, screenW: 1920, screenH: 1080, filter: "", maxNodes: 20, includeText: false }),
    "\ufeff" + JSON.stringify({ sw: 910, sh: 512 }),
    "{not-json",
  ].join("\n") + "\n";

  const run = runPython(py, ["-B", workerPath], {
    input: payload,
    encoding: "utf8",
    timeout: 8000,
  });
  assert.equal(run.status, 0, `ui-tree-linux.py failed: ${run.stderr}`);
  const lines = run.stdout.trim().split(/\r?\n/).map((l) => JSON.parse(l));
  assert.equal(lines.length, 3);
  assert.equal(typeof lines[0].ok, "boolean");
  assert.equal(typeof lines[1].ok, "boolean");
  assert.equal(lines[2].ok, false);
});

test("Windows scripts (windows.ps1, ui-tree.ps1) pass PowerShell parser check and live worker protocol", () => {
  if (process.platform !== "win32") return;

  for (const file of ["windows.ps1", "ui-tree.ps1"]) {
    const full = path.join(indDir, file);
    const check = spawnSync("powershell.exe", [
      "-NoProfile", "-NonInteractive", "-Command",
      "$err = $null; [System.Management.Automation.Language.Parser]::ParseFile($env:PS_CHECK_FILE, [ref]$null, [ref]$err) | Out-Null; if ($err.Count -gt 0) { $err | ForEach-Object { [Console]::Error.WriteLine($_.Message) }; exit 1 }",
    ], { encoding: "utf8", timeout: 15000, env: { ...process.env, PS_CHECK_FILE: full } });
    assert.equal(check.status, 0, `${file} PowerShell parse error: ${check.stderr}`);
  }

  // Exercise ui-tree.ps1 live over stdin/stdout (normal + page scope + list_windows + focus missing + invalid JSON).
  const input = [
    JSON.stringify({ sw: 910, sh: 512, filter: "", maxNodes: 15, includeText: false, scope: "all" }),
    JSON.stringify({ sw: 910, sh: 512, filter: "zzzz_nonexistent_label", maxNodes: 10, includeText: false, scope: "page" }),
    JSON.stringify({ cmd: "list_windows" }),
    JSON.stringify({ cmd: "focus_window", title: "zzzz_nonexistent_window_title_12345" }),
    "{invalid",
  ].join("\n") + "\n";
  const r = spawnSync("powershell.exe", [
    "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-STA", "-WindowStyle", "Hidden",
    "-File", path.join(indDir, "ui-tree.ps1"),
  ], { input, encoding: "utf8", timeout: 30000 });
  assert.equal(r.status, 0, `ui-tree.ps1 exited ${r.status}: ${r.stderr}`);
  const out = r.stdout.trim().split(/\r?\n/).map((l) => JSON.parse(l));
  assert.equal(out.length, 5);
  assert.equal(out[0].ok, true);
  assert.ok(Array.isArray(out[0].items));
  assert.equal(out[1].ok, true);
  assert.equal(out[1].items.length, 0);
  assert.equal(out[2].ok, true);
  assert.ok(Array.isArray(out[2].windows));
  assert.equal(out[3].ok, false);
  assert.match(out[3].error, /No visible window/);
  assert.equal(out[4].ok, false);
});

test("formatUiTree and formatWindows handle ok, page scope, empty, truncated, and error responses cleanly", () => {
  assert.match(formatUiTree({ ok: false, error: "denied" }, 910, 512), /unavailable: denied/i);
  assert.match(formatUiTree({ ok: true, window: "Editor", items: [], truncated: false }, 910, 512), /No matching accessible controls/);
  const full = formatUiTree({ ok: true, window: "App", scope: "page", items: ['[Button] "OK" (10, 20)'], truncated: true }, 910, 512);
  assert.match(full, /Window: App \(coords: 910x512, page, 1 items, truncated/);
  assert.match(full, /\[Button\] "OK" \(10, 20\)/);

  assert.match(formatWindows({ ok: false, error: "missing wmctrl" }), /unavailable: missing wmctrl/);
  assert.match(formatWindows({ ok: true, windows: [] }), /No visible windows/);
  const wOut = formatWindows({ ok: true, windows: [{ title: "Reddit - Chrome", app: "chrome", active: true, minimized: false }] });
  assert.match(wOut, /Windows \(1\):/);
  assert.match(wOut, /\[chrome\] "Reddit - Chrome" \(active\)/);
});

test("batch validates malformed steps cleanly without crashing the server", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(serverDir, "launch.mjs")],
    env: process.env,
    stderr: "pipe",
  });
  const client = new Client({ name: "platform-test", version: "0.0.0" });
  await client.connect(transport);
  try {
    const badClick = await client.callTool({
      name: "batch",
      arguments: { actions: [{ type: "click" }], screenshot: false },
    });
    assert.equal(badClick.isError, true);
    assert.match(badClick.content[0].text, /outside the screenshot|Coordinate/i);

    const badKeys = await client.callTool({
      name: "batch",
      arguments: { actions: [{ type: "press_keys" }], screenshot: false },
    });
    assert.equal(badKeys.isError, true);
    assert.match(badKeys.content[0].text, /requires keys/i);

    await client.callTool({ name: "end_session", arguments: {} });
  } finally {
    await client.close();
  }
});
