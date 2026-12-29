// On-screen "the agent is controlling your screen" indicator, notifications and
// the consent dialog used to resume after the user pressed Stop.
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { t } from "./i18n.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const indicatorDir = path.join(here, "..", "indicator");
const log = (...a) => console.error("[computer-use]", ...a);

function commandExists(cmd) {
  const probe = process.platform === "win32" ? "where" : "which";
  return spawnSync(probe, [cmd], { stdio: "ignore" }).status === 0;
}

function indicatorCommand() {
  const args = [t.banner, t.stop, t.notifyTitle, t.notifyStart];
  switch (process.platform) {
    case "win32":
      return {
        cmd: "powershell.exe",
        args: ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-STA", "-WindowStyle", "Hidden",
          "-File", path.join(indicatorDir, "windows.ps1"), ...args],
      };
    case "darwin":
      return { cmd: "osascript", args: ["-l", "JavaScript", path.join(indicatorDir, "macos.js"), ...args] };
    default: {
      const py = ["python3", "python"].find(commandExists);
      return py ? { cmd: py, args: [path.join(indicatorDir, "linux.py"), ...args] } : null;
    }
  }
}

/** Fire-and-forget desktop notification; used when the indicator window cannot be shown. */
export function notify(title, body) {
  try {
    if (process.platform === "darwin") {
      spawn("osascript", [
        "-l", "JavaScript", "-e",
        "function run(a){ const app = Application.currentApplication(); app.includeStandardAdditions = true; app.displayNotification(a[1], { withTitle: a[0] }); }",
        "--", title, body,
      ], { stdio: "ignore", detached: false });
    } else if (process.platform === "win32") {
      const script = `Add-Type -AssemblyName System.Windows.Forms, System.Drawing; $n = New-Object System.Windows.Forms.NotifyIcon; ` +
        `$n.Icon = [System.Drawing.SystemIcons]::Information; $n.Visible = $true; ` +
        `$n.ShowBalloonTip(6000, $env:CU_TITLE, $env:CU_BODY, 'Info'); Start-Sleep -Seconds 7; $n.Dispose()`;
      spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", script],
        { stdio: "ignore", windowsHide: true, env: { ...process.env, CU_TITLE: title, CU_BODY: body } });
    } else if (commandExists("notify-send")) {
      spawn("notify-send", ["-u", "critical", title, body], { stdio: "ignore" });
    }
  } catch (e) {
    log("notification failed:", e.message);
  }
}

export class Indicator {
  constructor(onStop) {
    this.onStop = onStop;
    this.child = null;
  }

  get running() {
    return this.child !== null;
  }

  show() {
    if (this.child) return;
    const spec = indicatorCommand();
    if (!spec) {
      log("no indicator runtime (python3 with tkinter) found; falling back to a notification");
      notify(t.notifyTitle, t.notifyStart);
      return;
    }
    const startedAt = Date.now();
    let child;
    try {
      child = spawn(spec.cmd, spec.args, {
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        env: {
          ...process.env,
          CU_HUD_TITLE: t.hudTitle,
          CU_FAILSAFE: t.failsafeHint,
          CU_ACTIONS_UNIT: t.actionsUnit,
        },
      });
    } catch (e) {
      log("indicator spawn failed:", e.message);
      notify(t.notifyTitle, t.notifyStart);
      return;
    }
    this.child = child;
    let buf = "";
    child.stdout.on("data", (d) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line === "STOP") this.onStop("user pressed Stop on the indicator");
      }
    });
    child.stderr.on("data", (d) => log("indicator:", d.toString().trim()));
    child.on("error", (e) => {
      log("indicator error:", e.message);
      if (this.child === child) this.child = null;
      notify(t.notifyTitle, t.notifyStart);
    });
    child.on("exit", (code) => {
      if (this.child === child) this.child = null;
      // A quick non-zero exit means the indicator could not draw (missing tkinter, no display, ...).
      if (code && Date.now() - startedAt < 5000) {
        log(`indicator exited early with code ${code}; falling back to a notification`);
        notify(t.notifyTitle, t.notifyStart);
      }
    });
  }

  _send(line) {
    if (!this.child || !this.child.stdin || this.child.stdin.destroyed) return;
    try { this.child.stdin.write(`${line}\n`, "utf8"); } catch {}
  }

  logAction(text) {
    const clean = String(text).replace(/[\r\n]+/g, " ").trim();
    if (!clean) return;
    this._send(`LOG ${clean}`);
  }

  showMove(fromX, fromY, toX, toY, screenW, screenH) {
    this._send(`MOVE ${Math.round(fromX)} ${Math.round(fromY)} ${Math.round(toX)} ${Math.round(toY)} ${Math.round(screenW)} ${Math.round(screenH)}`);
  }

  showClick(x, y, button = "left", clicks = 1, screenW = 0, screenH = 0) {
    this._send(`CLICK ${Math.round(x)} ${Math.round(y)} ${button} ${clicks} ${Math.round(screenW)} ${Math.round(screenH)}`);
  }

  hide() {
    const child = this.child;
    this.child = null;
    if (!child) return;
    try { child.stdin.end(); } catch {}
    // stdin EOF makes the indicator exit by itself; kill as a backstop.
    setTimeout(() => { try { child.kill(); } catch {} }, 1500).unref();
  }
}

/**
 * Ask the human, through a native dialog the agent cannot answer, whether the agent may
 * resume. Resolves to true only on an explicit "Allow".
 */
export function askUserToResume(reason) {
  const message = `${t.resumeQuestion}\n\n${t.reasonLabel}: ${reason}`;
  return new Promise((resolve) => {
    let cmd, args, env = process.env, isAllowed;
    if (process.platform === "win32") {
      cmd = "powershell.exe";
      args = ["-NoProfile", "-NonInteractive", "-STA", "-WindowStyle", "Hidden", "-Command",
        "Add-Type -AssemblyName System.Windows.Forms; $o = New-Object System.Windows.Forms.Form -Property @{TopMost=$true}; " +
        "$r = [System.Windows.Forms.MessageBox]::Show($o, $env:CU_MSG, $env:CU_TITLE, 'YesNo', 'Warning', 'Button2'); " +
        "if ($r -eq 'Yes') { 'ALLOW' } else { 'DENY' }"];
      env = { ...process.env, CU_MSG: message, CU_TITLE: t.resumeTitle };
      isAllowed = (out, code) => code === 0 && out.includes("ALLOW");
    } else if (process.platform === "darwin") {
      cmd = "osascript";
      args = [
        "-l", "JavaScript", "-e",
        "function run(a){ const app = Application.currentApplication(); app.includeStandardAdditions = true; " +
        "try { const r = app.displayDialog(a[1], { withTitle: a[0], buttons: [a[2], a[3]], defaultButton: a[2], withIcon: 'caution', givingUpAfter: 120 }); " +
        "return (!r.gaveUp && r.buttonReturned === a[3]) ? 'ALLOW' : 'DENY'; } catch (e) { return 'DENY'; } }",
        "--", t.resumeTitle, message, t.deny, t.allow,
      ];
      isAllowed = (out, code) => code === 0 && out.trim() === "ALLOW";
    } else if (commandExists("zenity")) {
      cmd = "zenity";
      args = ["--question", "--title", t.resumeTitle, "--text", message, "--ok-label", t.allow, "--cancel-label", t.deny,
        "--timeout", "120"];
      isAllowed = (_out, code) => code === 0;
    } else if (commandExists("kdialog")) {
      cmd = "kdialog";
      args = ["--title", t.resumeTitle, "--warningyesno", message];
      isAllowed = (_out, code) => code === 0;
    } else {
      const py = ["python3", "python"].find(commandExists);
      if (!py) {
        log("no dialog tool (zenity/kdialog/python3-tk) found; cannot ask the user, so resume is denied");
        return resolve(false);
      }
      cmd = py;
      args = ["-c",
        "import os, sys, tkinter as tk; from tkinter import messagebox; " +
        "r = tk.Tk(); r.withdraw(); r.attributes('-topmost', True); " +
        "ok = messagebox.askyesno(os.environ['CU_TITLE'], os.environ['CU_MSG'], icon='warning', default='no'); " +
        "sys.stdout.write('ALLOW' if ok else 'DENY')"];
      env = { ...process.env, CU_MSG: message, CU_TITLE: t.resumeTitle };
      isAllowed = (out, code) => code === 0 && out.includes("ALLOW");
    }
    let out = "";
    const child = spawn(cmd, args, { env, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    child.stdout.on("data", (d) => (out += d.toString()));
    child.on("error", () => resolve(false));
    child.on("exit", (code) => resolve(isAllowed(out, code)));
  });
}
