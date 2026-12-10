using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;

internal sealed class DesktopFrame : IDisposable
{
    private static readonly ImageCodecInfo Jpeg = ImageCodecInfo.GetImageEncoders().First(codec => codec.MimeType == "image/jpeg");
    private Bitmap bitmap;
    internal readonly Rectangle Bounds;
    internal readonly string Id = Guid.NewGuid().ToString("N");
    internal readonly int Display;
    internal readonly Win32.ForegroundState State;
    internal IntPtr Foreground { get { return State.Window; } }
    internal readonly string ForegroundTitle;
    internal readonly bool Stable;
    internal readonly IntPtr Window;
    internal readonly Rectangle WindowBounds;
    internal readonly Point? Cursor;
    internal readonly int[] Sample;
    internal readonly int Width, Height;
    private readonly bool lossless;

    internal DesktopFrame(int display, Rectangle bounds, IntPtr window, bool closeUp, IntPtr[] overlays)
    {
        Display = display;
        Bounds = bounds;
        Window = window;
        if (window != IntPtr.Zero) WindowBounds = Win32.WindowBounds(window);
        State = Win32.ReadForeground();
        ForegroundTitle = Win32.WindowTitle(Foreground);
        var full = new Bitmap(bounds.Width, bounds.Height, PixelFormat.Format24bppRgb);
        try
        {
            // GDI can paint black rectangles in place of capture-excluded layered
            // windows. Remove only our indicators from composition for the pixel copy.
            int cloaked = 0;
            try
            {
                for (; cloaked < overlays.Length; cloaked++) Win32.Cloak(overlays[cloaked], true);
                if (cloaked > 0) Win32.DwmFlush();
                using (var graphics = Graphics.FromImage(full))
                    graphics.CopyFromScreen(bounds.Location, Point.Empty, bounds.Size);
            }
            finally
            {
                while (cloaked > 0) Win32.Cloak(overlays[--cloaked], false);
            }
            Stable = State.Matches(Win32.ReadForeground());
            double scale = Math.Min(1, 1920.0 / Math.Max(bounds.Width, bounds.Height));
            Width = Math.Max(1, (int)Math.Round(bounds.Width * scale));
            Height = Math.Max(1, (int)Math.Round(bounds.Height * scale));
            lossless = closeUp && (long)Width * Height <= 1300000;
            var position = System.Windows.Forms.Cursor.Position;
            if (bounds.Contains(position))
                Cursor = new Point((int)((long)(position.X - bounds.Left) * Width / bounds.Width),
                    (int)((long)(position.Y - bounds.Top) * Height / bounds.Height));
            if (full.Width == Width && full.Height == Height)
            {
                bitmap = full;
                full = null;
            }
            else bitmap = Resize(full, Width, Height);
        }
        finally { if (full != null) full.Dispose(); }
        using (var thumbnail = Resize(bitmap, 160, 90))
        {
            var data = thumbnail.LockBits(new Rectangle(Point.Empty, thumbnail.Size), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
            try
            {
                Sample = new int[thumbnail.Width * thumbnail.Height];
                for (int y = 0; y < thumbnail.Height; y++)
                    System.Runtime.InteropServices.Marshal.Copy(IntPtr.Add(data.Scan0, y * data.Stride), Sample, y * thumbnail.Width, thumbnail.Width);
            }
            finally { thumbnail.UnlockBits(data); }
        }
    }

    private static Bitmap Resize(Bitmap source, int width, int height)
    {
        var resized = new Bitmap(width, height, PixelFormat.Format24bppRgb);
        using (var graphics = Graphics.FromImage(resized))
        {
            graphics.InterpolationMode = InterpolationMode.HighQualityBicubic;
            graphics.DrawImage(source, 0, 0, width, height);
        }
        return resized;
    }

    internal Point PointAt(int x, int y)
    {
        if (x < 0 || y < 0 || x >= Width || y >= Height)
            throw new ArgumentException("Coordinates must lie inside the screenshot.");
        return new Point(ImagePixelToDesktop(x, Width, Bounds.X, Bounds.Width),
            ImagePixelToDesktop(y, Height, Bounds.Y, Bounds.Height));
    }

    internal static int ImagePixelToDesktop(int pixel, int imageSize, int origin, int desktopSize)
    {
        return origin + (int)((2L * pixel + 1) * desktopSize / (2L * imageSize));
    }

    internal bool ChangedFrom(DesktopFrame previous)
    {
        if (!State.Matches(previous.State)) return true;
        int changed = 0;
        for (int i = 0; i < Sample.Length; i++)
        {
            int first = previous.Sample[i], second = Sample[i];
            int difference = Math.Abs((first >> 16 & 255) - (second >> 16 & 255))
                + Math.Abs((first >> 8 & 255) - (second >> 8 & 255)) + Math.Abs((first & 255) - (second & 255));
            if (difference >= 52 && ++changed >= 3) return true;
        }
        return false;
    }

    internal string Encode()
    {
        using (var stream = new MemoryStream())
        {
            if (lossless) bitmap.Save(stream, ImageFormat.Png);
            else
            {
                using (var parameters = new EncoderParameters(1))
                {
                    parameters.Param[0] = new EncoderParameter(Encoder.Quality, 92L);
                    bitmap.Save(stream, Jpeg, parameters);
                }
            }
            return (lossless ? "data:image/png;base64," : "data:image/jpeg;base64,") + Convert.ToBase64String(stream.ToArray());
        }
    }

    public void Dispose()
    {
        if (bitmap == null) return;
        bitmap.Dispose();
        bitmap = null;
    }
}
