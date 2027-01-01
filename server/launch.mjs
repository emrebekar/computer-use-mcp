#!/usr/bin/env node
// Entry point for the computer-use MCP server.
// A plugin installed from the Marketplace or GitHub ships without node_modules (the plugin
// directory is read-only), so on first start the dependencies are installed into a writable
// data directory (PLUGIN_DATA when Antigravity provides it) and the server runs from there.
// stdout is the MCP channel: everything here logs to stderr only.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const entryFile = fs.realpathSync(fileURLToPath(import.meta.url));
const here = path.dirname(entryFile);
const log = (...a) => console.error("[computer-use launcher]", ...a);

function hasDeps(dir) {
  return fs.existsSync(path.join(dir, "node_modules", "@nut-tree-fork", "nut-js", "package.json")) &&
    fs.existsSync(path.join(dir, "node_modules", "@modelcontextprotocol", "sdk", "package.json")) &&
    fs.existsSync(path.join(dir, "node_modules", "sharp", "package.json"));
}

// Covers both local node_modules and hoisted npm/npx installs.
function canResolveDeps() {
  try {
    const req = createRequire(entryFile);
    req.resolve("@nut-tree-fork/nut-js/package.json");
    req.resolve("@modelcontextprotocol/sdk/package.json");
    req.resolve("sharp");
    return true;
  } catch {
    return false;
  }
}

function runNpmCi(cwd) {
  const npmArgs = ["ci", "--omit=dev", "--prefer-offline", "--no-audit", "--no-fund", "--loglevel=error"];
  const binDir = path.dirname(process.execPath);
  const candidates = [
    path.join(binDir, "node_modules", "npm", "bin", "npm-cli.js"),
    path.join(binDir, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"),
  ];
  const npmCli = candidates.find((p) => fs.existsSync(p));
  const opts = { cwd, stdio: ["ignore", process.stderr, process.stderr] };
  if (npmCli) return spawnSync(process.execPath, [npmCli, ...npmArgs], opts);
  if (process.platform === "win32") {
    return spawnSync(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `npm.cmd ${npmArgs.join(" ")}`], opts);
  }
  return spawnSync("npm", npmArgs, opts);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function withLock(lockFile, fn) {
  const deadline = Date.now() + 180_000;
  while (true) {
    try {
      fs.writeFileSync(lockFile, String(process.pid), { flag: "wx" });
      break;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      try {
        if (Date.now() - fs.statSync(lockFile).mtimeMs > 180_000) fs.unlinkSync(lockFile);
      } catch {}
      if (Date.now() > deadline) throw new Error(`Timed out waiting for install lock ${lockFile}`);
      await sleep(500);
    }
  }
  try { return await fn(); } finally { try { fs.unlinkSync(lockFile); } catch {} }
}

function entryTarget(baseDir) {
  const args = process.argv.slice(2);
  if (args.length === 0) return path.join(baseDir, "src", "index.mjs");
  if (args[0] === "--daemon") return path.join(baseDir, "src", "daemon.mjs");
  return path.join(baseDir, "src", "cli.mjs");
}

async function runTarget(baseDir) {
  const target = entryTarget(baseDir);
  const mod = await import(pathToFileURL(target).href);
  if (target.endsWith("cli.mjs") && typeof mod.runCli === "function") {
    await mod.runCli(process.argv.slice(2));
  }
}

async function main() {
  if (canResolveDeps()) {
    await runTarget(here);
    return;
  }

  const dataRoot = process.env.PLUGIN_DATA && !process.env.PLUGIN_DATA.includes("${")
    ? process.env.PLUGIN_DATA
    : path.join(os.homedir(), ".computer-use-mcp");
  const runtime = path.join(dataRoot, "runtime");
  fs.mkdirSync(runtime, { recursive: true });

  const manifest = ["package.json", "package-lock.json"].map((f) => fs.readFileSync(path.join(here, f)));
  const hash = crypto.createHash("sha256").update(Buffer.concat(manifest)).digest("hex");
  const stamp = path.join(runtime, ".deps-hash");

  await withLock(path.join(runtime, ".install.lock"), async () => {
    const current = fs.existsSync(stamp) ? fs.readFileSync(stamp, "utf8") : "";
    if (current !== hash || !hasDeps(runtime)) {
      log(`installing dependencies into ${runtime} (first start or update, may take a minute)...`);
      for (const f of ["package.json", "package-lock.json"]) fs.copyFileSync(path.join(here, f), path.join(runtime, f));
      const r = runNpmCi(runtime);
      if (r.status !== 0) {
        log(`npm ci failed (exit ${r.status}${r.error ? ", " + r.error.message : ""}). Is npm on PATH?`);
        process.exit(1);
      }
      fs.writeFileSync(stamp, hash);
    }

    // Always refresh the code so plugin updates take effect.
    fs.copyFileSync(path.join(here, "launch.mjs"), path.join(runtime, "launch.mjs"));
    for (const dir of ["src", "indicator"]) {
      fs.rmSync(path.join(runtime, dir), { recursive: true, force: true });
      fs.cpSync(path.join(here, dir), path.join(runtime, dir), { recursive: true });
    }
  });

  await runTarget(runtime);
}

main().catch((e) => {
  log(e.stack || e.message);
  process.exit(1);
});
