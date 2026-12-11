using System;
using System.Drawing;

internal static class ComputerUseHeadless
{
    private static void Require(bool condition, string message)
    {
        if (!condition) throw new InvalidOperationException(message);
    }

    [STAThread]
    private static void Main()
    {
        var screen = new Rectangle(-2560, 160, 2560, 1440);
        int glowWidth = (int)(DesktopOverlay.GlowWidth * 1.5f);
        var top = new Rectangle(screen.Left, screen.Top, screen.Width, glowWidth);
        var left = new Rectangle(screen.Left, top.Bottom, glowWidth, 1);
        var pixels = DesktopOverlay.RenderGlow(top, screen, 1.5f);
        var seam = DesktopOverlay.RenderGlow(left, screen, 1.5f);
        for (int x = 0; x < left.Width; x++)
            Require(pixels[(top.Height - 1) * top.Width + x] == seam[x], "Glow must be continuous between surfaces.");
        for (int y = 1; y < top.Height; y++)
        {
            int previous = (int)((uint)pixels[(y - 1) * top.Width + 200] >> 24);
            int alpha = (int)((uint)pixels[y * top.Width + 200] >> 24);
            Require(alpha <= previous && previous - alpha < 14, "Glow needs a smooth, monotonic falloff.");
        }
        Require(pixels[200] != 0 && pixels[(top.Height - 1) * top.Width + 200] == 0, "The glow should dissolve into the desktop.");

        var activity = new DesktopOverlay.Activity();
        Require(activity.OpacityAt(0) == 0, "Enabling a session should not display an overlay.");
        activity.Begin(1);
        Require(activity.OpacityAt(1.2) > 0 && activity.OpacityAt(1.2) < 1, "Activity should fade in.");
        activity.End(2);
        activity.Begin(7);
        Require(activity.OpacityAt(8) == 1, "Continuous input must keep the overlay visible.");
        activity.End(9);
        Require(activity.OpacityAt(18.99) == 1, "Idle grace should bridge input pauses for ten seconds.");
        var fading = activity.OpacityAt(19.2);
        Require(fading > 0 && fading < 1, "Idle overlay should fade smoothly.");
        activity.Begin(19.2);
        Require(activity.OpacityAt(19.2) == fading, "Activity should reverse the fade without a jump.");
        activity.Fade(20);
        Require(activity.OpacityAt(21) == 0, "Stop should remove the overlay.");

        Require(DesktopFrame.ImagePixelToDesktop(0, 1920, -2560, 2560) == -2560, "Negative desktop origins must map exactly.");
        Require(DesktopFrame.ImagePixelToDesktop(1919, 1920, -2560, 2560) == -1, "The final image pixel must stay inside the display.");
        Require(DesktopFrame.ImagePixelToDesktop(75, 200, -127, 200) == -52, "Window crops must retain their screen offset.");
        Require(Win32.NormalizeCoordinate(-52, -2560, 4480) > 0, "Virtual desktop normalization must account for negative origins.");
        Console.WriteLine("Computer Use render, idle timing and coordinate checks passed.");
    }
}
