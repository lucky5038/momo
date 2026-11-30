$ErrorActionPreference = 'Continue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public class NBBtn {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr p, EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int c);
  [DllImport("user32.dll")] public static extern int GetClassName(IntPtr h, StringBuilder s, int c);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, UIntPtr e);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  public struct RECT { public int Left, Top, Right, Bottom; }

  public static string Text(IntPtr h) {
    var sb = new StringBuilder(512);
    GetWindowText(h, sb, 512);
    return sb.ToString();
  }
  public static string Cls(IntPtr h) {
    var sb = new StringBuilder(160);
    GetClassName(h, sb, 160);
    return sb.ToString();
  }
  public static IntPtr FindMain() {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h)) return true;
      if (Text(h).IndexOf("易助", StringComparison.Ordinal) >= 0) { found = h; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }
  public static List<string> ChildTitles(IntPtr root) {
    var list = new List<string>();
    if (root == IntPtr.Zero) return list;
    EnumChildWindows(root, (h, l) => {
      var t = Text(h);
      if (t.Length > 0) list.Add(Cls(h) + "|" + t);
      return true;
    }, IntPtr.Zero);
    return list;
  }
  public static IntPtr FindDoc(string label) {
    IntPtr found = IntPtr.Zero;
    var fg = GetForegroundWindow();
    if (fg != IntPtr.Zero) {
      var t = Text(fg);
      if (t.StartsWith(label)) return fg;
    }
    var main = FindMain();
    if (main == IntPtr.Zero) return IntPtr.Zero;
    EnumChildWindows(main, (h, l) => {
      var t = Text(h);
      var c = Cls(h);
      if ((t == label || t.StartsWith(label)) && (c.StartsWith("TFrm") || c.StartsWith("Tfrm"))) {
        found = h; return false;
      }
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
"@

$label = [string]$env:NB_UI_LABEL
$mode = [string]$env:NB_UI_BTN_MODE
if (-not $mode) { $mode = 'probe' }

$form = [NBBtn]::FindDoc($label)
if ($form -eq [IntPtr]::Zero) {
    $kids = [NBBtn]::ChildTitles([NBBtn]::FindMain())
    $sample = ($kids | Select-Object -First 12) -join ' ; '
    [pscustomobject]@{ ok = $false; error = ('没找到单据窗口：' + $label); sample = $sample } | ConvertTo-Json -Compress
    exit
}

$r = New-Object NBBtn+RECT
[void][NBBtn]::GetWindowRect($form, [ref]$r)
[void][NBBtn]::SetForegroundWindow($form)
Start-Sleep -Milliseconds 350

if ($mode -eq 'click') {
    $bx = [int]$env:NB_UI_BTN_X
    $by = [int]$env:NB_UI_BTN_Y
    [void][NBBtn]::SetCursorPos($bx, $by)
    Start-Sleep -Milliseconds 200
    [NBBtn]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 60
    [NBBtn]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 700
    [pscustomobject]@{ ok = $true; clicked = ([string]$env:NB_UI_BTN); x = $bx; y = $by } | ConvertTo-Json -Compress
    exit
}

$script:hint = ''
function Get-NbHint {
    $script:hint = ''
    [NBBtn]::EnumWindows({
        param($h, $l)
        if (-not [NBBtn]::IsWindowVisible($h)) { return $true }
        $cn = [NBBtn]::Cls($h)
        if ($cn.Contains('Hint') -or $cn -eq '#32768' -or $cn.Contains('ToolTip') -or $cn.Contains('Popup')) {
            $s = [NBBtn]::Text($h).Trim()
            if ($s) { $script:hint = $s; return $false }
        }
        return $true
    }, [IntPtr]::Zero) | Out-Null
    return $script:hint
}

$map = @{}
foreach ($oy in 20, 32, 44) {
    for ($ox = 12; $ox -le 620; $ox += 26) {
        [void][NBBtn]::SetCursorPos([int]($r.Left + $ox), [int]($r.Top + $oy))
        Start-Sleep -Milliseconds 620
        $h = Get-NbHint
        if ($h -and -not $map.ContainsKey($h)) {
            $map[$h] = @{ x = [int]($r.Left + $ox); y = [int]($r.Top + $oy) }
        }
    }
}
[void][NBBtn]::SetCursorPos([int]($r.Right - 6), [int]($r.Bottom - 6))

$items = @()
foreach ($k in $map.Keys) { $items += [pscustomobject]@{ hint = $k; x = $map[$k].x; y = $map[$k].y } }
[pscustomobject]@{ ok = $true; form = [NBBtn]::Text($form); count = $items.Count; buttons = $items } | ConvertTo-Json -Compress -Depth 4
