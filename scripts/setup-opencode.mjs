#!/usr/bin/env node
// Registers (or removes) this computer-use MCP server, skill, and safety rules in OpenCode.
// Usage:
//   node scripts/setup-opencode.mjs             # global ~/.config/opencode/opencode.jsonc (default)
//   node scripts/setup-opencode.mjs --project   # ./opencode.json in current working directory
//   node scripts/setup-opencode.mjs --remove    # uninstall from the target config
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const args = new Set(process.argv.slice(2));
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverEntry = path.join(repoRoot, "server", "launch.mjs");
const rulesFile = path.join(repoRoot, "rules", "AGENTS.md");
const skillsDir = path.join(repoRoot, "skills");

function resolveConfigPath() {
  if (args.has("--project")) {
    const jsonc = path.resolve("opencode.jsonc");
    return fs.existsSync(jsonc) ? jsonc : path.resolve("opencode.json");
  }
  const dir = path.join(os.homedir(), ".config", "opencode");
  for (const name of ["opencode.jsonc", "opencode.json"]) {
    const p = path.join(dir, name);
    if (fs.existsSync(p)) return p;
  }
  return path.join(dir, "opencode.jsonc");
}

// Strip UTF-8 BOM, // and /* */ comments outside strings, plus trailing commas.
function parseJsonc(raw) {
  raw = raw.replace(/^\uFEFF/, "");
  let out = "", inStr = false, esc = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i], n = raw[i + 1];
    if (inStr) {
      out += c;
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
    } else if (c === '"') {
      inStr = true;
      out += c;
    } else if (c === "/" && n === "/") {
      while (i < raw.length && raw[i] !== "\n") i++;
      if (i < raw.length) out += "\n";
    } else if (c === "/" && n === "*") {
      i += 2;
      while (i < raw.length && !(raw[i] === "*" && raw[i + 1] === "/")) i++;
      i++;
    } else {
      out += c;
    }
  }
  return JSON.parse(out.replace(/,\s*([}\]])/g, "$1"));
}

const configPath = resolveConfigPath();
const cfg = fs.existsSync(configPath)
  ? parseJsonc(fs.readFileSync(configPath, "utf8"))
  : { $schema: "https://opencode.ai/config.json" };

const samePath = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

if (args.has("--remove")) {
  if (cfg.mcp?.servers) {
    delete cfg.mcp.servers["computer-use"];
    if (Object.keys(cfg.mcp.servers).length === 0) delete cfg.mcp.servers;
    if (Object.keys(cfg.mcp).length === 0) delete cfg.mcp;
  }
  if (Array.isArray(cfg.instructions)) {
    cfg.instructions = cfg.instructions.filter((p) => !samePath(p, rulesFile));
    if (cfg.instructions.length === 0) delete cfg.instructions;
  }
  if (Array.isArray(cfg.skills)) {
    cfg.skills = cfg.skills.filter((p) => !samePath(p, skillsDir));
    if (cfg.skills.length === 0) delete cfg.skills;
  }
  fs.writeFileSync(configPath, JSON.stringify(cfg, null, 2) + "\n", "utf8");
  console.log(`Removed computer-use from ${configPath}`);
  process.exit(0);
}

cfg.$schema ||= "https://opencode.ai/config.json";
cfg.mcp ||= {};
cfg.mcp.servers ||= {};
cfg.mcp.servers["computer-use"] = {
  type: "local",
  command: ["node", serverEntry],
  environment: {
    COMPUTER_USE_APP: "OpenCode",
  },
  timeout: {
    startup: 120000,
  },
};

cfg.instructions ||= [];
if (!cfg.instructions.some((p) => samePath(p, rulesFile))) cfg.instructions.push(rulesFile);

if (Array.isArray(cfg.skills)) {
  if (!cfg.skills.some((p) => samePath(p, skillsDir))) cfg.skills.push(skillsDir);
} else if (cfg.skills && Array.isArray(cfg.skills.paths)) {
  if (!cfg.skills.paths.some((p) => samePath(p, skillsDir))) cfg.skills.paths.push(skillsDir);
} else {
  cfg.skills = [skillsDir];
}

fs.mkdirSync(path.dirname(configPath), { recursive: true });
fs.writeFileSync(configPath, JSON.stringify(cfg, null, 2) + "\n", "utf8");
console.log(`Configured OpenCode in ${configPath}`);
console.log("Verify with: opencode mcp list");
