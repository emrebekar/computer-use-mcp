# Computer-use indicator for Windows.
# Shows a thin equal-edge green click-through frame, a floating rounded pill banner
# (pulsing live dot, elapsed timer, action count, Stop button), a colored live cursor
# glow with expanding/fading click ripples, a polished anti-aliased bottom-right live
# action HUD card, and a tray icon.
# Reads "LOG <text>", "MOVE <x1> <y1> <x2> <y2> <sw> <sh>", and
# "CLICK <x> <y> <button> <clicks> <sw> <sh>" lines from stdin; prints "STOP" to stdout
# when the user asks to stop. Exits when stdin closes (the MCP server went away).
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
using System.Drawing.Text;
using System.Drawing.Imaging;
using System.Drawing.Drawing2D;
using System.Globalization;
using System.Collections.Generic;
using System.Collections.Concurrent;
using System.Windows.Forms;
using System.Runtime.InteropServices;

public class AgLayered {
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int x; public int y; }
  [StructLayout(LayoutKind.Sequential)] public struct SIZE { public int cx; public int cy; }
  [StructLayout(LayoutKind.Sequential, Pack = 1)] public struct BLENDFUNCTION {
    public byte BlendOp; public byte BlendFlags; public byte SourceConstantAlpha; public byte AlphaFormat;
  }
  [DllImport("user32.dll", SetLastError = true)]
  public static extern bool UpdateLayeredWindow(IntPtr hwnd, IntPtr hdcDst, ref POINT pptDst, ref SIZE psize,
    IntPtr hdcSrc, ref POINT pptSrc, int crKey, ref BLENDFUNCTION pblend, int dwFlags);
  [DllImport("user32.dll")] public static extern IntPtr GetDC(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern int ReleaseDC(IntPtr hWnd, IntPtr hDC);
  [DllImport("gdi32.dll")] public static extern IntPtr CreateCompatibleDC(IntPtr hDC);
  [DllImport("gdi32.dll")] public static extern bool DeleteDC(IntPtr hdc);
  [DllImport("gdi32.dll")] public static extern IntPtr SelectObject(IntPtr hDC, IntPtr hObject);
  [DllImport("gdi32.dll")] public static extern bool DeleteObject(IntPtr hObject);

  public static void Push(IntPtr hwnd, Bitmap bmp, int x, int y) {
    IntPtr screenDc = GetDC(IntPtr.Zero);
    IntPtr memDc = CreateCompatibleDC(screenDc);
    IntPtr hBitmap = IntPtr.Zero;
    IntPtr oldBitmap = IntPtr.Zero;
    try {
      hBitmap = bmp.GetHbitmap(Color.FromArgb(0));
      oldBitmap = SelectObject(memDc, hBitmap);
      POINT topPos = new POINT { x = x, y = y };
      SIZE size = new SIZE { cx = bmp.Width, cy = bmp.Height };
      POINT srcPos = new POINT { x = 0, y = 0 };
      BLENDFUNCTION blend = new BLENDFUNCTION {
        BlendOp = 0, BlendFlags = 0, SourceConstantAlpha = 255, AlphaFormat = 1
      };
      UpdateLayeredWindow(hwnd, screenDc, ref topPos, ref size, memDc, ref srcPos, 0, ref blend, 2);
    } finally {
      if (oldBitmap != IntPtr.Zero) SelectObject(memDc, oldBitmap);
      if (hBitmap != IntPtr.Zero) DeleteObject(hBitmap);
      DeleteDC(memDc);
      ReleaseDC(IntPtr.Zero, screenDc);
    }
  }
}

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
  public static ConcurrentQueue<string> FxEvents = new ConcurrentQueue<string>();

  public static void WatchStdin() {
    var t = new System.Threading.Thread(() => {
      try {
        using (var reader = new StreamReader(Console.OpenStandardInput(), Encoding.UTF8)) {
          string line;
          while ((line = reader.ReadLine()) != null) {
            if (line.StartsWith("LOG ")) Logs.Enqueue(line.Substring(4));
            else if (line.StartsWith("MOVE ") || line.StartsWith("CLICK ")) FxEvents.Enqueue(line);
          }
        }
      } catch { }
      StdinClosed = true;
    });
    t.IsBackground = true;
    t.Start();
  }

  public static GraphicsPath RoundedRect(RectangleF r, float radius) {
    var p = new GraphicsPath();
    float d = Math.Max(2f, Math.Min(radius * 2f, Math.Min(r.Width, r.Height)));
    p.AddArc(r.X, r.Y, d, d, 180, 90);
    p.AddArc(r.Right - d, r.Y, d, d, 270, 90);
    p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
    p.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
    p.CloseFigure();
    return p;
  }

  public static void ApplyRoundRegion(Control c, int radius) {
    using (var path = RoundedRect(new RectangleF(0, 0, c.Width, c.Height), radius)) {
      c.Region = new Region(path);
    }
  }
}

public class AgCursor {
  [StructLayout(LayoutKind.Sequential)] struct ICONINFO {
    public bool fIcon; public int xHotspot; public int yHotspot;
    public IntPtr hbmMask; public IntPtr hbmColor;
  }
  [DllImport("user32.dll")] static extern IntPtr CreateIconIndirect(ref ICONINFO piconinfo);
  [DllImport("user32.dll")] static extern IntPtr CopyIcon(IntPtr hIcon);
  [DllImport("user32.dll")] static extern bool DestroyIcon(IntPtr hIcon);
  [DllImport("user32.dll")] static extern bool SetSystemCursor(IntPtr hcur, uint id);
  [DllImport("user32.dll")] static extern bool SystemParametersInfo(uint uiAction, uint uiParam, IntPtr pvParam, uint fWinIni);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int nIndex);
  [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr hObject);

  private static volatile bool _active = false;

  private static IntPtr CreateEmeraldArrow() {
    int sz = Math.Max(32, GetSystemMetrics(13)); // SM_CXCURSOR (DPI-aware native cursor size)
    float s = sz / 32f;
    PointF[] pts = new PointF[] {
      new PointF(2f * s, 2f * s),
      new PointF(2f * s, 25f * s),
      new PointF(8.2f * s, 19.2f * s),
      new PointF(12.6f * s, 28.5f * s),
      new PointF(16.2f * s, 26.8f * s),
      new PointF(11.8f * s, 17.6f * s),
      new PointF(19.5f * s, 17.6f * s)
    };
    using (var bmp = new Bitmap(sz, sz, PixelFormat.Format32bppArgb))
    using (var mask = new Bitmap(sz, sz, PixelFormat.Format1bppIndexed)) {
      using (var g = Graphics.FromImage(bmp)) {
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.Clear(Color.Transparent);
        using (var path = new GraphicsPath()) {
          path.AddPolygon(pts);
          using (var fill = new LinearGradientBrush(new PointF(0, 0), new PointF(sz, sz),
              Color.FromArgb(255, 74, 222, 128), Color.FromArgb(255, 22, 163, 74))) {
            g.FillPath(fill, path);
          }
          using (var outline = new Pen(Color.FromArgb(255, 5, 46, 22), Math.Max(1.6f, 1.8f * s))) {
            outline.LineJoin = LineJoin.Round;
            g.DrawPath(outline, path);
          }
        }
      }
      IntPtr hColor = bmp.GetHbitmap(Color.FromArgb(0));
      IntPtr hMask = mask.GetHbitmap();
      try {
        ICONINFO ii = new ICONINFO {
          fIcon = false,
          xHotspot = (int)Math.Round(2f * s),
          yHotspot = (int)Math.Round(2f * s),
          hbmColor = hColor,
          hbmMask = hMask
        };
        return CreateIconIndirect(ref ii);
      } finally {
        DeleteObject(hColor);
        DeleteObject(hMask);
      }
    }
  }

  public static void Apply() {
    if (_active) return;
    IntPtr hcur = CreateEmeraldArrow();
    if (hcur == IntPtr.Zero) return;
    try {
      // Replace normal arrow (32512) and hand pointer (32649); SetSystemCursor owns each copy.
      bool ok = SetSystemCursor(CopyIcon(hcur), 32512);
      SetSystemCursor(CopyIcon(hcur), 32649);
      if (ok) {
        _active = true;
        AppDomain.CurrentDomain.ProcessExit += delegate { Restore(); };
      }
    } finally {
      DestroyIcon(hcur);
    }
  }

  public static void Restore() {
    if (!_active) return;
    _active = false;
    SystemParametersInfo(0x0057, 0, IntPtr.Zero, 0); // SPI_SETCURSORS: reload original Windows cursor scheme
  }
}

public class AgEffectsOverlay : Form {
  class ClickFx {
    public float X, Y;
    public Color BaseColor, LightColor;
    public int Clicks;
    public string Badge;
    public long StartMs;
    public int DurationMs;
  }

  private readonly Rectangle _bounds;
  private readonly float _scale;
  private readonly Bitmap _bmp;
  private readonly Font _badgeFont;
  private readonly List<ClickFx> _clicks = new List<ClickFx>();
  private long _moveBoostUntilMs = 0;
  private Point _lastCur = new Point(-9999, -9999);
  private bool _lastBoost = false;
  private bool _hadClicks = false;
  private bool _shown = false;

  public AgEffectsOverlay(Rectangle bounds, float scale) {
    _bounds = bounds;
    _scale = scale;
    _bmp = new Bitmap(bounds.Width, bounds.Height, PixelFormat.Format32bppPArgb);
    _badgeFont = new Font("Segoe UI", 8.2f, FontStyle.Bold);
    this.FormBorderStyle = FormBorderStyle.None;
    this.ShowInTaskbar = false;
    this.StartPosition = FormStartPosition.Manual;
    this.Bounds = bounds;
    this.TopMost = true;
  }

  protected override bool ShowWithoutActivation { get { return true; } }
  protected override CreateParams CreateParams {
    get {
      CreateParams cp = base.CreateParams;
      cp.ExStyle |= 0x00000008 | 0x08000000 | 0x00000080 | 0x00080000 | 0x00000020;
      return cp;
    }
  }

  private static long NowMs() { return DateTime.UtcNow.Ticks / TimeSpan.TicksPerMillisecond; }

  private static bool ParseF(string s, out float v) {
    return float.TryParse(s, NumberStyles.Float, CultureInfo.InvariantCulture, out v);
  }

  private float MapX(float x, float sw) { return (sw > 0) ? (x * _bounds.Width / sw) : (x * _scale); }
  private float MapY(float y, float sh) { return (sh > 0) ? (y * _bounds.Height / sh) : (y * _scale); }

  public void PushEvent(string line) {
    string[] p = line.Split(new char[] { ' ' }, StringSplitOptions.RemoveEmptyEntries);
    long now = NowMs();
    if (p.Length >= 5 && p[0] == "MOVE") {
      // No line trail: intensify the live colored cursor glow while moving.
      _moveBoostUntilMs = Math.Max(_moveBoostUntilMs, now + 950);
    } else if (p.Length >= 5 && p[0] == "CLICK") {
      float x, y, sw = 0, sh = 0;
      int clicks = 1;
      if (!ParseF(p[1], out x) || !ParseF(p[2], out y)) return;
      string btn = p[3].ToLowerInvariant();
      int.TryParse(p[4], NumberStyles.Integer, CultureInfo.InvariantCulture, out clicks);
      if (clicks < 1) clicks = 1;
      if (p.Length >= 7) { ParseF(p[5], out sw); ParseF(p[6], out sh); }

      Color baseCol = Color.FromArgb(34, 197, 94);
      Color lightCol = Color.FromArgb(74, 222, 128);
      string badge = clicks > 1 ? (clicks.ToString() + "x") : "";
      if (btn == "right") {
        baseCol = Color.FromArgb(245, 158, 11);
        lightCol = Color.FromArgb(251, 191, 36);
        badge = clicks > 1 ? ("R " + clicks + "x") : "R";
      } else if (btn == "middle") {
        baseCol = Color.FromArgb(56, 189, 248);
        lightCol = Color.FromArgb(125, 211, 252);
        badge = clicks > 1 ? ("M " + clicks + "x") : "M";
      }
      _clicks.Add(new ClickFx {
        X = MapX(x, sw), Y = MapY(y, sh),
        BaseColor = baseCol, LightColor = lightCol,
        Clicks = clicks, Badge = badge,
        StartMs = now, DurationMs = 680 + (clicks - 1) * 120
      });
      if (_clicks.Count > 12) _clicks.RemoveAt(0);
      _moveBoostUntilMs = Math.Max(_moveBoostUntilMs, now + 950);
    }
  }

  public void RenderFrame() {
    long now = NowMs();
    for (int i = _clicks.Count - 1; i >= 0; i--) {
      if (now - _clicks[i].StartMs >= _clicks[i].DurationMs) _clicks.RemoveAt(i);
    }

    Point cur = Cursor.Position;
    bool boosted = now < _moveBoostUntilMs;
    bool hasClicks = _clicks.Count > 0;
    if (_shown && !hasClicks && !_hadClicks && cur == _lastCur && boosted == _lastBoost) return;

    _lastCur = cur;
    _lastBoost = boosted;
    _hadClicks = hasClicks;

    using (Graphics g = Graphics.FromImage(_bmp)) {
      g.SmoothingMode = SmoothingMode.AntiAlias;
      g.Clear(Color.Transparent);

      // 1. Subtle green aura only while moving/clicking (the real OS cursor itself is emerald green).
      if (boosted) {
        float cx = cur.X - _bounds.X;
        float cy = cur.Y - _bounds.Y;
        if (cx >= -40 && cy >= -40 && cx <= _bounds.Width + 40 && cy <= _bounds.Height + 40) {
          float outerR = 16f * _scale;
          using (var path = new GraphicsPath()) {
            path.AddEllipse(cx - outerR, cy - outerR, outerR * 2f, outerR * 2f);
            using (var pgb = new PathGradientBrush(path)) {
              pgb.CenterColor = Color.FromArgb(95, 34, 197, 94);
              pgb.SurroundColors = new Color[] { Color.FromArgb(0, 34, 197, 94) };
              g.FillEllipse(pgb, cx - outerR, cy - outerR, outerR * 2f, outerR * 2f);
            }
          }
        }
      }

      // 2. Click ripples: smooth expanding concentric circle(s) fading out cleanly.
      foreach (ClickFx c in _clicks) {
        long age = now - c.StartMs;
        float overall = Math.Max(0f, 1f - (float)age / c.DurationMs);
        for (int k = 0; k < c.Clicks; k++) {
          long ringAge = age - k * 120;
          if (ringAge < 0 || ringAge >= 650) continue;
          float rt = (float)ringAge / 650f;
          float ease = 1f - (1f - rt) * (1f - rt) * (1f - rt);
          float alpha = (float)Math.Pow(1f - rt, 1.45);
          float r = (6f + 38f * ease) * _scale;

          if (rt < 0.35f) {
            float flash = 1f - rt / 0.35f;
            float fr = (6f + 12f * ease) * _scale;
            using (var fBrush = new SolidBrush(Color.FromArgb((int)(115 * flash), c.BaseColor))) {
              g.FillEllipse(fBrush, c.X - fr, c.Y - fr, fr * 2f, fr * 2f);
            }
          }
          using (var glowPen = new Pen(Color.FromArgb((int)(90 * alpha), c.BaseColor), 6f * _scale)) {
            g.DrawEllipse(glowPen, c.X - r, c.Y - r, r * 2f, r * 2f);
          }
          using (var ringPen = new Pen(Color.FromArgb((int)(250 * alpha), c.LightColor), 2.4f * _scale)) {
            g.DrawEllipse(ringPen, c.X - r, c.Y - r, r * 2f, r * 2f);
          }
        }
        if (!string.IsNullOrEmpty(c.Badge) && overall > 0.05f) {
          float bAlpha = (float)Math.Pow(overall, 1.2);
          SizeF sz = g.MeasureString(c.Badge, _badgeFont);
          int bw = (int)Math.Ceiling(sz.Width) + (int)(10 * _scale);
          int bh = (int)Math.Ceiling(sz.Height) + (int)(2 * _scale);
          int bx = (int)(c.X + 18 * _scale);
          int by = (int)(c.Y - bh - 10 * _scale);
          if (bx + bw > _bounds.Width - 6) bx = (int)(c.X - bw - 18 * _scale);
          if (by < 6) by = (int)(c.Y + 18 * _scale);
          using (var path = AgOverlay.RoundedRect(new RectangleF(bx, by, bw, bh), bh / 2f))
          using (var bg = new SolidBrush(Color.FromArgb((int)(215 * bAlpha), 15, 17, 23)))
          using (var bd = new Pen(Color.FromArgb((int)(225 * bAlpha), c.LightColor), 1.3f * _scale))
          using (var fg = new SolidBrush(Color.FromArgb((int)(245 * bAlpha), c.LightColor))) {
            g.FillPath(bg, path);
            g.DrawPath(bd, path);
            g.DrawString(c.Badge, _badgeFont, fg, bx + (int)(5 * _scale), by + (int)(1 * _scale));
          }
        }
      }
    }

    if (!_shown) {
      this.Show();
      this.TopMost = true;
      _shown = true;
    }
    if (this.IsHandleCreated && !this.IsDisposed) {
      AgLayered.Push(this.Handle, _bmp, _bounds.X, _bounds.Y);
    }
  }

  protected override void Dispose(bool disposing) {
    if (disposing) {
      _bmp.Dispose();
      _badgeFont.Dispose();
    }
    base.Dispose(disposing);
  }
}

public class AgHudOverlay : Form {
  private readonly Rectangle _workArea;
  private readonly float _scale;
  private readonly string _title;
  private readonly string _hint;
  private readonly Font _fontTitle;
  private readonly Font _fontHint;
  private readonly Font _fontTime;
  private readonly Font _fontRow;
  private readonly Font _fontAct;
  private readonly int _cardW;
  private readonly int _shadow;
  private bool _shown = false;

  public AgHudOverlay(Rectangle workArea, float scale, string title, string hint) {
    _workArea = workArea;
    _scale = scale;
    _title = title;
    _hint = hint;
    _shadow = (int)Math.Round(10 * scale);
    _fontTitle = new Font("Segoe UI", 8.0f, FontStyle.Bold);
    _fontHint  = new Font("Segoe UI", 7.4f, FontStyle.Regular);
    _fontTime  = new Font("Consolas", 8.2f, FontStyle.Regular);
    _fontRow   = new Font("Segoe UI", 8.8f, FontStyle.Regular);
    _fontAct   = new Font("Segoe UI Semibold", 9.1f, FontStyle.Regular);

    int hdrW = TextRenderer.MeasureText(title, _fontTitle).Width;
    int hintW = TextRenderer.MeasureText(hint, _fontHint).Width;
    _cardW = Math.Max((int)(370 * scale), hdrW + hintW + (int)(66 * scale));

    this.FormBorderStyle = FormBorderStyle.None;
    this.ShowInTaskbar = false;
    this.StartPosition = FormStartPosition.Manual;
    this.TopMost = true;
  }

  public bool IsShown { get { return _shown; } }
  protected override bool ShowWithoutActivation { get { return true; } }
  protected override CreateParams CreateParams {
    get {
      CreateParams cp = base.CreateParams;
      cp.ExStyle |= 0x00000008 | 0x08000000 | 0x00000080 | 0x00080000 | 0x00000020;
      return cp;
    }
  }

  public void RenderEntries(string[] times, string[] texts) {
    int count = Math.Min(times.Length, texts.Length);
    int rows = Math.Max(1, count);
    float s = _scale;
    float radius = 13f * s;
    float padX = 14f * s;
    float headerH = 34f * s;
    float rowH = 26f * s;
    float padBottom = 10f * s;
    int cardH = (int)Math.Ceiling(headerH + 6f * s + rows * rowH + padBottom);
    int bmpW = _cardW + _shadow * 2;
    int bmpH = cardH + _shadow * 2;
    int margin = (int)(16 * s);
    int winX = _workArea.Right - _cardW - margin - _shadow;
    int winY = _workArea.Bottom - cardH - margin - _shadow;

    this.Bounds = new Rectangle(winX, winY, bmpW, bmpH);

    using (var bmp = new Bitmap(bmpW, bmpH, PixelFormat.Format32bppPArgb))
    using (var g = Graphics.FromImage(bmp)) {
      g.SmoothingMode = SmoothingMode.AntiAlias;
      g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
      g.Clear(Color.Transparent);

      var card = new RectangleF(_shadow, _shadow, _cardW - 1, cardH - 1);

      // Soft multi-layer drop shadow.
      for (int i = 3; i >= 1; i--) {
        float exp = i * 2.4f * s;
        var shRect = new RectangleF(card.X - exp * 0.5f, card.Y + exp * 0.6f, card.Width + exp, card.Height + exp);
        using (var shPath = AgOverlay.RoundedRect(shRect, radius + exp * 0.35f))
        using (var shBrush = new SolidBrush(Color.FromArgb(24 * (4 - i), 0, 0, 0))) {
          g.FillPath(shBrush, shPath);
        }
      }

      // Dark translucent glass surface + subtle top gradient + emerald-tinted border.
      using (var cardPath = AgOverlay.RoundedRect(card, radius)) {
        using (var bgGrad = new LinearGradientBrush(card,
            Color.FromArgb(236, 20, 23, 31), Color.FromArgb(238, 13, 15, 20), 90f)) {
          g.FillPath(bgGrad, cardPath);
        }
        using (var borderPen = new Pen(Color.FromArgb(105, 74, 222, 128), Math.Max(1f, 1.1f * s))) {
          g.DrawPath(borderPen, cardPath);
        }
      }

      // Header: live glowing dot + uppercase title on left, subtle fail-safe badge on right.
      float dotR = 3.5f * s;
      float dotCx = card.X + padX + dotR;
      float dotCy = card.Y + headerH * 0.5f;
      using (var halo = new SolidBrush(Color.FromArgb(65, 34, 197, 94)))
      using (var dot = new SolidBrush(Color.FromArgb(255, 74, 222, 128))) {
        g.FillEllipse(halo, dotCx - dotR * 2f, dotCy - dotR * 2f, dotR * 4f, dotR * 4f);
        g.FillEllipse(dot, dotCx - dotR, dotCy - dotR, dotR * 2f, dotR * 2f);
      }

      SizeF titleSz = g.MeasureString(_title, _fontTitle);
      using (var titleBrush = new SolidBrush(Color.FromArgb(255, 134, 239, 172))) {
        g.DrawString(_title, _fontTitle, titleBrush,
          dotCx + dotR + 8f * s, card.Y + (headerH - titleSz.Height) * 0.5f);
      }

      SizeF hintSz = g.MeasureString(_hint, _fontHint);
      float pillW = hintSz.Width + 12f * s;
      float pillH = hintSz.Height + 4f * s;
      var hintRect = new RectangleF(card.Right - padX - pillW, card.Y + (headerH - pillH) * 0.5f, pillW, pillH);
      using (var hp = AgOverlay.RoundedRect(hintRect, pillH * 0.5f))
      using (var hBg = new SolidBrush(Color.FromArgb(120, 39, 43, 56)))
      using (var hFg = new SolidBrush(Color.FromArgb(205, 161, 168, 184))) {
        g.FillPath(hBg, hp);
        g.DrawString(_hint, _fontHint, hFg, hintRect.X + 6f * s, hintRect.Y + 2f * s);
      }

      // Clean divider under header.
      using (var divPen = new Pen(Color.FromArgb(38, 255, 255, 255), 1f)) {
        g.DrawLine(divPen, card.X + padX, card.Y + headerH, card.Right - padX, card.Y + headerH);
      }

      // Action rows: latest row highlighted in a rounded emerald pill; older rows gracefully fade.
      var sf = new StringFormat();
      sf.Trimming = StringTrimming.EllipsisCharacter;
      sf.FormatFlags = StringFormatFlags.NoWrap;
      sf.LineAlignment = StringAlignment.Center;

      float timeW = 44f * s;
      float y = card.Y + headerH + 6f * s;
      for (int i = 0; i < count; i++) {
        bool isLatest = (i == count - 1);
        int ageSteps = (count - 1) - i;
        float rowAlpha = isLatest ? 1.0f : Math.Max(0.36f, 0.78f - ageSteps * 0.14f);
        var rowRect = new RectangleF(card.X + 8f * s, y + 1f * s, card.Width - 16f * s, rowH - 2f * s);

        if (isLatest) {
          using (var rp = AgOverlay.RoundedRect(rowRect, 7f * s))
          using (var rBg = new SolidBrush(Color.FromArgb(38, 34, 197, 94)))
          using (var rBd = new Pen(Color.FromArgb(65, 74, 222, 128), 1f)) {
            g.FillPath(rBg, rp);
            g.DrawPath(rBd, rp);
          }
          var bar = new RectangleF(rowRect.X + 4f * s, rowRect.Y + 5f * s, 3f * s, rowRect.Height - 10f * s);
          using (var bp = AgOverlay.RoundedRect(bar, 1.5f * s))
          using (var bBr = new SolidBrush(Color.FromArgb(255, 74, 222, 128))) {
            g.FillPath(bBr, bp);
          }
        }

        float rx = rowRect.X + 13f * s;
        var timeRect = new RectangleF(rx, rowRect.Y, timeW, rowRect.Height);
        using (var tBr = new SolidBrush(isLatest
            ? Color.FromArgb(235, 134, 239, 172)
            : Color.FromArgb((int)(185 * rowAlpha), 148, 163, 184))) {
          g.DrawString(times[i], _fontTime, tBr, timeRect, sf);
        }

        var txtRect = new RectangleF(rx + timeW + 4f * s, rowRect.Y, rowRect.Right - (rx + timeW + 12f * s), rowRect.Height);
        using (var txBr = new SolidBrush(isLatest
            ? Color.FromArgb(255, 248, 250, 252)
            : Color.FromArgb((int)(235 * rowAlpha), 203, 213, 225))) {
          g.DrawString(texts[i], isLatest ? _fontAct : _fontRow, txBr, txtRect, sf);
        }
        y += rowH;
      }
      sf.Dispose();

      if (!_shown) {
        this.Show();
        this.TopMost = true;
        _shown = true;
      }
      if (this.IsHandleCreated && !this.IsDisposed) {
        AgLayered.Push(this.Handle, bmp, winX, winY);
      }
    }
  }

  protected override void Dispose(bool disposing) {
    if (disposing) {
      _fontTitle.Dispose();
      _fontHint.Dispose();
      _fontTime.Dispose();
      _fontRow.Dispose();
      _fontAct.Dispose();
    }
    base.Dispose(disposing);
  }
}
"@

[AgOverlay]::SetProcessDPIAware() | Out-Null

$hudTitleText = if ($env:CU_HUD_TITLE) { $env:CU_HUD_TITLE } else { "LIVE ACTIONS" }
$failsafeText = if ($env:CU_FAILSAFE) { $env:CU_FAILSAFE } else { "Corner (0,0) to stop" }
$actionsUnit  = if ($env:CU_ACTIONS_UNIT) { $env:CU_ACTIONS_UNIT } else { "actions" }

$green       = [System.Drawing.Color]::FromArgb(255, 34, 197, 94)
$greenSoft   = [System.Drawing.Color]::FromArgb(255, 74, 222, 128)
$borderCol   = [System.Drawing.Color]::FromArgb(255, 34, 84, 56)
$stopRed     = [System.Drawing.Color]::FromArgb(255, 220, 38, 38)
$stopHover   = [System.Drawing.Color]::FromArgb(255, 239, 68, 68)
$bgDark      = [System.Drawing.Color]::FromArgb(255, 18, 18, 22)
$dividerCol  = [System.Drawing.Color]::FromArgb(255, 39, 39, 46)
$textBright  = [System.Drawing.Color]::FromArgb(255, 244, 253, 247)
$textMuted   = [System.Drawing.Color]::FromArgb(255, 161, 161, 170)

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
  [AgCursor]::Restore()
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

  $rect = New-Object System.Drawing.RectangleF(0, 0, ($sender.Width - 1), ($sender.Height - 1))
  $path = [AgOverlay]::RoundedRect($rect, $pillRadius)
  $pen  = New-Object System.Drawing.Pen($borderCol, [float][Math]::Max(1, [Math]::Round(1.2 * $scale)))
  $gr.DrawPath($pen, $path)
  $pen.Dispose(); $path.Dispose()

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

  $tx = $bPadX + $dotSpace
  $ty = [int](($sender.Height - $mainSz.Height) / 2)
  $mainBrush = New-Object System.Drawing.SolidBrush($textBright)
  $gr.DrawString($BannerText, $fontMain, $mainBrush, $tx, $ty)
  $mainBrush.Dispose()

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

# 3. Anti-aliased per-pixel alpha bottom-right Live Actions HUD card.
$hudMaxLines = 5
$hudTimes    = New-Object System.Collections.Generic.List[string]
$hudTexts    = New-Object System.Collections.Generic.List[string]
$hudForm     = New-Object AgHudOverlay($workArea, [float]$scale, $hudTitleText, $failsafeText)

# 4. Per-pixel alpha click-through overlay for colored live cursor & expanding click ripples.
$fxForm = New-Object AgEffectsOverlay($screenBounds, [float]$scale)

# 5. Tray icon + balloon so the user notices even if the banner is covered.
$tray = New-Object System.Windows.Forms.NotifyIcon
$tray.Icon = [System.Drawing.SystemIcons]::Information
$tray.Text = $BannerText.Substring(0, [Math]::Min(63, $BannerText.Length))
$menu = New-Object System.Windows.Forms.ContextMenuStrip
$menu.Items.Add($StopLabel, $null, { Send-Stop }) | Out-Null
$tray.ContextMenuStrip = $menu
$tray.Add_DoubleClick({ Send-Stop })
$tray.Visible = $true
$tray.ShowBalloonTip(5000, $NotifyTitle, $NotifyText, [System.Windows.Forms.ToolTipIcon]::Info)

# 6. Poll stdin logs/fx, animate cursor glow/ripples/timer, and exit cleanly on stdin EOF.
[AgOverlay]::WatchStdin()
$fxTimer = New-Object System.Windows.Forms.Timer
$fxTimer.Interval = 25
$fxTimer.Add_Tick({
  $ev = $null
  while ([AgOverlay]::FxEvents.TryDequeue([ref]$ev)) {
    $fxForm.PushEvent($ev)
  }
  $fxForm.RenderFrame()
})
$fxTimer.Start()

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
    $hudTimes.Add($ts)
    $hudTexts.Add($msg)
    while ($hudTimes.Count -gt $hudMaxLines) {
      $hudTimes.RemoveAt(0)
      $hudTexts.RemoveAt(0)
    }
    $changed = $true
  }
  if ($changed) {
    $hudForm.RenderEntries($hudTimes.ToArray(), $hudTexts.ToArray())
    $bannerForm.Invalidate()
  }
  $script:tickCount++
  if ($script:tickCount % 4 -eq 0) {
    $script:pulsePhase = -not $script:pulsePhase
    $bannerForm.Invalidate()
    # Re-assert z-order; keep Stop banner above click-through overlays.
    $frameForm.TopMost = $true
    $fxForm.TopMost = $true
    if ($hudForm.IsShown) { $hudForm.TopMost = $true }
    $bannerForm.TopMost = $true
  }
})
$timer.Start()

$frameForm.Show()
$bannerForm.Show()
[AgCursor]::Apply()
$fxForm.RenderFrame()
try {
  [System.Windows.Forms.Application]::Run()
} finally {
  [AgCursor]::Restore()
  $fxTimer.Stop()
  $timer.Stop()
  $fxForm.Dispose()
  $hudForm.Dispose()
  $tray.Visible = $false
  $tray.Dispose()
}
