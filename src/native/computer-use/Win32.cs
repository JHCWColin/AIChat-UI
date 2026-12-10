using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Runtime.InteropServices;

internal static class Win32
{
    internal static readonly UIntPtr InputTag = new UIntPtr(0x41495549u);
    internal const int Transparent = 0x20, NoActivate = 0x08000000, ToolWindow = 0x80;
    internal const uint LeftDown = 0x02, LeftUp = 0x04, RightDown = 0x08, RightUp = 0x10;
    internal const uint Wheel = 0x0800, HorizontalWheel = 0x1000;
    private const uint KeyUp = 2, Unicode = 4;
    private const int ExtendedStyle = -20;

    [StructLayout(LayoutKind.Sequential)]
    internal struct NativePoint
    {
        internal int X, Y;
        internal Point Point { get { return new Point(X, Y); } }
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct MouseEvent
    {
        internal NativePoint Point;
        internal uint Data, Flags, Time;
        internal UIntPtr Tag;
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct KeyboardEvent
    {
        internal uint Key, Scan, Flags, Time;
        internal UIntPtr Tag;
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct Input
    {
        internal uint Type;
        internal InputData Data;
    }

    [StructLayout(LayoutKind.Explicit)]
    internal struct InputData
    {
        [FieldOffset(0)] internal MouseInput Mouse;
        [FieldOffset(0)] internal KeyInput Keyboard;
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct MouseInput
    {
        internal int X, Y;
        internal uint Data, Flags, Time;
        internal UIntPtr Tag;
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct KeyInput
    {
        internal ushort Key, Scan;
        internal uint Flags, Time;
        internal UIntPtr Tag;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ProcessInformation
    {
        internal IntPtr Reserved1, Peb, Reserved2, Reserved3, ProcessId, ParentId;
    }

    internal delegate IntPtr InputHook(int code, IntPtr message, IntPtr data);

    [DllImport("user32.dll", SetLastError = true)] internal static extern IntPtr SetWindowsHookEx(int id, InputHook hook, IntPtr module, uint thread);
    [DllImport("user32.dll")] internal static extern IntPtr CallNextHookEx(IntPtr handle, int code, IntPtr message, IntPtr data);
    [DllImport("user32.dll")] internal static extern bool UnhookWindowsHookEx(IntPtr handle);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] internal static extern IntPtr GetModuleHandle(string name);
    [DllImport("user32.dll")] internal static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] internal static extern uint GetDpiForWindow(IntPtr window);
    [DllImport("user32.dll", SetLastError = true)] internal static extern bool SetWindowDisplayAffinity(IntPtr window, uint affinity);
    [DllImport("dwmapi.dll")] internal static extern int DwmFlush();
    [DllImport("user32.dll")] internal static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern IntPtr WindowFromPoint(NativePoint point);
    [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr window, uint flags);
    [DllImport("user32.dll")] internal static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] internal static extern int GetWindowText(IntPtr window, System.Text.StringBuilder text, int length);
    [DllImport("user32.dll")] internal static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] private static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll", SetLastError = true)] private static extern uint SendInput(uint count, Input[] inputs, int size);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] private static extern int GetWindowLong(IntPtr window, int index);
    [DllImport("user32.dll", EntryPoint = "SetWindowLongW")] private static extern int SetWindowLong(IntPtr window, int index, int style);
    [DllImport("ntdll.dll")] private static extern int NtQueryInformationProcess(IntPtr process, int type, out ProcessInformation info, int length, out int written);

    internal static uint RequireElectronParent(string[] args)
    {
        long handle;
        uint owner;
        if (args.Length != 1 || !long.TryParse(args[0], out handle) ||
            GetWindowThreadProcessId(new IntPtr(handle), out owner) == 0)
            throw new InvalidOperationException("AIUI window is unavailable.");
        using (var self = Process.GetCurrentProcess())
        {
            ProcessInformation info;
            int written;
            if (NtQueryInformationProcess(self.Handle, 0, out info, Marshal.SizeOf(typeof(ProcessInformation)), out written) != 0 ||
                info.ParentId.ToInt64() != owner)
                throw new InvalidOperationException("Computer Use must be launched by the AIUI window owner.");
        }
        using (var parent = Process.GetProcessById((int)owner))
        {
            if (!parent.ProcessName.Equals("AIUI", StringComparison.OrdinalIgnoreCase) &&
                !parent.ProcessName.Equals("electron", StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("Computer Use requires an AIUI Electron parent.");
        }
        return owner;
    }

    internal static IntPtr RootAt(Point point)
    {
        return GetAncestor(WindowFromPoint(new NativePoint { X = point.X, Y = point.Y }), 2);
    }

    internal static void ClickThrough(IntPtr window, bool enabled)
    {
        int style = GetWindowLong(window, ExtendedStyle);
        SetWindowLong(window, ExtendedStyle, enabled ? style | Transparent : style & ~Transparent);
    }

    internal static Input Mouse(uint flags, int data = 0)
    {
        return new Input { Data = new InputData { Mouse = new MouseInput {
            Flags = flags, Data = unchecked((uint)data), Tag = InputTag
        } } };
    }

    internal static int NormalizeCoordinate(int pixel, int origin, int length)
    {
        if (length <= 0 || pixel < origin || (long)pixel >= (long)origin + length)
            throw new InvalidOperationException("The point is outside the current Windows desktop.");
        // SendInput maps the range [0, 65536) to physical virtual-desktop pixels.
        return (int)((2L * (pixel - origin) + 1) * 65536 / (2L * length));
    }

    internal static Input Move(Point point)
    {
        var input = Mouse(0x0001 | 0x4000 | 0x8000);
        input.Data.Mouse.X = NormalizeCoordinate(point.X, GetSystemMetrics(76), GetSystemMetrics(78));
        input.Data.Mouse.Y = NormalizeCoordinate(point.Y, GetSystemMetrics(77), GetSystemMetrics(79));
        return input;
    }

    internal static Input Key(ushort key, bool up, ushort character = 0)
    {
        uint flags = up ? KeyUp : 0;
        if (character != 0) flags |= Unicode;
        if (key == 0x2D || key == 0x2E || key >= 0x21 && key <= 0x28 || key == 0x5B) flags |= 1;
        return new Input { Type = 1, Data = new InputData { Keyboard = new KeyInput {
            Key = key, Scan = character, Flags = flags, Tag = InputTag
        } } };
    }

    private static readonly int InputSize = Marshal.SizeOf(typeof(Input));

    internal static void Send(params Input[] inputs)
    {
        uint written = SendInput((uint)inputs.Length, inputs, InputSize);
        if (written == inputs.Length) return;
        int error = Marshal.GetLastWin32Error();
        // A partial write can leave a button or shortcut modifier held down.
        // Finish only releases matching presses that Windows accepted.
        var releases = new List<Input>();
        for (int i = (int)written - 1; i >= 0; i--)
        {
            var pressed = inputs[i];
            if (pressed.Type == 1 && (pressed.Data.Keyboard.Flags & KeyUp) == 0)
                releases.Add(Key(pressed.Data.Keyboard.Key, true, pressed.Data.Keyboard.Scan));
            if (pressed.Type == 0 && (pressed.Data.Mouse.Flags & (LeftDown | RightDown)) != 0)
                releases.Add(Mouse(pressed.Data.Mouse.Flags << 1));
        }
        if (releases.Count > 0) SendInput((uint)releases.Count, releases.ToArray(), InputSize);
        throw new InvalidOperationException("Windows refused some desktop input. The target may be elevated or on a protected desktop.",
            error != 0 ? new Win32Exception(error) : null);
    }
}
