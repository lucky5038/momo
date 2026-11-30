$ErrorActionPreference = 'Continue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public class NBRow {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr p, EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int c);
  [DllImport("user32.dll")] public static extern int GetClassName(IntPtr h, StringBuilder s, int c);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, IntPtr pid);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool f);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  public const uint WM_KEYDOWN = 0x0100;
  public const uint WM_KEYUP = 0x0101;
  public const int VK_CONTROL = 0x11;
  public const int VK_A = 0x41;
  public const int VK_C = 0x43;
  public const int VK_HOME = 0x24;
  public const int VK_DOWN = 0x28;
  public static void KeyCtrl(IntPtr h, int vk) {
    PostMessage(h, WM_KEYDOWN, (IntPtr)VK_CONTROL, IntPtr.Zero);
    PostMessage(h, WM_KEYDOWN, (IntPtr)vk, IntPtr.Zero);
    PostMessage(h, WM_KEYUP, (IntPtr)vk, IntPtr.Zero);
    PostMessage(h, WM_KEYUP, (IntPtr)VK_CONTROL, IntPtr.Zero);
  }
  public static void Key(IntPtr h, int vk) {
    PostMessage(h, WM_KEYDOWN, (IntPtr)vk, IntPtr.Zero);
    PostMessage(h, WM_KEYUP, (IntPtr)vk, IntPtr.Zero);
  }
  public static void ForceForeground(IntPtr h) {
    var fg = GetForegroundWindow();
    uint fgTid = GetWindowThreadProcessId(fg, IntPtr.Zero);
    uint myTid = GetCurrentThreadId();
    if (fgTid != myTid) AttachThreadInput(myTid, fgTid, true);
    BringWindowToTop(h);
    SetForegroundWindow(h);
    if (fgTid != myTid) AttachThreadInput(myTid, fgTid, false);
  }
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, UIntPtr e);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
  public struct RECT { public int Left, Top, Right, Bottom; }
  public static string Text(IntPtr h) { var sb = new StringBuilder(512); GetWindowText(h, sb, 512); return sb.ToString(); }
  public static string Cls(IntPtr h) { var sb = new StringBuilder(160); GetClassName(h, sb, 160); return sb.ToString(); }
  public static IntPtr FindDoc(string label) {
    IntPtr found = IntPtr.Zero;
    var fg = GetForegroundWindow();
    if (fg != IntPtr.Zero && Text(fg).StartsWith(label)) return fg;
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h)) return true;
      if (Text(h).StartsWith(label)) { found = h; return false; }
      return true;
    }, IntPtr.Zero);
    if (found != IntPtr.Zero) return found;
    IntPtr main = IntPtr.Zero;
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h)) return true;
      if (Text(h).IndexOf("易助", StringComparison.Ordinal) >= 0) { main = h; return false; }
      return true;
    }, IntPtr.Zero);
    if (main == IntPtr.Zero) return IntPtr.Zero;
    EnumChildWindows(main, (h, l) => {
      var t = Text(h);
      var cls = Cls(h); if ((t == label || t.StartsWith(label)) && cls.IndexOf("frm", StringComparison.OrdinalIgnoreCase) >= 0) { found = h; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }
  public static IntPtr FindLargestChild(IntPtr root, string clsPart) {
    IntPtr best = IntPtr.Zero;
    long area = 0;
    EnumChildWindows(root, (h, l) => {
      var c = Cls(h);
      if (c.IndexOf(clsPart, StringComparison.OrdinalIgnoreCase) < 0) return true;
      RECT r; GetWindowRect(h, out r);
      long a = (long)(r.Right - r.Left) * (r.Bottom - r.Top);
      if (a > area) { area = a; best = h; }
      return true;
    }, IntPtr.Zero);
    return best;
  }
  public static int[] Rect(IntPtr h) {
    RECT r; GetWindowRect(h, out r);
    return new int[] { r.Left, r.Top, r.Right - r.Left, r.Bottom - r.Top };
  }
  public static void Click(int x, int y) {
    SetCursorPos(x, y);
    System.Threading.Thread.Sleep(120);
    mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero);
    System.Threading.Thread.Sleep(60);
    mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
  }
}
"@

$label = [string]$env:NB_UI_LABEL
$key = [string]$env:NB_UI_KEY
$shot = [string]$env:NB_UI_ROW_SHOT
$form = [NBRow]::FindDoc($label)
if ($form -eq [IntPtr]::Zero) {
    $dbg = New-Object System.Collections.ArrayList
    [NBRow]::EnumWindows({ param($h, $l)
        if (-not [NBRow]::IsWindowVisible($h)) { return $true }
        $t = [NBRow]::Text($h)
        if ($t) { [void]$dbg.Add('TOP|' + [NBRow]::Cls($h) + '|' + $t) }
        return $true }, [IntPtr]::Zero) | Out-Null
    $sample = (@($dbg | Select-Object -First 14) -join ' ;; ')
    [pscustomobject]@{ ok = $false; error = ('没找到单据窗口：' + $label); sample = $sample } | ConvertTo-Json -Compress
    exit
}
$grid = [NBRow]::FindLargestChild($form, 'Grid')
if ($grid -eq [IntPtr]::Zero) {
    [pscustomobject]@{ ok = $false; error = '这个单据里没找到明细表' } | ConvertTo-Json -Compress
    exit
}
$gr = [NBRow]::Rect($grid)
[NBRow]::ForceForeground($form)
Start-Sleep -Milliseconds 350

# 1) 选中明细表 → 复制到剪贴板，拿行文本（只读，不写库）
[void][NBRow]::Click([int](($gr[0] + $gr[2] / 2)), [int]($gr[1] + 70))
Start-Sleep -Milliseconds 400
[System.Windows.Forms.Clipboard]::Clear()
[NBRow]::Key($grid, [NBRow]::VK_HOME)
Start-Sleep -Milliseconds 250
[NBRow]::KeyCtrl($grid, [NBRow]::VK_A)
Start-Sleep -Milliseconds 400
[NBRow]::KeyCtrl($grid, [NBRow]::VK_C)
Start-Sleep -Milliseconds 900
$clip = ''
try { $clip = [System.Windows.Forms.Clipboard]::GetText() } catch { }
$rows = @()
if ($clip) { $rows = $clip -split "`r?`n" }
$hit = -1
if ($key) {
    for ($i = 0; $i -lt $rows.Count; $i++) {
        if ($rows[$i].Contains($key)) { $hit = $i; break }
    }
}
$count = 0
if ($clip) { $count = ($rows | Where-Object { $_.Trim() }).Count }

# 2) 定位到那一行：Ctrl+Home 再 Down×n（纯导航，不改数据）
if ($hit -ge 0) {
    [NBRow]::Key($grid, [NBRow]::VK_HOME)
    Start-Sleep -Milliseconds 200
    for ($i = 0; $i -lt $hit; $i++) {
        [NBRow]::Key($grid, [NBRow]::VK_DOWN)
        Start-Sleep -Milliseconds 35
    }
    Start-Sleep -Milliseconds 300
}

# 3) 截图并给这一行画框（行高按 22px 估）
if ($shot) {
    $wr = [NBRow]::Rect($form)
    $bmp = New-Object System.Drawing.Bitmap $wr[2], $wr[3]
    $gfx = [System.Drawing.Graphics]::FromImage($bmp)
    $hdc = $gfx.GetHdc()
    [void][NBRow]::PrintWindow($form, $hdc, 2)
    $gfx.ReleaseHdc($hdc)
    if ($hit -ge 0) {
        $pen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(200, 32, 45)), 2
        $top = 26 + $hit * 22
        $gfx.DrawRectangle($pen, 2, $top, ($gr[2] - 6), 22)
        $pen.Dispose()
    }
    $gfx.Dispose()
    $bmp.Save($shot, [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
}

[pscustomobject]@{
    ok = $true
    form = [NBRow]::Text($form)
    grid = [NBRow]::Text($grid)
    rows = $count
    hit = $hit
    key = $key
    sample = (@($rows | Select-Object -First 3) -join ' / ')
    shot = $shot
} | ConvertTo-Json -Compress
