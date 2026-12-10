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
    internal readonly IntPtr Foreground;
    internal readonly int[] Sample;
    internal readonly int Width, Height;

    internal DesktopFrame(int display, Rectangle bounds)
    {
        Display = display;
        Bounds = bounds;
        using (var full = new Bitmap(bounds.Width, bounds.Height, PixelFormat.Format24bppRgb))
        {
            using (var graphics = Graphics.FromImage(full))
                graphics.CopyFromScreen(bounds.Location, Point.Empty, bounds.Size);
            Foreground = Win32.GetForegroundWindow();
            double scale = Math.Min(1, 1920.0 / Math.Max(bounds.Width, bounds.Height));
            Width = Math.Max(1, (int)Math.Round(bounds.Width * scale));
            Height = Math.Max(1, (int)Math.Round(bounds.Height * scale));
            bitmap = Resize(full, Width, Height);
        }
        using (var thumbnail = Resize(bitmap, 80, 45))
        {
            Sample = new int[thumbnail.Width * thumbnail.Height];
            for (int y = 0; y < thumbnail.Height; y++)
                for (int x = 0; x < thumbnail.Width; x++)
                    Sample[y * thumbnail.Width + x] = thumbnail.GetPixel(x, y).ToArgb();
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
        return new Point(Bounds.X + (int)((x + 0.5) * Bounds.Width / Width),
            Bounds.Y + (int)((y + 0.5) * Bounds.Height / Height));
    }

    internal bool ChangedFrom(DesktopFrame previous)
    {
        if (Foreground != previous.Foreground) return true;
        int changed = 0;
        for (int i = 0; i < Sample.Length; i++)
        {
            int first = previous.Sample[i], second = Sample[i];
            int difference = Math.Abs((first >> 16 & 255) - (second >> 16 & 255))
                + Math.Abs((first >> 8 & 255) - (second >> 8 & 255)) + Math.Abs((first & 255) - (second & 255));
            if (difference >= 64 && ++changed >= 3) return true;
        }
        return false;
    }

    internal string Encode()
    {
        using (var stream = new MemoryStream())
        using (var parameters = new EncoderParameters(1))
        {
            parameters.Param[0] = new EncoderParameter(Encoder.Quality, 85L);
            bitmap.Save(stream, Jpeg, parameters);
            return "data:image/jpeg;base64," + Convert.ToBase64String(stream.ToArray());
        }
    }

    public void Dispose()
    {
        if (bitmap == null) return;
        bitmap.Dispose();
        bitmap = null;
    }
}
