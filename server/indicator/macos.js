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

  // Compact click-through floating HUD card (bottom-right).
  const hudW = 350, hudPad = 12, hudMargin = 14, hdrH = 24;
  const hudWin = makeWindow(visible.origin.x + visible.size.width - hudW - hudMargin, visible.origin.y + hudMargin, hudW, 60, true, false);
  styleCard(hudWin, hudBg, 10);

  const hudHdr = $.NSTextField.labelWithString($(hudTitleText));
  hudHdr.textColor = greenSoft;
  hudHdr.font = $.NSFont.systemFontOfSizeWeight(10, $.NSFontWeightBold);
  hudHdr.sizeToFit();

  const hudHint = $.NSTextField.labelWithString($(failsafeText));
  hudHint.textColor = textDim;
  hudHint.font = $.NSFont.systemFontOfSizeWeight(10, $.NSFontWeightRegular);
  hudHint.sizeToFit();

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
