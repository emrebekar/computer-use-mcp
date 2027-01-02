# Persistent Windows UI Automation + window management worker for computer-use-mcp.
# Reads one JSON request line from stdin:
#   {"cmd":"ui_tree","sw":1024,"sh":576,"filter":"","maxNodes":80,"includeText":false,"scope":"all"}
#   {"cmd":"list_windows"}
#   {"cmd":"focus_window","title":"Chrome"}
# Writes one compact JSON response line to stdout and exits cleanly on stdin EOF.
$ErrorActionPreference = "Stop"
[Console]::InputEncoding  = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName WindowsBase
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Web.Extensions

Add-Type -ReferencedAssemblies UIAutomationClient, UIAutomationTypes, WindowsBase, System.Windows.Forms, System.Drawing -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Forms;

public class AgUiTree {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr hWnd, int nIndex);
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr hWnd, int dwAttribute, out int pvAttribute, int cbAttribute);

  private static bool IsAppWindow(IntPtr hWnd) {
    if (!IsWindowVisible(hWnd)) return false;
    int exStyle = GetWindowLong(hWnd, -20); // GWL_EXSTYLE
    if ((exStyle & 0x00000080) != 0) return false; // WS_EX_TOOLWINDOW
    try {
      int cloaked = 0;
      if (DwmGetWindowAttribute(hWnd, 14, out cloaked, sizeof(int)) == 0 && cloaked != 0) return false; // DWMWA_CLOAKED
    } catch {}
    return true;
  }

  private static readonly HashSet<string> InteractiveTypes = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
    "Button", "Edit", "ComboBox", "ListItem", "MenuItem", "TabItem",
    "CheckBox", "RadioButton", "Hyperlink", "TreeItem", "Slider",
    "Document", "SplitButton", "Spinner", "DataItem", "HeaderItem"
  };

  private static string Clean(string s, int max) {
    if (string.IsNullOrWhiteSpace(s)) return "";
    s = s.Replace("\r", " ").Replace("\n", " ").Replace("\t", " ").Trim();
    while (s.Contains("  ")) s = s.Replace("  ", " ");
    if (s.Length > max) s = s.Substring(0, max - 1) + "\u2026";
    return s;
  }

  private static string GetTitle(IntPtr hWnd) {
    int len = GetWindowTextLength(hWnd);
    if (len <= 0) return "";
    var sb = new StringBuilder(len + 1);
    GetWindowText(hWnd, sb, sb.Capacity);
    return Clean(sb.ToString(), 140);
  }

  private static string GetProcName(IntPtr hWnd) {
    try {
      uint pid;
      GetWindowThreadProcessId(hWnd, out pid);
      if (pid == 0) return "";
      using (var p = Process.GetProcessById((int)pid)) {
        return p.ProcessName ?? "";
      }
    } catch { return ""; }
  }

  public static Dictionary<string, object> ListWindows() {
    IntPtr fg = GetForegroundWindow();
    var list = new List<Dictionary<string, object>>();
    EnumWindows((hWnd, lParam) => {
      if (!IsAppWindow(hWnd)) return true;
      string title = GetTitle(hWnd);
      if (title.Length == 0 || title == "Program Manager") return true;
      string proc = GetProcName(hWnd);
      var entry = new Dictionary<string, object>();
      entry["title"] = title;
      entry["app"] = proc;
      entry["active"] = (hWnd == fg);
      entry["minimized"] = IsIconic(hWnd);
      list.Add(entry);
      return list.Count < 60;
    }, IntPtr.Zero);

    var res = new Dictionary<string, object>();
    res["ok"] = true;
    res["windows"] = list;
    return res;
  }

  public static Dictionary<string, object> FocusWindow(string query) {
    var res = new Dictionary<string, object>();
    string q = (query ?? "").Trim();
    if (q.Length == 0) {
      res["ok"] = false;
      res["error"] = "focus_window requires a non-empty title or app name.";
      return res;
    }

    IntPtr best = IntPtr.Zero;
    int bestScore = -1;
    string bestTitle = "";
    string bestApp = "";

    EnumWindows((hWnd, lParam) => {
      if (!IsAppWindow(hWnd)) return true;
      string title = GetTitle(hWnd);
      if (title.Length == 0 || title == "Program Manager") return true;
      string proc = GetProcName(hWnd);
      int score = -1;
      if (string.Equals(title, q, StringComparison.OrdinalIgnoreCase)) score = 4;
      else if (title.IndexOf(q, StringComparison.OrdinalIgnoreCase) >= 0) score = 3;
      else if (string.Equals(proc, q, StringComparison.OrdinalIgnoreCase)) score = 2;
      else if (proc.IndexOf(q, StringComparison.OrdinalIgnoreCase) >= 0) score = 1;
      if (score > bestScore) {
        bestScore = score;
        best = hWnd;
        bestTitle = title;
        bestApp = proc;
      }
      return true;
    }, IntPtr.Zero);

    if (best == IntPtr.Zero) {
      res["ok"] = false;
      res["error"] = "No visible window matching \"" + q + "\".";
      return res;
    }

    if (IsIconic(best)) ShowWindow(best, 9); // SW_RESTORE
    if (GetForegroundWindow() != best) {
      // Try clean focus first without sending Alt (which activates Win32 menu bars).
      BringWindowToTop(best);
      SetForegroundWindow(best);
      System.Threading.Thread.Sleep(60);
    }
    if (GetForegroundWindow() != best) {
      IntPtr fg = GetForegroundWindow();
      uint curTid = GetCurrentThreadId();
      uint fgPid, tgtPid;
      uint fgTid = fg != IntPtr.Zero ? GetWindowThreadProcessId(fg, out fgPid) : 0;
      uint tgtTid = GetWindowThreadProcessId(best, out tgtPid);
      bool attachedFg = fgTid != 0 && fgTid != curTid && AttachThreadInput(curTid, fgTid, true);
      bool attachedTgt = tgtTid != 0 && tgtTid != curTid && tgtTid != fgTid && AttachThreadInput(curTid, tgtTid, true);
      try {
        keybd_event(0x12, 0, 0, UIntPtr.Zero);
        keybd_event(0x12, 0, 2, UIntPtr.Zero);
        BringWindowToTop(best);
        SetForegroundWindow(best);
      } finally {
        if (attachedTgt) AttachThreadInput(curTid, tgtTid, false);
        if (attachedFg) AttachThreadInput(curTid, fgTid, false);
      }
      System.Threading.Thread.Sleep(120);
    }

    res["ok"] = true;
    res["title"] = bestTitle;
    res["app"] = bestApp;
    res["focused"] = (GetForegroundWindow() == best);
    return res;
  }

  private static AutomationElement FindBestDocument(AutomationElement root, System.Drawing.Rectangle bounds, TreeWalker walker) {
    AutomationElement best = null;
    double bestArea = 0;
    var q = new Queue<Tuple<AutomationElement, int>>();
    q.Enqueue(Tuple.Create(root, 0));
    int visited = 0;
    while (q.Count > 0 && visited < 700) {
      var cur = q.Dequeue();
      AutomationElement el = cur.Item1;
      int depth = cur.Item2;
      visited++;
      if (depth > 0) {
        try {
          string rawType = el.Current.ControlType != null ? el.Current.ControlType.ProgrammaticName : "";
          if (rawType == "ControlType.Document") {
            if (!el.Current.IsOffscreen) {
              Rect r = el.Current.BoundingRectangle;
              if (!r.IsEmpty && r.Width >= 50 && r.Height >= 50 &&
                  r.Right > bounds.Left && r.Left < bounds.Right &&
                  r.Bottom > bounds.Top && r.Top < bounds.Bottom) {
                double area = r.Width * r.Height;
                if (area > bestArea) {
                  bestArea = area;
                  best = el;
                }
              }
            }
            continue; // Never descend into any Document (visible or hidden tab) while locating top-level Documents.
          }
        } catch {}
      }
      if (depth < 16) {
        try {
          AutomationElement child = walker.GetFirstChild(el);
          int siblingCount = 0;
          while (child != null && siblingCount < 60) {
            q.Enqueue(Tuple.Create(child, depth + 1));
            child = walker.GetNextSibling(child);
            siblingCount++;
          }
        } catch {}
      }
    }
    return best;
  }

  public static Dictionary<string, object> Query(int sw, int sh, string filter, int maxNodes, bool includeText, string scope) {
    var result = new Dictionary<string, object>();
    IntPtr hwnd = GetForegroundWindow();
    if (hwnd == IntPtr.Zero) {
      result["ok"] = false;
      result["error"] = "No foreground window found.";
      return result;
    }
    var bounds = Screen.PrimaryScreen.Bounds;
    double scaleX = (double)sw / Math.Max(1, bounds.Width);
    double scaleY = (double)sh / Math.Max(1, bounds.Height);
    string flt = (filter ?? "").Trim();
    bool hasFilter = flt.Length > 0;
    int limit = Math.Max(1, Math.Min(150, maxNodes));
    bool pageOnly = string.Equals(scope, "page", StringComparison.OrdinalIgnoreCase);

    AutomationElement root;
    try {
      root = AutomationElement.FromHandle(hwnd);
    } catch (Exception ex) {
      result["ok"] = false;
      result["error"] = ex.Message;
      return result;
    }

    string winTitle = "";
    try { winTitle = Clean(root.Current.Name, 120); } catch {}
    var walker = TreeWalker.ControlViewWalker;
    AutomationElement startNode = root;
    bool startedInDoc = false;
    if (pageOnly) {
      AutomationElement doc = FindBestDocument(root, bounds, walker);
      if (doc != null) {
        startNode = doc;
        startedInDoc = true;
      }
    }

    var items = new List<string>();
    var seen = new HashSet<string>();

    // Tuple: (element, depth, insideDocument)
    var q = new Queue<Tuple<AutomationElement, int, bool>>();
    q.Enqueue(Tuple.Create(startNode, 0, startedInDoc));
    int visited = 0;

    while (q.Count > 0 && items.Count < limit && visited < 3500) {
      var cur = q.Dequeue();
      AutomationElement el = cur.Item1;
      int depth = cur.Item2;
      bool inDoc = cur.Item3;
      visited++;

      bool enteredDoc = false;
      if (depth > 0) {
        try {
          if (!el.Current.IsOffscreen) {
            Rect r = el.Current.BoundingRectangle;
            if (!r.IsEmpty && r.Width >= 4 && r.Height >= 4 &&
                r.Right > bounds.Left && r.Left < bounds.Right &&
                r.Bottom > bounds.Top && r.Top < bounds.Bottom) {
              string rawType = el.Current.ControlType != null ? el.Current.ControlType.ProgrammaticName : "";
              string role = rawType.StartsWith("ControlType.") ? rawType.Substring(12) : rawType;
              if (role == "Document" && !inDoc) {
                enteredDoc = true;
                inDoc = true;
              }
              bool emitRole = InteractiveTypes.Contains(role) || ((includeText || hasFilter) && role == "Text");
              if (startedInDoc && role == "Document") emitRole = false;
              if (emitRole) {
                string name = Clean(el.Current.Name, 64);
                string val = "";
                try {
                  if (!el.Current.IsPassword) {
                    object vp;
                    if (el.TryGetCurrentPattern(ValuePattern.Pattern, out vp) && vp != null) {
                      val = Clean(((ValuePattern)vp).Current.Value, 40);
                    }
                  }
                } catch {}
                string label = name;
                if (val.Length > 0 && !string.Equals(val, name, StringComparison.OrdinalIgnoreCase)) {
                  label = label.Length > 0 ? (label + " = " + val) : val;
                }
                if (label.Length > 0 || role == "Edit" || role == "ComboBox") {
                  bool match = !hasFilter ||
                    label.IndexOf(flt, StringComparison.OrdinalIgnoreCase) >= 0 ||
                    role.IndexOf(flt, StringComparison.OrdinalIgnoreCase) >= 0;
                  if (match) {
                    int cx = (int)Math.Round(((r.Left + r.Width * 0.5) - bounds.Left) * scaleX);
                    int cy = (int)Math.Round(((r.Top + r.Height * 0.5) - bounds.Top) * scaleY);
                    if (cx >= 0 && cy >= 0 && cx < sw && cy < sh) {
                      string line = "[" + role + "] \"" + label + "\" (" + cx + ", " + cy + ")";
                      if (seen.Add(line)) items.Add(line);
                    }
                  }
                }
              }
            }
          }
        } catch {}
      }

      // Reset depth budget once when piercing into a browser/Electron Document so web DOM controls are reached.
      int nextDepth = enteredDoc ? 1 : (depth + 1);
      int maxDepth = inDoc ? 14 : 11;
      if (nextDepth <= maxDepth) {
        try {
          AutomationElement child = walker.GetFirstChild(el);
          int siblingCount = 0;
          while (child != null && siblingCount < 100) {
            q.Enqueue(Tuple.Create(child, nextDepth, inDoc));
            child = walker.GetNextSibling(child);
            siblingCount++;
          }
        } catch {}
      }
    }

    result["ok"] = true;
    result["window"] = winTitle;
    result["scope"] = startedInDoc ? "page" : "all";
    result["items"] = items;
    result["truncated"] = (q.Count > 0 && (items.Count >= limit || visited >= 3500));
    return result;
  }
}
"@

[AgUiTree]::SetProcessDPIAware() | Out-Null
$ser = New-Object System.Web.Script.Serialization.JavaScriptSerializer
$ser.MaxJsonLength = 4194304

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if ([string]::IsNullOrWhiteSpace($line)) { continue }
  try {
    $req = $ser.DeserializeObject($line)
    $reqId = if ($req.ContainsKey("id")) { $req["id"] } else { $null }
    $cmd = if ($req.ContainsKey("cmd") -and $null -ne $req["cmd"]) { [string]$req["cmd"] } else { "ui_tree" }
    if ($cmd -eq "list_windows") {
      $res = [AgUiTree]::ListWindows()
    } elseif ($cmd -eq "focus_window") {
      $title = if ($req.ContainsKey("title") -and $null -ne $req["title"]) { [string]$req["title"] } else { "" }
      $res = [AgUiTree]::FocusWindow($title)
    } else {
      $sw = if ($req.ContainsKey("sw")) { [int]$req["sw"] } else { 1024 }
      $sh = if ($req.ContainsKey("sh")) { [int]$req["sh"] } else { 640 }
      $flt = if ($req.ContainsKey("filter") -and $null -ne $req["filter"]) { [string]$req["filter"] } else { "" }
      $maxN = if ($req.ContainsKey("maxNodes")) { [int]$req["maxNodes"] } else { 80 }
      $incT = if ($req.ContainsKey("includeText")) { [bool]$req["includeText"] } else { $false }
      $scope = if ($req.ContainsKey("scope") -and $null -ne $req["scope"]) { [string]$req["scope"] } else { "all" }
      $res = [AgUiTree]::Query($sw, $sh, $flt, $maxN, $incT, $scope)
    }
    if ($null -ne $reqId) { $res["id"] = $reqId }
    [Console]::Out.WriteLine($ser.Serialize($res))
  } catch {
    $err = @{ ok = $false; error = $_.Exception.Message }
    [Console]::Out.WriteLine($ser.Serialize($err))
  }
  [Console]::Out.Flush()
}
