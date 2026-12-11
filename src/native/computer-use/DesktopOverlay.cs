using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;
using System.Windows.Forms;

internal sealed class DesktopOverlay : IDisposable
{
    private sealed class OverlayWindow : Form
    {
        private readonly bool glow;

        internal OverlayWindow(Rectangle bounds, bool glow)
        {
            this.glow = glow;
            AutoScaleMode = AutoScaleMode.None;
            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            TopMost = true;
            StartPosition = FormStartPosition.Manual;
            Bounds = bounds;
            BackColor = Color.FromArgb(13, 58, 110);
        }

        protected override bool ShowWithoutActivation { get { return true; } }

        protected override CreateParams CreateParams
        {
            get
            {
                var parameters = base.CreateParams;
                parameters.ExStyle |= Win32.NoActivate | Win32.ToolWindow;
                if (glow) parameters.ExStyle |= Win32.Transparent;
                return parameters;
            }
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            if (glow) return;
            base.OnPaint(e);
            e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
            using (var path = Pill(1, Width - 3, Height - 3))
            using (var pen = new Pen(Color.FromArgb(113, 187, 255), 1))
                e.Graphics.DrawPath(pen, path);
        }

        private static GraphicsPath Pill(int inset, int width, int height)
        {
            var path = new GraphicsPath();
            path.AddArc(inset, inset, height, height, 90, 180);
            path.AddArc(inset + width - height, inset, height, height, 270, 180);
            path.CloseFigure();
            return path;
        }

        internal void RoundBanner()
        {
            using (var path = Pill(0, Width, Height)) Region = new Region(path);
        }

        internal void ExcludeFromCapture()
        {
            if (!Win32.SetWindowDisplayAffinity(Handle, 0x11))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "Windows could not exclude the Computer Use indicator from capture.");
        }
    }

    private sealed class GlowSurface : IDisposable
    {
        private readonly OverlayWindow window;
        private readonly Win32.LayeredSurface pixels;

        internal GlowSurface(Rectangle bounds, Rectangle screen, float scale)
        {
            window = new OverlayWindow(bounds, true);
            try
            {
                pixels = new Win32.LayeredSurface(bounds, RenderGlow(bounds, screen, scale));
                window.Opacity = 0;
                window.ExcludeFromCapture();
                // Windows accepts display affinity before switching from uniform to per-pixel alpha.
                Win32.ResetLayeredStyle(window.Handle);
                pixels.Present(window.Handle, 0);
            }
            catch { Dispose(); throw; }
        }

        internal void Show() { window.Show(); }
        internal IntPtr Handle { get { return window.Handle; } }
        internal void Hide() { window.Hide(); }
        internal void SetOpacity(byte opacity) { pixels.Present(window.Handle, opacity); }
        public void Dispose()
        {
            window.Dispose();
            if (pixels != null) pixels.Dispose();
        }
    }

    internal const double IdleSeconds = 10;
    internal const double FadeSeconds = 0.42;
    internal const int GlowWidth = 106;
    internal sealed class Activity
    {
        private double from, target, started, idleUntil;
        private bool operating;

        internal void Begin(double now)
        {
            operating = true;
            Transition(now, 1);
        }

        internal void End(double now)
        {
            operating = false;
            idleUntil = now + IdleSeconds;
        }

        internal void Fade(double now)
        {
            operating = false;
            idleUntil = 0;
            Transition(now, 0);
        }

        internal double OpacityAt(double now)
        {
            if (!operating && now >= idleUntil) Transition(Math.Min(now, idleUntil), 0);
            return Interpolate(now);
        }

        private double Interpolate(double now)
        {
            return from + (target - from) * SmoothStep((now - started) / FadeSeconds);
        }

        private void Transition(double now, double next)
        {
            if (target == next) return;
            from = Interpolate(now);
            target = next;
            started = now;
        }
    }

    private readonly List<GlowSurface> surfaces = new List<GlowSurface>();
    private readonly OverlayWindow banner;
    private readonly Timer timer;
    private readonly Stopwatch clock = Stopwatch.StartNew();
    private readonly Activity activity = new Activity();
    private readonly float scale;
    private byte glowOpacity;

    internal DesktopOverlay(Rectangle screen, Action onStop)
    {
        banner = new OverlayWindow(new Rectangle(screen.Left + screen.Width / 2, screen.Top, 1, 1), false);
        timer = new Timer { Interval = 25 };
        try
        {
            scale = Math.Max(1, Win32.GetDpiForWindow(banner.Handle) / 96f);
            int width = Math.Min(screen.Width - Px(24), Px(460));
            int height = Px(48);
            banner.Bounds = new Rectangle(screen.Left + (screen.Width - width) / 2, screen.Top + Px(20), width, height);
            banner.RoundBanner();
            banner.Opacity = 0;
            banner.Controls.Add(new Label {
                Text = Environment.GetEnvironmentVariable("AIUI_COMPUTER_USE_BANNER") ?? "AIUI is using your computer",
                AutoEllipsis = true, TextAlign = ContentAlignment.MiddleLeft,
                Font = new Font("Segoe UI", 11), ForeColor = Color.White,
                Bounds = new Rectangle(Px(21), 0, width - Px(141), height)
            });
            var stop = new Label {
                Text = Environment.GetEnvironmentVariable("AIUI_COMPUTER_USE_STOP") ?? "Esc to stop",
                TextAlign = ContentAlignment.MiddleCenter,
                Font = new Font("Segoe UI", 10, FontStyle.Bold), ForeColor = Color.FromArgb(209, 233, 255),
                Cursor = Cursors.Hand, Bounds = new Rectangle(width - Px(117), 0, Px(103), height)
            };
            stop.Click += (sender, args) => onStop();
            banner.Controls.Add(stop);
            banner.ExcludeFromCapture();

            int inset = Math.Max(1, Math.Min(Px(GlowWidth), Math.Min(screen.Width, screen.Height) / 2));
            surfaces.Add(new GlowSurface(new Rectangle(screen.Left, screen.Top, screen.Width, inset), screen, scale));
            surfaces.Add(new GlowSurface(new Rectangle(screen.Left, screen.Bottom - inset, screen.Width, inset), screen, scale));
            if (screen.Height > inset * 2)
            {
                surfaces.Add(new GlowSurface(new Rectangle(screen.Left, screen.Top + inset, inset, screen.Height - inset * 2), screen, scale));
                surfaces.Add(new GlowSurface(new Rectangle(screen.Right - inset, screen.Top + inset, inset, screen.Height - inset * 2), screen, scale));
            }
            timer.Tick += (sender, args) => Update();
        }
        catch { Dispose(); throw; }
    }

    private int Px(int value) { return (int)Math.Round(value * scale); }

    internal static int[] RenderGlow(Rectangle bounds, Rectangle screen, float scale)
    {
        var pixels = new int[bounds.Width * bounds.Height];
        var ramp = new int[Math.Min(screen.Width, screen.Height) / 2 + 1];
        for (int i = 0; i < ramp.Length; i++)
        {
            double d = (i + 0.5) / scale;
            // A broad continuous falloff and a soft highlight share the same surface.
            double alpha = (0.51 * Math.Exp(-d * d / 1352) + 0.31 * Math.Exp(-d / 10))
                * SmoothStep((GlowWidth - d) / 25);
            int a = (int)Math.Round(255 * alpha);
            ramp[i] = (a << 24) | ((37 * a / 255) << 16) | ((147 * a / 255) << 8) | a;
        }
        for (int y = 0; y < bounds.Height; y++)
        {
            int dy = Math.Min(bounds.Top + y - screen.Top, screen.Bottom - bounds.Top - y - 1);
            for (int x = 0; x < bounds.Width; x++)
            {
                int dx = Math.Min(bounds.Left + x - screen.Left, screen.Right - bounds.Left - x - 1);
                pixels[y * bounds.Width + x] = ramp[Math.Min(dx, dy)];
            }
        }
        return pixels;
    }

    internal static double SmoothStep(double fraction)
    {
        double t = Math.Max(0, Math.Min(1, fraction));
        return t * t * (3 - 2 * t);
    }

    internal bool Visible { get { return banner.Visible; } }

    internal IEnumerable<IntPtr> CaptureWindows()
    {
        if (!Visible) yield break;
        yield return banner.Handle;
        foreach (var surface in surfaces) yield return surface.Handle;
    }

    internal void BeginOperation()
    {
        activity.Begin(clock.Elapsed.TotalSeconds);
        if (!Visible)
        {
            foreach (var surface in surfaces) surface.Show();
            banner.Show();
        }
        timer.Start();
    }

    internal void EndOperation()
    {
        activity.End(clock.Elapsed.TotalSeconds);
    }

    internal void FadeOut()
    {
        activity.Fade(clock.Elapsed.TotalSeconds);
    }

    private void Update()
    {
        double now = clock.Elapsed.TotalSeconds;
        double opacity = activity.OpacityAt(now);
        double breath = 0.5 - 0.5 * Math.Cos(now * (Math.PI * 2 / 4.2));
        byte next = (byte)Math.Round(255 * opacity * (0.72 + 0.28 * breath));
        if (next != glowOpacity)
        {
            foreach (var surface in surfaces) surface.SetOpacity(next);
            glowOpacity = next;
        }
        banner.Opacity = opacity;
        if (opacity == 0)
        {
            timer.Stop();
            banner.Hide();
            foreach (var surface in surfaces) surface.Hide();
        }
    }

    internal void SetClickThrough(bool enabled) { Win32.ClickThrough(banner.Handle, enabled); }

    public void Dispose()
    {
        timer.Dispose();
        banner.Dispose();
        foreach (var surface in surfaces) surface.Dispose();
    }
}
