// Zero-dependency Chrome DevTools Protocol (CDP) bridge for Chromium/Chrome/Edge.
// Connects to an already-running browser exposed on COMPUTER_USE_CDP_URL (default http://127.0.0.1:9222).
// Provides fast, zero-screenshot tab listing, tab switching, URL navigation, and Shadow-DOM-piercing
// interactive DOM inspection.

const DEFAULT_CDP_URL = "http://127.0.0.1:9222";
const CDP_TIMEOUT_MS = 6000;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export function getCdpBaseUrl(overrideUrl) {
  const raw = String(overrideUrl || process.env.COMPUTER_USE_CDP_URL || DEFAULT_CDP_URL).trim().replace(/\/+$/, "");
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`Invalid COMPUTER_USE_CDP_URL: ${raw}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("COMPUTER_USE_CDP_URL must use http:// or https://");
  }
  if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error(`Refusing non-loopback CDP endpoint (${parsed.hostname}). Use localhost/127.0.0.1.`);
  }
  return parsed.origin;
}

export function validateLoopbackWsUrl(wsUrl) {
  let parsed;
  try {
    parsed = new URL(String(wsUrl || "").trim());
  } catch {
    throw new Error("Invalid CDP webSocketDebuggerUrl.");
  }
  if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
    throw new Error(`Refusing non-WebSocket CDP target (${parsed.protocol}).`);
  }
  if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error(`Refusing non-loopback CDP WebSocket target (${parsed.hostname}).`);
  }
  return parsed.href;
}

export function validateHttpUrl(raw) {
  const s = String(raw || "").trim();
  if (!s || s.length > 2000) throw new Error("URL must be 1..2000 characters.");
  let u;
  try {
    u = new URL(s);
  } catch {
    throw new Error(`Invalid URL: ${raw}`);
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new Error(`Only http:// and https:// URLs are allowed (got ${u.protocol}).`);
  }
  return u.href;
}

async function cdpFetch(urlPath, method = "GET", cdpUrl = undefined) {
  const base = getCdpBaseUrl(cdpUrl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CDP_TIMEOUT_MS);
  try {
    const res = await fetch(`${base}${urlPath}`, { method, redirect: "error", signal: controller.signal });
    const text = await res.text();
    if (!res.ok) throw new Error(`CDP HTTP ${res.status}: ${text.slice(0, 120)}`);
    return text;
  } catch (e) {
    if (e.name === "AbortError") throw new Error(`CDP request timed out (${base}).`);
    if (e.cause?.code === "ECONNREFUSED" || /fetch failed|ECONNREFUSED/i.test(e.message)) {
      throw new Error(
        `No Chrome DevTools endpoint found at ${base}. Start Chrome with --remote-debugging-port=9222 ` +
        `(or set COMPUTER_USE_CDP_URL), or use windows + ui_tree (scope="page").`
      );
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

export async function listTabs(cdpUrl) {
  const raw = await cdpFetch("/json/list", "GET", cdpUrl);
  const targets = JSON.parse(raw);
  return targets
    .filter((t) => t.type === "page")
    .map((t, i) => ({
      index: i,
      id: t.id,
      title: String(t.title || "(untitled)").slice(0, 120),
      url: String(t.url || "").slice(0, 200),
      wsUrl: t.webSocketDebuggerUrl || "",
    }));
}

export function resolveTab(tabs, tabQuery, { required = false } = {}) {
  if (tabs.length === 0) throw new Error("No open browser tabs found.");
  const isBlank = tabQuery === undefined || tabQuery === null || String(tabQuery).trim() === "";
  if (isBlank) {
    if (required) throw new Error("tab is required (pass a tab index or title/URL substring).");
    return tabs[0];
  }
  const str = String(tabQuery).trim();
  if (/^\d+$/.test(str)) {
    const idx = Number(str);
    if (!Number.isSafeInteger(idx) || idx < 0 || idx >= tabs.length) {
      throw new Error(`Tab index ${str} is out of range (0..${tabs.length - 1}).`);
    }
    return tabs[idx];
  }
  const q = str.toLowerCase();
  const found = tabs.find((t) => t.title.toLowerCase().includes(q) || t.url.toLowerCase().includes(q) || t.id === str);
  if (!found) throw new Error(`No browser tab matching "${str}".`);
  return found;
}

function cdpEval(wsUrl, method, params = {}) {
  let safeWs;
  try {
    safeWs = validateLoopbackWsUrl(wsUrl);
  } catch (e) {
    return Promise.reject(e);
  }
  if (typeof globalThis.WebSocket !== "function") {
    return Promise.reject(new Error("CDP WebSocket actions (navigate/dom) require Node.js 22+."));
  }
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(safeWs);
    const id = 1;
    let settled = false;
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { ws.close(); } catch {}
      if (err) reject(err);
      else resolve(val);
    };
    const timer = setTimeout(() => finish(new Error("CDP WebSocket timed out.")), CDP_TIMEOUT_MS);
    ws.addEventListener("open", () => {
      try {
        ws.send(JSON.stringify({ id, method, params }));
      } catch (e) {
        finish(e);
      }
    });
    ws.addEventListener("message", (ev) => {
      try {
        const msg = JSON.parse(String(ev.data));
        if (msg.id !== id) return;
        if (msg.error) finish(new Error(msg.error.message || "CDP error"));
        else finish(null, msg.result);
      } catch (e) {
        finish(e);
      }
    });
    ws.addEventListener("error", () => finish(new Error("CDP WebSocket connection failed.")));
    ws.addEventListener("close", () => finish(new Error("CDP WebSocket closed before response.")));
  });
}

const DOM_INSPECT_EXPR = (filter, maxNodes) => `(() => {
  const flt = ${JSON.stringify(String(filter || "").trim().toLowerCase())};
  const limit = ${Math.max(1, Math.min(150, Number(maxNodes) || 60))};
  const vw = window.innerWidth, vh = window.innerHeight;
  const roles = new Set(["button", "link", "textbox", "searchbox", "combobox", "checkbox", "radio", "tab", "menuitem", "option", "switch"]);
  const tags = new Set(["A", "BUTTON", "INPUT", "TEXTAREA", "SELECT", "SUMMARY"]);
  const skipTags = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "SVG", "HEAD"]);
  const sensitiveInputTypes = new Set(["password", "hidden", "checkbox", "radio", "file", "submit", "reset", "button"]);
  const items = [], seen = new Set();
  const stack = [document.body || document.documentElement];
  let visited = 0;
  while (stack.length && items.length < limit && visited < 4000) {
    const el = stack.pop();
    if (!el || el.nodeType !== 1) continue;
    if (skipTags.has(el.tagName) || el.hidden) continue;
    visited++;
    const st = getComputedStyle(el);
    if (st.display === "none") continue;
    if (el.shadowRoot) {
      for (let i = el.shadowRoot.children.length - 1; i >= 0; i--) stack.push(el.shadowRoot.children[i]);
    }
    for (let i = el.children.length - 1; i >= 0; i--) stack.push(el.children[i]);
    if (st.visibility === "hidden" || Number(st.opacity) === 0) continue;
    const roleAttr = (el.getAttribute("role") || "").toLowerCase();
    const isEditableRoot = el.isContentEditable && !el.parentElement?.isContentEditable;
    if (!tags.has(el.tagName) && !roles.has(roleAttr) && !isEditableRoot) continue;
    const inputType = el.tagName === "INPUT" ? String(el.type || "text").toLowerCase() : "";
    if (inputType === "hidden") continue;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4 || r.bottom <= 0 || r.top >= vh || r.right <= 0 || r.left >= vw) continue;
    const role = roleAttr || (isEditableRoot ? "textbox" : el.tagName.toLowerCase());
    const safeValue = (el.tagName === "INPUT" && sensitiveInputTypes.has(inputType)) ? "" : (el.value || "");
    const rawLabel = el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.getAttribute("title") || el.innerText || safeValue || "";
    const label = String(rawLabel).replace(/\\s+/g, " ").trim().slice(0, 64);
    if (!label && !["input", "textarea", "select", "textbox", "searchbox", "combobox"].includes(role)) continue;
    if (flt && !label.toLowerCase().includes(flt) && !role.includes(flt)) continue;
    const cx = Math.round(r.left + r.width / 2);
    const cy = Math.round(r.top + r.height / 2);
    const line = "[" + role + '] "' + label + '" (css ' + cx + ", " + cy + ")";
    if (!seen.has(line)) { seen.add(line); items.push(line); }
  }
  return { title: document.title, url: location.href, vw, vh, items, truncated: stack.length > 0 };
})()`;

export async function runBrowserAction({ action = "tabs", tab, url, filter = "", max_nodes = 60, cdp_url } = {}) {
  switch (action) {
    case "tabs": {
      const tabs = await listTabs(cdp_url);
      if (tabs.length === 0) return "No open browser tabs found.";
      return `Browser tabs (${tabs.length}):\n` + tabs.map((t) => `[${t.index}] "${t.title}" — ${t.url}`).join("\n");
    }
    case "switch": {
      const tabs = await listTabs(cdp_url);
      const target = resolveTab(tabs, tab, { required: true });
      await cdpFetch(`/json/activate/${encodeURIComponent(target.id)}`, "GET", cdp_url);
      return `Activated tab [${target.index}] "${target.title}" — ${target.url}`;
    }
    case "new_tab": {
      const safeUrl = validateHttpUrl(url);
      let raw;
      try {
        raw = await cdpFetch(`/json/new?${encodeURIComponent(safeUrl)}`, "PUT", cdp_url);
      } catch (e) {
        if (!/HTTP 405/.test(e.message)) throw e;
        raw = await cdpFetch(`/json/new?${encodeURIComponent(safeUrl)}`, "GET", cdp_url);
      }
      const created = JSON.parse(raw);
      return `Opened new tab: "${created.title || safeUrl}" — ${created.url || safeUrl}`;
    }
    case "navigate": {
      const safeUrl = validateHttpUrl(url);
      const tabs = await listTabs(cdp_url);
      const target = resolveTab(tabs, tab);
      const res = await cdpEval(target.wsUrl, "Page.navigate", { url: safeUrl });
      if (res?.errorText) throw new Error(`Navigation failed: ${res.errorText}`);
      return `Navigated tab [${target.index}] to ${safeUrl}`;
    }
    case "dom": {
      const tabs = await listTabs(cdp_url);
      const target = resolveTab(tabs, tab);
      const res = await cdpEval(target.wsUrl, "Runtime.evaluate", {
        expression: DOM_INSPECT_EXPR(filter, max_nodes),
        returnByValue: true,
      });
      if (res?.exceptionDetails) {
        throw new Error(res.exceptionDetails.text || "DOM inspection failed.");
      }
      const v = res?.result?.value;
      if (!v) throw new Error("Empty DOM inspection result.");
      const header = `Page: ${v.title || "(untitled)"} — ${v.url} (viewport ${v.vw}x${v.vh} CSS px — use ui_tree for OS click coords; ${v.items.length} items${v.truncated ? ", truncated — pass filter" : ""})`;
      if (!v.items.length) return `${header}\nNo matching interactive DOM elements in viewport.`;
      return `${header}\n${v.items.join("\n")}`;
    }
    default:
      throw new Error(`Invalid browser action: ${action}. Use tabs, switch, navigate, new_tab, or dom.`);
  }
}
