// Manual driver: node test/call.mjs <calls.json | json array of [tool, args]> [outDir]
// Starts the server over stdio, runs the calls in order, prints text results and
// saves returned screenshots as JPEG files in outDir.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const spec = process.argv[2] || '[["screen_info", {}]]';
const calls = JSON.parse(spec.endsWith(".json") ? fs.readFileSync(spec, "utf8") : spec);
const outDir = process.argv[3] || ".";

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [path.join(here, "..", "launch.mjs")],
  stderr: "inherit",
});
const client = new Client({ name: "manual-driver", version: "0.0.0" });
await client.connect(transport);

let n = 0;
for (const [name, args] of calls) {
  if (name === "#sleep") { await new Promise((r) => setTimeout(r, args.ms)); continue; }
  if (name === "#list") {
    const { tools } = await client.listTools();
    console.log("tools:", tools.map((x) => x.name).join(", "));
    continue;
  }
  const t0 = Date.now();
  const res = await client.callTool({ name, arguments: args });
  const parts = [];
  for (const c of res.content) {
    if (c.type === "text") parts.push(c.text);
    if (c.type === "image") {
      const file = path.join(outDir, `shot-${++n}.jpg`);
      fs.writeFileSync(file, Buffer.from(c.data, "base64"));
      parts.push(`[image -> ${file}, ${Math.round(c.data.length * 0.75 / 1024)} KB]`);
    }
  }
  console.log(`${res.isError ? "ERROR " : ""}${name} (${Date.now() - t0} ms): ${parts.join(" | ")}`);
}
await client.close();
