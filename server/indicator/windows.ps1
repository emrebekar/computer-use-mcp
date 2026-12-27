# Computer-use indicator for Windows.
# Shows a thin green click-through frame around the primary screen, a small banner with a
# Stop button, a click-through floating text widget streaming live actions, and a tray icon.
# Reads "LOG <text>" lines from stdin; prints "STOP" to stdout when the user asks to stop.
# Exits when stdin closes (the MCP server went away).
param(
  [string]$BannerText = "AI Agent is controlling your screen",
  [string]$StopLabel = "Stop",
  [string]$NotifyTitle = "Computer use",
  [string]$NotifyText = "The AI agent started controlling your screen."
)
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing -TypeDefinition @"
using System;
using System.IO;
using System.Text;
using System.Collections.Concurrent;
using System.Windows.Forms;
using System.Runtime.InteropServices;
public class AgOverlay : Form {
  public bool ClickThrough;
  protected override bool ShowWithoutActivation { get { return true; } }
  protected override CreateParams CreateParams {
    get {
      CreateParams cp = base.CreateParams;
      cp.ExStyle |= 0x00000008 | 0x08000000 | 0x00000080; // TOPMOST | NOACTIVATE | TOOLWINDOW
      if (ClickThrough) cp.ExStyle |= 0x00080000 | 0x00000020; // LAYERED | TRANSPARENT
      return cp;
    }
  }
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  public static volatile bool StdinClosed;
  public static ConcurrentQueue<string> Logs = new ConcurrentQueue<string>();
  public static void WatchStdin() {
    var t = new System.Threading.Thread(() => {
      try {
        using (var reader = new StreamReader(Console.OpenStandardInput(), Encoding.UTF8)) {
          string line;
          while ((line = reader.ReadLine()) != null) {
            if (line.StartsWith("LOG ")) Logs.Enqueue(line.Substring(4));
          }
        }
      } catch { }
      StdinClosed = true;
    });
    t.IsBackground = true;
    t.Start();
  }
}
"@

[AgOverlay]::SetProcessDPIAware() | Out-Null

$green = [System.Drawing.Color]::FromArgb(255, 34, 197, 94)
$stopRed = [System.Drawing.Color]::FromArgb(255, 239, 68, 68)
$dark = [System.Drawing.Color]::FromArgb(255, 24, 24, 27)
$screenBounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$workArea = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$g = [System.Drawing.Graphics]::FromHwnd([IntPtr]::Zero)
$scale = $g.DpiX / 96.0
$g.Dispose()
$thick = [int][Math]::Max(2, [Math]::Round(2 * $scale))

# Single full-screen click-through overlay clipped to a hollow frame so all 4 edges have
# identical pixel thickness (Win32 clamps narrow separate windows to a minimum width).
$b = $screenBounds
$frameForm = New-Object AgOverlay
$frameForm.ClickThrough = $true
$frameForm.FormBorderStyle = "None"
$frameForm.ShowInTaskbar = $false
$frameForm.StartPosition = "Manual"
$frameForm.BackColor = $green
$frameForm.Opacity = 0.85
$frameForm.TopMost = $true
$frameForm.Bounds = $b
$rgn = New-Object System.Drawing.Region((New-Object System.Drawing.Rectangle(0, 0, $b.Width, $b.Height)))
$rgn.Exclude((New-Object System.Drawing.Rectangle($thick, $thick, ($b.Width - 2 * $thick), ($b.Height - 2 * $thick))))
$frameForm.Region = $rgn

$script:stopped = $false
function Send-Stop {
  if ($script:stopped) { return }
  $script:stopped = $true
  [Console]::Out.WriteLine("STOP")
  [Console]::Out.Flush()
}

# Banner with the Stop button, top-center.
$bannerForm = New-Object AgOverlay
$bannerForm.FormBorderStyle = "None"
$bannerForm.ShowInTaskbar = $false
$bannerForm.StartPosition = "Manual"
$bannerForm.BackColor = $dark
$bannerForm.TopMost = $true
$font = New-Object System.Drawing.Font("Segoe UI", 9.5, [System.Drawing.FontStyle]::Bold)

$label = New-Object System.Windows.Forms.Label
$label.UseMnemonic = $false
$label.Text = [char]0x25CF + "  " + $BannerText
$label.ForeColor = $green
$label.Font = $font
$label.AutoSize = $true

$button = New-Object System.Windows.Forms.Button
$button.Text = $StopLabel
$button.Font = $font
$button.FlatStyle = "Flat"
$button.BackColor = $stopRed
$button.ForeColor = [System.Drawing.Color]::White
$button.FlatAppearance.BorderSize = 0
$button.AutoSize = $true
$button.AutoSizeMode = "GrowAndShrink"
$button.Padding = New-Object System.Windows.Forms.Padding([int](6 * $scale), 0, [int](6 * $scale), 0)
$button.Add_Click({ Send-Stop })

$bannerForm.Controls.Add($label)
$bannerForm.Controls.Add($button)
$pad = [int](8 * $scale)
$label.PerformLayout(); $button.PerformLayout()
$h = [Math]::Max($label.PreferredSize.Height, $button.PreferredSize.Height) + $pad
$w = $label.PreferredSize.Width + $button.PreferredSize.Width + 3 * $pad
$label.Location = New-Object System.Drawing.Point($pad, [int](($h - $label.PreferredSize.Height) / 2))
$button.Location = New-Object System.Drawing.Point(($label.PreferredSize.Width + 2 * $pad), [int](($h - $button.PreferredSize.Height) / 2))
$bannerForm.Bounds = New-Object System.Drawing.Rectangle(($b.X + [int](($b.Width - $w) / 2)), ($b.Y + $thick), $w, $h)

# Compact click-through floating widget streaming live actions (bottom-right above taskbar).
$hudW = [int](300 * $scale)
$hudPad = [int](8 * $scale)
$hudMaxLines = 5
$hudLines = New-Object System.Collections.Generic.List[string]
$hudForm = New-Object AgOverlay
$hudForm.ClickThrough = $true
$hudForm.FormBorderStyle = "None"
$hudForm.ShowInTaskbar = $false
$hudForm.StartPosition = "Manual"
$hudForm.BackColor = $dark
$hudForm.Opacity = 0.80
$hudForm.TopMost = $true

$hudFont = New-Object System.Drawing.Font("Consolas", 8.5, [System.Drawing.FontStyle]::Regular)
$hudLabel = New-Object System.Windows.Forms.Label
$hudLabel.UseMnemonic = $false
$hudLabel.ForeColor = [System.Drawing.Color]::FromArgb(255, 220, 252, 231)
$hudLabel.Font = $hudFont
$hudLabel.Location = New-Object System.Drawing.Point($hudPad, $hudPad)
$hudLabel.MaximumSize = New-Object System.Drawing.Size(($hudW - 2 * $hudPad), 0)
$hudLabel.AutoSize = $true
$hudForm.Controls.Add($hudLabel)
$hudShown = $false

function Update-Hud {
  $hudLabel.Text = ($hudLines | ForEach-Object { [char]0x203A + " " + $_ }) -join [Environment]::NewLine
  $hudLabel.PerformLayout()
  $hh = $hudLabel.PreferredSize.Height + 2 * $hudPad
  $margin = [int](14 * $scale)
  $hudForm.Bounds = New-Object System.Drawing.Rectangle(($workArea.Right - $hudW - $margin), ($workArea.Bottom - $hh - $margin), $hudW, $hh)
  if (-not $script:hudShown) {
    $hudForm.Show()
    $script:hudShown = $true
  }
}

# Tray icon + balloon so the user notices even if the banner is covered.
$tray = New-Object System.Windows.Forms.NotifyIcon
$tray.Icon = [System.Drawing.SystemIcons]::Information
$tray.Text = $BannerText.Substring(0, [Math]::Min(63, $BannerText.Length))
$menu = New-Object System.Windows.Forms.ContextMenuStrip
$menu.Items.Add($StopLabel, $null, { Send-Stop }) | Out-Null
$tray.ContextMenuStrip = $menu
$tray.Add_DoubleClick({ Send-Stop })
$tray.Visible = $true
$tray.ShowBalloonTip(6000, $NotifyTitle, $NotifyText, [System.Windows.Forms.ToolTipIcon]::Info)

# Poll stdin logs and exit when stdin reaches EOF (parent closed the pipe or died).
[AgOverlay]::WatchStdin()
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 150
$tickCount = 0
$timer.Add_Tick({
  if ([AgOverlay]::StdinClosed) { [System.Windows.Forms.Application]::Exit(); return }
  $changed = $false
  $msg = $null
  while ([AgOverlay]::Logs.TryDequeue([ref]$msg)) {
    $hudLines.Add($msg)
    while ($hudLines.Count -gt $hudMaxLines) { $hudLines.RemoveAt(0) }
    $changed = $true
  }
  if ($changed) { Update-Hud }
  $script:tickCount++
  if ($script:tickCount % 4 -eq 0) {
    # Re-assert z-order; other topmost windows can cover us.
    $frameForm.TopMost = $true
    $bannerForm.TopMost = $true
    if ($script:hudShown) { $hudForm.TopMost = $true }
  }
})
$timer.Start()

$frameForm.Show()
$bannerForm.Show()
try {
  [System.Windows.Forms.Application]::Run()
} finally {
  $timer.Stop()
  $tray.Visible = $false
  $tray.Dispose()
}
