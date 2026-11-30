$ErrorActionPreference = 'Continue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class NBProbe {
  public delegate bool P(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(P cb, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr p, P cb, IntPtr l);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int c);
  [DllImport("user32.dll")] public static extern int GetClassName(IntPtr h, StringBuilder s, int c);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint x, uint y, uint d, IntPtr e);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint f);
  public struct RECT { public int Left, Top, Right, Bottom; }
  public static string Text(IntPtr h){ var s=new StringBuilder(512); GetWindowText(h,s,512); return s.ToString(); }
  public static string Cls(IntPtr h){ var s=new StringBuilder(160); GetClassName(h,s,160); return s.ToString(); }
  public static IntPtr MainWin(){
    IntPtr m=IntPtr.Zero;
    EnumWindows((h,l)=>{ if(Text(h).IndexOf("易助",StringComparison.Ordinal)>=0 && IsWindowVisible(h)){ m=h; return false;} return true;}, IntPtr.Zero);
    return m;
  }
  public static IntPtr FindForm(string label){
    IntPtr main=MainWin(); if(main==IntPtr.Zero) return IntPtr.Zero;
    IntPtr f=IntPtr.Zero;
    EnumChildWindows(main,(h,l)=>{ var c=Cls(h); var t=Text(h); if(c.IndexOf("frm",StringComparison.OrdinalIgnoreCase)>=0 && (t==label||t.StartsWith(label))){ f=h; return false;} return true;}, IntPtr.Zero);
    return f;
  }
  public static IntPtr ByTitle(string title){
    IntPtr f=IntPtr.Zero;
    EnumWindows((h,l)=>{ if(!IsWindowVisible(h)) return true; if(Text(h)==title){ f=h; return false;} return true;}, IntPtr.Zero);
    return f;
  }
  public static string Children(IntPtr form){
    var sb=new StringBuilder();
    EnumChildWindows(form,(h,l)=>{
      if(!IsWindowVisible(h)) return true;
      RECT r; GetWindowRect(h, out r);
      sb.AppendLine(Cls(h) + "|" + Text(h) + "|" + r.Left + "," + r.Top + "," + (r.Right-r.Left) + "x" + (r.Bottom-r.Top));
      return true;
    }, IntPtr.Zero);
    return sb.ToString();
  }
  public static string Popups(IntPtr main){
    var sb=new StringBuilder();
    EnumWindows((h,l)=>{
      if(h==main) return true;
      if(!IsWindowVisible(h)) return true;
      var t=Text(h);
      if(t.Length==0) return true;
      RECT r; GetWindowRect(h, out r);
      sb.AppendLine(t + "|" + Cls(h) + "|" + (r.Right-r.Left) + "x" + (r.Bottom-r.Top));
      return true;
    }, IntPtr.Zero);
    return sb.ToString();
  }
  public static void Click(int x, int y){
    SetCursorPos(x, y);
    System.Threading.Thread.Sleep(150);
    mouse_event(0x0002, 0, 0, 0, IntPtr.Zero);
    System.Threading.Thread.Sleep(80);
    mouse_event(0x0004, 0, 0, 0, IntPtr.Zero);
  }
}
"@

$label = [string]$env:NB_UI_LABEL
$mode = [string]$env:NB_UI_MODE
$rx = [int]$env:NB_UI_RX
$ry = [int]$env:NB_UI_RY
$shot = [string]$env:NB_UI_PROBE_SHOT

$form = if ($env:NB_UI_TITLE) { [NBProbe]::ByTitle($env:NB_UI_TITLE) } else { [NBProbe]::FindForm($label) }
if ($form -eq [IntPtr]::Zero) { [pscustomobject]@{ ok=$false; error=('没找到单据：'+$label) } | ConvertTo-Json -Compress; exit }

$fr = New-Object NBProbe+RECT
[void][NBProbe]::GetWindowRect($form, [ref]$fr)
[void][NBProbe]::ShowWindow($form, 9)
[void][NBProbe]::SetForegroundWindow($form)
Start-Sleep -Milliseconds 300

if ($mode -eq 'click') {
    [NBProbe]::Click($fr.Left + $rx, $fr.Top + $ry)
    Start-Sleep -Milliseconds 1500
}

if ($shot) {
    $bmp = New-Object System.Drawing.Bitmap ($fr.Right-$fr.Left), ($fr.Bottom-$fr.Top)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $dc = $g.GetHdc(); [void][NBProbe]::PrintWindow($form, $dc, 0); $g.ReleaseHdc($dc); $g.Dispose()
    $bmp.Save($shot, [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
}

[pscustomobject]@{
    ok = $true
    form = [NBProbe]::Text($form)
    popups = [NBProbe]::Popups([NBProbe]::MainWin())
    children = [NBProbe]::Children($form)
    shot = $shot
} | ConvertTo-Json -Depth 4 -Compress
