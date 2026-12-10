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
        private readonly bool clickThrough;
        private readonly bool rounded;

        internal OverlayWindow(Rectangle bounds, Color color, double opacity, bool clickThrough, bool rounded = false)
        {
            this.clickThrough = clickThrough;
            this.rounded = rounded;
            AutoScaleMode = AutoScaleMode.None;
            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            TopMost = true;
            StartPosition = FormStartPosition.Manual;
            Bounds = bounds;
            BackColor = color;
            ForeColor = Color.White;
            Opacity = opacity;
            if (rounded) UpdateRoundedRegion();
        }

        protected override bool ShowWithoutActivation { get { return true; } }

        protected override CreateParams CreateParams
        {
            get
            {
                var parameters = base.CreateParams;
                parameters.ExStyle |= Win32.NoActivate | Win32.ToolWindow;
                if (clickThrough) parameters.ExStyle |= Win32.Transparent;
                return parameters;
            }
        }

        protected override void OnResize(EventArgs e)
        {
            base.OnResize(e);
            if (rounded) UpdateRoundedRegion();
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            base.OnPaint(e);
            if (!rounded) return;
            e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
            using (var path = RoundedPath(new Rectangle(1, 1, Width - 3, Height - 3), Height / 2))
            using (var pen = new Pen(Color.FromArgb(255, 61, 132, 255), 2))
                e.Graphics.DrawPath(pen, path);
        }

        private void UpdateRoundedRegion()
        {
            if (Width <= 0 || Height <= 0) return;
            using (var path = RoundedPath(new Rectangle(0, 0, Width, Height), Height / 2))
            {
                var previous = Region;
                Region = new Region(path);
                if (previous != null) previous.Dispose();
            }
        }

        private static GraphicsPath RoundedPath(Rectangle bounds, int radius)
        {
            var path = new GraphicsPath();
            int diameter = Math.Min(radius * 2, Math.Min(bounds.Width, bounds.Height));
            path.AddArc(bounds.Left, bounds.Top, diameter, diameter, 180, 90);
            path.AddArc(bounds.Right - diameter, bounds.Top, diameter, diameter, 270, 90);
            path.AddArc(bounds.Right - diameter, bounds.Bottom - diameter, diameter, diameter, 0, 90);
            path.AddArc(bounds.Left, bounds.Bottom - diameter, diameter, diameter, 90, 90);
            path.CloseFigure();
            return path;
        }

        internal void ShowProtected()
        {
            Show();
            // Starting with Windows 10 2004, the compositor exposes the desktop
            // underneath this window to screen capture.
            if (!Win32.SetWindowDisplayAffinity(Handle, 0x11))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "Windows could not exclude the Computer Use indicator from capture.");
        }

        internal void SetClickThrough(bool enabled) { Win32.ClickThrough(Handle, enabled); }
    }

    private sealed class GlowLayer
    {
        internal OverlayWindow Window;
        internal double Strength;
        internal Rectangle Screen;
        internal bool LeadingEdge;
        internal bool Vertical;
        internal bool Island;
        internal int BaseWidth;
        internal int BaseOffset;
        internal int Inset;
    }

    private static readonly Color Blue = Color.FromArgb(62, 132, 255);
    private static readonly Color IslandBackground = Color.FromArgb(18, 48, 98);
    private readonly List<OverlayWindow> windows = new List<OverlayWindow>();
    private readonly List<GlowLayer> glowLayers = new List<GlowLayer>();
    private readonly OverlayWindow banner;
    private readonly float scale;
    private readonly Stopwatch animationClock = Stopwatch.StartNew();
    private Timer glowTimer;
    private double fadeOutStarted = -1;

    internal DesktopOverlay(Rectangle screen, Action onStop)
    {
        banner = Add(new Rectangle(screen.Left + screen.Width / 2 - 306, screen.Top + 24, 612, 76),
            IslandBackground, 0.01, false, true);
        try
        {
            scale = Math.Max(1, Win32.GetDpiForWindow(banner.Handle) / 96f);
            int width = Math.Min(screen.Width - Px(24), Px(612));
            banner.Bounds = new Rectangle(screen.Left + (screen.Width - width) / 2, screen.Top + Px(24), width, Px(76));
            banner.Controls.Add(new Label {
                Text = "●", TextAlign = ContentAlignment.MiddleCenter, Font = new Font("Segoe UI", 12, FontStyle.Bold),
                ForeColor = Color.FromArgb(83, 177, 255), Bounds = new Rectangle(Px(25), 0, Px(26), Px(76))
            });
            banner.Controls.Add(new Label {
                Text = "AIUI is using your computer", AutoEllipsis = true, TextAlign = ContentAlignment.MiddleLeft,
                Font = new Font("Segoe UI", 17, FontStyle.Regular), ForeColor = Color.FromArgb(247, 250, 255),
                Bounds = new Rectangle(Px(62), 0, Math.Max(Px(180), width - Px(230)), Px(76))
            });
            var stop = new Label {
                Text = "Esc to stop", TextAlign = ContentAlignment.MiddleCenter,
                Font = new Font("Segoe UI", 14, FontStyle.Regular), ForeColor = Color.FromArgb(190, 216, 255),
                Cursor = Cursors.Hand, Bounds = new Rectangle(width - Px(145), 0, Px(128), Px(76))
            };
            stop.Click += (sender, args) => onStop();
            banner.Controls.Add(stop);

            AddIslandGlow(Px(8), 0.19);
            AddIslandGlow(Px(18), 0.08);
            AddGlow(screen, true);
            AddGlow(screen, false);
            AddGlow(screen, true, vertical: true);
            AddGlow(screen, false, vertical: true);
            banner.BringToFront();
            glowTimer = new Timer { Interval = 32 };
            glowTimer.Tick += (sender, args) => UpdateGlow();
            glowTimer.Start();
        }
        catch
        {
            Dispose();
            throw;
        }
    }

    private int Px(int value) { return (int)Math.Round(value * scale); }

    private OverlayWindow Add(Rectangle bounds, Color color, double opacity, bool clickThrough, bool rounded = false)
    {
        var window = new OverlayWindow(bounds, color, opacity, clickThrough, rounded);
        try { window.ShowProtected(); }
        catch { window.Dispose(); throw; }
        windows.Add(window);
        return window;
    }

    private void AddGlow(Rectangle screen, bool leadingEdge, bool vertical = false)
    {
        int[] widths = { Px(3), Px(5), Px(8), Px(13), Px(20) };
        double[] strengths = { 1, 0.46, 0.25, 0.13, 0.065 };
        int offset = 0;
        for (int index = 0; index < widths.Length; index++)
        {
            int width = widths[index];
            Rectangle bounds = EdgeBounds(screen, leadingEdge, vertical, offset, width);
            glowLayers.Add(new GlowLayer {
                Window = Add(bounds, Blue, 0.02, true), Strength = strengths[index], Screen = screen,
                LeadingEdge = leadingEdge, Vertical = vertical, BaseWidth = width, BaseOffset = offset
            });
            offset += width;
        }
    }

    private static Rectangle EdgeBounds(Rectangle screen, bool leadingEdge, bool vertical, int offset, int width)
    {
        if (!vertical)
        {
            int y = leadingEdge ? screen.Top + offset : screen.Bottom - offset - width;
            return new Rectangle(screen.Left, y, screen.Width, width);
        }
        int x = leadingEdge ? screen.Left + offset : screen.Right - offset - width;
        return new Rectangle(x, screen.Top, width, screen.Height);
    }

    private void AddIslandGlow(int inset, double strength)
    {
        var bounds = new Rectangle(banner.Left - inset, banner.Top - inset,
            banner.Width + inset * 2, banner.Height + inset * 2);
        glowLayers.Add(new GlowLayer { Window = Add(bounds, Blue, 0.02, true, true), Strength = strength, Island = true, Inset = inset });
    }

    private void UpdateGlow()
    {
        double elapsed = animationClock.Elapsed.TotalSeconds;
        double fade = Math.Min(1, elapsed / 0.85);
        fade = fade * fade * (3 - 2 * fade);
        double fadeOut = fadeOutStarted < 0 ? 1 : Math.Max(0, 1 - (elapsed - fadeOutStarted) / 0.32);
        double breath = 0.5 + 0.5 * Math.Sin(elapsed * (Math.PI * 2 / 4.2));
        double spread = 0.78 + 0.22 * breath;
        banner.Opacity = Math.Max(0.01, fade * fadeOut);
        foreach (var layer in glowLayers)
        {
            if (layer.Island)
            {
                int inset = (int)Math.Round(layer.Inset * spread);
                layer.Window.Bounds = new Rectangle(banner.Left - inset, banner.Top - inset,
                    banner.Width + inset * 2, banner.Height + inset * 2);
            }
            else
            {
                int width = Math.Max(1, (int)Math.Round(layer.BaseWidth * spread));
                int offset = (int)Math.Round(layer.BaseOffset * spread);
                layer.Window.Bounds = EdgeBounds(layer.Screen, layer.LeadingEdge, layer.Vertical, offset, width);
            }
            layer.Window.Opacity = Math.Max(0.01, fade * fadeOut * (0.035 + layer.Strength * (0.025 + 0.57 * breath)));
        }
    }

    internal void FadeOut()
    {
        fadeOutStarted = animationClock.Elapsed.TotalSeconds;
    }

    internal void SetClickThrough(bool enabled)
    {
        foreach (var window in windows) window.SetClickThrough(enabled);
    }

    public void Dispose()
    {
        if (glowTimer != null)
        {
            glowTimer.Stop();
            glowTimer.Dispose();
        }
        foreach (var window in windows) window.Dispose();
        windows.Clear();
        glowLayers.Clear();
    }
}
