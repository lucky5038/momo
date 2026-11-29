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

  async function handle(req, res, u, helpers) {
    const { sendJSON } = helpers;
    try {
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

  return { handle, capture, shotFile };
};
