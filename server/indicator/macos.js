// Computer-use indicator for macOS (JavaScript for Automation).
// Run: osascript -l JavaScript macos.js <banner> <stopLabel> <notifyTitle> <notifyText>
// Shows a thin green click-through frame, a floating rounded pill banner (elapsed timer,
// action count, Stop button), and a click-through bottom-right live action HUD card.
// Reads "LOG <text>" lines from stdin; prints "STOP" to stdout when the user asks to stop.
// Exits when stdin closes (the MCP server went away).
ObjC.import("Cocoa");
ObjC.import("QuartzCore");

function writeStdout(text) {
  const data = $(text + "\n").dataUsingEncoding($.NSUTF8StringEncoding);
  $.NSFileHandle.fileHandleWithStandardOutput.writeData(data);
}

let stopped = false;
function sendStop() {
  if (stopped) return;
  stopped = true;
  writeStdout("STOP");
}

function getEnv(name, fallback) {
  const v = $.NSProcessInfo.processInfo.environment.objectForKey($(name));
  return v ? ObjC.unwrap(v) : fallback;
}

const startedAt = Date.now();
function elapsedStr() {
  const sec = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
  const m = String(Math.floor(sec / 60)).padStart(2, "0");
  const s = String(sec % 60).padStart(2, "0");
  return `${m}:${s}`;
}

let stdinBuf = "";
const hudEntries = [];
const HUD_MAX_LINES = 5;
let actionCount = 0;
let updateHud = () => {};
let updateMeta = () => {};
let handleFx = () => {};

ObjC.registerSubclass({
  name: "AGIndicatorController",
  methods: {
    "stopPressed:": {
      types: ["void", ["id"]],
      implementation: function (_sender) { sendStop(); },
    },
    "tick:": {
      types: ["void", ["id"]],
      implementation: function (_timer) { updateMeta(); },
    },
    "stdinData:": {
      types: ["void", ["id"]],
      implementation: function (notification) {
        const data = notification.userInfo.objectForKey($.NSFileHandleNotificationDataItem);
        if (!data || data.length === 0) {
          $.NSApplication.sharedApplication.terminate(null);
          return;
        }
        const chunk = ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding)) || "";
        stdinBuf += chunk;
        let idx;
        let changed = false;
        while ((idx = stdinBuf.indexOf("\n")) >= 0) {
          const line = stdinBuf.slice(0, idx).replace(/\r$/, "");
          stdinBuf = stdinBuf.slice(idx + 1);
          if (line.startsWith("LOG ")) {
            actionCount++;
            hudEntries.push({ time: elapsedStr(), text: line.slice(4) });
            while (hudEntries.length > HUD_MAX_LINES) hudEntries.shift();
            changed = true;
          } else if (line.startsWith("MOVE ") || line.startsWith("CLICK ")) {
            handleFx(line);
          }
        }
        if (changed) {
          updateHud();
          updateMeta();
        }
        notification.object.readInBackgroundAndNotify();
      },
    },
  },
});

function run(argv) {
  const banner = argv[0] || "AI Agent is controlling your screen";
  const stopLabel = argv[1] || "Stop";
  const notifyTitle = argv[2] || "Computer use";
  const notifyText = argv[3] || "The AI agent started controlling your screen.";
  const hudTitleText = getEnv("CU_HUD_TITLE", "LIVE ACTIONS");
  const failsafeText = getEnv("CU_FAILSAFE", "Corner (0,0) to stop");
  const actionsUnit = getEnv("CU_ACTIONS_UNIT", "actions");

  const app = $.NSApplication.sharedApplication;
  app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);

  const green = $.NSColor.colorWithSRGBRedGreenBlueAlpha(0.133, 0.773, 0.369, 0.9);
  const greenSoft = $.NSColor.colorWithSRGBRedGreenBlueAlpha(0.290, 0.871, 0.502, 1.0);
  const borderCol = $.NSColor.colorWithSRGBRedGreenBlueAlpha(0.133, 0.329, 0.220, 0.95);
  const stopRed = $.NSColor.colorWithSRGBRedGreenBlueAlpha(0.863, 0.149, 0.149, 1.0);
  const bgDark = $.NSColor.colorWithSRGBRedGreenBlueAlpha(0.071, 0.071, 0.086, 0.93);
  const hudBg = $.NSColor.colorWithSRGBRedGreenBlueAlpha(0.071, 0.071, 0.086, 0.88);
  const textBright = $.NSColor.colorWithSRGBRedGreenBlueAlpha(0.957, 0.992, 0.969, 1.0);
  const textMuted = $.NSColor.colorWithSRGBRedGreenBlueAlpha(0.631, 0.631, 0.667, 1.0);
  const textDim = $.NSColor.colorWithSRGBRedGreenBlueAlpha(0.443, 0.443, 0.478, 1.0);
  const STATUS_LEVEL = 25; // NSStatusWindowLevel
  const behavior = (1 << 0) | (1 << 4) | (1 << 8); // canJoinAllSpaces | stationary | fullScreenAuxiliary

  const frame = $.NSScreen.mainScreen.frame;
  const visible = $.NSScreen.mainScreen.visibleFrame;
  const sx = frame.origin.x, sy = frame.origin.y, sw = frame.size.width, sh = frame.size.height;
  const thick = 2;

  const windows = [];
  function makeWindow(x, y, w, h, clickThrough, isPanel) {
    const rect = $.NSMakeRect(x, y, w, h);
    const win = isPanel
      ? $.NSPanel.alloc.initWithContentRectStyleMaskBackingDefer(rect, 1 << 7, $.NSBackingStoreBuffered, false)
      : $.NSWindow.alloc.initWithContentRectStyleMaskBackingDefer(rect, 0, $.NSBackingStoreBuffered, false);
    win.opaque = false;
    win.hasShadow = isPanel;
    win.level = STATUS_LEVEL;
    win.collectionBehavior = behavior;
    win.ignoresMouseEvents = clickThrough;
    win.releasedWhenClosed = false;
    if (isPanel) {
      win.floatingPanel = true;
      win.becomesKeyOnlyIfNeeded = true;
      win.hidesOnDeactivate = false;
    }
    windows.push(win);
    return win;
  }

  function styleCard(win, bg, radius) {
    win.backgroundColor = $.NSColor.clearColor;
    const view = win.contentView;
    view.wantsLayer = true;
    view.layer.backgroundColor = bg.CGColor;
    view.layer.cornerRadius = radius;
    view.layer.borderWidth = 1;
    view.layer.borderColor = borderCol.CGColor;
    view.layer.masksToBounds = true;
  }

  // Thin green frame (Cocoa origin is bottom-left; non-overlapping corners).
  for (const r of [
    [sx, sy + sh - thick, sw, thick],
    [sx, sy, sw, thick],
    [sx, sy + thick, thick, sh - 2 * thick],
    [sx + sw - thick, sy + thick, thick, sh - 2 * thick],
  ]) {
    const w = makeWindow(r[0], r[1], r[2], r[3], true, false);
    w.backgroundColor = green;
  }

  // Floating rounded pill banner (top-center, detached below menu bar).
  const controller = $.AGIndicatorController.alloc.init();
  const label = $.NSTextField.labelWithString($("\u25CF  " + banner));
  label.textColor = textBright;
  label.font = $.NSFont.systemFontOfSizeWeight(12.5, $.NSFontWeightSemibold);
  label.sizeToFit();

  const meta = $.NSTextField.labelWithString($(`00:00  \u00B7  0 ${actionsUnit}`));
  meta.textColor = textMuted;
  meta.font = $.NSFont.monospacedDigitSystemFontOfSizeWeight(11.5, $.NSFontWeightRegular);
  meta.sizeToFit();

  const button = $.NSButton.buttonWithTitleTargetAction($("\u25A0 " + stopLabel), controller, "stopPressed:");
  button.bezelColor = stopRed;
  button.sizeToFit();

  const pad = 12, gap = 14;
  const lw = label.frame.size.width, lh = label.frame.size.height;
  const mw = meta.frame.size.width + 18, mh = meta.frame.size.height;
  const bw = button.frame.size.width, bh = button.frame.size.height;
  const h = Math.max(lh, bh) + 12;
  const w = pad + lw + gap + mw + gap + bw + pad;
  const top = visible.origin.y + visible.size.height;
  const panel = makeWindow(sx + (sw - w) / 2, top - h - thick - 10, w, h, false, true);
  styleCard(panel, bgDark, h / 2);

  label.setFrameOrigin($.NSMakePoint(pad, (h - lh) / 2));
  meta.frame = $.NSMakeRect(pad + lw + gap, (h - mh) / 2, mw, mh);
  button.setFrameOrigin($.NSMakePoint(pad + lw + gap + mw + gap, (h - bh) / 2));
  panel.contentView.addSubview(label);
  panel.contentView.addSubview(meta);
  panel.contentView.addSubview(button);

  updateMeta = () => {
    meta.stringValue = $(`${elapsedStr()}  \u00B7  ${actionCount} ${actionsUnit}`);
  };

  // Click-through expanding/fading circular ripple markers for CLICK events.
  const fxWindows = [];
  function showRipple(x, y, maxRadius, color, durationSec) {
    const startR = 6;
    const d = startR * 2;
    const win = $.NSWindow.alloc.initWithContentRectStyleMaskBackingDefer(
      $.NSMakeRect(sx + x - startR, sy + sh - y - startR, d, d), 0, $.NSBackingStoreBuffered, false);
    win.opaque = false;
    win.hasShadow = false;
    win.backgroundColor = $.NSColor.clearColor;
    win.level = STATUS_LEVEL;
    win.collectionBehavior = behavior;
    win.ignoresMouseEvents = true;
    win.releasedWhenClosed = false;
    const v = win.contentView;
    v.wantsLayer = true;
    v.layer.cornerRadius = startR;
    v.layer.borderWidth = 3;
    v.layer.borderColor = color.CGColor;
    v.layer.backgroundColor = color.colorWithAlphaComponent(0.18).CGColor;
    win.orderFrontRegardless();
    fxWindows.push({ win, x, y, startR, maxRadius, born: Date.now(), dur: durationSec * 1000 });
  }

  const amber = $.NSColor.colorWithSRGBRedGreenBlueAlpha(0.961, 0.620, 0.043, 0.95);
  const sky = $.NSColor.colorWithSRGBRedGreenBlueAlpha(0.220, 0.741, 0.973, 0.95);
  handleFx = (line) => {
    const p = line.trim().split(/\s+/);
    if (p[0] === "CLICK" && p.length >= 5) {
      const x = Number(p[1]), y = Number(p[2]), btn = p[3];
      const clicks = Math.max(1, Number(p[4]) || 1);
      const lw = Number(p[5]) || sw, lh = Number(p[6]) || sh;
      const col = btn === "right" ? amber : btn === "middle" ? sky : green;
      const mx = (x * sw) / lw, my = (y * sh) / lh;
      for (let i = 0; i < clicks; i++) showRipple(mx, my, 36 + i * 8, col, 0.65);
    }
  };

  ObjC.registerSubclass({
    name: "AGFxAnimator",
    methods: {
      "step:": {
        types: ["void", ["id"]],
        implementation: function () {
          const now = Date.now();
          for (let i = fxWindows.length - 1; i >= 0; i--) {
            const fx = fxWindows[i];
            const t = (now - fx.born) / fx.dur;
            if (t >= 1) {
              fx.win.orderOut(null);
              fxWindows.splice(i, 1);
            } else {
              const ease = 1 - Math.pow(1 - t, 3);
              const r = fx.startR + (fx.maxRadius - fx.startR) * ease;
              const d = r * 2;
              fx.win.setFrameDisplay($.NSMakeRect(sx + fx.x - r, sy + sh - fx.y - r, d, d), true);
              fx.win.contentView.layer.cornerRadius = r;
              fx.win.alphaValue = Math.pow(1 - t, 1.4);
            }
          }
        },
      },
    },
  });
  const fxAnim = $.AGFxAnimator.alloc.init();
  $.NSTimer.scheduledTimerWithTimeIntervalTargetSelectorUserInfoRepeats(0.03, fxAnim, "step:", null, true);

  // Compact click-through floating HUD card (bottom-right).
  const hudHdr = $.NSTextField.labelWithString($(hudTitleText));
  hudHdr.textColor = greenSoft;
  hudHdr.font = $.NSFont.systemFontOfSizeWeight(10, $.NSFontWeightBold);
  hudHdr.sizeToFit();

  const hudHint = $.NSTextField.labelWithString($(failsafeText));
  hudHint.textColor = textDim;
  hudHint.font = $.NSFont.systemFontOfSizeWeight(10, $.NSFontWeightRegular);
  hudHint.sizeToFit();

  const hudW = Math.max(350, Math.ceil(hudHdr.frame.size.width + hudHint.frame.size.width + 44));
  const hudPad = 12, hudMargin = 14, hdrH = 24;
  const hudWin = makeWindow(visible.origin.x + visible.size.width - hudW - hudMargin, visible.origin.y + hudMargin, hudW, 60, true, false);
  styleCard(hudWin, hudBg, 10);

  const hudField = $.NSTextField.wrappingLabelWithString($(""));
  hudField.textColor = textBright;
  hudField.font = $.NSFont.monospacedSystemFontOfSizeWeight(11, $.NSFontWeightRegular);
  hudField.preferredMaxLayoutWidth = hudW - hudPad * 2;

  hudWin.contentView.addSubview(hudHdr);
  hudWin.contentView.addSubview(hudHint);
  hudWin.contentView.addSubview(hudField);

  updateHud = () => {
    const text = hudEntries.map((e, i) => {
      const ch = i === hudEntries.length - 1 ? "\u25B8" : "\u203A";
      return `${e.time}  ${ch} ${e.text}`;
    }).join("\n");
    hudField.stringValue = $(text);
    const sz = hudField.cell.cellSizeForBounds($.NSMakeRect(0, 0, hudW - hudPad * 2, 400));
    const bodyH = Math.ceil(sz.height);
    const hh = bodyH + hdrH + hudPad * 2;
    hudField.frame = $.NSMakeRect(hudPad, hudPad, hudW - hudPad * 2, bodyH);
    hudHdr.setFrameOrigin($.NSMakePoint(hudPad, hh - hdrH + 2));
    hudHint.setFrameOrigin($.NSMakePoint(hudW - hudHint.frame.size.width - hudPad, hh - hdrH + 2));
    hudWin.setFrameDisplay($.NSMakeRect(visible.origin.x + visible.size.width - hudW - hudMargin, visible.origin.y + hudMargin, hudW, hh), true);
    hudWin.orderFrontRegardless();
  };

  for (const win of windows) {
    if (win !== hudWin) win.orderFrontRegardless();
  }

  // Notification (best effort).
  try {
    const sa = Application.currentApplication();
    sa.includeStandardAdditions = true;
    sa.displayNotification(notifyText, { withTitle: notifyTitle });
  } catch (e) {}

  // Update elapsed timer once per second.
  $.NSTimer.scheduledTimerWithTimeIntervalTargetSelectorUserInfoRepeats(1.0, controller, "tick:", null, true);

  // Read LOG lines and exit when stdin closes.
  const stdin = $.NSFileHandle.fileHandleWithStandardInput;
  $.NSNotificationCenter.defaultCenter.addObserverSelectorNameObject(
    controller, "stdinData:", $.NSFileHandleReadCompletionNotification, stdin);
  stdin.readInBackgroundAndNotify();

  app.run();
}
