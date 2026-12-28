# Computer-use indicator for Windows.
# Shows a thin equal-edge green click-through frame, a floating rounded pill banner
# (pulsing live dot, elapsed timer, action count, Stop button), a sleek click-through
# bottom-right live action HUD card, and a tray icon.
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
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Collections.Concurrent;
using System.Windows.Forms;
using System.Runtime.InteropServices;

public class AgOverlay : Form {
  public bool ClickThrough;
  public AgOverlay() { this.DoubleBuffered = true; }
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

  public static GraphicsPath RoundedRect(Rectangle r, int radius) {
    var p = new GraphicsPath();
    int d = Math.Max(2, radius * 2);
    p.AddArc(r.X, r.Y, d, d, 180, 90);
    p.AddArc(r.Right - d, r.Y, d, d, 270, 90);
    p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
    p.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
    p.CloseFigure();
    return p;
  }

  public static void ApplyRoundRegion(Control c, int radius) {
    using (var path = RoundedRect(new Rectangle(0, 0, c.Width, c.Height), radius)) {
      c.Region = new Region(path);
    }
  }
}
"@

[AgOverlay]::SetProcessDPIAware() | Out-Null

$hudTitleText = if ($env:CU_HUD_TITLE) { $env:CU_HUD_TITLE } else { "LIVE ACTIONS" }
$failsafeText = if ($env:CU_FAILSAFE) { $env:CU_FAILSAFE } else { "Corner (0,0) to stop" }
$actionsUnit  = if ($env:CU_ACTIONS_UNIT) { $env:CU_ACTIONS_UNIT } else { "actions" }

$green       = [System.Drawing.Color]::FromArgb(255, 34, 197, 94)
$greenSoft   = [System.Drawing.Color]::FromArgb(255, 74, 222, 128)
$greenDim    = [System.Drawing.Color]::FromArgb(255, 22, 101, 52)
$borderCol   = [System.Drawing.Color]::FromArgb(255, 34, 84, 56)
$stopRed     = [System.Drawing.Color]::FromArgb(255, 220, 38, 38)
$stopHover   = [System.Drawing.Color]::FromArgb(255, 239, 68, 68)
$bgDark      = [System.Drawing.Color]::FromArgb(255, 18, 18, 22)
$dividerCol  = [System.Drawing.Color]::FromArgb(255, 39, 39, 46)
$textBright  = [System.Drawing.Color]::FromArgb(255, 244, 253, 247)
$textMuted   = [System.Drawing.Color]::FromArgb(255, 161, 161, 170)
$textDim     = [System.Drawing.Color]::FromArgb(255, 113, 113, 122)

$screenBounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$workArea     = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$g = [System.Drawing.Graphics]::FromHwnd([IntPtr]::Zero)
$scale = $g.DpiX / 96.0
$g.Dispose()
$thick = [int][Math]::Max(2, [Math]::Round(2 * $scale))

# 1. Single full-screen click-through overlay clipped to a hollow frame (equal 4 edges).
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

$script:startTime   = [DateTime]::UtcNow
$script:actionCount = 0
$script:pulsePhase  = $true

# 2. Sleek floating rounded pill banner (top-center, detached below top border).
$bannerForm = New-Object AgOverlay
$bannerForm.FormBorderStyle = "None"
$bannerForm.ShowInTaskbar = $false
$bannerForm.StartPosition = "Manual"
$bannerForm.BackColor = $bgDark
$bannerForm.Opacity = 0.93
$bannerForm.TopMost = $true

$fontMain  = New-Object System.Drawing.Font("Segoe UI Semibold", 9.2, [System.Drawing.FontStyle]::Regular)
$fontMeta  = New-Object System.Drawing.Font("Consolas", 8.5, [System.Drawing.FontStyle]::Regular)
$fontBtn   = New-Object System.Drawing.Font("Segoe UI", 8.8, [System.Drawing.FontStyle]::Bold)

$button = New-Object System.Windows.Forms.Button
$button.Text = [char]0x25A0 + " " + $StopLabel
$button.Font = $fontBtn
$button.FlatStyle = "Flat"
$button.BackColor = $stopRed
$button.ForeColor = [System.Drawing.Color]::White
$button.FlatAppearance.BorderSize = 0
$button.FlatAppearance.MouseOverBackColor = $stopHover
$button.Cursor = [System.Windows.Forms.Cursors]::Hand
$button.TabStop = $false
$button.Add_Click({ Send-Stop })
$bannerForm.Controls.Add($button)

$btnSz = [System.Windows.Forms.TextRenderer]::MeasureText($button.Text, $fontBtn)
$btnW  = $btnSz.Width + [int](18 * $scale)
$btnH  = [int](26 * $scale)
$mainSz = [System.Windows.Forms.TextRenderer]::MeasureText($BannerText, $fontMain)
$metaSample = "00:00  " + [char]0x00B7 + "  99 " + $actionsUnit
$metaSz = [System.Windows.Forms.TextRenderer]::MeasureText($metaSample, $fontMeta)

$bPadX = [int](14 * $scale)
$dotSpace = [int](18 * $scale)
$gap = [int](12 * $scale)
$bannerH = [int](38 * $scale)
$bannerW = $bPadX + $dotSpace + $mainSz.Width + $gap + $metaSz.Width + $gap + $btnW + [int](8 * $scale)
$pillRadius = [int]($bannerH / 2)

$bannerForm.Bounds = New-Object System.Drawing.Rectangle(
  ($b.X + [int](($b.Width - $bannerW) / 2)),
  ($b.Y + $thick + [int](10 * $scale)),
  $bannerW, $bannerH
)
$button.Bounds = New-Object System.Drawing.Rectangle(
  ($bannerW - $btnW - [int](6 * $scale)),
  [int](($bannerH - $btnH) / 2),
  $btnW, $btnH
)
[AgOverlay]::ApplyRoundRegion($bannerForm, $pillRadius)
[AgOverlay]::ApplyRoundRegion($button, [int]($btnH / 2))

$bannerForm.Add_Paint({
  param($sender, $e)
  $gr = $e.Graphics
  $gr.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $gr.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::ClearTypeGridFit

  # Subtle 1px emerald pill outline.
  $rect = New-Object System.Drawing.Rectangle(0, 0, ($sender.Width - 1), ($sender.Height - 1))
  $path = [AgOverlay]::RoundedRect($rect, $pillRadius)
  $pen  = New-Object System.Drawing.Pen($borderCol, [float][Math]::Max(1, [Math]::Round(1.2 * $scale)))
  $gr.DrawPath($pen, $path)
  $pen.Dispose(); $path.Dispose()

  # Pulsing live green dot with soft halo.
  $dotD = [int](8 * $scale)
  $dotX = $bPadX
  $dotY = [int](($sender.Height - $dotD) / 2)
  if ($script:pulsePhase) {
    $haloBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(70, 34, 197, 94))
    $gr.FillEllipse($haloBrush, ($dotX - [int](3 * $scale)), ($dotY - [int](3 * $scale)), ($dotD + [int](6 * $scale)), ($dotD + [int](6 * $scale)))
    $haloBrush.Dispose()
  }
  $dotBrush = New-Object System.Drawing.SolidBrush($(if ($script:pulsePhase) { $green } else { $greenSoft }))
  $gr.FillEllipse($dotBrush, $dotX, $dotY, $dotD, $dotD)
  $dotBrush.Dispose()

  # Main title text.
  $tx = $bPadX + $dotSpace
  $ty = [int](($sender.Height - $mainSz.Height) / 2)
  $mainBrush = New-Object System.Drawing.SolidBrush($textBright)
  $gr.DrawString($BannerText, $fontMain, $mainBrush, $tx, $ty)
  $mainBrush.Dispose()

  # Vertical subtle separator + live elapsed timer & action count.
  $sepX = $tx + $mainSz.Width + [int]($gap / 2)
  $sepPen = New-Object System.Drawing.Pen($dividerCol, 1)
  $gr.DrawLine($sepPen, $sepX, [int](9 * $scale), $sepX, ($sender.Height - [int](9 * $scale)))
  $sepPen.Dispose()

  $elapsed = [DateTime]::UtcNow - $script:startTime
  $timeStr = "{0:00}:{1:00}" -f [int]$elapsed.TotalMinutes, $elapsed.Seconds
  $metaStr = "$timeStr  " + [char]0x00B7 + "  $($script:actionCount) $actionsUnit"
  $metaBrush = New-Object System.Drawing.SolidBrush($textMuted)
  $my = [int](($sender.Height - $metaSz.Height) / 2) + 1
  $gr.DrawString($metaStr, $fontMeta, $metaBrush, ($sepX + [int]($gap / 2)), $my)
  $metaBrush.Dispose()
})

# 3. Sleek click-through bottom-right live action HUD card (header + divider + graded feed).
$hudW        = [int](350 * $scale)
$hudRadius   = [int](10 * $scale)
$hudPadX     = [int](12 * $scale)
$hudHeaderH  = [int](26 * $scale)
$hudRowH     = [int](21 * $scale)
$hudMaxLines = 5
$hudEntries  = New-Object System.Collections.Generic.List[object]

$hudFontHdr  = New-Object System.Drawing.Font("Segoe UI", 7.5, [System.Drawing.FontStyle]::Bold)
$hudFontHint = New-Object System.Drawing.Font("Segoe UI", 7.3, [System.Drawing.FontStyle]::Regular)
$hudFontTime = New-Object System.Drawing.Font("Consolas", 8.0, [System.Drawing.FontStyle]::Regular)
$hudFontRow  = New-Object System.Drawing.Font("Segoe UI", 8.6, [System.Drawing.FontStyle]::Regular)
$hudFontAct  = New-Object System.Drawing.Font("Segoe UI Semibold", 8.8, [System.Drawing.FontStyle]::Regular)

$hudForm = New-Object AgOverlay
$hudForm.ClickThrough = $true
$hudForm.FormBorderStyle = "None"
$hudForm.ShowInTaskbar = $false
$hudForm.StartPosition = "Manual"
$hudForm.BackColor = $bgDark
$hudForm.Opacity = 0.88
$hudForm.TopMost = $true
$script:hudShown = $false

$hudForm.Add_Paint({
  param($sender, $e)
  $gr = $e.Graphics
  $gr.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $gr.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::ClearTypeGridFit

  # Left 3px emerald accent stripe clipped inside rounded card.
  $accentW = [int](3 * $scale)
  $accentBrush = New-Object System.Drawing.SolidBrush($green)
  $gr.FillRectangle($accentBrush, 0, 0, $accentW, $sender.Height)
  $accentBrush.Dispose()

  # Header row: LIVE ACTIONS (left) + fail-safe hint (right).
  $hdrBrush = New-Object System.Drawing.SolidBrush($greenSoft)
  $gr.DrawString($hudTitleText, $hudFontHdr, $hdrBrush, ($hudPadX + $accentW), [int](7 * $scale))
  $hdrBrush.Dispose()

  $hintSz = [System.Windows.Forms.TextRenderer]::MeasureText($failsafeText, $hudFontHint)
  $hintBrush = New-Object System.Drawing.SolidBrush($textDim)
  $gr.DrawString($failsafeText, $hudFontHint, $hintBrush, ($sender.Width - $hintSz.Width - [int](6 * $scale)), [int](7 * $scale))
  $hintBrush.Dispose()

  # Subtle divider line.
  $divPen = New-Object System.Drawing.Pen($dividerCol, 1)
  $gr.DrawLine($divPen, ($hudPadX + $accentW), $hudHeaderH, ($sender.Width - $hudPadX), $hudHeaderH)
  $divPen.Dispose()

  # Flowing action rows: older muted, latest highlighted in bright mint with emerald chevron.
  $sf = New-Object System.Drawing.StringFormat
  $sf.Trimming = [System.Drawing.StringTrimming]::EllipsisCharacter
  $sf.FormatFlags = [System.Drawing.StringFormatFlags]::NoWrap

  $timeW = [int](42 * $scale)
  $chevW = [int](14 * $scale)
  $y = $hudHeaderH + [int](6 * $scale)
  $count = $hudEntries.Count
  for ($i = 0; $i -lt $count; $i++) {
    $entry = $hudEntries[$i]
    $isLatest = ($i -eq ($count - 1))
    $x = $hudPadX + $accentW

    $tBrush = New-Object System.Drawing.SolidBrush($(if ($isLatest) { $greenSoft } else { $textDim }))
    $gr.DrawString($entry.Time, $hudFontTime, $tBrush, $x, ($y + [int](2 * $scale)))
    $tBrush.Dispose()

    $cBrush = New-Object System.Drawing.SolidBrush($(if ($isLatest) { $green } else { $textDim }))
    $chev = if ($isLatest) { [char]0x25B8 } else { [char]0x203A }
    $gr.DrawString($chev, $hudFontRow, $cBrush, ($x + $timeW), $y)
    $cBrush.Dispose()

    $rBrush = New-Object System.Drawing.SolidBrush($(if ($isLatest) { $textBright } else { $textMuted }))
    $rFont  = if ($isLatest) { $hudFontAct } else { $hudFontRow }
    $textRect = New-Object System.Drawing.RectangleF(
      ($x + $timeW + $chevW), $y,
      ($sender.Width - ($x + $timeW + $chevW) - $hudPadX), $hudRowH
    )
    $gr.DrawString($entry.Text, $rFont, $rBrush, $textRect, $sf)
    $rBrush.Dispose()
    $y += $hudRowH
  }
  $sf.Dispose()

  # Subtle 1px outer border.
  $rect = New-Object System.Drawing.Rectangle(0, 0, ($sender.Width - 1), ($sender.Height - 1))
  $path = [AgOverlay]::RoundedRect($rect, $hudRadius)
  $pen  = New-Object System.Drawing.Pen($borderCol, 1)
  $gr.DrawPath($pen, $path)
  $pen.Dispose(); $path.Dispose()
})

function Update-Hud {
  $rows = [Math]::Max(1, $hudEntries.Count)
  $hh = $hudHeaderH + ($rows * $hudRowH) + [int](14 * $scale)
  $margin = [int](14 * $scale)
  $hudForm.Bounds = New-Object System.Drawing.Rectangle(
    ($workArea.Right - $hudW - $margin),
    ($workArea.Bottom - $hh - $margin),
    $hudW, $hh
  )
  [AgOverlay]::ApplyRoundRegion($hudForm, $hudRadius)
  if (-not $script:hudShown) {
    $hudForm.Show()
    $script:hudShown = $true
  }
  $hudForm.Invalidate()
}

# 4. Tray icon + balloon so the user notices even if the banner is covered.
$tray = New-Object System.Windows.Forms.NotifyIcon
$tray.Icon = [System.Drawing.SystemIcons]::Information
$tray.Text = $BannerText.Substring(0, [Math]::Min(63, $BannerText.Length))
$menu = New-Object System.Windows.Forms.ContextMenuStrip
$menu.Items.Add($StopLabel, $null, { Send-Stop }) | Out-Null
$tray.ContextMenuStrip = $menu
$tray.Add_DoubleClick({ Send-Stop })
$tray.Visible = $true
$tray.ShowBalloonTip(5000, $NotifyTitle, $NotifyText, [System.Windows.Forms.ToolTipIcon]::Info)

# 5. Poll stdin logs, animate pulse/timer, and exit cleanly on stdin EOF.
[AgOverlay]::WatchStdin()
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 150
$tickCount = 0
$timer.Add_Tick({
  if ([AgOverlay]::StdinClosed) { [System.Windows.Forms.Application]::Exit(); return }
  $changed = $false
  $msg = $null
  while ([AgOverlay]::Logs.TryDequeue([ref]$msg)) {
    $script:actionCount++
    $el = [DateTime]::UtcNow - $script:startTime
    $ts = "{0:00}:{1:00}" -f [int]$el.TotalMinutes, $el.Seconds
    $hudEntries.Add([pscustomobject]@{ Time = $ts; Text = $msg })
    while ($hudEntries.Count -gt $hudMaxLines) { $hudEntries.RemoveAt(0) }
    $changed = $true
  }
  if ($changed) {
    Update-Hud
    $bannerForm.Invalidate()
  }
  $script:tickCount++
  if ($script:tickCount % 4 -eq 0) {
    $script:pulsePhase = -not $script:pulsePhase
    $bannerForm.Invalidate()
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
