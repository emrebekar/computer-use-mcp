# Persistent Windows UI Automation worker for computer-use-mcp.
# Reads one JSON request line from stdin:
#   {"sw":1024,"sh":576,"filter":"","maxNodes":80,"includeText":false}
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
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Forms;

public class AgUiTree {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();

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

  public static Dictionary<string, object> Query(int sw, int sh, string filter, int maxNodes, bool includeText) {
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
    var items = new List<string>();
    var seen = new HashSet<string>();

    var q = new Queue<Tuple<AutomationElement, int>>();
    q.Enqueue(Tuple.Create(root, 0));
    var walker = TreeWalker.ControlViewWalker;
    int visited = 0;

    while (q.Count > 0 && items.Count < limit && visited < 1200) {
      var cur = q.Dequeue();
      AutomationElement el = cur.Item1;
      int depth = cur.Item2;
      visited++;

      if (depth > 0) {
        try {
          if (!el.Current.IsOffscreen) {
            Rect r = el.Current.BoundingRectangle;
            if (!r.IsEmpty && r.Width >= 4 && r.Height >= 4 &&
                r.Right > bounds.Left && r.Left < bounds.Right &&
                r.Bottom > bounds.Top && r.Top < bounds.Bottom) {
              string rawType = el.Current.ControlType != null ? el.Current.ControlType.ProgrammaticName : "";
              string role = rawType.StartsWith("ControlType.") ? rawType.Substring(12) : rawType;
              bool keepRole = InteractiveTypes.Contains(role) || ((includeText || hasFilter) && role == "Text");
              if (keepRole) {
                string name = Clean(el.Current.Name, 64);
                string val = "";
                try {
                  object vp;
                  if (el.TryGetCurrentPattern(ValuePattern.Pattern, out vp) && vp != null) {
                    val = Clean(((ValuePattern)vp).Current.Value, 40);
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

      if (depth < 9) {
        try {
          AutomationElement child = walker.GetFirstChild(el);
          int siblingCount = 0;
          while (child != null && siblingCount < 80) {
            q.Enqueue(Tuple.Create(child, depth + 1));
            child = walker.GetNextSibling(child);
            siblingCount++;
          }
        } catch {}
      }
    }

    result["ok"] = true;
    result["window"] = winTitle;
    result["items"] = items;
    result["truncated"] = (q.Count > 0 && items.Count >= limit);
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
    $sw = if ($req.ContainsKey("sw")) { [int]$req["sw"] } else { 1024 }
    $sh = if ($req.ContainsKey("sh")) { [int]$req["sh"] } else { 640 }
    $flt = if ($req.ContainsKey("filter") -and $null -ne $req["filter"]) { [string]$req["filter"] } else { "" }
    $maxN = if ($req.ContainsKey("maxNodes")) { [int]$req["maxNodes"] } else { 80 }
    $incT = if ($req.ContainsKey("includeText")) { [bool]$req["includeText"] } else { $false }
    $res = [AgUiTree]::Query($sw, $sh, $flt, $maxN, $incT)
    [Console]::Out.WriteLine($ser.Serialize($res))
  } catch {
    $err = @{ ok = $false; error = $_.Exception.Message }
    [Console]::Out.WriteLine($ser.Serialize($err))
  }
  [Console]::Out.Flush()
}
