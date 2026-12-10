using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

internal sealed class Controller : IDisposable
{
    private const int KeyboardHook = 13;
    private const int MaxJsonLength = 8 * 1024 * 1024;
    private readonly uint ownerProcess, helperProcess;
    private readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = MaxJsonLength };
    private readonly object output = new object();
    private readonly CancellationTokenSource lifetime = new CancellationTokenSource();
    private readonly Control dispatcher = new Control();
    private readonly Win32.InputHook keyboardCallback;
    private readonly Screen[] screens;
    private readonly List<DesktopOverlay> overlays = new List<DesktopOverlay>();
    private readonly Dictionary<string, WindowTarget> windowTargets = new Dictionary<string, WindowTarget>();
    private IntPtr keyboardHook;
    private string stopReason;
    private DesktopFrame frame;
    private bool busy, holdingMouse;

    private sealed class WindowTarget
    {
        internal IntPtr Handle;
        internal uint Process;
        internal string Title;
    }

    [STAThread]
    private static void Main(string[] args)
    {
        Console.InputEncoding = new UTF8Encoding(false);
        Console.OutputEncoding = new UTF8Encoding(false);
        try
        {
            if (!Win32.SetProcessDpiAwarenessContext(new IntPtr(-4)))
                throw new InvalidOperationException("Per-monitor DPI awareness is unavailable.");
            uint owner = Win32.RequireElectronParent(args);
            Application.EnableVisualStyles();
            using (var controller = new Controller(owner)) controller.Run();
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error.Message);
            Environment.ExitCode = 1;
        }
    }

    private Controller(uint owner)
    {
        ownerProcess = owner;
        using (var process = Process.GetCurrentProcess()) helperProcess = (uint)process.Id;
        screens = Screen.AllScreens.OrderByDescending(screen => screen.Primary)
            .ThenBy(screen => screen.DeviceName, StringComparer.Ordinal).ToArray();
        keyboardCallback = OnKeyboard;
    }

    private void Run()
    {
        if (screens.Length == 0) throw new InvalidOperationException("No Windows display is available.");
        // Create the marshaling handle and WinForms synchronization context on the hook thread.
        var handle = dispatcher.Handle;
        var module = Win32.GetModuleHandle(null);
        keyboardHook = Win32.SetWindowsHookEx(KeyboardHook, keyboardCallback, module, 0);
        if (keyboardHook == IntPtr.Zero)
            throw new InvalidOperationException("Windows input monitoring is unavailable.");
        SystemEvents.DisplaySettingsChanged += OnDisplayChange;
        SystemEvents.SessionSwitch += OnSessionSwitch;
        Task.Run((Action)ReadRequests);
        Application.Run();
    }

    private void ReadRequests()
    {
        try
        {
            string line;
            while (Volatile.Read(ref stopReason) == null && (line = Console.ReadLine()) != null)
            {
                string request = line;
                dispatcher.BeginInvoke(new Action(() => Dispatch(request)));
            }
        }
        catch (IOException) { }
        catch (InvalidOperationException) { }
        finally { Stop("revoked"); }
    }

    private async void Dispatch(string request)
    {
        if (Volatile.Read(ref stopReason) != null) return;
        if (busy) { Stop("helper_error"); return; }
        busy = true;
        bool showActivity = false;
        object result;
        try
        {
            var args = json.Deserialize<Dictionary<string, object>>(request);
            object passive;
            showActivity = !args.TryGetValue("passive", out passive) || !object.Equals(passive, true);
            if (showActivity)
            {
                if (overlays.Count == 0)
                {
                    try
                    {
                        foreach (var screen in screens) overlays.Add(new DesktopOverlay(screen.Bounds, () => Stop("stop_button")));
                    }
                    catch (Exception)
                    {
                        Stop("controller_unavailable");
                        return;
                    }
                }
                bool showing = !overlays[0].Visible;
                foreach (var overlay in overlays) overlay.BeginOperation();
                if (showing) Win32.DwmFlush();
            }
            result = await Execute(args);
        }
        catch (OperationCanceledException) { return; }
        catch (Exception error) { result = new { success = false, error = error.Message }; }
        finally
        {
            if (showActivity) foreach (var overlay in overlays) overlay.EndOperation();
            busy = false;
        }
        try { await Task.Run(() => Write(result)); }
        catch (Exception) { Stop("helper_error"); }
    }

    private void Write(object result, bool stopped = false)
    {
        try
        {
            var line = new JavaScriptSerializer { MaxJsonLength = MaxJsonLength }.Serialize(result);
            lock (output)
                if (stopped || Volatile.Read(ref stopReason) == null) Console.WriteLine(line);
        }
        catch (IOException) { Stop("revoked"); }
    }

    private void Stop(string reason)
    {
        // The hook and the pipe-reader both revoke immediately. UI cleanup is
        // posted so it never runs inside a low-level hook callback.
        if (Interlocked.CompareExchange(ref stopReason, reason, null) != null) return;
        try
        {
            dispatcher.BeginInvoke(new Action(async () => {
                lifetime.Cancel();
                ReleaseMouse();
                foreach (var overlay in overlays) overlay.FadeOut();
                await Task.Run(() => Write(new { @event = "stopped", reason }, true));
                if (overlays.Any(overlay => overlay.Visible))
                    await Task.Delay((int)(DesktopOverlay.FadeSeconds * 1000) + 50);
                Application.ExitThread();
            }));
        }
        catch (InvalidOperationException) { }
    }

    private void OnDisplayChange(object sender, EventArgs args) { Stop("display_changed"); }

    private void OnSessionSwitch(object sender, SessionSwitchEventArgs args)
    {
        if (args.Reason == SessionSwitchReason.SessionLock || args.Reason == SessionSwitchReason.SessionLogoff ||
            args.Reason == SessionSwitchReason.ConsoleDisconnect || args.Reason == SessionSwitchReason.RemoteDisconnect)
            Stop("desktop_unavailable");
    }

    private IntPtr OnKeyboard(int code, IntPtr message, IntPtr data)
    {
        if (code >= 0 && (message.ToInt64() == 0x100 || message.ToInt64() == 0x104))
        {
            var value = Marshal.PtrToStructure<Win32.KeyboardEvent>(data);
            if (value.Key == 0x1B && ((value.Flags & 0x10) == 0 || value.Tag != Win32.InputTag))
                Stop("escape");
        }
        return Win32.CallNextHookEx(keyboardHook, code, message, data);
    }

    private void CheckActive()
    {
        if (Volatile.Read(ref stopReason) != null) throw new OperationCanceledException();
    }

    private void Inject(params Win32.Input[] inputs)
    {
        CheckActive();
        Win32.Send(inputs);
    }

    private async Task Pause(int duration)
    {
        await Task.Delay(duration, lifetime.Token);
        CheckActive();
    }

    private static string StringArg(Dictionary<string, object> args, string name)
    {
        object value;
        return args.TryGetValue(name, out value) ? value as string : null;
    }

    private static int IntArg(Dictionary<string, object> args, string name, int min, int max, int? fallback = null)
    {
        object value;
        if (!args.TryGetValue(name, out value) && fallback.HasValue) return fallback.Value;
        if (value is int && (int)value >= min && (int)value <= max) return (int)value;
        throw new ArgumentException(name + " must be an integer from " + min + " to " + max + ".");
    }

    private Point FramePoint(Dictionary<string, object> args, string x, string y)
    {
        return frame.PointAt(IntArg(args, x, 0, frame.Width - 1), IntArg(args, y, 0, frame.Height - 1));
    }

    private int DisplayFor(Screen selected)
    {
        return Math.Max(1, Array.FindIndex(screens, screen => screen.DeviceName == selected.DeviceName) + 1);
    }

    private int CurrentDisplay(bool fresh)
    {
        if (!fresh && frame != null) return frame.Display;
        var foreground = Win32.GetForegroundWindow();
        return DisplayFor(foreground != IntPtr.Zero ? Screen.FromHandle(foreground) : Screen.FromPoint(Cursor.Position));
    }

    private void InvalidateFrame()
    {
        if (frame != null) frame.Dispose();
        frame = null;
    }

    private async Task<object> Observe(int display, string error = null, int? timeout = null,
        string inputStatus = null, Rectangle? region = null, IntPtr window = default(IntPtr),
        bool listWindows = false, bool initial = false)
    {
        var screenBounds = screens[display - 1].Bounds;
        var bounds = region ?? screenBounds;
        var windowBounds = window == IntPtr.Zero ? Rectangle.Empty : Win32.WindowBounds(window);
        var timer = Stopwatch.StartNew();
        bool changed = false;
        int unstableCaptures = 0;
        var indicators = overlays.SelectMany(overlay => overlay.CaptureWindows()).ToArray();
        try
        {
            while (true)
            {
                CheckActive();
                using (var observed = await Task.Run(() => new DesktopFrame(display, bounds, window,
                    window != IntPtr.Zero || bounds != screenBounds, indicators)))
                {
                    CheckActive();
                    if (window != IntPtr.Zero && (observed.Foreground != window || Win32.GetForegroundWindow() != window))
                        return await Observe(CurrentDisplay(true), error, inputStatus: inputStatus);
                    if (window != IntPtr.Zero && (windowBounds != observed.WindowBounds || observed.WindowBounds != Win32.WindowBounds(window) ||
                        timeout.HasValue && observed.WindowBounds != frame.WindowBounds))
                        return await Observe(CurrentDisplay(true), error, inputStatus: inputStatus);
                    changed = timeout.HasValue && observed.ChangedFrom(frame);
                    if (!timeout.HasValue || changed || timer.ElapsedMilliseconds >= timeout.Value)
                    {
                        uint foregroundProcess;
                        Win32.GetWindowThreadProcessId(observed.Foreground, out foregroundProcess);
                        bool aiui = foregroundProcess == ownerProcess || foregroundProcess == helperProcess;
                        var windows = listWindows || initial && aiui ? ListWindows(observed.Foreground) : null;
                        string image = await Task.Run(() => observed.Encode());
                        CheckActive();
                        if (!observed.Stable || !observed.State.Matches(Win32.ReadForeground()))
                        {
                            if (++unstableCaptures >= 3)
                                throw new InvalidOperationException("Window focus or menu state changed during capture.");
                            continue;
                        }
                        var metadata = new {
                            frame_id = observed.Id, display_id = display, width = observed.Width, height = observed.Height,
                            view = window != IntPtr.Zero && bounds == Rectangle.Intersect(screenBounds, observed.WindowBounds)
                                ? "window" : bounds == screenBounds ? "display" : "region",
                            cursor = observed.Cursor.HasValue ? new { x = observed.Cursor.Value.X, y = observed.Cursor.Value.Y } : null,
                            foreground_is_aiui = aiui, foreground_title = observed.ForegroundTitle,
                            native_menu_active = observed.State.NativeMenuActive
                        };
                        // Retain a small comparison sample and the coordinate map only.
                        InvalidateFrame();
                        frame = observed;
                        return new {
                            success = error == null, error, input_status = inputStatus,
                            changed = timeout.HasValue ? (bool?)changed : null,
                            observation = metadata, dataUrl = image, windows, displays = screens.Select((screen, index) => new {
                                display_id = index + 1, primary = screen.Primary
                            }).ToArray()
                        };
                    }
                }
                await Pause(Math.Max(1, (int)Math.Min(200, timeout.Value - timer.ElapsedMilliseconds)));
            }
        }
        catch (OperationCanceledException) { throw; }
        catch (Exception exception)
        {
            InvalidateFrame();
            return new { success = false, needs_observation = true, input_status = inputStatus,
                error = (error == null ? "" : error + " ") + "Desktop capture failed. Call observe to refresh. " + exception.Message };
        }
    }

    private void ClickThrough(bool enabled)
    {
        foreach (var overlay in overlays) overlay.SetClickThrough(enabled);
    }

    private string TargetError(IntPtr window)
    {
        uint process;
        if (Win32.GetWindowThreadProcessId(window, out process) == 0)
            return "The target window is unavailable. Inspect the new screenshot.";
        if (process == ownerProcess || process == helperProcess)
            return "AIUI windows and Computer Use controls require direct user interaction.";
        return null;
    }

    private List<object> ListWindows(IntPtr foreground)
    {
        windowTargets.Clear();
        var windows = new List<object>();
        IntPtr foregroundOwner = Win32.RootOwner(foreground);
        foreach (var handle in Win32.AppWindows())
        {
            uint process;
            if (Win32.GetWindowThreadProcessId(handle, out process) == 0 || process == ownerProcess || process == helperProcess) continue;
            string title = Win32.WindowTitle(handle);
            if (title.Length == 0) continue;
            string id = Guid.NewGuid().ToString("N").Substring(0, 12);
            windowTargets.Add(id, new WindowTarget { Handle = handle, Title = title, Process = process });
            windows.Add(new { window_id = id, title, minimized = Win32.IsIconic(handle), foreground = handle == foregroundOwner });
            if (windows.Count == 40) break;
        }
        return windows;
    }

    private async Task<object> ActivateWindow(string id)
    {
        WindowTarget target;
        uint process;
        if (id == null || !windowTargets.TryGetValue(id, out target) || !Win32.IsAppWindow(target.Handle) ||
            Win32.GetWindowThreadProcessId(target.Handle, out process) == 0 || process != target.Process ||
            Win32.WindowTitle(target.Handle) != target.Title)
            return await Observe(CurrentDisplay(true), "The window list changed. Use the refreshed list.",
                inputStatus: "not_sent", listWindows: true);
        var targetError = TargetError(target.Handle);
        if (targetError != null) return await Observe(CurrentDisplay(true), targetError, inputStatus: "not_sent");
        CheckActive();
        if (Win32.IsIconic(target.Handle))
        {
            Win32.ShowWindowAsync(target.Handle, 9);
            for (int i = 0; i < 8 && Win32.IsIconic(target.Handle); i++) await Pause(50);
        }
        Win32.SetForegroundWindow(target.Handle);
        for (int i = 0; i < 8 && Win32.RootOwner(Win32.GetForegroundWindow()) != Win32.RootOwner(target.Handle); i++)
            await Pause(50);
        var foreground = Win32.GetForegroundWindow();
        int display = CurrentDisplay(true);
        if (foreground == IntPtr.Zero || Win32.RootOwner(foreground) != Win32.RootOwner(target.Handle) || Win32.IsIconic(target.Handle))
            return await Observe(display, "Windows did not bring that window forward. Use the taskbar or Alt+Tab.",
                inputStatus: "uncertain");
        // Wait briefly for the restored window to paint before measuring its visible bounds.
        await Pause(125);
        if (foreground != Win32.GetForegroundWindow())
            return await Observe(CurrentDisplay(true), "The foreground changed during window activation.", inputStatus: "uncertain");
        return await ObserveWindow(display, foreground, inputStatus: "sent");
    }

    private async Task<object> ObserveWindow(int display, IntPtr window, string error = null, string inputStatus = null)
    {
        var visible = Rectangle.Intersect(screens[display - 1].Bounds, Win32.WindowBounds(window));
        return visible.Width <= 0 || visible.Height <= 0
            ? await Observe(display, error, inputStatus: inputStatus)
            : await Observe(display, error, inputStatus: inputStatus, region: visible, window: window);
    }

    private static bool IsShellShortcut(string keys)
    {
        string shortcut = string.Join("+", keys.Split('+').Select(key => key.Trim().ToUpperInvariant()));
        return shortcut == "ALT+TAB" || shortcut == "ALT+SHIFT+TAB" || shortcut == "SHIFT+ALT+TAB" ||
            shortcut == "WIN" || shortcut == "WIN+TAB" || shortcut == "WIN+D" ||
            shortcut == "WIN+R" || shortcut == "WIN+E" || shortcut.Length == 5 && shortcut.StartsWith("WIN+", StringComparison.Ordinal)
                && shortcut[4] >= '0' && shortcut[4] <= '9';
    }

    private IntPtr TargetAt(Point point)
    {
        ClickThrough(true);
        try { return Win32.RootAt(point); }
        finally { ClickThrough(false); }
    }

    private static readonly Dictionary<string, ushort> NamedKeys = new Dictionary<string, ushort>(StringComparer.OrdinalIgnoreCase) {
        { "ctrl", 0x11 }, { "shift", 0x10 }, { "alt", 0x12 }, { "win", 0x5B },
        { "enter", 0x0D }, { "tab", 9 }, { "escape", 0x1B }, { "esc", 0x1B }, { "space", 0x20 },
        { "backspace", 8 }, { "delete", 0x2E }, { "insert", 0x2D }, { "left", 0x25 }, { "up", 0x26 },
        { "right", 0x27 }, { "down", 0x28 }, { "pageup", 0x21 }, { "pagedown", 0x22 }, { "home", 0x24 }, { "end", 0x23 }
    };

    private static ushort ParseKey(string name)
    {
        string key = name.Trim().ToUpperInvariant();
        ushort value;
        if (NamedKeys.TryGetValue(key, out value)) return value;
        if (key.Length == 1 && (key[0] >= 'A' && key[0] <= 'Z' || key[0] >= '0' && key[0] <= '9')) return key[0];
        int function;
        if (key.StartsWith("F", StringComparison.Ordinal) && int.TryParse(key.Substring(1), out function) && function >= 1 && function <= 24)
            return (ushort)(0x6F + function);
        throw new ArgumentException("Unsupported key. Use a documented Windows key name.");
    }

    private static Win32.Input[] Shortcut(string keys)
    {
        if (string.IsNullOrEmpty(keys) || keys.Length > 80) throw new ArgumentException("keys is required.");
        var parsed = keys.Split('+').Select(ParseKey).ToArray();
        if (parsed.Length > 5 || parsed.Distinct().Count() != parsed.Length ||
            parsed.Take(parsed.Length - 1).Any(key => key != 0x10 && key != 0x11 && key != 0x12 && key != 0x5B))
            throw new ArgumentException("Use modifier keys followed by one key, for example Ctrl+Shift+S.");
        return parsed.Select(key => Win32.Key(key, false)).Concat(parsed.Reverse().Select(key => Win32.Key(key, true))).ToArray();
    }

    private async Task TypeText(string text, IntPtr target)
    {
        var focusedControl = Win32.FocusedControl();
        var inputs = new List<Win32.Input>();
        for (int i = 0; i < text.Length; i++)
        {
            char character = text[i];
            // VK_PACKET delivers text without clipboard changes or shortcut keys.
            inputs.Add(Win32.Key(0, false, character));
            inputs.Add(Win32.Key(0, true, character));
            if (i == text.Length - 1 || inputs.Count >= 16 && !char.IsHighSurrogate(character))
            {
                if (Win32.GetForegroundWindow() != target || Win32.FocusedControl() != focusedControl)
                    throw new InvalidOperationException("The focused control changed during text input.");
                Inject(inputs.ToArray());
                inputs.Clear();
                if (i < text.Length - 1) await Pause(18);
            }
        }
    }

    private void ReleaseMouse()
    {
        if (!holdingMouse) return;
        holdingMouse = false;
        try { Win32.Send(Win32.Mouse(Win32.LeftUp)); }
        catch (InvalidOperationException) { }
    }

    private async Task Drag(Point from, Point to)
    {
        Inject(Win32.Move(from), Win32.Mouse(Win32.LeftDown));
        holdingMouse = true;
        try
        {
            for (int step = 1; step <= 16; step++)
            {
                await Pause(18);
                var point = new Point(from.X + (to.X - from.X) * step / 16, from.Y + (to.Y - from.Y) * step / 16);
                Inject(Win32.Move(point));
            }
        }
        finally { ReleaseMouse(); }
    }

    private async Task<object> Execute(Dictionary<string, object> args)
    {
        string action = StringArg(args, "action");
        if (action == "observe")
        {
            object passive;
            bool fresh = args.TryGetValue("passive", out passive) && object.Equals(passive, true);
            if (fresh) windowTargets.Clear();
            return await Observe(IntArg(args, "display_id", 1, screens.Length, CurrentDisplay(fresh)), initial: fresh);
        }
        if (action == "list_windows") return await Observe(CurrentDisplay(true), listWindows: true);
        if (action == "activate_window") return await ActivateWindow(StringArg(args, "window_id"));
        if (frame == null || StringArg(args, "frame_id") != frame.Id)
            return new { success = false, needs_observation = true, input_status = "not_sent",
                error = "The desktop frame expired. Call observe to refresh it." };
        int display = frame.Display;
        var region = frame.Bounds;
        var window = frame.Window;
        if (window != IntPtr.Zero && (Win32.GetForegroundWindow() != frame.Foreground ||
            Win32.WindowBounds(window) != frame.WindowBounds))
            return await Observe(CurrentDisplay(true), "The window moved or lost focus. Inspect the new desktop view.",
                inputStatus: "not_sent");
        if (action == "zoom")
        {
            Point start = FramePoint(args, "x", "y");
            Point end = FramePoint(args, "to_x", "to_y");
            if (start.X >= end.X || start.Y >= end.Y)
                throw new ArgumentException("The zoom rectangle needs a top-left and a bottom-right corner.");
            return await Observe(display, region: Rectangle.FromLTRB(start.X, start.Y, end.X + 1, end.Y + 1), window: window);
        }
        if (action == "wait_for_change")
            return await Observe(display, timeout: IntArg(args, "timeout_ms", 200, 10000, 3000), region: region, window: window);

        Point? point = null;
        Point destination = Point.Empty;
        string text = null;
        Win32.Input[] inputs = null;
        bool shellShortcut = false;
        switch (action)
        {
            case "move": case "click": case "double_click": case "right_click": case "drag": case "scroll":
                point = FramePoint(args, "x", "y");
                if (action == "drag")
                {
                    destination = FramePoint(args, "to_x", "to_y");
                    var destinationWindow = TargetAt(destination);
                    var destinationError = TargetError(destinationWindow);
                    if (destinationError != null) return await Observe(display, destinationError, inputStatus: "not_sent");
                    if (window != IntPtr.Zero && Win32.RootOwner(destinationWindow) != Win32.RootOwner(window))
                        return await Observe(display, "The drag destination is outside the presented window.", inputStatus: "not_sent");
                }
                break;
            case "press_key": case "type_text": break;
            default: throw new ArgumentException("Unknown Computer Use action.");
        }
        switch (action)
        {
            case "move": inputs = new[] { Win32.Move(point.Value) }; break;
            case "scroll":
                int vertical = IntArg(args, "delta_y", -12, 12, 0);
                int horizontal = IntArg(args, "delta_x", -12, 12, 0);
                var scroll = new List<Win32.Input> { Win32.Move(point.Value) };
                if (vertical != 0) scroll.Add(Win32.Mouse(Win32.Wheel, -120 * vertical));
                if (horizontal != 0) scroll.Add(Win32.Mouse(Win32.HorizontalWheel, 120 * horizontal));
                if (scroll.Count == 1) throw new ArgumentException("Provide a nonzero delta_x or delta_y.");
                inputs = scroll.ToArray();
                break;
            case "click": case "double_click": case "right_click": case "drag": break;
            case "press_key":
                string keys = StringArg(args, "keys");
                inputs = Shortcut(keys);
                shellShortcut = IsShellShortcut(keys);
                break;
            default:
                text = (StringArg(args, "text") ?? "").Replace("\r\n", "\n").Replace('\r', '\n');
                if (text.Length == 0 || text.Length > 2000 || text.Any(c => char.IsControl(c) && c != '\n' && c != '\t'))
                    throw new ArgumentException("Provide 1–2000 characters of plain text.");
                break;
        }
        IntPtr target = point.HasValue ? TargetAt(point.Value) : Win32.GetForegroundWindow();
        var current = Win32.ReadForeground();
        if (current.Window != frame.Foreground || current.NativeMenuActive != frame.State.NativeMenuActive ||
            !point.HasValue && !shellShortcut && frame.State.Focus != current.Focus ||
            window != IntPtr.Zero && Win32.RootOwner(target) != Win32.RootOwner(window))
            return await Observe(CurrentDisplay(true), "The target changed since the screenshot. Inspect the new desktop view.", inputStatus: "not_sent");
        string targetError = shellShortcut ? null : TargetError(target);
        if (targetError != null) return await Observe(display, targetError, inputStatus: "not_sent");
        CheckActive();
        if (target != (point.HasValue ? TargetAt(point.Value) : Win32.GetForegroundWindow()))
            return await Observe(display, "The target window changed before input.", inputStatus: "not_sent");
        if (action == "drag")
        {
            string destinationError = TargetError(TargetAt(destination));
            if (destinationError != null) return await Observe(display, destinationError, inputStatus: "not_sent");
        }
        string failure = null;
        ClickThrough(true);
        try
        {
            if (inputs != null) Inject(inputs);
            else if (action == "type_text") await TypeText(text, target);
            else if (action == "drag") await Drag(point.Value, destination);
            else
            {
                bool right = action == "right_click";
                var down = Win32.Mouse(right ? Win32.RightDown : Win32.LeftDown);
                var up = Win32.Mouse(right ? Win32.RightUp : Win32.LeftUp);
                Inject(Win32.Move(point.Value), down, up);
                if (action == "double_click")
                {
                    await Pause(35);
                    if (Win32.RootAt(point.Value) != target)
                        throw new InvalidOperationException("The target changed after the first click.");
                    Inject(down, up);
                }
            }
        }
        catch (InvalidOperationException error) { failure = error.Message; }
        finally { ClickThrough(false); }
        await Pause(action == "move" ? 90 : 250);
        string status = failure == null ? "sent" : "uncertain";
        var after = Win32.ReadForeground();
        if (shellShortcut || after.Window != frame.Foreground || after.NativeMenuActive == true && region != screens[display - 1].Bounds)
            return await Observe(CurrentDisplay(true), failure, inputStatus: status);
        if (window != IntPtr.Zero && Win32.WindowBounds(window) != frame.WindowBounds)
            return await ObserveWindow(CurrentDisplay(true), window, failure, status);
        return await Observe(display, failure, inputStatus: status, region: region, window: window);
    }

    public void Dispose()
    {
        SystemEvents.DisplaySettingsChanged -= OnDisplayChange;
        SystemEvents.SessionSwitch -= OnSessionSwitch;
        if (keyboardHook != IntPtr.Zero) Win32.UnhookWindowsHookEx(keyboardHook);
        ReleaseMouse();
        foreach (var overlay in overlays) overlay.Dispose();
        InvalidateFrame();
        dispatcher.Dispose();
        lifetime.Dispose();
    }
}
