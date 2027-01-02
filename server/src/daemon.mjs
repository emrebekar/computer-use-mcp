// Localhost-only authenticated daemon for fast CLI invocations (~40-60ms warm).
// Keeps nut-js, sharp, UI tree worker, and the on-screen indicator warm across CLI commands,
// and shuts down automatically after idle timeout.
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { handlers, cleanup, IDLE_MS } from "./core.mjs";

const pkg = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "package.json"), "utf8"));

const STATE_FILE = process.env.COMPUTER_USE_DAEMON_FILE
  || path.join(os.homedir(), ".computer-use-mcp", "daemon.json");
const rawIdleSec = Number(process.env.COMPUTER_USE_DAEMON_IDLE_SECONDS);
const DAEMON_IDLE_MS = Number.isFinite(rawIdleSec) && rawIdleSec > 0
  ? rawIdleSec * 1000
  : Math.max(IDLE_MS, 180_000);
const MAX_BODY_BYTES = 2 * 1024 * 1024;

const token = crypto.randomBytes(32).toString("hex");
const tokenBuf = Buffer.from(`Bearer ${token}`, "utf8");

let idleTimer = null;
let server = null;
let inFlight = 0;
let shuttingDown = false;

function isAuthorized(req) {
  const hdr = req.headers.authorization;
  if (typeof hdr !== "string") return false;
  const got = Buffer.from(hdr, "utf8");
  return got.length === tokenBuf.length && crypto.timingSafeEqual(got, tokenBuf);
}

function removeOwnStateFile() {
  try {
    if (!fs.existsSync(STATE_FILE)) return;
    const cur = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
    if (cur.pid === process.pid && cur.token === token) fs.unlinkSync(STATE_FILE);
  } catch {}
}

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  clearTimeout(idleTimer);
  cleanup();
  removeOwnStateFile();
  if (server) {
    try { server.close(); } catch {}
  }
  // Give flushed HTTP response and child kill backstops a brief window to settle.
  const hardExit = setTimeout(() => process.exit(code), 1600);
  hardExit.unref?.();
}

function touchIdle() {
  clearTimeout(idleTimer);
  if (shuttingDown || inFlight > 0) return;
  idleTimer = setTimeout(() => shutdown(0), DAEMON_IDLE_MS);
  idleTimer.unref?.();
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (c) => {
      total += c.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8").trim();
        resolve(raw ? JSON.parse(raw) : {});
      } catch (e) {
        reject(new Error(`Invalid JSON: ${e.message}`));
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(body);
}

server = http.createServer(async (req, res) => {
  if (!isAuthorized(req)) {
    return sendJson(res, 401, { isError: true, content: [{ type: "text", text: "Unauthorized" }] });
  }
  inFlight++;
  clearTimeout(idleTimer);
  try {
    if (req.method === "GET" && req.url === "/health") {
      return sendJson(res, 200, { ok: true, pid: process.pid });
    }
    if (req.method === "POST" && req.url === "/shutdown") {
      res.on("finish", () => shutdown(0));
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === "POST" && req.url === "/call") {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (e) {
        return sendJson(res, 400, { isError: true, content: [{ type: "text", text: e.message }] });
      }
      const tool = body?.tool;
      if (typeof tool !== "string" || !Object.hasOwn(handlers, tool)) {
        return sendJson(res, 400, { isError: true, content: [{ type: "text", text: `Unknown tool: ${tool}` }] });
      }
      try {
        const result = await handlers[tool](body.args || {});
        return sendJson(res, 200, result);
      } catch (e) {
        return sendJson(res, 500, { isError: true, content: [{ type: "text", text: e.message }] });
      }
    }
    sendJson(res, 404, { isError: true, content: [{ type: "text", text: "Not found" }] });
  } finally {
    inFlight--;
    touchIdle();
  }
});

for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => shutdown(0));
process.on("exit", () => { cleanup(); removeOwnStateFile(); });

server.listen(0, "127.0.0.1", () => {
  const { port } = server.address();
  const dir = path.dirname(STATE_FILE);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpFile = `${STATE_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify({ pid: process.pid, port, token, version: pkg.version }) + "\n", { mode: 0o600 });
  fs.renameSync(tmpFile, STATE_FILE);
  touchIdle();
});
