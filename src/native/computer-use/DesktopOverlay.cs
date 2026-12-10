using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;

internal sealed class DesktopOverlay : IDisposable
{
    private sealed class OverlayWindow : Form
    {
        private readonly bool clickThrough;

        internal OverlayWindow(Rectangle bounds, Color color, double opacity, bool clickThrough)
        {
            this.clickThrough = clickThrough;
            AutoScaleMode = AutoScaleMode.None;
            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            TopMost = true;
            StartPosition = FormStartPosition.Manual;
            Bounds = bounds;
            BackColor = color;
            ForeColor = Color.White;
            Opacity = opacity;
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

        protected override void WndProc(ref Message message)
        {
            if (message.Msg == 0x0021) { message.Result = new IntPtr(3); return; } // MA_NOACTIVATE
            base.WndProc(ref message);
        }

        internal void ShowProtected()
        {
            Show();
            // Starting with Windows 10 2004, the compositor exposes the desktop
            // underneath this window to screen capture.
            if (!Win32.SetWindowDisplayAffinity(Handle, 0x11))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "Windows could not exclude the Computer Use indicator from capture.");
        }
    }

    private static readonly Color Border = Color.FromArgb(0, 190, 164);
    private static readonly Color Background = Color.FromArgb(20, 34, 38);
    private readonly List<OverlayWindow> windows = new List<OverlayWindow>();
    private readonly OverlayWindow banner;
    private readonly Label description;
    private readonly Button stop, approve, skip;
    private readonly float scale;
    private OverlayWindow marker;

    internal DesktopOverlay(Rectangle screen, Action onStop, Action<bool> onDecision)
    {
        var bannerPosition = new Rectangle(screen.Left + screen.Width / 2 - 200, screen.Top + 12, 400, 50);
        banner = Add(bannerPosition, Background, 0.98, false);
        try
        {
            banner.Text = "AIUI 正在操控你的电脑";
            scale = Math.Max(1, Win32.GetDpiForWindow(banner.Handle) / 96f);
            int width = Math.Min(screen.Width - 2 * Px(16), Px(720));
            banner.Bounds = new Rectangle(screen.Left + (screen.Width - width) / 2, screen.Top + Px(12), width, Px(48));
            var heading = new Label {
                Text = "AIUI 正在操控你的电脑", AutoEllipsis = true, TextAlign = ContentAlignment.MiddleLeft,
                Font = new Font("Segoe UI", 11, FontStyle.Bold), ForeColor = Color.White,
                Bounds = new Rectangle(Px(14), Px(8), width - Px(110), Px(32))
            };
            banner.Controls.Add(heading);
            description = new Label {
                AutoEllipsis = true, ForeColor = Color.White, TextAlign = ContentAlignment.MiddleLeft,
                Bounds = new Rectangle(Px(14), Px(47), width - Px(28), Px(40)), Visible = false
            };
            banner.Controls.Add(description);
            stop = AddButton("停止", width - Px(78), 8, 68, Color.FromArgb(157, 38, 53), onStop);
            approve = AddButton("允许此操作", width - Px(184), 88, 100, Color.FromArgb(15, 108, 91), () => onDecision(true));
            skip = AddButton("跳过", width - Px(78), 88, 68, Color.FromArgb(56, 73, 78), () => onDecision(false));
            approve.Visible = skip.Visible = false;

            int edge = Px(6);
            Add(new Rectangle(screen.Left, screen.Top, screen.Width, edge), Border, 0.70, true);
            Add(new Rectangle(screen.Left, screen.Bottom - edge, screen.Width, edge), Border, 0.70, true);
            Add(new Rectangle(screen.Left, screen.Top + edge, edge, screen.Height - 2 * edge), Border, 0.70, true);
            Add(new Rectangle(screen.Right - edge, screen.Top + edge, edge, screen.Height - 2 * edge), Border, 0.70, true);
        }
        catch
        {
            Dispose();
            throw;
        }
    }

    private int Px(int value) { return (int)Math.Round(value * scale); }

    private OverlayWindow Add(Rectangle bounds, Color color, double opacity, bool clickThrough)
    {
        var window = new OverlayWindow(bounds, color, opacity, clickThrough);
        try { window.ShowProtected(); }
        catch { window.Dispose(); throw; }
        windows.Add(window);
        return window;
    }

    private Button AddButton(string text, int x, int y, int width, Color color, Action click)
    {
        var button = new Button {
            Text = text, BackColor = color, ForeColor = Color.White, FlatStyle = FlatStyle.Flat,
            UseVisualStyleBackColor = false, TabStop = false,
            Bounds = new Rectangle(x, Px(y), Px(width), Px(32))
        };
        button.FlatAppearance.BorderSize = 0;
        button.Click += (sender, args) => click();
        banner.Controls.Add(button);
        return button;
    }

    internal void Prompt(string text, Point? target)
    {
        description.Text = text ?? "";
        description.Visible = approve.Visible = skip.Visible = text != null;
        banner.Height = Px(text == null ? 48 : 128);
        if (marker != null)
        {
            windows.Remove(marker);
            marker.Dispose();
            marker = null;
        }
        if (target.HasValue)
        {
            var point = target.Value;
            int size = Px(22);
            marker = Add(new Rectangle(point.X - size / 2, point.Y - size / 2, size, size),
                Color.FromArgb(251, 179, 48), 0.72, true);
        }
    }

    internal bool IsButtonAt(Point point)
    {
        return ButtonBounds(stop, point) || ButtonBounds(approve, point) || ButtonBounds(skip, point);
    }

    private static bool ButtonBounds(Button button, Point point)
    {
        return button.Visible && button.RectangleToScreen(button.ClientRectangle).Contains(point);
    }

    internal void SetClickThrough(bool enabled) { Win32.ClickThrough(banner.Handle, enabled); }

    public void Dispose()
    {
        foreach (var window in windows) window.Dispose();
        windows.Clear();
    }
}
