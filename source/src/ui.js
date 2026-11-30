'use strict';
// 界面取证（L1）：把易助窗口截一张图，作为诊断结论的"证据"
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');

// 工具栏按钮识别：靠悬停读 tooltip 文字 → 坐标，脚本单独放文件，避免模板字符串套娃
const BUTTONS_PS = fs.readFileSync(path.join(__dirname, 'ps', 'buttons.ps1'), 'utf8');

const SHOT_PS = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class NBWin {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int c);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, int dx, int dy, uint data, UIntPtr extra);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  public struct RECT { public int Left, Top, Right, Bottom; }
}
"@
$target = $null
$cb = [NBWin+EnumProc]{
  param($h, $l)
  if (-not [NBWin]::IsWindowVisible($h)) { return $true }
  $sb = New-Object System.Text.StringBuilder 512
  [void][NBWin]::GetWindowText($h, $sb, 512)
  if ($sb.ToString().Trim().Length -eq 0) { return $true }
  $procId = 0
  [void][NBWin]::GetWindowThreadProcessId($h, [ref]$procId)
  $p = Get-Process -Id $procId -ErrorAction SilentlyContinue
  if ($p -and $p.ProcessName -eq 'TpaMain') {
    $script:target = $h
    $script:targetTitle = $sb.ToString()
    return $false
  }
  return $true
}
[void][NBWin]::EnumWindows($cb, [IntPtr]::Zero)
if (-not $target) { Write-Output '{"ok":false,"error":"易助没开着"}'; exit 0 }
$r = New-Object NBWin+RECT
[void][NBWin]::GetWindowRect($target, [ref]$r)
$w = $r.Right - $r.Left
$h2 = $r.Bottom - $r.Top
if ($w -le 0 -or $h2 -le 0) { Write-Output '{"ok":false,"error":"窗口尺寸无效"}'; exit 0 }
$bmp = New-Object System.Drawing.Bitmap $w, $h2
$g = [System.Drawing.Graphics]::FromImage($bmp)
$hdc = $g.GetHdc()
[void][NBWin]::PrintWindow($target, $hdc, 2)
$g.ReleaseHdc($hdc)
$g.Dispose()
$out = $env:NB_UI_SHOT
$bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
Write-Output ('{"ok":true,"title":"' + $targetTitle.Replace('"','\\"') + '","w":' + $w + ',"h":' + $h2 + '}')
`;

const FIELDS_PS = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class NBFields {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr p, EnumProc cb, IntPtr l);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassNameW(IntPtr h, StringBuilder s, int c);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr h, StringBuilder s, int c);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint f);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, int msg, IntPtr w, IntPtr l);
  public struct RECT { public int Left, Top, Right, Bottom; }
  public static string Cls(IntPtr h) { var sb = new StringBuilder(256); GetClassNameW(h, sb, 256); return sb.ToString(); }
  public static string Txt(IntPtr h) { var sb = new StringBuilder(512); GetWindowTextW(h, sb, 512); return sb.ToString(); }
  public static IntPtr MainWin() {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, l) => { if (Cls(h) == "DCMS_TPAMain") { found = h; return false; } return true; }, IntPtr.Zero);
    return found;
  }
  public static IntPtr FindForm(IntPtr main) {
    IntPtr found = IntPtr.Zero;
    EnumChildWindows(main, (h, l) => {
      string c = Cls(h);
      if (c.StartsWith("Tfrm", StringComparison.OrdinalIgnoreCase) && IsWindowVisible(h)) {
        RECT r; GetWindowRect(h, out r);
        if (r.Right - r.Left > 400 && r.Bottom - r.Top > 300) { found = h; return false; }
      }
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
"@
$main = [NBFields]::MainWin()
if ($main -eq [IntPtr]::Zero) { Write-Output '{"ok":false,"error":"没找到易助主窗口"}'; exit 0 }
$want = ('Tfrm' + $env:NB_UI_FORM)
$form = [IntPtr]::Zero
[NBFields]::EnumChildWindows($main, {
  param($h, $l)
  if ([NBFields]::Cls($h) -ieq $want -and [NBFields]::IsWindowVisible($h)) { $script:form = $h; return $false }
  return $true
}, [IntPtr]::Zero) | Out-Null
if ($form -eq [IntPtr]::Zero) { $form = [NBFields]::FindForm($main) }
if ($form -ne [IntPtr]::Zero) {
  # 把目标单据提到最前，否则截图里是别的单据、框会画到别人脸上
  [void][NBFields]::SetForegroundWindow($main)
  [void][NBFields]::BringWindowToTop($form)
  [void][NBFields]::SendMessage($form, 0x0007, [IntPtr]::Zero, [IntPtr]::Zero)
  Start-Sleep -Milliseconds 600
}
if ($form -eq [IntPtr]::Zero) { Write-Output '{"ok":false,"error":"没找到打开的单据窗口，请先点「打开这张单」"}'; exit 0 }

$editable = @('TurDBEdit','TurDBButtonEdit','TurDBLookupButtonEdit','TurDBLookupComboDlg','TwwDBComboBox','TDcDBComboBox','TurCheckBox','TurDBMemo','TurDBRichEdit')
$readonly = @('TurDBText')
$boxes = New-Object System.Collections.ArrayList
[NBFields]::EnumChildWindows($form, {
  param($h, $l)
  $cls = [NBFields]::Cls($h)
  if (-not ($editable -contains $cls) -and -not ($readonly -contains $cls)) { return $true }
  if (-not [NBFields]::IsWindowVisible($h)) { return $true }
  $r = New-Object NBFields+RECT
  [void][NBFields]::GetWindowRect($h, [ref]$r)
  $w = $r.Right - $r.Left; $h2 = $r.Bottom - $r.Top
  if ($w -lt 8 -or $h2 -lt 8) { return $true }
  [void]$boxes.Add([pscustomobject]@{ x = $r.Left; y = $r.Top; w = $w; h = $h2; cls = $cls; kind = $(if ($readonly -contains $cls) { 'ro' } else { 'in' }) })
  return $true
}, [IntPtr]::Zero) | Out-Null

$mr = New-Object NBFields+RECT
[void][NBFields]::GetWindowRect($main, [ref]$mr)
$W = $mr.Right - $mr.Left; $H = $mr.Bottom - $mr.Top
$bmp = New-Object System.Drawing.Bitmap $W, $H
$g = [System.Drawing.Graphics]::FromImage($bmp)
$hdc = $g.GetHdc()
[void][NBFields]::PrintWindow($main, $hdc, 2)
$g.ReleaseHdc($hdc)
$penIn = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(220, 60, 60)), 2
$penRo = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(190, 150, 30)), 1
$n = 0
foreach ($b in $boxes) {
  $x = $b.x - $mr.Left; $y = $b.y - $mr.Top
  if ($x -lt -20 -or $y -lt -20 -or $x -gt $W -or $y -gt $H) { continue }
  $pen = $penIn
  if ($b.kind -eq 'ro') { $pen = $penRo }
  $g.DrawRectangle($pen, [int]$x, [int]$y, [int]$b.w, [int]$b.h)
  $n++
}
$penIn.Dispose(); $penRo.Dispose(); $g.Dispose()
$bmp.Save($env:NB_UI_FIELDS, [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
[pscustomobject]@{
  ok = $true
  form = [NBFields]::Txt($form)
  count = $n
  inputs = @($boxes | Where-Object { $_.kind -eq 'in' }).Count
  readonly = @($boxes | Where-Object { $_.kind -eq 'ro' }).Count
} | ConvertTo-Json -Compress
`;
const RECTS_PS = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class NBRects {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr p, EnumProc cb, IntPtr l);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassNameW(IntPtr h, StringBuilder s, int c);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr h, StringBuilder s, int c);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, int msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h, ref POINT p);
  public struct RECT { public int Left, Top, Right, Bottom; }
  public struct POINT { public int X, Y; }
  public static string Cls(IntPtr h) { var sb = new StringBuilder(256); GetClassNameW(h, sb, 256); return sb.ToString(); }
  public static string Txt(IntPtr h) { var sb = new StringBuilder(512); GetWindowTextW(h, sb, 512); return sb.ToString(); }
  public static IntPtr MainWin() {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, l) => { if (Cls(h) == "DCMS_TPAMain") { found = h; return false; } return true; }, IntPtr.Zero);
    return found;
  }
}
"@
$main = [NBRects]::MainWin()
if ($main -eq [IntPtr]::Zero) { Write-Output '{"ok":false,"error":"没找到易助主窗口"}'; exit 0 }
$want = ('Tfrm' + $env:NB_UI_FORM)
$form = [IntPtr]::Zero
[NBRects]::EnumChildWindows($main, { param($h, $l); if ([NBRects]::Cls($h) -ieq $want -and [NBRects]::IsWindowVisible($h)) { $script:form = $h; return $false }; return $true }, [IntPtr]::Zero) | Out-Null
if ($form -eq [IntPtr]::Zero) { Write-Output '{"ok":false,"error":"没找到这张单据的窗口，请先点「打开这张单」"}'; exit 0 }
[void][NBRects]::SetForegroundWindow($main)
[void][NBRects]::BringWindowToTop($form)
[void][NBRects]::SendMessage($form, 0x0007, [IntPtr]::Zero, [IntPtr]::Zero)
Start-Sleep -Milliseconds 500
$pt = New-Object NBRects+POINT
[void][NBRects]::ClientToScreen($form, [ref]$pt)
$list = New-Object System.Collections.ArrayList
[NBRects]::EnumChildWindows($form, {
  param($h, $l)
  if (-not [NBRects]::IsWindowVisible($h)) { return $true }
  $r = New-Object NBRects+RECT
  [void][NBRects]::GetWindowRect($h, [ref]$r)
  $w = $r.Right - $r.Left; $hh = $r.Bottom - $r.Top
  if ($w -lt 8 -or $hh -lt 8) { return $true }
  [void]$list.Add([pscustomobject]@{ cls = [NBRects]::Cls($h); x = $r.Left; y = $r.Top; w = $w; h = $hh })
  return $true
}, [IntPtr]::Zero) | Out-Null
[pscustomobject]@{
  ok = $true
  form = [NBRects]::Txt($form)
  ox = $pt.X
  oy = $pt.Y
  controls = $list
} | ConvertTo-Json -Compress -Depth 5
`;

const DRAW_PS = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class NBDraw {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassNameW(IntPtr h, StringBuilder s, int c);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint f);
  public struct RECT { public int Left, Top, Right, Bottom; }
  public static string Cls(IntPtr h) { var sb = new StringBuilder(256); GetClassNameW(h, sb, 256); return sb.ToString(); }
  public static IntPtr MainWin() {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, l) => { if (Cls(h) == "DCMS_TPAMain") { found = h; return false; } return true; }, IntPtr.Zero);
    return found;
  }
}
"@
$main = [NBDraw]::MainWin()
if ($main -eq [IntPtr]::Zero) { Write-Output '{"ok":false,"error":"没找到易助主窗口"}'; exit 0 }
$mr = New-Object NBDraw+RECT
[void][NBDraw]::GetWindowRect($main, [ref]$mr)
$W = $mr.Right - $mr.Left; $H = $mr.Bottom - $mr.Top
$bmp = New-Object System.Drawing.Bitmap $W, $H
$g = [System.Drawing.Graphics]::FromImage($bmp)
$hdc = $g.GetHdc()
[void][NBDraw]::PrintWindow($main, $hdc, 2)
$g.ReleaseHdc($hdc)
$rects = Get-Content -Raw -Encoding UTF8 $env:NB_UI_RECTS | ConvertFrom-Json
$pen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(220, 60, 60)), 3
$font = New-Object System.Drawing.Font 'Microsoft YaHei', 11, ([System.Drawing.FontStyle]::Bold)
$brush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(200, 30, 30))
$n = 0
foreach ($r in $rects) {
  $x = [int]$r.x - $mr.Left; $y = [int]$r.y - $mr.Top
  $g.DrawRectangle($pen, $x, $y, [int]$r.w, [int]$r.h)
  if ($r.label) { $g.DrawString([string]$r.label, $font, $brush, [float]($x), [float]($y - 18)) }
  $n++
}
$pen.Dispose(); $font.Dispose(); $brush.Dispose(); $g.Dispose()
$bmp.Save($env:NB_UI_FIELDIMG, [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
[pscustomobject]@{ ok = $true; count = $n } | ConvertTo-Json -Compress
`;

const LOCATE_PS = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class NBLocate {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr p, EnumProc cb, IntPtr l);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, int dx, int dy, uint data, UIntPtr extra);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern uint RegisterWindowMessage(string s);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr SendMessageTimeout(IntPtr h, uint m, IntPtr w, IntPtr l, uint f, uint t, out IntPtr res);
  [DllImport("oleacc.dll")] static extern int ObjectFromLresult(IntPtr lres, ref Guid iid, IntPtr w, [MarshalAs(UnmanagedType.Interface)] out object o);
  public struct RECT { public int Left, Top, Right, Bottom; }
  static Guid IID_IDispatch = new Guid("00020400-0000-0000-C000-000000000046");
  public static IntPtr FindMain(string cls) {
    IntPtr found = IntPtr.Zero;
    EnumWindows(delegate(IntPtr h, IntPtr l) {
      var sb = new StringBuilder(256); GetClassName(h, sb, 256);
      if (sb.ToString() == cls && IsWindowVisible(h)) { found = h; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }
  public static IntPtr FindChild(string cls, IntPtr parent) {
    IntPtr found = IntPtr.Zero;
    EnumChildWindows(parent, delegate(IntPtr h, IntPtr l) {
      var sb = new StringBuilder(256); GetClassName(h, sb, 256);
      if (sb.ToString() == cls) { found = h; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }
  public static object GetDoc(IntPtr hwnd) {
    uint msg = RegisterWindowMessage("WM_HTML_GETOBJECT");
    IntPtr res;
    SendMessageTimeout(hwnd, msg, IntPtr.Zero, IntPtr.Zero, 2, 3000, out res);
    if (res == IntPtr.Zero) return null;
    object o;
    return ObjectFromLresult(res, ref IID_IDispatch, IntPtr.Zero, out o) == 0 ? o : null;
  }
}
"@
$main = [NBLocate]::FindMain('DCMS_TPAMain')
if ($main -eq [IntPtr]::Zero) { Write-Output '{"ok":false,"error":"易助主窗口没找到，先登录进主界面"}'; exit 0 }
$menu = [NBLocate]::FindChild('Internet Explorer_Server', $main)
if ($menu -eq [IntPtr]::Zero) { Write-Output '{"ok":false,"error":"没找到左侧菜单"}'; exit 0 }
$w1 = New-Object NBLocate+RECT; [void][NBLocate]::GetWindowRect($main, [ref]$w1)
$w2 = New-Object NBLocate+RECT; [void][NBLocate]::GetWindowRect($menu, [ref]$w2)
$doc = [NBLocate]::GetDoc($menu)
if ($null -eq $doc) { Write-Output '{"ok":false,"error":"读不到菜单内容"}'; exit 0 }
$code = '__CODE__'
$want = '__NAME__'
function Find-Leaf($d, $c, $n) {
  $col = $d.getElementsByTagName('a')
  if ($c -ne '') {
    for ($i = 0; $i -lt $col.length; $i++) {
      $a = $col.item($i); $h = ''
      try { $h = [string]$a.href } catch { }
      if ($h.Contains('[' + $c + ']')) { return $a }
    }
  }
  if ($n -ne '') {
    for ($i = 0; $i -lt $col.length; $i++) {
      $a = $col.item($i); $t = ''
      try { $t = ([string]$a.innerText).Trim() } catch { }
      if ($t -eq $n) { return $a }
    }
    for ($i = 0; $i -lt $col.length; $i++) {
      $a = $col.item($i); $t = ''
      try { $t = ([string]$a.innerText).Trim() } catch { }
      if ($t.Contains($n)) { return $a }
    }
  }
  return $null
}
$leaf = Find-Leaf $doc $code $want
if ($null -eq $leaf) { Write-Output '{"ok":false,"error":"菜单里没找到这个单据（代号或名称都对不上）"}'; exit 0 }
function Get-RectOf($el) {
  $r = $el.getBoundingClientRect()
  return @{ l = [double]$r.left; t = [double]$r.top; w = ([double]$r.right - [double]$r.left); h = ([double]$r.bottom - [double]$r.top) }
}
function Get-Folders($lf) {
  $out = New-Object System.Collections.ArrayList
  $li = $lf.parentNode
  for ($k = 0; $k -lt 9; $k++) {
    if ($null -eq $li) { break }
    $ul = $li.parentNode
    if ($null -eq $ul) { break }
    $uc = ''; try { $uc = [string]$ul.className } catch { }
    if ($uc.Contains('scroll')) { break }
    $prev = $ul.previousSibling; $g = 0
    while ($null -ne $prev -and $g -lt 12) {
      $tag = ''; try { $tag = [string]$prev.tagName } catch { }
      if ($tag.ToUpper() -eq 'LI') { break }
      $prev = $prev.previousSibling; $g++
    }
    if ($null -eq $prev) { break }
    [void]$out.Insert(0, @{ li = $prev; ul = $ul })
    $li = $prev
  }
  return $out
}
$r = Get-RectOf $leaf
# 记录我们动过的菜单节点，定位完成后原样恢复，避免"点采购管理销售管理也展开"
$nbTouched = New-Object System.Collections.ArrayList
$nbTouchedLi = New-Object System.Collections.ArrayList
if ($r.w -le 0) {
  for ($round = 0; $round -lt 6; $round++) {
    $doc = [NBLocate]::GetDoc($menu)
    $leaf = Find-Leaf $doc $code $want
    if ($null -eq $leaf) { break }
    $r = Get-RectOf $leaf
    if ($r.w -gt 0) { break }
    $folders = Get-Folders $leaf
    if ($folders.Count -eq 0) { break }

    foreach ($f in $folders) {
      if (-not $nbTouchedLi.Contains($f.li)) {
        [void]$nbTouchedLi.Add($f.li)
        [void]$nbTouched.Add([pscustomobject]@{
          li = $f.li; ul = $f.ul
          cls = [string]$f.li.className
          show = [string]$f.ul.getAttribute('show')
          disp = [string]$f.ul.style.display
        })
      }
      try { $f.ul.setAttribute('show', 'true') } catch { }
      try { $f.ul.style.display = 'block' } catch { }
      $pc = ''; try { $pc = [string]$f.li.className } catch { }
      if (-not $pc.Contains('open')) { try { $f.li.className = ($pc + ' open').Trim() } catch { } }
    }
    Start-Sleep -Milliseconds 300
    $doc = [NBLocate]::GetDoc($menu)
    $leaf = Find-Leaf $doc $code $want
    if ($null -ne $leaf -and (Get-RectOf $leaf).w -gt 0) { $r = Get-RectOf $leaf; break }

    [void][NBLocate]::SetForegroundWindow($main)
    Start-Sleep -Milliseconds 150
    $clicked = $false
    # 优先用元素 click()（不移动真实鼠标、不会点到别的菜单）；失败才退回坐标点击
    foreach ($f in $folders) {
      $fc = ''; try { $fc = [string]$f.li.className } catch { }
      if ($fc.Contains('open')) { continue }
      try {
        $f.li.click()
        $clicked = $true
        Start-Sleep -Milliseconds 700
        break
      } catch { }
    }
    if (-not $clicked) {
      [void][NBLocate]::SetForegroundWindow($main)
      Start-Sleep -Milliseconds 150
      foreach ($f in $folders) {
        $fc = ''; try { $fc = [string]$f.li.className } catch { }
        if ($fc.Contains('open')) { continue }
        $fr = Get-RectOf $f.li
        if ($fr.w -le 0) { continue }
        $mx = $w2.Left + $fr.l + 24
        $my = $w2.Top + $fr.t + ($fr.h / 2)
        [void][NBLocate]::SetCursorPos([int]$mx, [int]$my)
        Start-Sleep -Milliseconds 120
        [NBLocate]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
        [NBLocate]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
        $clicked = $true
        Start-Sleep -Milliseconds 700
        break
      }
    }
    if (-not $clicked) { break }
    $doc = [NBLocate]::GetDoc($menu)
    $leaf = Find-Leaf $doc $code $want
    if ($null -ne $leaf) { $r = Get-RectOf $leaf }
  }
  for ($try = 0; $try -lt 4; $try++) {
    $doc = [NBLocate]::GetDoc($menu)
    $leaf = Find-Leaf $doc $code $want
    if ($null -eq $leaf) { break }
    $r = Get-RectOf $leaf
    if ($r.w -le 0) { break }
    $vh = 900; try { $vh = [int]$doc.documentElement.clientHeight } catch { }
    if ($vh -le 0) { $vh = 900 }
    if ($r.t -lt ($vh - 60) -and $r.t -gt 4) { break }
    $delta = [int]$r.t - [int]($vh / 2)
    $moved = $false
    $n = $leaf
    for ($m = 0; $m -lt 10; $m++) {
      $n = $n.parentNode
      if ($null -eq $n) { break }
      $sh = 0; $ch = 0
      try { $sh = [int]$n.scrollHeight; $ch = [int]$n.clientHeight } catch { }
      if ($sh -gt $ch -and $ch -gt 100) {
        $before = 0; try { $before = [int]$n.scrollTop } catch { }
        try { $n.scrollTop = $before + $delta } catch { }
        try { if ([int]$n.scrollTop -ne $before) { $moved = $true } } catch { }
        break
      }
    }
    if (-not $moved) { try { $doc.parentWindow.scrollBy(0, $delta); $moved = $true } catch { } }
    if (-not $moved) { break }
    Start-Sleep -Milliseconds 350
  }
  $doc = [NBLocate]::GetDoc($menu)
  $leaf = Find-Leaf $doc $code $want
  if ($null -ne $leaf) { $r = Get-RectOf $leaf }
}if ($r.w -le 0) {
  # 不点菜单（点会触发 click0 → 宿主打开单据、可能弹窗）；按 MenuTree.js 的规则直接改属性：
  # 子菜单是 <UL show="true" style="display:block">，上一层 <LI> 加 open 类
  for ($round = 0; $round -lt 4; $round++) {
    $doc = [NBLocate]::GetDoc($menu)
    $leaf = Find-Leaf $doc $code
    if ($null -eq $leaf) { break }
    $r = Get-RectOf $leaf
    if ($r.w -gt 0 -and $r.t -gt 4 -and $r.t -lt 900) { break }

    $li = $leaf.parentNode
    for ($k = 0; $k -lt 8; $k++) {
      if ($null -eq $li) { break }
      $ul = $li.parentNode
      if ($null -eq $ul) { break }
      $uc = ''; try { $uc = [string]$ul.className } catch { }
      if ($uc.Contains('scroll')) { break }
      try { $ul.setAttribute('show', 'true') } catch { }
      try { $ul.style.display = 'block' } catch { }
      $prev = $ul.previousSibling; $g = 0
      while ($null -ne $prev -and $g -lt 12) {
        $tag = ''; try { $tag = [string]$prev.tagName } catch { }
        if ($tag.ToUpper() -eq 'LI') { break }
        $prev = $prev.previousSibling; $g++
      }
      if ($null -eq $prev) { break }
      $pc = ''; try { $pc = [string]$prev.className } catch { }
      if (-not $pc.Contains('open')) { try { $prev.className = ($pc + ' open').Trim() } catch { } }
      $li = $prev
    }
    Start-Sleep -Milliseconds 250

    # 3/4 级菜单常在可视区外，按 rect 差值滚动后再取一次
    $doc = [NBLocate]::GetDoc($menu)
    $leaf = Find-Leaf $doc $code
    if ($null -eq $leaf) { break }
    $r = Get-RectOf $leaf
    $vh = 900; try { $vh = [int]$doc.documentElement.clientHeight } catch { }
    if ($vh -le 0) { $vh = 900 }
    if ($r.w -gt 0 -and $r.t -lt ($vh - 60) -and $r.t -gt 4) { break }
    $delta = [int]$r.t - [int]($vh / 2)
    $moved = $false
    $n = $leaf
    for ($m = 0; $m -lt 10; $m++) {
      $n = $n.parentNode
      if ($null -eq $n) { break }
      $sh = 0; $ch = 0
      try { $sh = [int]$n.scrollHeight; $ch = [int]$n.clientHeight } catch { }
      if ($sh -gt $ch -and $ch -gt 100) {
        $before = 0; try { $before = [int]$n.scrollTop } catch { }
        try { $n.scrollTop = $before + $delta } catch { }
        try { if ([int]$n.scrollTop -ne $before) { $moved = $true } } catch { }
        break
      }
    }
    if (-not $moved) { try { $doc.parentWindow.scrollBy(0, $delta); $moved = $true } catch { } }
    if (-not $moved) { break }
    Start-Sleep -Milliseconds 350
  }
  $doc = [NBLocate]::GetDoc($menu)
  $leaf = Find-Leaf $doc $code
  if ($null -eq $leaf) { Write-Output '{"ok":false,"error":"展开后仍没找到菜单项"}'; exit 0 }
  $r = Get-RectOf $leaf
}
if ($r.w -le 0) { Write-Output '{"ok":false,"error":"这个菜单在更深的层级，程序没能自动展开；请先在易助左侧菜单手动点开它所在的分组，再点一次「在易助里标出来」"}'; exit 0 }
# 收尾：把目标滚进可视区再量一次，保证红框落在截图里
$doc = [NBLocate]::GetDoc($menu)
$leaf = Find-Leaf $doc $code $want
if ($null -ne $leaf) {
  try { $leaf.scrollIntoView($true) } catch { }
  Start-Sleep -Milliseconds 400
  $doc = [NBLocate]::GetDoc($menu)
  $leaf = Find-Leaf $doc $code $want
  if ($null -ne $leaf) { $r = Get-RectOf $leaf }
}
$act = ''
try { $act = [string]$env:NB_UI_ACTION } catch { }
if ($act -eq 'open') {
  try { $leaf.click() } catch { try { $leaf.parentNode.click() } catch { } }
  Start-Sleep -Milliseconds 3200
  $leaf = Find-Leaf ([NBLocate]::GetDoc($menu)) $code $want
  if ($null -ne $leaf) { $r = Get-RectOf $leaf }
}
$W = $w1.Right - $w1.Left; $H = $w1.Bottom - $w1.Top
if ($r.w -le 0) { Write-Output '{"ok":false,"error":"这个菜单在更深的层级，程序没能自动展开；请先在易助左侧菜单手动点开它所在的分组，再点一次「在易助里标出来」"}'; exit 0 }
if ($r.t -lt 0 -or $r.t -gt $H) { Write-Output '{"ok":false,"error":"菜单项在可视区外，截图框不住；请先把易助窗口最大化或滚动左侧菜单后再试"}'; exit 0 }
$bmp = New-Object System.Drawing.Bitmap $W, $H
$g = [System.Drawing.Graphics]::FromImage($bmp)
$hdc = $g.GetHdc()
[void][NBLocate]::PrintWindow($main, $hdc, 2)
$g.ReleaseHdc($hdc)
$x0 = ($w2.Left - $w1.Left) + $r.l
$y0 = ($w2.Top - $w1.Top) + $r.t
$pen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(200, 40, 40)), 3
$g.DrawRectangle($pen, [int]($x0 - 2), [int]($y0 - 2), [int]($r.w + 4), [int]($r.h + 4))
$pen.Dispose(); $g.Dispose()
$bmp.Save($env:NB_UI_LOCATE, [System.Drawing.Imaging.ImageFormat]::Png)

# 再裁一块"红框周围 + 放大"的图，前端默认显示这张，字才看得清
$cw = [Math]::Max(420, [int]($r.w + 360))
$ch = [Math]::Max(240, [int]($r.h + 200))
$cx = [int]($x0 - 180)
$cy = [int]($y0 - 100)
if ($cx -lt 0) { $cx = 0 }
if ($cy -lt 0) { $cy = 0 }
# 目标可能在窗口可视区之外（深层菜单没滚动到位），这时把裁剪区夹回图内，避免负尺寸
if ($cx -gt ($W - 40)) { $cx = [Math]::Max(0, $W - $cw) }
if ($cy -gt ($H - 40)) { $cy = [Math]::Max(0, $H - $ch) }
if (($cx + $cw) -gt $W) { $cw = $W - $cx }
if (($cy + $ch) -gt $H) { $ch = $H - $cy }
if ($cw -lt 1) { $cw = 1 }
if ($ch -lt 1) { $ch = 1 }
$zoom = 2.6
$zw = [int]($cw * $zoom)
$zh = [int]($ch * $zoom)
if ($zw -lt 1) { $zw = 1 }
if ($zh -lt 1) { $zh = 1 }
$zb = New-Object System.Drawing.Bitmap $zw, $zh
$zg = [System.Drawing.Graphics]::FromImage($zb)
$zg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$zg.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
$zg.DrawImage($bmp, (New-Object System.Drawing.Rectangle 0, 0, $zw, $zh), (New-Object System.Drawing.Rectangle $cx, $cy, $cw, $ch), [System.Drawing.GraphicsUnit]::Pixel)
$zg.Dispose()
$zb.Save($env:NB_UI_ZOOM, [System.Drawing.Imaging.ImageFormat]::Png)
$zb.Dispose()
$bmp.Dispose()
foreach ($nbT in $nbTouched) {
  try {
    if ($nbT.show) { $nbT.ul.setAttribute('show', $nbT.show) } else { $nbT.ul.removeAttribute('show') }
  } catch { }
  try { $nbT.ul.style.display = $nbT.disp } catch { }
  try { $nbT.li.className = $nbT.cls } catch { }
}
$name = [string]$leaf.innerText
[pscustomobject]@{
  ok = $true
  code = $code
  name = [string]$leaf.innerText
  rect = @([int]$x0, [int]$y0, [int]$r.w, [int]$r.h)
} | ConvertTo-Json -Compress
`;
module.exports = function createUi({ runPS, baseDir }) {
  const shotDir = path.join(baseDir, 'shots');
  const shotFile = path.join(shotDir, 'tpa-last.png');

  async function capture() {
    fs.mkdirSync(shotDir, { recursive: true });
    try {
      fs.unlinkSync(shotFile);
    } catch (_) {}
    const env = { NB_UI_SHOT: shotFile };
    const r = await runPS(
      '$env:NB_UI_SHOT = ' + "'" + shotFile.replace(/'/g, "''") + "'\n" + SHOT_PS,
      45000,
    );
    const line = (r.stdout || '').split(/\r?\n/).filter(Boolean).pop() || '';
    let info = {};
    try {
      info = JSON.parse(line);
    } catch (_) {
      info = { ok: false, error: line || r.stderr || '截图失败' };
    }
    if (!info.ok) return info;
    const st = fs.existsSync(shotFile) ? fs.statSync(shotFile) : null;
    return {
      ok: true,
      title: info.title || '',
      w: info.w || 0,
      h: info.h || 0,
      bytes: st ? st.size : 0,
      url: '/api/ui/shot.png?t=' + Date.now(),
      file: shotFile,
    };
  }

  const btnCacheDir = path.join(baseDir, 'kb', 'buttons');
  const btnCacheFile = (label) =>
    path.join(btnCacheDir, String(label || '').replace(/[\\/:*?"<>|]/g, '_') + '.json');

  /** 悬停识别单据工具栏按钮（tooltip 文字 → 坐标），结果缓存到 kb/buttons */
  async function buttons(label, refresh) {
    const file = btnCacheFile(label);
    if (!refresh && fs.existsSync(file)) {
      try {
        const cached = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (cached && cached.ok && Array.isArray(cached.buttons)) return { ...cached, cached: true };
      } catch (_) {}
    }
    const script =
      '$env:NB_UI_LABEL = ' + "'" + String(label || '').replace(/'/g, "''") + "'\n" + BUTTONS_PS;
    const r = await runPS(script, 150000);
    const line = (r.stdout || '').split(/\r?\n/).filter(Boolean).pop() || '';
    let info = {};
    try {
      info = JSON.parse(line);
    } catch (_) {
      info = { ok: false, error: line || r.stderr || '识别按钮失败' };
    }
    if (info.ok) {
      try {
        fs.mkdirSync(btnCacheDir, { recursive: true });
        fs.writeFileSync(file, JSON.stringify(info));
      } catch (_) {}
    }
    return info;
  }

  /** 点单据工具栏按钮：先查缓存，命中 tooltip 再点 */
  async function clickButton(label, want) {
    const table = await buttons(label, false);
    if (!table.ok) return table;
    const hit = (table.buttons || []).find((b) => String(b.hint || '').indexOf(want) >= 0);
    if (!hit) {
      return {
        ok: false,
        error: '工具栏里没找到「' + want + '」',
        hints: (table.buttons || []).map((b) => b.hint),
      };
    }
    const script =
      '$env:NB_UI_LABEL = ' + "'" + String(label || '').replace(/'/g, "''") + "'\n" +
      '$env:NB_UI_BTN_MODE = \'click\'\n' +
      '$env:NB_UI_BTN = ' + "'" + String(hit.hint).replace(/'/g, "''") + "'\n" +
      '$env:NB_UI_BTN_X = ' + "'" + String(hit.x) + "'\n" +
      '$env:NB_UI_BTN_Y = ' + "'" + String(hit.y) + "'\n" + BUTTONS_PS;
    const r = await runPS(script, 60000);
    const line = (r.stdout || '').split(/\r?\n/).filter(Boolean).pop() || '';
    try {
      return JSON.parse(line);
    } catch (_) {
      return { ok: false, error: line || r.stderr || '点按钮失败' };
    }
  }

  const locateFile = path.join(shotDir, 'tpa-locate.png');
  const fieldsFile = path.join(shotDir, 'tpa-fields.png');
  const fieldFile = path.join(shotDir, 'tpa-field.png');
  const zoomFile = path.join(shotDir, 'tpa-locate-zoom.png');

  /** 把当前打开的单据里所有输入框/只读字段用框标出来（字段级定位的第一层） */
  async function fields(code) {
    fs.mkdirSync(shotDir, { recursive: true });
    try {
      fs.unlinkSync(fieldsFile);
    } catch (_) {}
    const script =
      '$env:NB_UI_FIELDS = ' + "'" + fieldsFile.replace(/'/g, "''") + "'\n" +
      '$env:NB_UI_FORM = ' + "'" + String(code || '').toUpperCase().replace(/'/g, "''") + "'\n" +
      FIELDS_PS;
    const r = await runPS(script, 60000);
    const line = (r.stdout || '').split(/\r?\n/).filter(Boolean).pop() || '';
    let info = {};
    try {
      info = JSON.parse(line);
    } catch (_) {
      info = { ok: false, error: line || r.stderr || '标字段失败' };
    }
    if (!info.ok) return info;
    return { ...info, url: '/api/ui/fields.png?t=' + Date.now() };
  }

  /** L1 增强：按程序代号在易助左侧菜单里定位（必要时自动展开），截图并把位置用红框标出来 */
  async function locate(code, name, action) {
    const key = String(code || '').trim().toUpperCase();
    const want = String(name || '').trim();
    if (!/^[A-Z0-9]{4,12}$/.test(key) && !want) {
      return { ok: false, error: '这条菜单没有程序代号，也拿不到单据名' };
    }
    fs.mkdirSync(shotDir, { recursive: true });
    try {
      fs.unlinkSync(locateFile);
    } catch (_) {}
    try {
      fs.unlinkSync(zoomFile);
    } catch (_) {}
    const script =
      '$env:NB_UI_LOCATE = ' + "'" + locateFile.replace(/'/g, "''") + "'\n" +
      "$env:NB_UI_ACTION = '" + String(action || '') + "'\n" +
      '$env:NB_UI_ZOOM = ' + "'" + zoomFile.replace(/'/g, "''") + "'\n" +
      LOCATE_PS.replace('__CODE__', key).replace('__NAME__', want);
    const r = await runPS(script, 60000);
    const line = (r.stdout || '').split(/\r?\n/).filter(Boolean).pop() || '';
    let info = {};
    try {
      info = JSON.parse(line);
    } catch (_) {
      info = { ok: false, error: line || r.stderr || '定位失败' };
    }
    if (!info.ok) return info;
    return {
      ok: true,
      code: info.code || key,
      name: info.name || '',
      rect: info.rect || [],
      url: '/api/ui/locate.png?t=' + Date.now(),
      urlZoom: '/api/ui/locate-zoom.png?t=' + Date.now(),
      file: locateFile,
      zoomFile,
    };
  }

  // 用易助自己的「查询」把某张单据拉出来：填单号 → 确定 → 单据载入（只读）
  async function queryDoc(name, key) {
    if (!name || !key) return { ok: false, error: '缺少单据名或单号' };
    const psFile = path.join(__dirname, 'ps', 'query.ps1');
    const q = (s) => String(s || '').replace(/'/g, "''");
    const script = [
      "$env:NB_UI_LABEL = '" + q(name) + "'",
      "$env:NB_UI_VALUE = '" + q(key) + "'",
      "$env:NB_UI_CONFIRM = '1'",
      "$env:NB_UI_QUERY_SHOT = '" + q(shotFile) + "'",
      "& '" + q(psFile) + "'",
    ].join('\n');
    const r = await runPS(script, 120000);
    const line = (r.stdout || '').split(/\r?\n/).filter(Boolean).pop() || '';
    let info = {};
    try { info = JSON.parse(line); } catch (e) { return { ok: false, error: '查询脚本没有返回结果', raw: line.slice(0, 400) }; }
    if (!info.ok) return info;
    return { ...info, url: '/api/ui/shot.png?t=' + Date.now() };
  }

  async function handle(req, res, u, helpers) {
    const { sendJSON } = helpers;
    try {
      if (u.pathname.endsWith('/locate-zoom.png')) {
        if (!fs.existsSync(zoomFile)) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          return res.end('还没有放大图');
        }
        const zbuf = fs.readFileSync(zoomFile);
        res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
        return res.end(zbuf);
      }
      if (u.pathname.endsWith('/locate.png')) {
        if (!fs.existsSync(locateFile)) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          return res.end('还没有定位图');
        }
        const buf = fs.readFileSync(locateFile);
        res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
        return res.end(buf);
      }
      if (u.pathname.endsWith('/query')) {
        const out = await queryDoc(u.searchParams.get('name') || '', u.searchParams.get('key') || '');
        return sendJSON(res, 200, out);
      }
      if (u.pathname.endsWith('/locate')) {
        const out = await locate(u.searchParams.get('code') || '', u.searchParams.get('name') || '', '');
        return sendJSON(res, 200, out);
      }
      if (u.pathname.endsWith('/fieldlist')) {
        const code = u.searchParams.get('code') || '';
        const list = dfmFields(code).map((f) => f.label);
        return sendJSON(res, 200, { ok: true, code, count: list.length, labels: list });
      }
      if (u.pathname.endsWith('/field')) {
        const out = await fieldMark(u.searchParams.get('code') || '', u.searchParams.get('label') || '');
        return sendJSON(res, 200, out);
      }
      if (u.pathname.endsWith('/field.png')) {
        if (!fs.existsSync(fieldFile)) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          return res.end('还没有字段图');
        }
        const buf = fs.readFileSync(fieldFile);
        res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
        return res.end(buf);
      }
      if (u.pathname.endsWith('/fields')) {
        const out = await fields(u.searchParams.get('code') || '');
        return sendJSON(res, 200, out);
      }
      if (u.pathname.endsWith('/fields.png')) {
        if (!fs.existsSync(fieldsFile)) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          return res.end('还没有字段图');
        }
        const buf = fs.readFileSync(fieldsFile);
        res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
        return res.end(buf);
      }
      if (u.pathname.endsWith('/buttons')) {
        const label = u.searchParams.get('label') || u.searchParams.get('doc') || '';
        const out = await buttons(label, u.searchParams.get('refresh') === '1');
        return sendJSON(res, 200, out);
      }
      if (u.pathname.endsWith('/click')) {
        const label = u.searchParams.get('label') || u.searchParams.get('doc') || '';
        const want = u.searchParams.get('btn') || u.searchParams.get('name') || '';
        const out = await clickButton(label, want);
        return sendJSON(res, 200, out);
      }
      if (u.pathname.endsWith('/open')) {
        const out = await locate(u.searchParams.get('code') || '', u.searchParams.get('name') || '', 'open');
        return sendJSON(res, 200, out);
      }
      if (u.pathname.endsWith('/open.png')) {
        if (!fs.existsSync(locateFile)) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          return res.end('还没有截图');
        }
        const buf = fs.readFileSync(locateFile);
        res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
        return res.end(buf);
      }
      if (u.pathname.endsWith('/shot.png')) {
        if (!fs.existsSync(shotFile)) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          return res.end('还没有截图');
        }
        const buf = fs.readFileSync(shotFile);
        res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
        return res.end(buf);
      }
      const out = await capture();
      return sendJSON(res, 200, out);
    } catch (e) {
      return sendJSON(res, 500, { ok: false, error: e.message });
    }
  }

  // ==== 字段级：从 DFM 拿「字段名 + 设计期坐标」，再和运行时控件按尺寸+相对位置配对 ====
  const formsDir = path.join(baseDir, 'kb', 'forms');
  const tpaBin = path.join(process.env.NB_TPA_DIR || 'D:\\TPA', 'bin');
  const PY_CANDS = [
    process.env.NB_PYTHON,
    'C:\\Users\\DX03\\.dsh\\dsh-runtimes\\dsh-primary-runtime\\dependencies\\python\\python.exe',
    'python',
  ];
  function pyExePath() {
    for (const c of PY_CANDS) {
      if (!c) continue;
      if (c === 'python') return c;
      if (fs.existsSync(c)) return c;
    }
    return 'python';
  }

  function dllFor(code) {
    try {
      const want = code.toUpperCase();
      const hit = fs
        .readdirSync(tpaBin)
        .find((f) => f.toLowerCase().endsWith('.dll') && f.slice(0, -4).toUpperCase() === want);
      return hit ? path.join(tpaBin, hit) : '';
    } catch (_) {
      return '';
    }
  }

  /** 返回该单据的字段表：[{name, cls, label, x, y, w, h}]（坐标是窗体客户区坐标） */
  let lastDfmError = '';

  function dfmFields(code) {
    const key = code.toUpperCase();
    try {
      fs.mkdirSync(formsDir, { recursive: true });
    } catch (_) {}
    const file = path.join(formsDir, key + '.json');
    if (fs.existsSync(file)) {
      try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch (_) {}
    }
    const dll = dllFor(code);
    if (!dll) return [];
    const tmp = path.join(os.tmpdir(), 'nb-dfm-' + key + '.json');
    try {
      execFileSync(pyExePath(), [path.join(__dirname, '..', '..', 'tools', 'tpa-dfm.py'), dll, '--json', tmp], {
        timeout: 90000,
        windowsHide: true,
      });
      const forms = JSON.parse(fs.readFileSync(tmp, 'utf8'));
      const want = ('tfrm' + code).toLowerCase();
      const form =
        forms.find((f) => String(f.class || '').toLowerCase() === want) ||
        forms.find((f) => String(f.class || '').toLowerCase().includes(code.toLowerCase()));
      if (!form) return [];
      const fields = (form.items || [])
        .filter(
          (it) =>
            String(it.caption || '').trim() &&
            typeof it.width === 'number' &&
            it.width >= 8 &&
            typeof it.height === 'number' &&
            it.height >= 8,
        )
        .map((it) => ({
          name: it.name,
          cls: it.class,
          label: String(it.caption).trim(),
          x: it.ax,
          y: it.ay,
          w: it.width,
          h: it.height,
        }));
      fs.writeFileSync(file, JSON.stringify(fields, null, 1), 'utf8');
      return fields;
    } catch (e) {
      lastDfmError = String((e && e.message) || e);
      return [];
    }
  }

  /** 按字段名（或字段名的一部分）在单据里圈出来 */
  async function fieldMark(code, label) {
    const fields = dfmFields(code);
    if (!fields.length) {
      return { ok: false, error: '这个单据还没解析出字段表：' + (lastDfmError || 'DLL 里没找到窗体资源') };
    }
    const script = '$env:NB_UI_FORM = ' + "'" + String(code).toUpperCase() + "'\n" + RECTS_PS;
    const r = await runPS(script, 60000);
    const line = (r.stdout || '').split(/\r?\n/).filter(Boolean).pop() || '';
    let info;
    try {
      info = JSON.parse(line);
    } catch (_) {
      return { ok: false, error: line || r.stderr || '读控件失败' };
    }
    if (!info.ok) return info;
    const ctrls = info.controls || [];
    const want = String(label || '').trim();
    // 关键：易助的窗体是「对齐面板」布局，设计期坐标在运行时对不上，
    // 但同一类、同样宽高的控件分组后，彼此的上下/左右顺序是不变的 —— 按顺序配对。
    const keyOf = (cls, w, h) => String(cls).toLowerCase() + '|' + Math.round(w) + 'x' + Math.round(h);
    const byKeyRun = new Map();
    ctrls.forEach((c) => {
      const k = keyOf(c.cls, c.w, c.h);
      if (!byKeyRun.has(k)) byKeyRun.set(k, []);
      byKeyRun.get(k).push(c);
    });
    const byKeyDfm = new Map();
    fields.forEach((f) => {
      const k = keyOf(f.cls, f.w, f.h);
      if (!byKeyDfm.has(k)) byKeyDfm.set(k, []);
      byKeyDfm.get(k).push(f);
    });
    const mapping = [];
    for (const [k, dfs] of byKeyDfm) {
      const runs = byKeyRun.get(k) || [];
      if (!runs.length || runs.length !== dfs.length) continue;   // 数量不一致就不猜
      const d = dfs.slice().sort((a, b) => a.y - b.y || a.x - b.x);
      const r2 = runs
        .slice()
        .sort((a, b) => a.y - b.y || a.x - b.x);
      for (let i = 0; i < d.length; i++) {
        mapping.push({ label: d[i].label, name: d[i].name, cls: d[i].cls, x: r2[i].x, y: r2[i].y, w: r2[i].w, h: r2[i].h });
      }
    }
    const matched = want
      ? mapping.filter((m) => m.label === want).concat(mapping.filter((m) => m.label !== want && m.label.includes(want)))
      : mapping;
    if (!matched.length) {
      return {
        ok: false,
        error: '没对上（这张单的控件数量和设计期不一致，可能被改过或不在当前页）',
        pairs: mapping.length,
        candidates: fields.slice(0, 30).map((f) => f.label),
      };
    }
    try {
      fs.mkdirSync(shotDir, { recursive: true });
    } catch (_) {}
    const rectFile = path.join(shotDir, 'field-rects.json');
    fs.writeFileSync(rectFile, JSON.stringify(matched), 'utf8');
    const draw = await runPS(
      '$env:NB_UI_RECTS = ' + "'" + rectFile.replace(/'/g, "''") + "'\n" +
        '$env:NB_UI_FIELDIMG = ' + "'" + fieldFile.replace(/'/g, "''") + "'\n" +
        DRAW_PS,
      60000,
    );
    const dline = (draw.stdout || '').split(/\r?\n/).filter(Boolean).pop() || '';
    let dinfo = {};
    try {
      dinfo = JSON.parse(dline);
    } catch (_) {
      dinfo = { ok: false, error: dline || draw.stderr || '画框失败' };
    }
    if (!dinfo.ok) return dinfo;
    return { ok: true, label: want, matched, count: dinfo.count, url: '/api/ui/field.png?t=' + Date.now() };
  }

  return { handle, capture, locate, fields, fieldMark, dfmFields, buttons, clickButton, shotFile, locateFile, zoomFile, fieldsFile, fieldFile };
};
