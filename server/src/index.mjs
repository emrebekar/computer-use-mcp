// MCP stdio server wrapper over shared computer-use core.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { handlers, cleanup } from "./core.mjs";

const pkg = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "package.json"), "utf8"));

const log = (...a) => console.error("[computer-use]", ...a);

const screenshotArg = z.boolean().optional();
const coord = z.number().int().nonnegative();
const buttonArg = z.enum(["left", "right", "middle"]).optional();
const regionArg = z.object({
  x: coord, y: coord,
  width: z.number().int().min(16),
  height: z.number().int().min(16),
}).optional();

const batchStepSchema = z.object({
  type: z.enum(["click", "move_mouse", "drag", "scroll", "type_text", "press_keys", "wait"]),
  x: coord.optional(),
  y: coord.optional(),
  from_x: coord.optional(),
  from_y: coord.optional(),
  to_x: coord.optional(),
  to_y: coord.optional(),
  button: buttonArg,
  clicks: z.number().int().min(1).max(3).optional(),
  modifiers: z.string().optional(),
  direction: z.enum(["up", "down", "left", "right"]).optional(),
  amount: z.number().int().min(1).max(50).optional(),
  text: z.string().min(1).max(10000).optional(),
  method: z.enum(["paste", "keys"]).optional(),
  keys: z.string().min(1).optional(),
  repeat: z.number().int().min(1).max(50).optional(),
  seconds: z.number().min(0.05).max(30).optional(),
});

const server = new McpServer({ name: "computer-use", version: pkg.version });

server.registerTool("ui_tree", {
  title: "UI tree",
  description: "Active window controls with exact (x,y) coords (~250 text tokens). Use scope='page' for browser web content only.",
  inputSchema: {
    filter: z.string().max(100).optional(),
    max_nodes: z.number().int().min(1).max(150).optional(),
    include_text: z.boolean().optional(),
    scope: z.enum(["all", "page"]).optional(),
  },
}, handlers.ui_tree);

server.registerTool("windows", {
  title: "Windows",
  description: "List visible desktop windows (default action='list') or focus/restore a window by title/app (screenshot defaults to false).",
  inputSchema: {
    action: z.enum(["list", "focus"]).optional(),
    title: z.string().min(1).max(200).optional(),
    screenshot: screenshotArg,
  },
}, handlers.windows);

server.registerTool("browser", {
  title: "Browser (CDP)",
  description: "Control open Chrome/Edge via local CDP (--remote-debugging-port): tabs, switch, new_tab, navigate, or Shadow-DOM dom (navigate/dom require Node 22+; dom returns CSS viewport coords, use ui_tree for OS clicks).",
  inputSchema: {
    action: z.enum(["tabs", "switch", "navigate", "new_tab", "dom"]).optional(),
    tab: z.union([z.number().int().nonnegative(), z.string().min(1).max(200)]).optional(),
    url: z.string().min(1).max(2000).optional(),
    filter: z.string().max(100).optional(),
    max_nodes: z.number().int().min(1).max(150).optional(),
  },
}, handlers.browser);

server.registerTool("batch", {
  title: "Batch actions",
  description: "Run 1-20 steps (click/move_mouse/drag/scroll/type_text/press_keys/wait) in one turn with optional window focus lock and one final screenshot.",
  inputSchema: {
    actions: z.array(batchStepSchema).min(1).max(20),
    window: z.string().min(1).max(200).optional(),
    screenshot: screenshotArg,
    region: regionArg,
  },
}, handlers.batch);

server.registerTool("screenshot", {
  title: "Screenshot",
  description: "Capture screen or cropped region as JPEG.",
  inputSchema: { region: regionArg },
}, handlers.screenshot);

server.registerTool("click", {
  title: "Click",
  description: "Click at (x,y).",
  inputSchema: {
    x: coord, y: coord, button: buttonArg,
    clicks: z.number().int().min(1).max(3).optional(),
    modifiers: z.string().optional(),
    screenshot: screenshotArg,
  },
}, handlers.click);

server.registerTool("move_mouse", {
  title: "Move mouse",
  description: "Move cursor to (x,y).",
  inputSchema: { x: coord, y: coord, screenshot: screenshotArg },
}, handlers.move_mouse);

server.registerTool("drag", {
  title: "Drag",
  description: "Drag (from_x,from_y) to (to_x,to_y).",
  inputSchema: { from_x: coord, from_y: coord, to_x: coord, to_y: coord, button: buttonArg, screenshot: screenshotArg },
}, handlers.drag);

server.registerTool("scroll", {
  title: "Scroll",
  description: "Scroll at (x,y).",
  inputSchema: {
    x: coord, y: coord,
    direction: z.enum(["up", "down", "left", "right"]),
    amount: z.number().int().min(1).max(50).optional(),
    screenshot: screenshotArg,
  },
}, handlers.scroll);

server.registerTool("type_text", {
  title: "Type text",
  description: "Type text (default clipboard paste; method='keys' if blocked).",
  inputSchema: {
    text: z.string().min(1).max(10000),
    method: z.enum(["paste", "keys"]).optional(),
    screenshot: screenshotArg,
  },
}, handlers.type_text);

server.registerTool("press_keys", {
  title: "Press keys",
  description: "Press key/combo (enter, ctrl+c, cmd+space, alt+tab).",
  inputSchema: {
    keys: z.string().min(1),
    repeat: z.number().int().min(1).max(50).optional(),
    screenshot: screenshotArg,
  },
}, handlers.press_keys);

server.registerTool("cursor_position", {
  title: "Cursor position",
  description: "Return cursor (x,y).",
  inputSchema: {},
}, handlers.cursor_position);

server.registerTool("wait", {
  title: "Wait",
  description: "Wait 0.1-30s, screenshot if changed.",
  inputSchema: { seconds: z.number().min(0.1).max(30), screenshot: screenshotArg },
}, handlers.wait);

server.registerTool("end_session", {
  title: "End session",
  description: "End computer use and hide overlay.",
  inputSchema: {},
}, handlers.end_session);

server.registerTool("request_resume", {
  title: "Request resume",
  description: "Ask user via native dialog to resume after Stop.",
  inputSchema: { reason: z.string().min(1).max(300) },
}, handlers.request_resume);

server.registerTool("screen_info", {
  title: "Screen info",
  description: "Platform, screen/coord size, and state.",
  inputSchema: {},
}, handlers.screen_info);

for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { cleanup(); process.exit(0); });
process.on("exit", cleanup);
process.stdin.on("close", () => { cleanup(); process.exit(0); });

await server.connect(new StdioServerTransport());
log(`ready on ${process.platform}`);
