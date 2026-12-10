using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

internal sealed class DesktopFixture : Form, IMessageFilter
{
    private delegate bool EnumWindow(IntPtr window, IntPtr parameter);
    [StructLayout(LayoutKind.Sequential)]
    private struct WindowRect { internal int Left, Top, Right, Bottom; }
    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindow callback, IntPtr parameter);
    [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr parent, EnumWindow callback, IntPtr parameter);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr window, out WindowRect bounds);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassName(IntPtr window, StringBuilder name, int length);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr SendMessageTimeout(IntPtr window, uint message, UIntPtr capacity, StringBuilder text,
        uint flags, uint timeout, out IntPtr result);

    private readonly JavaScriptSerializer json = new JavaScriptSerializer();
    private readonly RichTextBox editor;
    private int left, right, doubles, drag, scroll;
    private Point down;

    [STAThread]
    private static void Main()
    {
        Console.InputEncoding = new UTF8Encoding(false);
        Console.OutputEncoding = new UTF8Encoding(false);
        Win32.SetProcessDpiAwarenessContext(new IntPtr(-4));
        Application.EnableVisualStyles();
        using (var fixture = new DesktopFixture())
        {
            Application.AddMessageFilter(fixture);
            fixture.Run();
        }
    }

    private DesktopFixture()
    {
        Text = "AIUI Computer Use test target";
        AutoScaleMode = AutoScaleMode.None;
        StartPosition = FormStartPosition.Manual;
        FormBorderStyle = FormBorderStyle.None;
        Bounds = Screen.PrimaryScreen.Bounds;
        BackColor = Color.FromArgb(26, 64, 122);
        TopMost = true;
        editor = new RichTextBox {
            Bounds = new Rectangle(250, 260, 500, 220), Text = "initial", Font = new Font("Segoe UI", 16)
        };
        Controls.Add(editor);
        Controls.Add(new Label {
            Text = "Native menu target", Bounds = new Rectangle(40, 70, 180, 48),
            ContextMenu = new ContextMenu(new[] { new MenuItem("Fixture command") })
        });
        MouseDown += (sender, args) => {
            if (args.Button == MouseButtons.Left) { left++; down = args.Location; }
            if (args.Button == MouseButtons.Right) right++;
        };
        MouseMove += (sender, args) => {
            if (args.Button == MouseButtons.Left && args.Location != down) drag++;
        };
    }

    public bool PreFilterMessage(ref Message message)
    {
        if (message.Msg == 0x203 && message.HWnd == Handle) doubles++;
        if (message.Msg == 0x20A || message.Msg == 0x20E) scroll++;
        return false;
    }

    private void Run()
    {
        var handle = Handle;
        Task.Run(() => {
            string line;
            while ((line = Console.ReadLine()) != null)
            {
                var args = json.Deserialize<Dictionary<string, object>>(line);
                try
                {
                    object result;
                    if ((string)args["action"] == "button")
                        result = FindButton((int)args["pid"], (string)args["name"], (bool)args["click"]);
                    else result = Invoke(new Func<object>(() => Execute((string)args["action"], args)));
                    Console.WriteLine(json.Serialize(result));
                }
                catch (Exception error) { Console.WriteLine(json.Serialize(new { error = error.Message })); }
            }
            BeginInvoke(new Action(Application.ExitThread));
        });
        Application.Run();
    }

    private static bool FindButton(int processId, string name, bool click)
    {
        if (processId == 0)
        {
            var helpers = Process.GetProcessesByName("AIUIComputerUse");
            try { if (helpers.Length != 1) return false; processId = helpers[0].Id; }
            finally { foreach (var helper in helpers) helper.Dispose(); }
        }
        bool found = false;
        EnumWindows((window, ignored) =>
        {
            uint owner;
            Win32.GetWindowThreadProcessId(window, out owner);
            if (owner != processId || !IsWindowVisible(window)) return true;
            EnumChildWindows(window, (child, unused) =>
            {
                if (!IsWindowVisible(child)) return true;
                var className = new StringBuilder(128);
                GetClassName(child, className, className.Capacity);
                string controlClass = className.ToString();
                if (controlClass.IndexOf("button", StringComparison.OrdinalIgnoreCase) < 0 &&
                    controlClass.IndexOf("static", StringComparison.OrdinalIgnoreCase) < 0) return true;
                var title = new StringBuilder(128);
                IntPtr result;
                SendMessageTimeout(child, 0x000D, new UIntPtr(128), title, 2, 150, out result); // WM_GETTEXT
                if (title.ToString().Replace("&", "") != name) return true;
                WindowRect bounds;
                if (!GetWindowRect(child, out bounds) || bounds.Right <= bounds.Left || bounds.Bottom <= bounds.Top) return true;
                if (click) ClickAt(new Point((bounds.Left + bounds.Right) / 2, (bounds.Top + bounds.Bottom) / 2));
                found = true;
                return false;
            }, IntPtr.Zero);
            return !found;
        }, IntPtr.Zero);
        return found;
    }

    private static void ClickAt(Point point)
    {
        var move = Win32.Move(point);
        var down = Win32.Mouse(Win32.LeftDown);
        var up = Win32.Mouse(Win32.LeftUp);
        move.Data.Mouse.Tag = down.Data.Mouse.Tag = up.Data.Mouse.Tag = UIntPtr.Zero;
        Win32.Send(move, down, up);
    }

    private object Execute(string action, Dictionary<string, object> args)
    {
        if (action == "show") { Show(); Activate(); editor.Focus(); }
        if (action == "focus_fixture") ClickAt(PointToScreen(new Point(65, 90)));
        if (action == "focus_window") Win32.SetForegroundWindow(new IntPtr(long.Parse((string)args["handle"])));
        if (action == "hide") Hide();
        if (action == "color") BackColor = Color.FromArgb(154, 52, 40);
        if (action == "click_at")
            ClickAt(new Point((int)args["x"], (int)args["y"]));
        if (action == "escape")
        {
            var press = Win32.Key(27, false);
            var release = Win32.Key(27, true);
            press.Data.Keyboard.Tag = release.Data.Keyboard.Tag = UIntPtr.Zero;
            Win32.Send(press, release);
        }
        if (action == "move")
        {
            var input = Win32.Move(new Point(Left + 700, Top + 510));
            input.Data.Mouse.Tag = UIntPtr.Zero;
            Win32.Send(input);
        }
        var point = Cursor.Position;
        uint foregroundPid;
        Win32.GetWindowThreadProcessId(Win32.GetForegroundWindow(), out foregroundPid);
        return new { left, right, doubles, drag, scroll, foregroundPid, text = editor.Text, cursorX = point.X, cursorY = point.Y,
            x = Left, y = Top, width = Width, height = Height };
    }
}
