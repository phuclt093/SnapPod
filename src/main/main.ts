import * as fs from 'node:fs';
import { VideoFile } from './video-file';
import * as path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import {
  app,
  BrowserWindow,
  clipboard,
  desktopCapturer,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  Notification,
  screen,
  shell,
  Tray,
} from 'electron';
import { isAutoStartEnabled, setAutoStartEnabled } from './autostart';
import { loadSettings, saveSettings } from './settings';
import { createSnapPodUpdater } from './updater';
import {
  computeCaptureThumbnailSize,
  computeVirtualBounds,
  computeVirtualCropRect,
  findDisplayAtPhysicalPoint,
  findDisplayAtPoint,
  matchActiveWindowSource,
  matchScreenSourceForDisplay,
  normalizeWindowRectsForDisplay,
  parseCursorPointOutput,
} from '../shared/displays';
import type { ActiveWindowHint, RawDesktopWindow } from '../shared/displays';
import { formatShortcutLabel } from '../shared/shortcuts';
import type { ShortcutSettingKey } from '../shared/shortcuts';
import type { UpdaterState } from '../shared/updater-utils';
import type {
  CaptureSourceItem,
  DisplaySummary,
  EditorPayload,
  OverlayMode,
  OverlayPayload,
  RecordPayload,
  Rect,
  SnapSettings,
  WindowRectItem,
} from '../shared/types';

let settings: SnapSettings = loadSettings();
let tray: Tray | null = null;
let toolbarWin: BrowserWindow | null = null;
let toolbarDragState: { offsetX: number; offsetY: number; width: number; height: number } | null = null;
let overlayWins: { displayId: number; win: BrowserWindow }[] = [];
let overlayFramesByDisplayId = new Map<number, CapturedDisplayFrame>();
let overlayCursorTimer: NodeJS.Timeout | null = null;
let lastOverlayCursorDisplayId: number | null = null;
let overlayRestoreToolbar = false;
let recorderWin: BrowserWindow | null = null;
let isQuitting = false;
let refreshTrayMenu: (() => void) | null = null;
let updater: ReturnType<typeof createSnapPodUpdater> | null = null;
let failedShortcutKeys: ShortcutSettingKey[] = [];

const preloadPath = () => path.join(__dirname, 'preload.js');
const rendererFile = (name: string) => path.join(__dirname, '..', 'renderer', name);
const assetFile = (name: string) => {
  const candidates = [
    path.join(app.getAppPath(), 'build', name),
    path.join(process.resourcesPath || '', 'build', name),
    path.join(__dirname, '..', '..', 'build', name),
  ];
  return candidates.find((p) => fs.existsSync(p)) || candidates[0];
};

function timestampName(prefix: string, ext: string): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${prefix}-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.${ext}`;
}

function notify(title: string, body: string): void {
  try {
    if (Notification.isSupported()) {
      new Notification({ title, body, icon: assetFile('icon.png') }).show();
    }
  } catch { /* ignore */ }
  toolbarWin?.webContents.send('ui:toast', body);
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** Trả về danh sách tất cả màn hình theo thứ tự ổn định (màn chính trước, sau đó trái -> phải) */
function getOrderedDisplays(): Electron.Display[] {
  const primaryId = screen.getPrimaryDisplay().id;
  return [...screen.getAllDisplays()].sort((a, b) => {
    if (a.id === primaryId) return -1;
    if (b.id === primaryId) return 1;
    return a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y;
  });
}

// Trên Linux X11 (Chromium/Electron Ozone X11), screen.getCursorScreenPoint() trả về
// giá trị cache `last_cursor_location_` khi mọi cửa sổ ứng dụng đang bị ẩn xuống khay hệ thống.
// Script Python/ctypes nhỏ này hỏi thẳng X server qua XQueryPointer (~18ms) để luôn lấy đúng màn hình con trỏ hiện tại.
const LINUX_X11_QUERY_POINTER_PY = [
  'import ctypes, sys',
  'lib = None',
  'for name in ("libX11.so.6", "libX11.so"):',
  '    try:',
  '        lib = ctypes.CDLL(name)',
  '        break',
  '    except OSError:',
  '        pass',
  'if lib is None:',
  '    sys.exit(1)',
  'lib.XOpenDisplay.argtypes = [ctypes.c_char_p]',
  'lib.XOpenDisplay.restype = ctypes.c_void_p',
  'lib.XDefaultRootWindow.argtypes = [ctypes.c_void_p]',
  'lib.XDefaultRootWindow.restype = ctypes.c_ulong',
  'lib.XQueryPointer.argtypes = [',
  '    ctypes.c_void_p, ctypes.c_ulong,',
  '    ctypes.POINTER(ctypes.c_ulong), ctypes.POINTER(ctypes.c_ulong),',
  '    ctypes.POINTER(ctypes.c_int), ctypes.POINTER(ctypes.c_int),',
  '    ctypes.POINTER(ctypes.c_int), ctypes.POINTER(ctypes.c_int),',
  '    ctypes.POINTER(ctypes.c_uint),',
  ']',
  'lib.XQueryPointer.restype = ctypes.c_int',
  'lib.XCloseDisplay.argtypes = [ctypes.c_void_p]',
  'lib.XCloseDisplay.restype = ctypes.c_int',
  'dpy = lib.XOpenDisplay(None)',
  'if not dpy:',
  '    sys.exit(1)',
  'try:',
  '    root = lib.XDefaultRootWindow(dpy)',
  '    rr, cr = ctypes.c_ulong(), ctypes.c_ulong()',
  '    rx, ry, wx, wy = ctypes.c_int(), ctypes.c_int(), ctypes.c_int(), ctypes.c_int()',
  '    mask = ctypes.c_uint()',
  '    ok = lib.XQueryPointer(dpy, root, ctypes.byref(rr), ctypes.byref(cr), ctypes.byref(rx), ctypes.byref(ry), ctypes.byref(wx), ctypes.byref(wy), ctypes.byref(mask))',
  '    if ok:',
  '        print(f"{rx.value} {ry.value}")',
  'finally:',
  '    lib.XCloseDisplay(dpy)',
].join('\n');

let x11PythonUnavailable = false;
let x11XdotoolUnavailable = false;

function isLinuxX11Session(): boolean {
  return process.platform === 'linux' && Boolean(process.env.DISPLAY) && process.env.XDG_SESSION_TYPE !== 'wayland';
}

function queryLinuxX11CursorPointPx(): { x: number; y: number } | null {
  if (!isLinuxX11Session()) return null;

  if (!x11PythonUnavailable) {
    try {
      const out = execFileSync('python3', ['-c', LINUX_X11_QUERY_POINTER_PY], {
        encoding: 'utf8',
        timeout: 350,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      const pt = parseCursorPointOutput(out);
      if (pt) return pt;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        x11PythonUnavailable = true;
      }
    }
  }

  if (!x11XdotoolUnavailable) {
    try {
      const out = execFileSync('xdotool', ['getmouselocation', '--shell'], {
        encoding: 'utf8',
        timeout: 350,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      const pt = parseCursorPointOutput(out);
      if (pt) return pt;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        x11XdotoolUnavailable = true;
      }
    }
  }

  return null;
}

const LINUX_X11_ACTIVE_WINDOW_PY = [
  'import ctypes, sys',
  'lib = None',
  'for name in ("libX11.so.6", "libX11.so"):',
  '    try:',
  '        lib = ctypes.CDLL(name)',
  '        break',
  '    except OSError:',
  '        pass',
  'if lib is None:',
  '    sys.exit(1)',
  'lib.XOpenDisplay.argtypes = [ctypes.c_char_p]',
  'lib.XOpenDisplay.restype = ctypes.c_void_p',
  'lib.XDefaultRootWindow.argtypes = [ctypes.c_void_p]',
  'lib.XDefaultRootWindow.restype = ctypes.c_ulong',
  'lib.XInternAtom.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_int]',
  'lib.XInternAtom.restype = ctypes.c_ulong',
  'lib.XGetWindowProperty.argtypes = [',
  '    ctypes.c_void_p, ctypes.c_ulong, ctypes.c_ulong, ctypes.c_long, ctypes.c_long,',
  '    ctypes.c_int, ctypes.c_ulong, ctypes.POINTER(ctypes.c_ulong), ctypes.POINTER(ctypes.c_int),',
  '    ctypes.POINTER(ctypes.c_ulong), ctypes.POINTER(ctypes.c_ulong), ctypes.POINTER(ctypes.c_void_p),',
  ']',
  'lib.XGetWindowProperty.restype = ctypes.c_int',
  'lib.XFree.argtypes = [ctypes.c_void_p]',
  'lib.XCloseDisplay.argtypes = [ctypes.c_void_p]',
  'dpy = lib.XOpenDisplay(None)',
  'if not dpy:',
  '    sys.exit(1)',
  'try:',
  '    root = lib.XDefaultRootWindow(dpy)',
  '    atom = lib.XInternAtom(dpy, b"_NET_ACTIVE_WINDOW", 0)',
  '    t, fmt, n, ba, prop = ctypes.c_ulong(), ctypes.c_int(), ctypes.c_ulong(), ctypes.c_ulong(), ctypes.c_void_p()',
  '    if lib.XGetWindowProperty(dpy, root, atom, 0, 1, 0, 33, ctypes.byref(t), ctypes.byref(fmt), ctypes.byref(n), ctypes.byref(ba), ctypes.byref(prop)) == 0 and prop.value and n.value > 0:',
  '        wid = ctypes.cast(prop, ctypes.POINTER(ctypes.c_ulong)).contents.value',
  '        lib.XFree(prop)',
  '        if wid:',
  '            print(wid)',
  'finally:',
  '    lib.XCloseDisplay(dpy)',
].join('\n');

function queryActiveWindowHint(): ActiveWindowHint | null {
  if (isLinuxX11Session()) {
    if (!x11PythonUnavailable) {
      try {
        const out = execFileSync('python3', ['-c', LINUX_X11_ACTIVE_WINDOW_PY], {
          encoding: 'utf8',
          timeout: 350,
          stdio: ['ignore', 'pipe', 'ignore'],
        }).trim();
        if (/^\d+$/.test(out)) return { nativeId: out };
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') x11PythonUnavailable = true;
      }
    }
    if (!x11XdotoolUnavailable) {
      try {
        const out = execFileSync('xdotool', ['getactivewindow'], {
          encoding: 'utf8',
          timeout: 350,
          stdio: ['ignore', 'pipe', 'ignore'],
        }).trim();
        if (/^\d+$/.test(out)) return { nativeId: out };
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') x11XdotoolUnavailable = true;
      }
    }
    return null;
  }

  if (process.platform === 'win32') {
    try {
      const ps = [
        'Add-Type -TypeDefinition "using System; using System.Text; using System.Runtime.InteropServices; public class W { [DllImport(\\"user32.dll\\")] public static extern IntPtr GetForegroundWindow(); [DllImport(\\"user32.dll\\", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int c); }"',
        '$h = [W]::GetForegroundWindow()',
        '$sb = New-Object System.Text.StringBuilder 512',
        '[void][W]::GetWindowText($h, $sb, 512)',
        'Write-Output ("$($h.ToInt64())|" + $sb.ToString())',
      ].join('; ');
      const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
        encoding: 'utf8',
        timeout: 1200,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      const idx = out.indexOf('|');
      if (idx > 0) {
        return { nativeId: out.slice(0, idx).trim(), title: out.slice(idx + 1).trim() };
      }
    } catch { /* ignore */ }
    return null;
  }

  if (process.platform === 'darwin') {
    try {
      const out = execFileSync(
        'osascript',
        ['-e', 'tell application "System Events" to get name of first application process whose frontmost is true'],
        { encoding: 'utf8', timeout: 500, stdio: ['ignore', 'pipe', 'ignore'] },
      ).trim();
      if (out) return { title: out };
    } catch { /* ignore */ }
  }

  return null;
}

const LINUX_X11_OPEN_WINDOWS_PY = [
  'import ctypes, json, os, sys',
  'lib = None',
  'for name in ("libX11.so.6", "libX11.so"):',
  '    try:',
  '        lib = ctypes.CDLL(name)',
  '        break',
  '    except OSError:',
  '        pass',
  'if lib is None:',
  '    sys.exit(1)',
  'class XWindowAttributes(ctypes.Structure):',
  '    _fields_ = [',
  '        ("x", ctypes.c_int), ("y", ctypes.c_int),',
  '        ("width", ctypes.c_int), ("height", ctypes.c_int),',
  '        ("border_width", ctypes.c_int), ("depth", ctypes.c_int),',
  '        ("visual", ctypes.c_void_p), ("root", ctypes.c_ulong),',
  '        ("c_class", ctypes.c_int), ("bit_gravity", ctypes.c_int),',
  '        ("win_gravity", ctypes.c_int), ("backing_store", ctypes.c_int),',
  '        ("backing_planes", ctypes.c_ulong), ("backing_pixel", ctypes.c_ulong),',
  '        ("save_under", ctypes.c_int), ("colormap", ctypes.c_ulong),',
  '        ("map_installed", ctypes.c_int), ("map_state", ctypes.c_int),',
  '        ("all_event_masks", ctypes.c_long), ("your_event_mask", ctypes.c_long),',
  '        ("do_not_propagate_mask", ctypes.c_long), ("override_redirect", ctypes.c_int),',
  '        ("screen", ctypes.c_void_p),',
  '    ]',
  'lib.XOpenDisplay.argtypes = [ctypes.c_char_p]; lib.XOpenDisplay.restype = ctypes.c_void_p',
  'lib.XCloseDisplay.argtypes = [ctypes.c_void_p]; lib.XCloseDisplay.restype = ctypes.c_int',
  'lib.XDefaultRootWindow.argtypes = [ctypes.c_void_p]; lib.XDefaultRootWindow.restype = ctypes.c_ulong',
  'lib.XInternAtom.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_int]; lib.XInternAtom.restype = ctypes.c_ulong',
  'lib.XGetWindowProperty.argtypes = [',
  '    ctypes.c_void_p, ctypes.c_ulong, ctypes.c_ulong, ctypes.c_long, ctypes.c_long,',
  '    ctypes.c_int, ctypes.c_ulong, ctypes.POINTER(ctypes.c_ulong), ctypes.POINTER(ctypes.c_int),',
  '    ctypes.POINTER(ctypes.c_ulong), ctypes.POINTER(ctypes.c_ulong), ctypes.POINTER(ctypes.c_void_p),',
  ']',
  'lib.XGetWindowProperty.restype = ctypes.c_int',
  'lib.XGetWindowAttributes.argtypes = [ctypes.c_void_p, ctypes.c_ulong, ctypes.POINTER(XWindowAttributes)]',
  'lib.XGetWindowAttributes.restype = ctypes.c_int',
  'lib.XTranslateCoordinates.argtypes = [',
  '    ctypes.c_void_p, ctypes.c_ulong, ctypes.c_ulong, ctypes.c_int, ctypes.c_int,',
  '    ctypes.POINTER(ctypes.c_int), ctypes.POINTER(ctypes.c_int), ctypes.POINTER(ctypes.c_ulong),',
  ']',
  'lib.XTranslateCoordinates.restype = ctypes.c_int',
  'lib.XFree.argtypes = [ctypes.c_void_p]',
  'self_pid = int(sys.argv[1]) if len(sys.argv) > 1 and sys.argv[1].isdigit() else -1',
  'dpy = lib.XOpenDisplay(None)',
  'if not dpy:',
  '    sys.exit(1)',
  'try:',
  '    root = lib.XDefaultRootWindow(dpy)',
  '    def get_ulongs(w, name, max_len=256):',
  '        atom = lib.XInternAtom(dpy, name, 0)',
  '        t, fmt, n, ba, prop = ctypes.c_ulong(), ctypes.c_int(), ctypes.c_ulong(), ctypes.c_ulong(), ctypes.c_void_p()',
  '        if lib.XGetWindowProperty(dpy, w, atom, 0, max_len, 0, 0, ctypes.byref(t), ctypes.byref(fmt), ctypes.byref(n), ctypes.byref(ba), ctypes.byref(prop)) != 0 or not prop.value:',
  '            return []',
  '        try:',
  '            if fmt.value == 32:',
  '                arr = ctypes.cast(prop, ctypes.POINTER(ctypes.c_ulong))',
  '                return [int(arr[i]) for i in range(n.value)]',
  '            return []',
  '        finally:',
  '            lib.XFree(prop)',
  '    def get_str(w, name):',
  '        atom = lib.XInternAtom(dpy, name, 0)',
  '        t, fmt, n, ba, prop = ctypes.c_ulong(), ctypes.c_int(), ctypes.c_ulong(), ctypes.c_ulong(), ctypes.c_void_p()',
  '        if lib.XGetWindowProperty(dpy, w, atom, 0, 1024, 0, 0, ctypes.byref(t), ctypes.byref(fmt), ctypes.byref(n), ctypes.byref(ba), ctypes.byref(prop)) != 0 or not prop.value:',
  '            return ""',
  '        try:',
  '            if fmt.value == 8 and n.value > 0:',
  '                return ctypes.string_at(prop, n.value).decode("utf-8", errors="replace").split("\\x00")[0].strip()',
  '            return ""',
  '        finally:',
  '            lib.XFree(prop)',
  '    cur_desk = get_ulongs(root, b"_NET_CURRENT_DESKTOP", 1)',
  '    cur_desk = cur_desk[0] if cur_desk else -1',
  '    a_hidden = lib.XInternAtom(dpy, b"_NET_WM_STATE_HIDDEN", 0)',
  '    a_desktop = lib.XInternAtom(dpy, b"_NET_WM_WINDOW_TYPE_DESKTOP", 0)',
  '    a_dock = lib.XInternAtom(dpy, b"_NET_WM_WINDOW_TYPE_DOCK", 0)',
  '    wins = get_ulongs(root, b"_NET_CLIENT_LIST_STACKING", 1024)',
  '    out = []',
  '    for w in reversed(wins):',
  '        pids = get_ulongs(w, b"_NET_WM_PID", 1)',
  '        if self_pid > 0 and pids and pids[0] == self_pid:',
  '            continue',
  '        states = set(get_ulongs(w, b"_NET_WM_STATE", 32))',
  '        if a_hidden in states:',
  '            continue',
  '        wtypes = set(get_ulongs(w, b"_NET_WM_WINDOW_TYPE", 16))',
  '        if a_desktop in wtypes or a_dock in wtypes:',
  '            continue',
  '        desk = get_ulongs(w, b"_NET_WM_DESKTOP", 1)',
  '        if cur_desk >= 0 and desk and desk[0] not in (cur_desk, 0xFFFFFFFF):',
  '            continue',
  '        attrs = XWindowAttributes()',
  '        if lib.XGetWindowAttributes(dpy, w, ctypes.byref(attrs)) == 0 or attrs.map_state != 2:',
  '            continue',
  '        rx, ry, child = ctypes.c_int(), ctypes.c_int(), ctypes.c_ulong()',
  '        lib.XTranslateCoordinates(dpy, w, root, 0, 0, ctypes.byref(rx), ctypes.byref(ry), ctypes.byref(child))',
  '        x, y, ww, hh = rx.value, ry.value, attrs.width, attrs.height',
  '        fe = get_ulongs(w, b"_NET_FRAME_EXTENTS", 4)',
  '        if len(fe) == 4:',
  '            x -= fe[0]; y -= fe[2]; ww += fe[0] + fe[1]; hh += fe[2] + fe[3]',
  '        gfe = get_ulongs(w, b"_GTK_FRAME_EXTENTS", 4)',
  '        if len(gfe) == 4 and ww > gfe[0] + gfe[1] + 24 and hh > gfe[2] + gfe[3] + 24:',
  '            x += gfe[0]; y += gfe[2]; ww -= gfe[0] + gfe[1]; hh -= gfe[2] + gfe[3]',
  '        title = get_str(w, b"_NET_WM_NAME") or get_str(w, b"WM_NAME")',
  '        if ww >= 24 and hh >= 24:',
  '            out.append({"id": str(w), "title": title, "x": x, "y": y, "w": ww, "h": hh})',
  '    print(json.dumps(out, ensure_ascii=False))',
  'finally:',
  '    lib.XCloseDisplay(dpy)',
].join('\n');

function queryOpenDesktopWindowsPx(): RawDesktopWindow[] {
  if (isLinuxX11Session()) {
    if (!x11PythonUnavailable) {
      try {
        const out = execFileSync('python3', ['-c', LINUX_X11_OPEN_WINDOWS_PY, String(process.pid)], {
          encoding: 'utf8',
          timeout: 600,
          stdio: ['ignore', 'pipe', 'ignore'],
        }).trim();
        if (out) {
          const parsed = JSON.parse(out) as RawDesktopWindow[];
          if (Array.isArray(parsed)) return parsed;
        }
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') x11PythonUnavailable = true;
      }
    }
    return [];
  }

  if (process.platform === 'win32') {
    try {
      const ps = [
        'Add-Type -TypeDefinition @"',
        'using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices;',
        'public class SnapWinEnum {',
        '  public struct RECT { public int L, T, R, B; }',
        '  public delegate bool EnumProc(IntPtr h, IntPtr l);',
        '  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr ctx);',
        '  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();',
        '  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);',
        '  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);',
        '  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);',
        '  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);',
        '  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int c);',
        '  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);',
        '  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int idx);',
        '  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int val, int sz);',
        '  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int attr, out RECT r, int sz);',
        '  public static List<object> List(uint skipPid) {',
        '    try { SetProcessDpiAwarenessContext((IntPtr)(-4)); } catch { try { SetProcessDPIAware(); } catch {} }',
        '    var res = new List<object>();',
        '    EnumWindows((h, l) => {',
        '      if (!IsWindowVisible(h) || IsIconic(h)) return true;',
        '      uint pid; GetWindowThreadProcessId(h, out pid);',
        '      if (pid == skipPid) return true;',
        '      int ex = GetWindowLong(h, -20);',
        '      if ((ex & 0x00000080) != 0) return true;',
        '      int cloaked = 0; DwmGetWindowAttribute(h, 14, out cloaked, 4);',
        '      if (cloaked != 0) return true;',
        '      var sb = new StringBuilder(256); GetWindowText(h, sb, 256);',
        '      string title = sb.ToString().Trim();',
        '      if (string.IsNullOrEmpty(title)) return true;',
        '      RECT r; if (DwmGetWindowAttribute(h, 9, out r, Marshal.SizeOf(typeof(RECT))) != 0) { if (!GetWindowRect(h, out r)) return true; }',
        '      int w = r.R - r.L; int ht = r.B - r.T;',
        '      if (w >= 24 && ht >= 24) res.Add(new { id = h.ToInt64().ToString(), title = title, x = r.L, y = r.T, w = w, h = ht });',
        '      return true;',
        '    }, IntPtr.Zero);',
        '    return res;',
        '  }',
        '}',
        '"@',
        `$items = [SnapWinEnum]::List(${process.pid})`,
        'if ($items.Count -eq 0) { Write-Output "[]" } else { ConvertTo-Json -InputObject $items -Compress }',
      ].join('\n');
      const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
        encoding: 'utf8',
        timeout: 2200,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      if (out) {
        const parsed = JSON.parse(out) as RawDesktopWindow | RawDesktopWindow[];
        return Array.isArray(parsed) ? parsed : [parsed];
      }
    } catch { /* ignore */ }
  }

  return [];
}

function openWindowPickerPanel(): void {
  showToolbarOnCursorDisplay();
  const w = toolbarWin;
  if (!w || w.isDestroyed()) return;
  if (w.webContents.isLoading()) {
    w.webContents.once('did-finish-load', () => {
      if (!w.isDestroyed()) w.webContents.send('ui:openWindowList');
    });
  } else {
    w.webContents.send('ui:openWindowList');
  }
}

function getCursorDisplay(preferLive = true): Electron.Display {
  const allDisplays = screen.getAllDisplays();
  if (preferLive && allDisplays.length > 1) {
    const livePx = queryLinuxX11CursorPointPx();
    if (livePx) {
      const matched = findDisplayAtPhysicalPoint(livePx, allDisplays);
      if (matched) return matched;
    }
  }
  const pt = screen.getCursorScreenPoint();
  return findDisplayAtPoint(pt, allDisplays) || screen.getDisplayNearestPoint(pt);
}

function getDisplayLabel(disp: Electron.Display, index: number, primaryId: number): string {
  const raw = (disp.label || '').trim();
  const suffix = disp.id === primaryId ? ' (Chính)' : '';
  if (raw && raw.length <= 28) return `Màn ${index + 1}: ${raw}${suffix}`;
  return `Màn hình ${index + 1}${suffix}`;
}

function positionWindowOnDisplay(win: BrowserWindow, disp: Electron.Display, mode: 'top-center' | 'center' | 'bottom-right'): void {
  const [w, h] = win.getSize();
  const wa = disp.workArea;
  let x = wa.x + Math.round((wa.width - w) / 2);
  let y = wa.y + 18;
  if (mode === 'center') {
    y = wa.y + Math.round((wa.height - h) / 2);
  } else if (mode === 'bottom-right') {
    x = wa.x + wa.width - w - 20;
    y = wa.y + wa.height - h - 20;
  }
  win.setPosition(Math.max(wa.x, x), Math.max(wa.y, y));
}

function createToolbarWindow(): BrowserWindow {
  if (toolbarWin && !toolbarWin.isDestroyed()) return toolbarWin;
  const disp = getCursorDisplay();
  const w = 656;
  const h = 76;
  toolbarWin = new BrowserWindow({
    width: w,
    height: h,
    x: Math.round(disp.workArea.x + (disp.workArea.width - w) / 2),
    y: disp.workArea.y + 16,
    frame: false,
    transparent: false,
    resizable: false,
    alwaysOnTop: true,
    skipTaskbar: false,
    backgroundColor: '#ffffff',
    icon: assetFile('icon.png'),
    webPreferences: {
      preload: preloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  toolbarWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  void toolbarWin.loadFile(rendererFile('toolbar.html'));
  toolbarWin.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault();
      toolbarWin?.hide();
    }
  });
  return toolbarWin;
}

function showToolbarOnCursorDisplay(): void {
  const w = createToolbarWindow();
  positionWindowOnDisplay(w, getCursorDisplay(), 'top-center');
  w.show();
  w.focus();
}

function openEditorWindow(payload: EditorPayload, targetDisplay?: Electron.Display): void {
  const disp = targetDisplay || getCursorDisplay();
  const w = Math.min(disp.workArea.width - 72, Math.max(920, payload.width + 120));
  const h = Math.min(disp.workArea.height - 72, Math.max(620, payload.height + 180));
  const x = Math.round(disp.workArea.x + (disp.workArea.width - w) / 2);
  const y = Math.round(disp.workArea.y + (disp.workArea.height - h) / 2);
  const win = new BrowserWindow({
    width: w,
    height: h,
    x,
    y,
    minWidth: 760,
    minHeight: 480,
    title: payload.title || 'SnapPod — Chỉnh sửa & Ghi chú ảnh',
    backgroundColor: '#f8fafc',
    icon: assetFile('icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: preloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  void win.loadFile(rendererFile('editor.html'));
  win.webContents.once('did-finish-load', () => {
    win.webContents.send('editor:init', payload);
    win.focus();
  });
}

function openRecorderWindow(payload: RecordPayload | null = null, targetDisplay?: Electron.Display): void {
  const disp = targetDisplay || getCursorDisplay();
  if (recorderWin && !recorderWin.isDestroyed()) {
    positionWindowOnDisplay(recorderWin, disp, 'bottom-right');
    recorderWin.show();
    recorderWin.focus();
    if (payload) recorderWin.webContents.send('recorder:init', payload);
    return;
  }
  const w = 510;
  const h = 410;
  recorderWin = new BrowserWindow({
    width: w,
    height: h,
    x: disp.workArea.x + disp.workArea.width - w - 20,
    y: disp.workArea.y + disp.workArea.height - h - 20,
    minWidth: 420,
    minHeight: 300,
    alwaysOnTop: true,
    title: 'SnapPod — Quay video màn hình',
    backgroundColor: '#f8fafc',
    icon: assetFile('icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: preloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  void recorderWin.loadFile(rendererFile('recorder.html'));
  recorderWin.webContents.once('did-finish-load', () => {
    recorderWin?.webContents.send('recorder:init', payload);
  });
  recorderWin.on('closed', () => {
    recorderWin = null;
  });
}

interface CapturedDisplayFrame {
  dataUrl: string;
  display: Electron.Display;
  displayIndex: number;
  displayName: string;
  sourceId: string;
  width: number;
  height: number;
  virtualOffset?: { xRatio: number; yRatio: number; wRatio: number; hRatio: number };
}

/**
 * Chụp ảnh sắc nét cho các màn hình được yêu cầu (mặc định là toàn bộ màn hình đang kết nối).
 * Xử lý chính xác đa màn hình trên Windows, macOS và Linux (kể cả khi display_id rỗng hoặc X11 gộp virtual desktop).
 */
async function captureDisplaysSnapshot(targets?: Electron.Display[]): Promise<CapturedDisplayFrame[]> {
  const rawDisplays = screen.getAllDisplays();
  const orderedDisplays = getOrderedDisplays();
  const primaryId = screen.getPrimaryDisplay().id;
  const listToCapture = targets && targets.length ? targets : orderedDisplays;

  // Probe nhanh số lượng screen sources để chọn kích thước thumbnail vật lý tối ưu
  const probe = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: 1, height: 1 },
  });
  if (!probe.length) {
    throw new Error('Không lấy được ảnh màn hình. Hãy kiểm tra quyền Ghi màn hình của hệ điều hành.');
  }

  const thumbSize = computeCaptureThumbnailSize(rawDisplays, probe.length);
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: thumbSize,
  });
  if (!sources.length) {
    throw new Error('Không lấy được ảnh màn hình. Hãy kiểm tra quyền Ghi màn hình của hệ điều hành.');
  }

  const vb = computeVirtualBounds(rawDisplays);
  const results: CapturedDisplayFrame[] = [];

  for (const disp of listToCapture) {
    const idx = Math.max(0, orderedDisplays.findIndex((d) => d.id === disp.id));
    const matched = matchScreenSourceForDisplay(disp, rawDisplays, sources, primaryId);
    if (!matched) continue;

    let img = matched.source.thumbnail;
    let virtualOffset: CapturedDisplayFrame['virtualOffset'];

    if (matched.isCombinedVirtualDesktop) {
      const fullSize = img.getSize();
      const cropRect = computeVirtualCropRect(disp, rawDisplays, fullSize.width, fullSize.height);
      img = img.crop({
        x: cropRect.x,
        y: cropRect.y,
        width: Math.max(1, cropRect.w),
        height: Math.max(1, cropRect.h),
      });
      virtualOffset = {
        xRatio: (disp.bounds.x - vb.x) / vb.w,
        yRatio: (disp.bounds.y - vb.y) / vb.h,
        wRatio: disp.bounds.width / vb.w,
        hRatio: disp.bounds.height / vb.h,
      };
    }

    const sz = img.getSize();
    results.push({
      dataUrl: img.toDataURL(),
      display: disp,
      displayIndex: idx,
      displayName: getDisplayLabel(disp, idx, primaryId),
      sourceId: matched.source.id,
      width: sz.width,
      height: sz.height,
      virtualOffset,
    });
  }

  if (!results.length) {
    throw new Error('Không ghép được nguồn ảnh với màn hình hiện tại.');
  }
  return results;
}

function broadcastActiveOverlayDisplay(force = false): void {
  if (!overlayWins.length) return;
  const activeId = getCursorDisplay(force).id;
  if (!force && activeId === lastOverlayCursorDisplayId) return;
  lastOverlayCursorDisplayId = activeId;
  for (const item of overlayWins) {
    if (!item.win.isDestroyed()) {
      item.win.webContents.send('overlay:activeDisplay', activeId);
    }
  }
}

function closeAllOverlays(restoreToolbar = true): void {
  if (overlayCursorTimer) {
    clearInterval(overlayCursorTimer);
    overlayCursorTimer = null;
  }
  lastOverlayCursorDisplayId = null;
  overlayFramesByDisplayId.clear();
  const entries = overlayWins;
  overlayWins = [];
  const shouldRestore = restoreToolbar && overlayRestoreToolbar;
  overlayRestoreToolbar = false;
  for (const { win: w } of entries) {
    if (!w.isDestroyed()) {
      w.removeAllListeners('closed');
      if (w.isFullScreen()) {
        w.setFullScreen(false);
      }
      w.close();
    }
  }
  if (shouldRestore && toolbarWin && !toolbarWin.isDestroyed()) {
    toolbarWin.showInactive();
  }
}

async function startOverlay(mode: OverlayMode, delaySec = 0): Promise<void> {
  closeAllOverlays(false);

  const wasVisible = !!toolbarWin?.isVisible();
  overlayRestoreToolbar = wasVisible;
  if (wasVisible) toolbarWin?.hide();

  if (delaySec > 0) {
    notify('SnapPod', `Sẽ chụp sau ${delaySec} giây — di chuột sang màn hình bạn muốn chụp…`);
    await sleep(delaySec * 1000);
  } else {
    await sleep(160);
  }

  const cursorDisp = getCursorDisplay();
  let rawOpenWindows: RawDesktopWindow[] = [];
  if (mode === 'capture-window') {
    rawOpenWindows = queryOpenDesktopWindowsPx();
  }

  let frames: CapturedDisplayFrame[];
  try {
    frames = await captureDisplaysSnapshot();
  } catch (e) {
    overlayRestoreToolbar = false;
    if (wasVisible && toolbarWin && !toolbarWin.isDestroyed()) toolbarWin.show();
    notify('SnapPod lỗi', e instanceof Error ? e.message : String(e));
    return;
  }

  const windowsByDisplayId = new Map<number, WindowRectItem[]>();
  if (mode === 'capture-window') {
    let totalFound = 0;
    for (const frame of frames) {
      const list = normalizeWindowRectsForDisplay(rawOpenWindows, frame.display);
      windowsByDisplayId.set(frame.display.id, list);
      totalFound += list.length;
    }
    if (totalFound === 0) {
      // Fallback sạch khi HĐH không trả khung cửa sổ (vd Wayland/macOS chưa cấp quyền hoặc không có cửa sổ mở)
      overlayRestoreToolbar = false;
      openWindowPickerPanel();
      return;
    }
  }

  const isLinux = process.platform === 'linux';
  const total = frames.length;
  lastOverlayCursorDisplayId = cursorDisp.id;

  for (const frame of frames) {
    const { display } = frame;
    const isCursorMonitor = display.id === cursorDisp.id;
    overlayFramesByDisplayId.set(display.id, frame);

    // Trên Linux (Cinnamon/Muffin/Mutter X11), nếu tạo cửa sổ kích thước bằng trọn màn hình
    // ngay từ đầu kèm resizable:false, WM sẽ đẩy cả 2 cửa sổ về cùng 1 màn hình (x=0).
    // Cách chuẩn trên Linux: đặt cửa sổ nhỏ nằm gọn giữa màn hình đích -> hiện -> setFullScreen(true).
    const anchorW = Math.min(400, Math.max(200, Math.round(display.bounds.width * 0.25)));
    const anchorH = Math.min(300, Math.max(160, Math.round(display.bounds.height * 0.25)));
    const anchorX = display.bounds.x + Math.round((display.bounds.width - anchorW) / 2);
    const anchorY = display.bounds.y + Math.round((display.bounds.height - anchorH) / 2);

    const win = new BrowserWindow({
      x: isLinux ? anchorX : display.bounds.x,
      y: isLinux ? anchorY : display.bounds.y,
      width: isLinux ? anchorW : display.bounds.width,
      height: isLinux ? anchorH : display.bounds.height,
      frame: false,
      transparent: false,
      resizable: isLinux,
      movable: isLinux,
      fullscreenable: isLinux,
      minimizable: false,
      maximizable: false,
      hasShadow: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      enableLargerThanScreen: true,
      show: false,
      backgroundColor: '#000000',
      webPreferences: {
        preload: preloadPath(),
        contextIsolation: true,
        nodeIntegration: false,
      },
    });

    win.setAlwaysOnTop(true, 'screen-saver');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    overlayWins.push({ displayId: display.id, win });

    const payload: OverlayPayload = {
      mode,
      dataUrl: frame.dataUrl,
      displayId: display.id,
      displayName: frame.displayName,
      displayIndex: frame.displayIndex,
      displayCount: total,
      displayWidth: display.bounds.width,
      displayHeight: display.bounds.height,
      scaleFactor: display.scaleFactor,
      sourceId: frame.sourceId,
      initialCursorHere: isCursorMonitor,
      virtualOffset: frame.virtualOffset,
      windows: mode === 'capture-window' ? (windowsByDisplayId.get(display.id) || []) : undefined,
    };

    void win.loadFile(rendererFile('overlay.html'));
    win.webContents.once('did-finish-load', () => {
      if (win.isDestroyed()) return;
      const liveCursorId = getCursorDisplay().id;
      const activeNow = display.id === liveCursorId;
      payload.initialCursorHere = activeNow;
      win.webContents.send('overlay:init', payload);

      if (isLinux) {
        win.setPosition(anchorX, anchorY);
        if (activeNow) {
          win.show();
        } else {
          win.showInactive();
        }
        win.setPosition(anchorX, anchorY);
        setTimeout(() => {
          if (win.isDestroyed()) return;
          win.setFullScreen(true);
          win.setAlwaysOnTop(true, 'screen-saver');
          if (display.id === getCursorDisplay().id) {
            win.focus();
          }
          broadcastActiveOverlayDisplay(true);
        }, 35);
      } else {
        // Gọi setBounds lần nữa sau khi tạo để sửa lỗi lệch DPI trên Windows đa màn hình
        win.setBounds(display.bounds);
        win.setAlwaysOnTop(true, 'screen-saver');
        if (activeNow) {
          win.show();
          win.focus();
        } else {
          win.showInactive();
        }
        broadcastActiveOverlayDisplay(true);
      }
    });

    win.on('closed', () => {
      if (overlayWins.some((entry) => entry.win === win)) {
        closeAllOverlays(true);
      }
    });
  }

  // Theo dõi con trỏ chuột theo thời gian thực để đồng bộ màn hình đang active giữa mọi overlay
  if (total > 1) {
    overlayCursorTimer = setInterval(() => {
      broadcastActiveOverlayDisplay(false);
    }, 40);
  }
}

async function captureActiveWindow(): Promise<void> {
  const wasVisible = !!toolbarWin?.isVisible();
  if (wasVisible) toolbarWin?.hide();
  // Chờ ngắn để trình quản lý cửa sổ trả focus về cửa sổ ứng dụng phía dưới
  await sleep(180);
  try {
    const hint = queryActiveWindowHint();
    const allDisplays = getOrderedDisplays();
    const thumbSize = computeCaptureThumbnailSize(allDisplays, allDisplays.length);
    const list = await desktopCapturer.getSources({
      types: ['window'],
      thumbnailSize: thumbSize,
    });
    const matched = matchActiveWindowSource(list, hint);
    if (!matched) {
      notify('SnapPod', 'Không tìm thấy cửa sổ ứng dụng nào đang mở để chụp.');
      return;
    }
    const sz = matched.thumbnail.getSize();
    if (sz.width < 2 || sz.height < 2) {
      notify('SnapPod', 'Cửa sổ đang chọn không thể chụp (có thể đang thu nhỏ).');
      return;
    }
    handleCapturedImage(
      matched.thumbnail.toDataURL(),
      sz.width,
      sz.height,
      matched.name || 'Cửa sổ đang mở',
      getCursorDisplay(),
    );
  } catch (e) {
    notify('SnapPod lỗi', e instanceof Error ? e.message : String(e));
  } finally {
    if (wasVisible && toolbarWin && !toolbarWin.isDestroyed()) toolbarWin.showInactive();
  }
}

async function captureFullscreen(delaySec = 0, explicitDisplayId?: number, interactiveOnMulti = false): Promise<void> {
  // Khi bấm từ nút Toolbar / Tray trên hệ thống nhiều màn hình, mở overlay để rê chuột chọn đúng màn cần chụp
  if (interactiveOnMulti && typeof explicitDisplayId !== 'number' && screen.getAllDisplays().length > 1) {
    await startOverlay('capture-fullscreen', delaySec);
    return;
  }

  const wasVisible = !!toolbarWin?.isVisible();
  if (wasVisible) toolbarWin?.hide();
  if (delaySec > 0) {
    notify('SnapPod', `Sẽ chụp toàn màn hình sau ${delaySec} giây…`);
    await sleep(delaySec * 1000);
  } else {
    await sleep(160);
  }
  try {
    const all = getOrderedDisplays();
    const targetDisp =
      (typeof explicitDisplayId === 'number' ? all.find((d) => d.id === explicitDisplayId) : undefined) ||
      getCursorDisplay();
    const [cap] = await captureDisplaysSnapshot([targetDisp]);
    handleCapturedImage(cap.dataUrl, cap.width, cap.height, `Toàn màn hình (${cap.displayName})`, cap.display);
  } catch (e) {
    notify('SnapPod lỗi', e instanceof Error ? e.message : String(e));
  } finally {
    if (wasVisible && toolbarWin && !toolbarWin.isDestroyed()) toolbarWin.showInactive();
  }
}

function handleCapturedImage(
  dataUrl: string,
  width: number,
  height: number,
  title: string,
  targetDisplay?: Electron.Display,
): void {
  if (settings.autoCopyAfterCapture) {
    const img = nativeImage.createFromDataURL(dataUrl);
    clipboard.writeImage(img);
  }
  if (settings.openEditorAfterCapture) {
    openEditorWindow({ dataUrl, width, height, title: `SnapPod — ${title}` }, targetDisplay);
  } else {
    fs.mkdirSync(settings.saveDir, { recursive: true });
    const ext = settings.imageFormat === 'jpeg' ? 'jpg' : 'png';
    const out = path.join(settings.saveDir, timestampName('SnapPod', ext));
    const img = nativeImage.createFromDataURL(dataUrl);
    fs.writeFileSync(out, settings.imageFormat === 'jpeg' ? img.toJPEG(settings.jpegQuality) : img.toPNG());
    notify('SnapPod đã chụp xong', `Đã lưu: ${path.basename(out)}${settings.autoCopyAfterCapture ? ' (và chép vào Clipboard)' : ''}`);
  }
}

async function startWindowCapture(delaySec = 0): Promise<void> {
  await startOverlay('capture-window', delaySec);
}

function registerShortcuts(): ShortcutSettingKey[] {
  globalShortcut.unregisterAll();
  const failed: ShortcutSettingKey[] = [];
  const bind = (key: ShortcutSettingKey, acc: string, fn: () => void) => {
    const trimmed = (acc || '').trim();
    if (!trimmed) return;
    try {
      const ok = globalShortcut.register(trimmed, fn);
      if (!ok) failed.push(key);
    } catch {
      failed.push(key);
    }
  };
  bind('shortcutRegion', settings.shortcutRegion, () => void startOverlay('capture-region', 0));
  bind('shortcutFull', settings.shortcutFull, () => void captureFullscreen(0));
  bind('shortcutWindow', settings.shortcutWindow, () => void startWindowCapture(0));
  bind('shortcutRecord', settings.shortcutRecord, () => openRecorderWindow(null));
  bind('shortcutColor', settings.shortcutColor, () => void startOverlay('color-picker', 0));
  failedShortcutKeys = failed;
  return failed;
}

function buildTray(): void {
  const icon = nativeImage.createFromPath(assetFile('tray.png'));
  tray = new Tray(icon.isEmpty() ? nativeImage.createFromPath(assetFile('icon.png')).resize({ width: 22, height: 22 }) : icon);
  tray.setToolTip('SnapPod — Chụp & Quay màn hình (MIT)');
  const isMac = process.platform === 'darwin';
  const scTag = (acc: string) => (acc.trim() ? ` (${formatShortcutLabel(acc, isMac)})` : '');
  const refreshMenu = () => {
    const menu = Menu.buildFromTemplate([
      { label: 'Hiện thanh công cụ SnapPod', click: () => showToolbarOnCursorDisplay() },
      { type: 'separator' },
      { label: `Chụp vùng chọn${scTag(settings.shortcutRegion)}`, click: () => void startOverlay('capture-region', 0) },
      { label: `Chụp toàn màn hình${scTag(settings.shortcutFull)}`, click: () => void captureFullscreen(0, undefined, true) },
      { label: `Chụp cửa sổ${scTag(settings.shortcutWindow)}`, click: () => void startWindowCapture(0) },
      { label: 'Chọn cửa sổ từ danh sách…', click: () => openWindowPickerPanel() },
      { label: `Chụp hẹn giờ (${settings.countdownSeconds}s)`, click: () => void startOverlay('capture-region', settings.countdownSeconds) },
      { label: `Hút màu màn hình${scTag(settings.shortcutColor)}`, click: () => void startOverlay('color-picker', 0) },
      { type: 'separator' },
      { label: `Quay video màn hình${scTag(settings.shortcutRecord)}`, click: () => openRecorderWindow(null) },
      { label: 'Quay video vùng chọn…', click: () => void startOverlay('record-region', 0) },
      { type: 'separator' },
      { label: 'Mở thư mục lưu ảnh/video', click: () => { fs.mkdirSync(settings.saveDir, { recursive: true }); void shell.openPath(settings.saveDir); } },
      {
        label: 'Tự khởi động cùng máy',
        type: 'checkbox',
        checked: isAutoStartEnabled(),
        click: (item) => {
          settings.autoStart = item.checked;
          setAutoStartEnabled(item.checked);
          saveSettings(settings);
        },
      },
      {
        label: updater?.getState().updateAvailable
          ? `Cập nhật SnapPod v${updater.getState().latestVersion}…`
          : `Kiểm tra cập nhật… (v${app.getVersion()})`,
        click: () => {
          showToolbarOnCursorDisplay();
          toolbarWin?.webContents.send('ui:openSettings');
          void updater?.checkForUpdates(true);
        },
      },
      { type: 'separator' },
      { label: 'Thoát SnapPod', click: () => { isQuitting = true; app.quit(); } },
    ]);
    tray?.setContextMenu(menu);
  };
  refreshTrayMenu = refreshMenu;
  refreshMenu();
  tray.on('click', () => {
    const w = createToolbarWindow();
    if (w.isVisible()) w.hide(); else showToolbarOnCursorDisplay();
  });
}

function tryRemuxToMp4(inputPath: string): Promise<{ filePath: string; convertedMp4: boolean }> {
  if (inputPath.endsWith('.mp4')) return Promise.resolve({ filePath: inputPath, convertedMp4: true });
  const mp4Path = inputPath.replace(/\.[^.]+$/, '.mp4');
  return new Promise((resolve) => {
    execFile(
      'ffmpeg',
      ['-y', '-i', inputPath, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '24', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', mp4Path],
      { timeout: 120_000 },
      (err) => {
        if (!err && fs.existsSync(mp4Path) && fs.statSync(mp4Path).size > 0) {
          fs.rmSync(inputPath, { force: true });
          resolve({ filePath: mp4Path, convertedMp4: true });
        } else {
          if (fs.existsSync(mp4Path)) fs.rmSync(mp4Path, { force: true });
          resolve({ filePath: inputPath, convertedMp4: false });
        }
      },
    );
  });
}

function registerIpc(): void {
  ipcMain.handle('settings:get', () => ({ ...settings, autoStart: isAutoStartEnabled() }));
  ipcMain.handle('settings:save', (_ev, patch: Partial<SnapSettings>) => {
    settings = { ...settings, ...patch };
    if (typeof patch.autoStart === 'boolean') {
      setAutoStartEnabled(patch.autoStart);
    }
    saveSettings(settings);
    registerShortcuts();
    refreshTrayMenu?.();
    return settings;
  });
  ipcMain.handle('settings:failedShortcuts', () => [...failedShortcutKeys]);
  ipcMain.handle('settings:pickDir', async () => {
    const r = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'], defaultPath: settings.saveDir });
    if (r.canceled || !r.filePaths[0]) return null;
    settings.saveDir = r.filePaths[0];
    saveSettings(settings);
    return settings.saveDir;
  });
  ipcMain.handle('settings:openDir', async () => {
    fs.mkdirSync(settings.saveDir, { recursive: true });
    await shell.openPath(settings.saveDir);
  });

  ipcMain.handle('capture:region', (_ev, delaySec = 0) => startOverlay('capture-region', Number(delaySec) || 0));
  ipcMain.handle('capture:window', (_ev, delaySec = 0) => startWindowCapture(Number(delaySec) || 0));
  ipcMain.handle('capture:fullscreen', (_ev, arg?: number | { delaySec?: number; displayId?: number; interactive?: boolean }) => {
    if (typeof arg === 'number') return captureFullscreen(arg);
    return captureFullscreen(Number(arg?.delaySec) || 0, arg?.displayId, Boolean(arg?.interactive));
  });
  ipcMain.handle('capture:displays', (): DisplaySummary[] => {
    const ordered = getOrderedDisplays();
    const primaryId = screen.getPrimaryDisplay().id;
    const cursorId = getCursorDisplay().id;
    return ordered.map((d, idx) => ({
      id: d.id,
      index: idx,
      name: getDisplayLabel(d, idx, primaryId),
      width: Math.round(d.bounds.width * d.scaleFactor),
      height: Math.round(d.bounds.height * d.scaleFactor),
      isPrimary: d.id === primaryId,
      isCursorHere: d.id === cursorId,
    }));
  });
  ipcMain.handle('capture:color', () => startOverlay('color-picker', 0));
  ipcMain.handle('capture:activeWindow', () => captureActiveWindow());
  ipcMain.handle('capture:sources', async (): Promise<CaptureSourceItem[]> => {
    const list = await desktopCapturer.getSources({
      types: ['screen', 'window'],
      thumbnailSize: { width: 320, height: 200 },
    });
    return list
      .filter((s) => !s.name.startsWith('SnapPod'))
      .map((s) => ({
        id: s.id,
        name: s.name || (s.id.startsWith('screen:') ? 'Màn hình' : 'Cửa sổ'),
        kind: s.id.startsWith('screen:') ? 'screen' : 'window',
        thumbnailDataUrl: s.thumbnail.toDataURL(),
      }));
  });
  ipcMain.handle('capture:source', async (_ev, sourceId: string) => {
    const wasVisible = !!toolbarWin?.isVisible();
    if (wasVisible) toolbarWin?.hide();
    await sleep(150);
    try {
      const allDisplays = getOrderedDisplays();
      const thumbSize = computeCaptureThumbnailSize(allDisplays, allDisplays.length);
      const list = await desktopCapturer.getSources({
        types: ['screen', 'window'],
        thumbnailSize: thumbSize,
      });
      const src = list.find((x) => x.id === sourceId);
      if (!src) throw new Error('Không tìm thấy cửa sổ/màn hình đã chọn.');
      const sz = src.thumbnail.getSize();
      handleCapturedImage(src.thumbnail.toDataURL(), sz.width, sz.height, src.name, getCursorDisplay());
    } finally {
      if (wasVisible && toolbarWin && !toolbarWin.isDestroyed()) toolbarWin.showInactive();
    }
  });

  ipcMain.handle('overlay:focusSelf', (ev) => {
    const win = BrowserWindow.fromWebContents(ev.sender);
    if (win && !win.isDestroyed()) win.focus();
  });
  ipcMain.handle('overlay:regionDone', (_ev, arg: { rect: Rect; croppedDataUrl: string; displayId?: number }) => {
    closeAllOverlays(true);
    const targetDisp =
      (typeof arg.displayId === 'number' ? screen.getAllDisplays().find((d) => d.id === arg.displayId) : undefined) ||
      getCursorDisplay();
    const img = nativeImage.createFromDataURL(arg.croppedDataUrl);
    const sz = img.getSize();
    handleCapturedImage(
      arg.croppedDataUrl,
      sz.width || arg.rect.w,
      sz.height || arg.rect.h,
      `Vùng chọn (${sz.width}×${sz.height})`,
      targetDisp,
    );
  });
  ipcMain.handle(
    'overlay:windowDone',
    (_ev, arg: { rect: Rect; croppedDataUrl: string; title?: string; displayId?: number }) => {
      closeAllOverlays(true);
      const targetDisp =
        (typeof arg.displayId === 'number' ? screen.getAllDisplays().find((d) => d.id === arg.displayId) : undefined) ||
        getCursorDisplay();
      const img = nativeImage.createFromDataURL(arg.croppedDataUrl);
      const sz = img.getSize();
      const cleanTitle = (arg.title || '').trim();
      handleCapturedImage(
        arg.croppedDataUrl,
        sz.width || arg.rect.w,
        sz.height || arg.rect.h,
        cleanTitle ? `Cửa sổ: ${cleanTitle}` : `Cửa sổ (${sz.width}×${sz.height})`,
        targetDisp,
      );
    },
  );
  ipcMain.handle('overlay:openWindowList', () => {
    closeAllOverlays(false);
    openWindowPickerPanel();
  });
  ipcMain.handle(
    'overlay:recordRegionDone',
    (_ev, arg: { rect: Rect; sourceId: string; displayWidth: number; displayHeight: number; displayId?: number }) => {
      closeAllOverlays(true);
      const targetDisp =
        (typeof arg.displayId === 'number' ? screen.getAllDisplays().find((d) => d.id === arg.displayId) : undefined) ||
        getCursorDisplay();
      openRecorderWindow(
        {
          sourceId: arg.sourceId,
          sourceName: `Vùng chọn (${Math.round(arg.rect.w)}×${Math.round(arg.rect.h)})`,
          crop: arg.rect,
          displayWidth: arg.displayWidth,
          displayHeight: arg.displayHeight,
        },
        targetDisp,
      );
    },
  );
  ipcMain.handle('overlay:fullscreenDone', (_ev, arg: { dataUrl: string; displayId?: number; displayName?: string }) => {
    closeAllOverlays(true);
    const targetDisp =
      (typeof arg.displayId === 'number' ? screen.getAllDisplays().find((d) => d.id === arg.displayId) : undefined) ||
      getCursorDisplay();
    const img = nativeImage.createFromDataURL(arg.dataUrl);
    const sz = img.getSize();
    const label = arg.displayName ? `Toàn màn hình (${arg.displayName})` : 'Toàn màn hình';
    handleCapturedImage(arg.dataUrl, sz.width, sz.height, label, targetDisp);
  });
  ipcMain.handle('overlay:confirmActiveFullscreen', () => {
    const activeDisp = getCursorDisplay();
    const frame =
      overlayFramesByDisplayId.get(activeDisp.id) ||
      overlayFramesByDisplayId.values().next().value;
    closeAllOverlays(true);
    if (!frame) return;
    const label = frame.displayName ? `Toàn màn hình (${frame.displayName})` : 'Toàn màn hình';
    handleCapturedImage(frame.dataUrl, frame.width, frame.height, label, frame.display);
  });
  ipcMain.handle('overlay:colorDone', (_ev, arg: { hex: string; rgb: string }) => {
    closeAllOverlays(true);
    clipboard.writeText(arg.hex);
    notify('SnapPod — Đã hút màu', `Đã chép mã màu ${arg.hex} (${arg.rgb}) vào Clipboard!`);
  });
  ipcMain.handle('overlay:cancel', () => {
    closeAllOverlays(true);
  });

  ipcMain.handle('editor:copy', (_ev, dataUrl: string) => {
    const img = nativeImage.createFromDataURL(dataUrl);
    clipboard.writeImage(img);
    return true;
  });
  ipcMain.handle('editor:save', async (_ev, arg: { dataUrl: string; format: 'png' | 'jpeg'; saveAs: boolean }) => {
    fs.mkdirSync(settings.saveDir, { recursive: true });
    const ext = arg.format === 'jpeg' ? 'jpg' : 'png';
    let target = path.join(settings.saveDir, timestampName('SnapPod', ext));
    if (arg.saveAs) {
      const r = await dialog.showSaveDialog({
        defaultPath: target,
        filters: [
          { name: 'Ảnh PNG', extensions: ['png'] },
          { name: 'Ảnh JPEG', extensions: ['jpg', 'jpeg'] },
        ],
      });
      if (r.canceled || !r.filePath) return null;
      target = r.filePath;
    }
    const img = nativeImage.createFromDataURL(arg.dataUrl);
    const isJpg = /\.jpe?g$/i.test(target);
    fs.writeFileSync(target, isJpg ? img.toJPEG(settings.jpegQuality) : img.toPNG());
    return target;
  });

  ipcMain.handle('recorder:open', () => openRecorderWindow(null));
  ipcMain.handle('recorder:pickRegion', () => startOverlay('record-region', 0));
  // One recording per renderer. Keep partial files in the save folder on interruption.
  const recordings = new WeakMap<Electron.WebContents, VideoFile>();
  ipcMain.handle('recorder:append', async ({ sender }, buf: ArrayBuffer, mime: string) => {
    if (sender !== recorderWin?.webContents) throw new Error('Sai cửa sổ ghi hình');
    let file = recordings.get(sender);
    if (!file) {
      await fs.promises.mkdir(settings.saveDir, { recursive: true });
      const ext = /mp4/i.test(mime) ? 'mp4' : 'webm';
      const name = timestampName('SnapPod-Video', Date.now() + '.' + ext);
      file = new VideoFile(path.join(settings.saveDir, name));
      recordings.set(sender, file);
    }
    await file.append(buf);
  });
  ipcMain.handle('recorder:finish', async ({ sender }, failed: boolean) => {
    const file = recordings.get(sender);
    recordings.delete(sender);
    if (failed) return;
    if (!file) throw new Error('Không có dữ liệu video');
    const rawPath = await file.finish();
    const result = await tryRemuxToMp4(rawPath);
    notify('SnapPod — Đã lưu video', `File: ${path.basename(result.filePath)}`);
    return result;
  });

  ipcMain.handle('shell:reveal', (_ev, filePath: string) => { shell.showItemInFolder(filePath); });
  ipcMain.handle('shell:open', async (_ev, filePath: string) => { await shell.openPath(filePath); });
  ipcMain.handle('window:resizeToolbar', (_ev, arg: { width: number; height: number }) => {
    if (toolbarWin && !toolbarWin.isDestroyed()) {
      toolbarWin.setResizable(true);
      toolbarWin.setSize(Math.round(arg.width), Math.round(arg.height));
      toolbarWin.setResizable(false);
    }
  });
  ipcMain.on('window:dragStart', () => {
    if (!toolbarWin || toolbarWin.isDestroyed()) return;
    const bounds = toolbarWin.getBounds();
    const pt = screen.getCursorScreenPoint();
    toolbarDragState = {
      offsetX: bounds.x - pt.x,
      offsetY: bounds.y - pt.y,
      width: bounds.width,
      height: bounds.height,
    };
  });
  ipcMain.on('window:dragMove', () => {
    if (!toolbarDragState || !toolbarWin || toolbarWin.isDestroyed()) return;
    const pt = screen.getCursorScreenPoint();
    const nextX = Math.round(pt.x + toolbarDragState.offsetX);
    const nextY = Math.round(pt.y + toolbarDragState.offsetY);
    toolbarWin.setBounds({
      x: nextX,
      y: nextY,
      width: toolbarDragState.width,
      height: toolbarDragState.height,
    });
  });
  ipcMain.on('window:dragEnd', () => {
    toolbarDragState = null;
  });
  ipcMain.handle('window:hideToolbar', () => { toolbarWin?.hide(); });
  ipcMain.handle('window:closeSelf', (ev) => {
    const win = BrowserWindow.fromWebContents(ev.sender);
    if (win && !win.isDestroyed()) win.close();
  });
  ipcMain.handle('app:quit', () => { isQuitting = true; app.quit(); });
  ipcMain.handle('updater:getState', (): UpdaterState => {
    return (
      updater?.getState() || {
        status: 'idle',
        currentVersion: app.getVersion(),
        latestVersion: app.getVersion(),
        updateAvailable: false,
        progress: 0,
        message: `Phiên bản hiện tại: v${app.getVersion()}`,
        release: null,
      }
    );
  });
  ipcMain.handle('updater:check', (_ev, interactive = true) => updater?.checkForUpdates(Boolean(interactive)));
  ipcMain.handle('updater:install', () => updater?.installUpdate());
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showToolbarOnCursorDisplay();
  });

  app.whenReady().then(() => {
    // Đồng bộ auto-start lần đầu tiên chạy
    if (settings.autoStart && !isAutoStartEnabled()) {
      setAutoStartEnabled(true);
    }
    saveSettings(settings);

    updater = createSnapPodUpdater({
      getIconPath: () => assetFile('icon.png'),
      getParentWindow: () => (toolbarWin && !toolbarWin.isDestroyed() && toolbarWin.isVisible() ? toolbarWin : null),
      onStateChanged: (st) => {
        refreshTrayMenu?.();
        if (st.status === 'downloading' || st.status === 'installing') {
          const w = createToolbarWindow();
          if (!w.isVisible()) showToolbarOnCursorDisplay();
        }
        if (toolbarWin && !toolbarWin.isDestroyed()) {
          toolbarWin.webContents.send('updater:status', st);
        }
      },
      onBeforeQuitForInstall: () => {
        isQuitting = true;
      },
    });

    registerIpc();
    buildTray();
    registerShortcuts();
    updater.scheduleBackgroundCheck(10_000);

    const startInBg = process.argv.includes('--background');
    const tb = createToolbarWindow();
    if (startInBg) tb.hide();
  });

  app.on('before-quit', () => {
    isQuitting = true;
    globalShortcut.unregisterAll();
  });

  app.on('window-all-closed', () => {
    // Giữ app chạy ở khay hệ thống (Tray) giống FSCapture
  });
}
