import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Indicator } from "../src/indicator.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

test("MCP server starts, lists tools, and answers screen_info without starting a session", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(here, "..", "launch.mjs")],
    env: process.env,
    stderr: "pipe",
  });
  const client = new Client({ name: "unit-test", version: "0.0.0" });
  await client.connect(transport);
  try {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    for (const expected of [
      "ui_tree", "windows", "browser", "batch", "screenshot", "click", "move_mouse", "drag", "scroll",
      "type_text", "press_keys", "cursor_position", "wait",
      "end_session", "request_resume", "screen_info",
    ]) {
      assert.ok(names.includes(expected), `missing tool ${expected}`);
    }

    const info = await client.callTool({ name: "screen_info", arguments: {} });
    assert.ok(!info.isError);
    assert.match(info.content[0].text, /platform:/);
    assert.match(info.content[0].text, /state: idle/);

    const tree1 = await client.callTool({ name: "ui_tree", arguments: { max_nodes: 20 } });
    assert.ok(!tree1.isError, tree1.content?.[0]?.text);
    assert.match(tree1.content[0].text, /Window:|UI tree/);

    const t0 = performance.now();
    const tree2 = await client.callTool({ name: "ui_tree", arguments: { max_nodes: 20 } });
    const warmMs = Math.round(performance.now() - t0);
    assert.ok(!tree2.isError, tree2.content?.[0]?.text);
    assert.match(tree2.content[0].text, /Window:|UI tree/);
    assert.ok(warmMs < 3000, `warm ui_tree too slow: ${warmMs}ms`);
  } finally {
    await client.close();
  }
});

test("launch.mjs works under hoisted npx/npm layout without local node_modules or package-lock.json", async () => {
  const serverDir = path.join(here, "..");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cu-hoist-"));
  const pkgDir = path.join(tmp, "node_modules", "@emrebekar", "computer-use-mcp");
  try {
    fs.mkdirSync(pkgDir, { recursive: true });
    for (const file of ["launch.mjs", "package.json"]) {
      fs.copyFileSync(path.join(serverDir, file), path.join(pkgDir, file));
    }
    for (const dir of ["src", "indicator"]) {
      fs.cpSync(path.join(serverDir, dir), path.join(pkgDir, dir), { recursive: true });
    }
    // Link only hoisted runtime deps into parent node_modules, simulating npx.
    for (const entry of fs.readdirSync(path.join(serverDir, "node_modules"))) {
      if (entry === "@emrebekar") continue;
      const src = path.join(serverDir, "node_modules", entry);
      if (!fs.statSync(src).isDirectory()) continue;
      const dst = path.join(tmp, "node_modules", entry);
      fs.symlinkSync(src, dst, process.platform === "win32" ? "junction" : "dir");
    }

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [path.join(pkgDir, "launch.mjs")],
      env: process.env,
      stderr: "pipe",
    });
    const client = new Client({ name: "hoist-test", version: "0.0.0" });
    await client.connect(transport);
    try {
      const info = await client.callTool({ name: "screen_info", arguments: {} });
      assert.ok(!info.isError);
      assert.match(info.content[0].text, /platform:/);
    } finally {
      await client.close();
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Indicator emits formatted LOG, MOVE, and CLICK protocol lines", () => {
  const lines = [];
  const ind = new Indicator(() => {});
  ind.child = { stdin: { destroyed: false, write: (s) => lines.push(s) } };
  ind.logAction("Left click (10, 20)");
  ind.showMove(10.4, 20.6, 300.2, 400.8, 1536, 864);
  ind.showClick(300.2, 400.8, "right", 2, 1536, 864);
  assert.deepEqual(lines, [
    "LOG Left click (10, 20)\n",
    "MOVE 10 21 300 401 1536 864\n",
    "CLICK 300 401 right 2 1536 864\n",
  ]);
});
