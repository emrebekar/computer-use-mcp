import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { getCdpBaseUrl, validateLoopbackWsUrl, validateHttpUrl, resolveTab, runBrowserAction } from "../src/cdp.mjs";

test("CDP URL, WebSocket, tab resolution, and navigation validators enforce security bounds", () => {
  const prev = process.env.COMPUTER_USE_CDP_URL;
  try {
    delete process.env.COMPUTER_USE_CDP_URL;
    assert.equal(getCdpBaseUrl(), "http://127.0.0.1:9222");

    process.env.COMPUTER_USE_CDP_URL = "http://localhost:9333/";
    assert.equal(getCdpBaseUrl(), "http://localhost:9333");

    process.env.COMPUTER_USE_CDP_URL = "http://[::1]:9222";
    assert.equal(getCdpBaseUrl(), "http://[::1]:9222");

    process.env.COMPUTER_USE_CDP_URL = "http://192.168.1.50:9222";
    assert.throws(() => getCdpBaseUrl(), /non-loopback/);

    assert.equal(validateLoopbackWsUrl("ws://127.0.0.1:9222/devtools/page/1"), "ws://127.0.0.1:9222/devtools/page/1");
    assert.throws(() => validateLoopbackWsUrl("ws://evil.example:9222/devtools/page/1"), /non-loopback/);
    assert.throws(() => validateLoopbackWsUrl("http://127.0.0.1:9222/x"), /non-WebSocket/);

    assert.equal(validateHttpUrl("https://example.com/a"), "https://example.com/a");
    assert.throws(() => validateHttpUrl("javascript:alert(1)"), /Only http/);
    assert.throws(() => validateHttpUrl("file:///etc/passwd"), /Only http/);

    const tabs = [
      { index: 0, id: "a", title: "Home", url: "https://a.test" },
      { index: 1, id: "b", title: "Page 99", url: "https://b.test/99" },
    ];
    assert.equal(resolveTab(tabs, "   ").id, "a");
    assert.throws(() => resolveTab(tabs, "   ", { required: true }), /tab is required/);
    assert.equal(resolveTab(tabs, 1).id, "b");
    assert.throws(() => resolveTab(tabs, 99), /out of range/);
    assert.equal(resolveTab(tabs, "page 99").id, "b");
  } finally {
    if (prev === undefined) delete process.env.COMPUTER_USE_CDP_URL;
    else process.env.COMPUTER_USE_CDP_URL = prev;
  }
});

test("CDP browser actions list, switch, open tabs (with PUT->GET 405 fallback), and report helpful offline error", async () => {
  const prev = process.env.COMPUTER_USE_CDP_URL;
  let activatedId = null;
  let newTabMethod = null;
  let newTabUrl = null;

  const server = http.createServer((req, res) => {
    if (req.url === "/json/list") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify([
        { id: "bg1", type: "service_worker", title: "SW", url: "chrome-extension://x" },
        { id: "tabA", type: "page", title: "GitHub", url: "https://github.com", webSocketDebuggerUrl: "ws://127.0.0.1:1/a" },
        { id: "tabB", type: "page", title: "Reddit", url: "https://www.reddit.com", webSocketDebuggerUrl: "ws://127.0.0.1:1/b" },
      ]));
      return;
    }
    if (req.url.startsWith("/json/activate/")) {
      activatedId = decodeURIComponent(req.url.slice("/json/activate/".length));
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("Target activated");
      return;
    }
    if (req.url.startsWith("/json/new?")) {
      if (req.method === "PUT") {
        res.writeHead(405);
        res.end("Method Not Allowed");
        return;
      }
      newTabMethod = req.method;
      newTabUrl = decodeURIComponent(req.url.slice("/json/new?".length));
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ id: "tabC", title: "New", url: newTabUrl }));
      return;
    }
    res.writeHead(404);
    res.end("Not found");
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    process.env.COMPUTER_USE_CDP_URL = `http://127.0.0.1:${port}`;

    const tabsOut = await runBrowserAction({ action: "tabs" });
    assert.match(tabsOut, /Browser tabs \(2\):/);
    assert.match(tabsOut, /\[0\] "GitHub" — https:\/\/github\.com/);
    assert.match(tabsOut, /\[1\] "Reddit" — https:\/\/www\.reddit\.com/);

    const swOut = await runBrowserAction({ action: "switch", tab: "reddit" });
    assert.equal(activatedId, "tabB");
    assert.match(swOut, /Activated tab \[1\] "Reddit"/);

    const openOut = await runBrowserAction({ action: "new_tab", url: "https://npmjs.com" });
    assert.equal(newTabMethod, "GET");
    assert.equal(newTabUrl, "https://npmjs.com/");
    assert.match(openOut, /Opened new tab/);

    await assert.rejects(() => runBrowserAction({ action: "new_tab", url: "javascript:void(0)" }), /Only http/);
    await assert.rejects(() => runBrowserAction({ action: "invalid" }), /Invalid browser action/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    if (prev === undefined) delete process.env.COMPUTER_USE_CDP_URL;
    else process.env.COMPUTER_USE_CDP_URL = prev;
  }

  // Offline port returns a clear, actionable hint.
  process.env.COMPUTER_USE_CDP_URL = `http://127.0.0.1:${port}`;
  try {
    await assert.rejects(() => runBrowserAction({ action: "tabs" }), /--remote-debugging-port=9222/);
  } finally {
    if (prev === undefined) delete process.env.COMPUTER_USE_CDP_URL;
    else process.env.COMPUTER_USE_CDP_URL = prev;
  }
});
