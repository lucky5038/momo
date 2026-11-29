'use strict';
// 界面取证（L1）：把易助窗口截一张图，作为诊断结论的"证据"
const fs = require('fs');
const path = require('path');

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
function Find-Leaf($d, $c) {
  $col = $d.getElementsByTagName('a')
  for ($i = 0; $i -lt $col.length; $i++) {
    $a = $col.item($i); $h = ''
    try { $h = [string]$a.href } catch { }
    if ($h.Contains('[' + $c + ']')) { return $a }
  }
  return $null
}
$leaf = Find-Leaf $doc $code
if ($null -eq $leaf) { Write-Output '{"ok":false,"error":"菜单里没找到这个程序代号"}'; exit 0 }
function Get-RectOf($el) {
  $r = $el.getBoundingClientRect()
  return @{ l = [double]$r.left; t = [double]$r.top; w = ([double]$r.right - [double]$r.left); h = ([double]$r.bottom - [double]$r.top) }
}
$r = Get-RectOf $leaf
if ($r.w -le 0) {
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
$W = $w1.Right - $w1.Left; $H = $w1.Bottom - $w1.Top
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
if (($cx + $cw) -gt $W) { $cw = $W - $cx }
if (($cy + $ch) -gt $H) { $ch = $H - $cy }
$zoom = 2.6
$zw = [int]($cw * $zoom)
$zh = [int]($ch * $zoom)
$zb = New-Object System.Drawing.Bitmap $zw, $zh
$zg = [System.Drawing.Graphics]::FromImage($zb)
$zg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$zg.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
$zg.DrawImage($bmp, (New-Object System.Drawing.Rectangle 0, 0, $zw, $zh), (New-Object System.Drawing.Rectangle $cx, $cy, $cw, $ch), [System.Drawing.GraphicsUnit]::Pixel)
$zg.Dispose()
$zb.Save($env:NB_UI_ZOOM, [System.Drawing.Imaging.ImageFormat]::Png)
$zb.Dispose()
$bmp.Dispose()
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

  const locateFile = path.join(shotDir, 'tpa-locate.png');
  const zoomFile = path.join(shotDir, 'tpa-locate-zoom.png');

  /** L1 增强：按程序代号在易助左侧菜单里定位（必要时自动展开），截图并把位置用红框标出来 */
  async function locate(code) {
    const key = String(code || '').trim().toUpperCase();
    if (!/^[A-Z0-9]{4,12}$/.test(key)) return { ok: false, error: '程序代号不合法' };
    fs.mkdirSync(shotDir, { recursive: true });
    try {
      fs.unlinkSync(locateFile);
    } catch (_) {}
    try {
      fs.unlinkSync(zoomFile);
    } catch (_) {}
    const script =
      '$env:NB_UI_LOCATE = ' + "'" + locateFile.replace(/'/g, "''") + "'\n" +
      '$env:NB_UI_ZOOM = ' + "'" + zoomFile.replace(/'/g, "''") + "'\n" +
      LOCATE_PS.replace('__CODE__', key);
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
      if (u.pathname.endsWith('/locate')) {
        const out = await locate(u.searchParams.get('code') || '');
        return sendJSON(res, 200, out);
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

  return { handle, capture, locate, shotFile, locateFile, zoomFile };
};
