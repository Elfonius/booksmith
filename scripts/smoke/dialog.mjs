// Native Open dialog driver (moved out of real-smoke.mjs; the body is unchanged).
import { spawn } from 'node:child_process';

// ---------------------------------------------------------------- native Open dialog

/**
 * Native Open dialog driver (pure Win32, no UI Automation): only a visible `#32770` window belonging to the given
 * process id is found; `WM_SETTEXT` is sent to the file name box (id 1148, class Edit) and `BM_CLICK` to the Open
 * button (id 1, class Button). No global keyboard/mouse input.
 * (A UIA attempt walked the WebView2 accessibility tree and took ~50 s per dialog; Win32 takes ~2 s.)
 */
export const DIALOG_PS1 = `
param([int]$ProcId, [string]$FilePath, [int]$TimeoutSec)
$ErrorActionPreference = 'Stop'
Add-Type @"
using System; using System.Text; using System.Runtime.InteropServices;
public class Dlg {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc p, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr h, EnumProc p, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern int GetDlgCtrlID(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, string l);
  [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  static string Cls(IntPtr h) { var s = new StringBuilder(256); GetClassName(h, s, 256); return s.ToString(); }
  public static IntPtr FindDialog(uint pid) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, l) => {
      uint p; GetWindowThreadProcessId(h, out p);
      if (p == pid && Cls(h) == "#32770" && IsWindowVisible(h)) { found = h; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }
  public static IntPtr FindChild(IntPtr dlg, string cls, int id) {
    IntPtr found = IntPtr.Zero;
    EnumChildWindows(dlg, (h, l) => {
      if (GetDlgCtrlID(h) == id && Cls(h) == cls) { found = h; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }
  public static void SetText(IntPtr h, string t) { SendMessage(h, 0x000C, IntPtr.Zero, t); }
  public static void Click(IntPtr h) { SendMessage(h, 0x00F5, IntPtr.Zero, IntPtr.Zero); }
}
"@
$deadline = (Get-Date).AddSeconds($TimeoutSec)
$dialog = [IntPtr]::Zero
$edit = [IntPtr]::Zero
$button = [IntPtr]::Zero
while ((Get-Date) -lt $deadline) {
  $dialog = [Dlg]::FindDialog([uint32]$ProcId)
  if ($dialog -ne [IntPtr]::Zero) {
    $edit = [Dlg]::FindChild($dialog, 'Edit', 1148)
    $button = [Dlg]::FindChild($dialog, 'Button', 1)
    if ($edit -ne [IntPtr]::Zero -and $button -ne [IntPtr]::Zero) { break }
  }
  Start-Sleep -Milliseconds 100
}
if ($dialog -eq [IntPtr]::Zero) { Write-Output 'NO_DIALOG'; exit 2 }
if ($edit -eq [IntPtr]::Zero) { Write-Output 'NO_EDIT'; exit 3 }
if ($button -eq [IntPtr]::Zero) { Write-Output 'NO_BUTTON'; exit 4 }
[Dlg]::SetText($edit, $FilePath)
Start-Sleep -Milliseconds 100
[Dlg]::Click($button)
Write-Output 'OK'
`;

export function startDialogDriver(scriptPath, pid, filePath) {
  return new Promise((resolve) => {
    const child = spawn(
      'powershell',
      [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        scriptPath,
        '-ProcId',
        String(pid),
        '-FilePath',
        filePath,
        '-TimeoutSec',
        '20',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
    );
    let out = '';
    child.stdout.on('data', (chunk) => (out += chunk));
    child.stderr.on('data', (chunk) => (out += chunk));
    child.on('close', (code) => resolve({ code, out: out.trim() }));
  });
}
