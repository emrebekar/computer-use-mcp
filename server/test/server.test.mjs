import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const here = path.dirname(fileURLToPath(import.meta.url));

test("MCP server starts, lists tools, and answers screen_info without starting a session", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(here, "..", "launch.mjs")],
    stderr: "pipe",
  });
  const client = new Client({ name: "unit-test", version: "0.0.0" });
  await client.connect(transport);
  try {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    for (const expected of [
      "screenshot", "click", "move_mouse", "drag", "scroll",
      "type_text", "press_keys", "cursor_position", "wait",
      "end_session", "request_resume", "screen_info",
    ]) {
      assert.ok(names.includes(expected), `missing tool ${expected}`);
    }

    const info = await client.callTool({ name: "screen_info", arguments: {} });
    assert.ok(!info.isError);
    assert.match(info.content[0].text, /platform:/);
    assert.match(info.content[0].text, /state: idle/);
  } finally {
    await client.close();
  }
});
