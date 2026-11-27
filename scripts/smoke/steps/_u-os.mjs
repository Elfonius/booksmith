// REAL operating-system input for step 54 `54.os-wheel`.
// Called only on a real exe run (`needs: 'exe'`); the positive-control fixture tests the CDP wheel.
//
// WHAT IT DOES (tell the user exactly this before running it):
//   1. Finds the visible main window of the given process id and brings it to the FOREGROUND. IF
//      BRINGING IT TO THE FOREGROUND FAILS, or the root window under the cursor is NOT this app's window,
//      no input is sent (`NO_TARGET`; the step SKIPs).
//   2. Moves the REAL mouse cursor to the given ratio (fx, fy) of the window's client area.
//   3. While holding the REAL `Ctrl` key, sends a real wheel "up" input; Ctrl's KEYUP is sent separately
//      in EVERY case (including partial send/error) -- Ctrl is never left held.
//   4. Puts the cursor back at its old position. There is no clicking, typing or dragging; input is sent
//      only while the window of this process id is verified.
// The user must not use the mouse/keyboard during the run (see `scripts/README.md`).
//
// The `dialog.mjs` pattern: PowerShell + Win32 P/Invoke; no UI Automation.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** PowerShell script: verify target -> move cursor -> Ctrl-held wheel -> Ctrl KEYUP (on every path). */
export const WHEEL_PS1 = `
param([int]$ProcId, [double]$Fx, [double]$Fy, [int]$Notches, [int]$TimeoutSec)
$ErrorActionPreference = 'Stop'
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class BsWheel {
  [StructLayout(LayoutKind.Sequential)]
  public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)]
  public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)]
  public struct INPUT { [FieldOffset(0)] public uint type; [FieldOffset(8)] public MOUSEINPUT mi; [FieldOffset(8)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [StructLayout(LayoutKind.Sequential)]
  public struct POINT { public int X; public int Y; }
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc p, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr h, ref POINT p);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  public static IntPtr FindMain(uint pid) {
    IntPtr best = IntPtr.Zero;
    long area = 0;
    EnumWindows((h, l) => {
      uint p; GetWindowThreadProcessId(h, out p);
      if (p == pid && IsWindowVisible(h)) {
        RECT r;
        if (GetWindowRect(h, out r)) {
          long a = (long)(r.Right - r.Left) * (r.Bottom - r.Top);
          if (a > area) { area = a; best = h; }
        }
      }
      return true;
    }, IntPtr.Zero);
    return best;
  }
  static INPUT Key(ushort vk, uint flags) {
    INPUT i = new INPUT();
    i.type = 1; // INPUT_KEYBOARD
    i.ki.wVk = vk;
    i.ki.dwFlags = flags;
    return i;
  }
  static INPUT Wheel(int delta) {
    INPUT i = new INPUT();
    i.type = 0; // INPUT_MOUSE
    i.mi.dwFlags = 0x0800; // MOUSEEVENTF_WHEEL
    i.mi.mouseData = unchecked((uint)delta);
    return i;
  }
  static int Size() { return Marshal.SizeOf(typeof(INPUT)); }
  // Target safety: (1) the foreground window must be the app's window; (2) the root window under
  // the cursor must be the same window and the same process. Otherwise NO input is sent.
  public static string SendSafe(IntPtr h, uint pid, double fx, double fy, int notches) {
    if (IsIconic(h)) ShowWindow(h, 9); // SW_RESTORE
    SetForegroundWindow(h);
    RECT client;
    if (!GetClientRect(h, out client)) return "NO_SENDINPUT";
    int width = client.Right - client.Left;
    int height = client.Bottom - client.Top;
    if (width <= 0 || height <= 0) return "NO_TARGET:point:size:" + width + "x" + height;
    POINT origin;
    origin.X = 0; origin.Y = 0;
    if (!ClientToScreen(h, ref origin)) return "NO_SENDINPUT";
    int cx = origin.X + (int)Math.Round(fx * width);
    int cy = origin.Y + (int)Math.Round(fy * height);
    POINT target;
    target.X = cx; target.Y = cy;
    // On a minimised window SW_RESTORE + SetForegroundWindow may not take effect IMMEDIATELY: a short
    // poll waits until the point REALLY falls on the app's window (a past run: foreground was
    // correct but another window was still under the cursor → NO_TARGET:point). Input is still
    // sent only once verification passes.
    IntPtr hit = IntPtr.Zero;
    IntPtr root = IntPtr.Zero;
    uint hitPid = 0;
    for (int attempt = 0; attempt < 40; attempt++) {
      if (IsIconic(h)) ShowWindow(h, 9);
      SetForegroundWindow(h);
      hit = WindowFromPoint(target);
      root = hit == IntPtr.Zero ? IntPtr.Zero : GetAncestor(hit, 2); // GA_ROOT
      hitPid = 0;
      if (root != IntPtr.Zero) {
        GetWindowThreadProcessId(root, out hitPid);
      }
      if (GetForegroundWindow() == h && root == h && hitPid == pid) break;
      System.Threading.Thread.Sleep(50);
    }
    if (GetForegroundWindow() != h) return "NO_TARGET:foreground";
    if (hit == IntPtr.Zero) return "NO_TARGET:point:nohit:" + cx + "," + cy;
    if (root == IntPtr.Zero) return "NO_TARGET:point:noroot";
    if (root != h || hitPid != pid)
      return "NO_TARGET:point:root:" + root + ":" + h + ":" + hitPid + ":" + pid + ":" + cx + "," + cy;
    POINT old;
    if (!GetCursorPos(out old)) return "NO_SENDINPUT";
    bool wheelSent = false;
    try {
      // Re-review fix: if the cursor cannot be moved, stop BEFORE Ctrl-down — the wheel never goes
      // to the old, unverified cursor position.
      if (!SetCursorPos(cx, cy)) return "NO_TARGET:point";
      INPUT[] down = new INPUT[] { Key(0x11, 0) }; // VK_CONTROL, keydown
      if (SendInput(1, down, Size()) != 1) return "NO_SENDINPUT";
      try {
        INPUT[] wheel = new INPUT[] { Wheel(120 * notches) };
        wheelSent = SendInput(1, wheel, Size()) == 1;
      } finally {
        // KEYUP ON EVERY PATH (partial send, exception, early return) — Ctrl is never left pressed.
        INPUT[] up = new INPUT[] { Key(0x11, 2) }; // VK_CONTROL, keyup
        SendInput(1, up, Size());
      }
    } finally {
      SetCursorPos(old.X, old.Y);
    }
    return wheelSent ? "OK" : "PARTIAL";
  }
}
"@
$deadline = (Get-Date).AddSeconds($TimeoutSec)
$window = [IntPtr]::Zero
while ((Get-Date) -lt $deadline) {
  $window = [BsWheel]::FindMain([uint32]$ProcId)
  if ($window -ne [IntPtr]::Zero) { break }
  Start-Sleep -Milliseconds 100
}
if ($window -eq [IntPtr]::Zero) { Write-Output 'NO_WINDOW'; exit 2 }
$result = [BsWheel]::SendSafe($window, [uint32]$ProcId, $Fx, $Fy, $Notches)
Write-Output $result
if ($result -eq 'OK') { exit 0 }
exit 3
`;

/**
 * PURE target-safety predicate: the same checks as in PowerShell.
 * The foreground window must be the app's window, the root window under the cursor must be the same window
 * + the same process, AND the cursor must have been moved to the target (`cursorSet`). If these conditions
 * are not met before sending input the step SKIPs; if SetCursorPos fails the wheel does not go to the old
 * position.
 * @param {{ appWindow: number, foregroundWindow: number, pointRootWindow: number,
 *   pointRootProcessId: number, appProcessId: number, cursorSet: boolean }} o
 * @returns {boolean}
 */
export function wheelTargetAllowed(o) {
  if (o === null || typeof o !== 'object') return false;
  const {
    appWindow,
    foregroundWindow,
    pointRootWindow,
    pointRootProcessId,
    appProcessId,
    cursorSet,
  } = o;
  const values = [appWindow, foregroundWindow, pointRootWindow, pointRootProcessId, appProcessId];
  if (!values.every((value) => Number.isSafeInteger(value) && value >= 0)) return false;
  if (cursorSet !== true) return false;
  return (
    appWindow !== 0 &&
    appProcessId !== 0 &&
    foregroundWindow === appWindow &&
    pointRootWindow === appWindow &&
    pointRootProcessId === appProcessId
  );
}

/** Input validation (pure; testable). Throws `TypeError` if invalid. */
export function validateWheelRequest({ pid, fx, fy, notches, timeoutSec = 8 }) {
  if (!Number.isInteger(pid) || pid <= 0) throw new TypeError('pid must be a positive integer');
  if (typeof fx !== 'number' || !Number.isFinite(fx) || fx <= 0 || fx >= 1) {
    throw new TypeError('fx must be a finite fraction in (0, 1)');
  }
  if (typeof fy !== 'number' || !Number.isFinite(fy) || fy <= 0 || fy >= 1) {
    throw new TypeError('fy must be a finite fraction in (0, 1)');
  }
  if (!Number.isInteger(notches) || notches === 0 || Math.abs(notches) > 10) {
    throw new TypeError('notches must be a non-zero integer in [-10, 10]');
  }
  if (!Number.isFinite(timeoutSec) || timeoutSec <= 0 || timeoutSec > 60) {
    throw new TypeError('timeoutSec must be a finite number in (0, 60]');
  }
  return { pid, fx, fy, notches, timeoutSec };
}

/**
 * Sends Ctrl-held OS wheel input. Returns: `{ ok, code, out, reason }`; `ok` is true only if the script
 * printed `OK`. Safety/error `reason`s: `NO_WINDOW`, `NO_TARGET`, `NO_TARGET:foreground`,
 * `NO_TARGET:point`, `NO_SENDINPUT`, `PARTIAL`, `spawn`, `timeout`.
 * @param {{ pid: number, fx: number, fy: number, notches: number, timeoutSec?: number }} request
 * @returns {Promise<{ ok: boolean, code: number | null, out: string, reason: string | null }>}
 */
export async function sendCtrlWheel(request) {
  const valid = validateWheelRequest(request);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-u54-'));
  const script = path.join(dir, 'wheel.ps1');
  fs.writeFileSync(script, WHEEL_PS1, 'utf8');
  try {
    return await new Promise((resolve) => {
      const child = spawn(
        'powershell',
        [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          script,
          '-ProcId',
          String(valid.pid),
          '-Fx',
          String(valid.fx),
          '-Fy',
          String(valid.fy),
          '-Notches',
          String(valid.notches),
          '-TimeoutSec',
          String(valid.timeoutSec),
        ],
        { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
      );
      let out = '';
      let settled = false;
      const done = (result) => {
        if (settled) return;
        settled = true;
        resolve(result);
      };
      const timer = setTimeout(
        () => {
          try {
            child.kill();
          } catch {
            /* may already have finished */
          }
          done({ ok: false, code: null, out: out.trim(), reason: 'timeout' });
        },
        (valid.timeoutSec + 10) * 1000,
      );
      child.stdout.on('data', (chunk) => (out += chunk));
      child.stderr.on('data', (chunk) => (out += chunk));
      child.on('error', (error) => {
        clearTimeout(timer);
        done({ ok: false, code: null, out: String(error), reason: 'spawn' });
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        const text = out.trim();
        const token =
          /NO_WINDOW|NO_TARGET(?::[a-z]+)?|NO_SENDINPUT|PARTIAL/.exec(text)?.[0] ?? null;
        done({
          ok: code === 0 && /\bOK\b/.test(text),
          code,
          out: text.slice(0, 400),
          reason: token,
        });
      });
    });
  } finally {
    // A cleanup failure does not change the verdict (PowerShell may hold the file briefly).
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  }
}
