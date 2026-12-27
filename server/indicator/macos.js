// Antigravity computer-use indicator for macOS (JavaScript for Automation).
// Run: osascript -l JavaScript macos.js <banner> <stopLabel> <notifyTitle> <notifyText>
// Shows a thin green click-through frame around the main screen, a floating non-activating
// banner with a Stop button, and a click-through floating text widget streaming live actions.
// Reads "LOG <text>" lines from stdin; prints "STOP" to stdout when the user asks to stop.
// Exits when stdin closes (the MCP server went away).
ObjC.import("Cocoa");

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

let stdinBuf = "";
const hudLines = [];
const HUD_MAX_LINES = 5;
let updateHud = () => {};

ObjC.registerSubclass({
  name: "AGIndicatorController",
  methods: {
    "stopPressed:": {
      types: ["void", ["id"]],
      implementation: function (_sender) { sendStop(); },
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
            hudLines.push(line.slice(4));
            while (hudLines.length > HUD_MAX_LINES) hudLines.shift();
            changed = true;
          }
        }
        if (changed) updateHud();
        notification.object.readInBackgroundAndNotify();
      },
    },
  },
});

function run(argv) {
  const banner = argv[0] || "Antigravity is controlling your screen";
  const stopLabel = argv[1] || "Stop";
  const notifyTitle = argv[2] || "Antigravity computer use";
  const notifyText = argv[3] || "The AI agent started controlling your screen.";

  const app = $.NSApplication.sharedApplication;
  app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);

  const green = $.NSColor.colorWithSRGBRedGreenBlueAlpha(0.133, 0.773, 0.369, 0.9);
  const stopRed = $.NSColor.colorWithSRGBRedGreenBlueAlpha(0.937, 0.267, 0.267, 1.0);
  const dark = $.NSColor.colorWithSRGBRedGreenBlueAlpha(0.094, 0.094, 0.106, 0.92);
  const hudBg = $.NSColor.colorWithSRGBRedGreenBlueAlpha(0.094, 0.094, 0.106, 0.80);
  const hudText = $.NSColor.colorWithSRGBRedGreenBlueAlpha(0.863, 0.988, 0.906, 1.0);
  const STATUS_LEVEL = 25; // NSStatusWindowLevel
  const behavior = (1 << 0) | (1 << 4) | (1 << 8); // canJoinAllSpaces | stationary | fullScreenAuxiliary

  const frame = $.NSScreen.mainScreen.frame;
  const visible = $.NSScreen.mainScreen.visibleFrame;
  const sx = frame.origin.x, sy = frame.origin.y, sw = frame.size.width, sh = frame.size.height;
  const thick = 2;

  const windows = [];
  function makeWindow(x, y, w, h, clickThrough, isPanel) {
    const rect = $.NSMakeRect(x, y, w, h);
    // NSWindowStyleMaskBorderless = 0, NSWindowStyleMaskNonactivatingPanel = 1 << 7
    const win = isPanel
      ? $.NSPanel.alloc.initWithContentRectStyleMaskBackingDefer(rect, 1 << 7, $.NSBackingStoreBuffered, false)
      : $.NSWindow.alloc.initWithContentRectStyleMaskBackingDefer(rect, 0, $.NSBackingStoreBuffered, false);
    win.opaque = false;
    win.hasShadow = false;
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

  // Banner with a Stop button, top-center below the menu bar.
  const controller = $.AGIndicatorController.alloc.init();
  const label = $.NSTextField.labelWithString($("\u25CF  " + banner));
  label.textColor = green;
  label.font = $.NSFont.boldSystemFontOfSize(13);
  label.sizeToFit();
  const button = $.NSButton.buttonWithTitleTargetAction($(stopLabel), controller, "stopPressed:");
  button.bezelColor = stopRed;
  button.sizeToFit();

  const pad = 10;
  const lw = label.frame.size.width, lh = label.frame.size.height;
  const bw = button.frame.size.width, bh = button.frame.size.height;
  const h = Math.max(lh, bh) + pad;
  const w = lw + bw + pad * 3;
  const top = visible.origin.y + visible.size.height;
  const panel = makeWindow(sx + (sw - w) / 2, top - h - thick, w, h, false, true);
  panel.backgroundColor = dark;
  label.setFrameOrigin($.NSMakePoint(pad, (h - lh) / 2));
  button.setFrameOrigin($.NSMakePoint(lw + pad * 2, (h - bh) / 2));
  panel.contentView.addSubview(label);
  panel.contentView.addSubview(button);

  // Compact click-through floating widget streaming live actions (bottom-right).
  const hudW = 300, hudPad = 10, hudMargin = 14;
  const hudWin = makeWindow(visible.origin.x + visible.size.width - hudW - hudMargin, visible.origin.y + hudMargin, hudW, 32, true, false);
  hudWin.backgroundColor = hudBg;
  const hudField = $.NSTextField.wrappingLabelWithString($(""));
  hudField.textColor = hudText;
  hudField.font = $.NSFont.monospacedSystemFontOfSizeWeight(11, $.NSFontWeightRegular);
  hudField.preferredMaxLayoutWidth = hudW - hudPad * 2;
  hudWin.contentView.addSubview(hudField);

  updateHud = () => {
    const text = hudLines.map((l) => "\u203A " + l).join("\n");
    hudField.stringValue = $(text);
    const sz = hudField.cell.cellSizeForBounds($.NSMakeRect(0, 0, hudW - hudPad * 2, 400));
    const hh = Math.ceil(sz.height) + hudPad * 2;
    hudField.frame = $.NSMakeRect(hudPad, hudPad, hudW - hudPad * 2, Math.ceil(sz.height));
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

  // Read LOG lines and exit when stdin closes.
  const stdin = $.NSFileHandle.fileHandleWithStandardInput;
  $.NSNotificationCenter.defaultCenter.addObserverSelectorNameObject(
    controller, "stdinData:", $.NSFileHandleReadCompletionNotification, stdin);
  stdin.readInBackgroundAndNotify();

  app.run();
}
