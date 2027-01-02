import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { parseFlags, parseRegion } from "../src/cli.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const launch = path.join(here, "..", "launch.mjs");

function runCli(args, env, input = undefined) {
  return spawnSync(process.execPath, [launch, ...args], {
    encoding: "utf8",
    timeout: 25_000,
    input,
    env: { ...process.env, ...env },
  });
}

function httpReq(port, method, urlPath, headers = {}, body = null) {
  return new Promise((resolve, reject) => {
    const raw = body ? JSON.stringify(body) : null;
    const req = http.request({
      hostname: "127.0.0.1",
      port,
      path: urlPath,
      method,
      headers: {
        ...headers,
        ...(raw ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(raw) } : {}),
      },
    }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    if (raw) req.write(raw);
    req.end();
  });
}

test("CLI --help, --version, flag parsing, and region validation", () => {
  const h = runCli(["--help"], {});
  assert.equal(h.status, 0, h.stderr);
  assert.match(h.stdout, /ui-tree/);
  assert.match(h.stdout, /batch/);
  assert.match(h.stdout, /--base64/);

  const v = runCli(["--version"], {});
  assert.equal(v.status, 0, v.stderr);
  assert.match(v.stdout.trim(), /^\d+\.\d+\.\d+/);

  // Flag parser rejects unknown flags, missing values, and empty =values.
  assert.throws(() => parseFlags(["click", "10", "20", "--noshot"]), /Unknown flag/);
  assert.throws(() => parseFlags(["click", "10", "20", "--clicks"]), /requires a value/);
  assert.throws(() => parseFlags(["ui-tree", "--scope="]), /non-empty value/);
  assert.throws(() => parseFlags(["--json=1"]), /does not take a value/);

  // '--' passes flag-like text positionally.
  const dash = parseFlags(["type", "--", "-v"]);
  assert.deepEqual(dash.pos, ["type", "-v"]);
  assert.equal(dash.flags.version, undefined);

  // Region validation rejects <16 or negative dims.
  assert.deepEqual(parseRegion("10,20,100,80"), { x: 10, y: 20, width: 100, height: 80 });
  assert.throws(() => parseRegion("0,0,5,5"), /width,height>=16/);
  assert.throws(() => parseRegion("-1,0,50,50"), /x,y>=0/);

  // --json error output stays valid JSON with exit code 1.
  const badJson = runCli(["click", "10", "20", "--unknown", "--json"], {});
  assert.equal(badJson.status, 1);
  const parsed = JSON.parse(badJson.stdout);
  assert.equal(parsed.isError, true);
  assert.match(parsed.content[0].text, /Unknown flag/);
});

test("CLI auto-starts authenticated loopback daemon, enforces security/validation, and stops cleanly", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cu-cli-"));
  const stateFile = path.join(tmp, "daemon.json");
  const env = { COMPUTER_USE_DAEMON_FILE: stateFile, COMPUTER_USE_DAEMON_IDLE_SECONDS: "30" };

  try {
    const info = runCli(["screen-info"], env);
    assert.equal(info.status, 0, info.stderr);
    assert.match(info.stdout, /platform:/);
    assert.match(info.stdout, /state: idle/);
    assert.ok(fs.existsSync(stateFile), "daemon state file should exist");

    const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    assert.ok(state.port > 0 && state.token.length >= 64);
    const auth = { Authorization: `Bearer ${state.token}` };

    // Unauthenticated & wrong-token requests MUST be rejected with 401.
    assert.equal((await httpReq(state.port, "GET", "/health")).status, 401);
    assert.equal((await httpReq(state.port, "GET", "/health", { Authorization: "Bearer wrong" })).status, 401);

    // Prototype keys MUST be rejected (not dispatched to Object.prototype).
    const protoTool = await httpReq(state.port, "POST", "/call", auth, { tool: "toString", args: {} });
    assert.equal(protoTool.status, 400);
    const protoBatch = await httpReq(state.port, "POST", "/call", auth, {
      tool: "batch",
      args: { actions: [{ type: "constructor" }], screenshot: false },
    });
    assert.equal(JSON.parse(protoBatch.body).isError, true);

    // Core validation rejects out-of-bounds CLI/daemon args (bypassing MCP Zod).
    const badWait = runCli(["wait", "999", "--no-shot", "--json"], env);
    assert.equal(badWait.status, 1);
    assert.match(badWait.stdout, /0\.05 and 30/);

    const badClicks = runCli(["click", "10", "10", "--clicks", "99", "--no-shot", "--json"], env);
    assert.equal(badClicks.status, 1);
    assert.match(badClicks.stdout, /between 1 and 3/);

    // Batch via stdin ('-') validates malformed step cleanly.
    const stdinBatch = runCli(["batch", "-", "--no-shot", "--json"], env, JSON.stringify([{ type: "bogus" }]));
    assert.equal(stdinBatch.status, 1);
    assert.match(stdinBatch.stdout, /Unknown batch action type/);

    // Warm ui-tree (page scope) and windows list over CLI.
    const tree = runCli(["ui-tree", "--scope", "page", "--max", "15"], env);
    assert.equal(tree.status, 0, tree.stderr);
    assert.match(tree.stdout, /Window:|UI tree/);

    const badScope = runCli(["ui-tree", "--scope", "bogus", "--json"], env);
    assert.equal(badScope.status, 1);
    assert.match(JSON.parse(badScope.stdout).content[0].text, /"all" or "page"/);

    const wins = runCli(["windows"], env);
    if (process.platform === "win32" || process.platform === "darwin") {
      assert.equal(wins.status, 0, wins.stderr);
      assert.match(wins.stdout, /Windows \(|No visible windows/);
    }

    // browser switch without tab fails cleanly before opening overlay.
    const badSwitch = runCli(["browser", "switch", "--json"], env);
    assert.equal(badSwitch.status, 1);
    assert.match(badSwitch.stdout, /requires tab/);

    // Invalid command exits non-zero cleanly without stack trace.
    const bad = runCli(["nonexistent-cmd"], env);
    assert.notEqual(bad.status, 0);
    assert.doesNotMatch(bad.stderr, /\[computer-use launcher\]/);

    // Stop daemon and poll until state file is removed.
    const stop = runCli(["daemon-stop"], env);
    assert.equal(stop.status, 0, stop.stderr);
    assert.match(stop.stdout, /Daemon stopped/);

    const deadline = Date.now() + 3_000;
    while (fs.existsSync(stateFile) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(fs.existsSync(stateFile), false, "daemon state file should be removed on shutdown");

    // Stale daemon.json is cleaned up by daemon-stop.
    fs.writeFileSync(stateFile, JSON.stringify({ pid: 999999, port: 1, token: "stale" }));
    const stopStale = runCli(["daemon-stop"], env);
    assert.equal(stopStale.status, 0, stopStale.stderr);
    assert.equal(fs.existsSync(stateFile), false, "stale daemon state file should be cleaned up");
  } finally {
    runCli(["daemon-stop"], env);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
