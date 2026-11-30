$ErrorActionPreference = 'Continue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public class NBAct {
  public delegate bool P(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(P cb, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr p, P cb, IntPtr l);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int c);
  [DllImport("user32.dll")] public static extern int GetClassName(IntPtr h, StringBuilder s, int c);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint x, uint y, uint d, IntPtr e);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint f);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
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
    if(f!=IntPtr.Zero) return f;
    EnumWindows((h,l)=>{ if(!IsWindowVisible(h)) return true; var t=Text(h); if(t==label||t.StartsWith(label)){ f=h; return false;} return true;}, IntPtr.Zero);
    return f;
  }
  public static List<string> ButtonTexts(IntPtr root){
    var list = new List<string>();
    EnumChildWindows(root,(h,l)=>{
      if(!IsWindowVisible(h)) return true;
      var c = Cls(h);
      bool isBtn = c.IndexOf("BitBtn",StringComparison.OrdinalIgnoreCase)>=0
                || c.IndexOf("ToolButton",StringComparison.OrdinalIgnoreCase)>=0
                || c.IndexOf("TButton",StringComparison.OrdinalIgnoreCase)>=0
                || c.IndexOf("SpeedButton",StringComparison.OrdinalIgnoreCase)>=0;
      if(isBtn){ var t=Text(h); if(t.Length>0) list.Add(t); }
      return true;
    }, IntPtr.Zero);
    return list;
  }
  public static IntPtr ButtonByText(IntPtr root, string text){
    IntPtr f=IntPtr.Zero;
    EnumChildWindows(root,(h,l)=>{
      if(!IsWindowVisible(h)) return true;
      var c = Cls(h);
      bool isBtn = c.IndexOf("BitBtn",StringComparison.OrdinalIgnoreCase)>=0
                || c.IndexOf("ToolButton",StringComparison.OrdinalIgnoreCase)>=0
                || c.IndexOf("TButton",StringComparison.OrdinalIgnoreCase)>=0
                || c.IndexOf("SpeedButton",StringComparison.OrdinalIgnoreCase)>=0;
      if(isBtn){
        var t = Text(h);
        if(t.Length>0 && t.StartsWith(text)){ f=h; return false; }
      }
      return true;
    }, IntPtr.Zero);
    return f;
  }
  [StructLayout(LayoutKind.Sequential)]
  public struct MOUSEINPUT { public int dx; public int dy; public int mouseData; public int dwFlags; public int time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)]
  public struct KEYBDINPUT { public short wVk; public short wScan; public int dwFlags; public int time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)]
  public struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)]
  public struct INPUT { public int type; public INPUTUNION u; }
  [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int idx);
  public static string SendClick(int x, int y){
    int sw = GetSystemMetrics(0), sh = GetSystemMetrics(1);
    var arr = new INPUT[3];
    arr[0].type = 0; arr[0].u.mi.dx = (int)((long)x * 65535 / sw); arr[0].u.mi.dy = (int)((long)y * 65535 / sh);
    arr[0].u.mi.dwFlags = 0x0001 | 0x8000;
    arr[1].type = 0; arr[1].u.mi.dx = arr[0].u.mi.dx; arr[1].u.mi.dy = arr[0].u.mi.dy; arr[1].u.mi.dwFlags = 0x0002;
    arr[2].type = 0; arr[2].u.mi.dx = arr[0].u.mi.dx; arr[2].u.mi.dy = arr[0].u.mi.dy; arr[2].u.mi.dwFlags = 0x0004;
    uint sent = SendInput(3, arr, Marshal.SizeOf(typeof(INPUT)));
    return "sendinput:" + sent + " @" + x + "," + y;
  }
  public static IntPtr FindToolbar(IntPtr form){
    IntPtr best = IntPtr.Zero;
    int bestArea = 0;
    var fr = new RECT(); GetWindowRect(form, out fr);
    EnumChildWindows(form,(h,l)=>{
      if(!IsWindowVisible(h)) return true;
      var c = Cls(h);
      if(c.IndexOf("tobDouble",StringComparison.OrdinalIgnoreCase)>=0
         || c.IndexOf("TPanel",StringComparison.OrdinalIgnoreCase)>=0
         || c.IndexOf("ToolBar",StringComparison.OrdinalIgnoreCase)>=0
         || c.IndexOf("ControlBar",StringComparison.OrdinalIgnoreCase)>=0){
        var r = new RECT(); GetWindowRect(h, out r);
        int w = r.Right-r.Left, hh = r.Bottom-r.Top;
        int relTop = r.Top - fr.Top;
        int area = w*hh;
        if(relTop < 80 && w > 600 && area > bestArea){ best = h; bestArea = area; }
      }
      return true;
    }, IntPtr.Zero);
    return best;
  }
  public static string PostClick(IntPtr target, int cx, int cy){
    var r = new RECT(); GetWindowRect(target, out r);
    int x = cx - r.Left, y = cy - r.Top;
    IntPtr lp = (IntPtr)((y << 16) | (x & 0xFFFF));
    SendMessage(target, 0x0200, IntPtr.Zero, lp);
    SendMessage(target, 0x0201, (IntPtr)1, lp);
    System.Threading.Thread.Sleep(80);
    SendMessage(target, 0x0202, IntPtr.Zero, lp);
    return "post:" + x + "," + y;
  }
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, IntPtr pid);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool f);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  public static void TapAlt(){
    var arr = new INPUT[2];
    arr[0].type = 1; arr[0].u.ki.wVk = 0x12; arr[0].u.ki.dwFlags = 0;
    arr[1].type = 1; arr[1].u.ki.wVk = 0x12; arr[1].u.ki.dwFlags = 0x0002;
    SendInput(2, arr, Marshal.SizeOf(typeof(INPUT)));
    System.Threading.Thread.Sleep(120);
  }
  public static string ForceForeground(IntPtr form){
    TapAlt();
    var fg = GetForegroundWindow();
    uint ft = GetWindowThreadProcessId(fg, IntPtr.Zero);
    uint my = GetCurrentThreadId();
    if (ft != 0 && ft != my) AttachThreadInput(my, ft, true);
    ShowWindow(form, 9);
    SetForegroundWindow(form);
    if (ft != 0 && ft != my) AttachThreadInput(my, ft, false);
    System.Threading.Thread.Sleep(250);
    return "fg:" + (GetForegroundWindow() == form ? "form" : "other");
  }
  public static int MinimizeOurApp(){
    int n = 0;
    EnumWindows((h,l)=>{
      var tx = Text(h);
      if(tx.IndexOf("N-B助手",StringComparison.Ordinal)>=0 && IsWindowVisible(h)){ ShowWindow(h, 6); n++; }
      return true;
    }, IntPtr.Zero);
    return n;
  }
  public static List<string> DumpAll(IntPtr root){
    var list = new List<string>();
    EnumChildWindows(root,(h,l)=>{
      if(list.Count >= 240) return true;
      var c = Cls(h); var tx = Text(h);
      var r = new RECT(); GetWindowRect(h, out r);
      if(tx.Length>0 || c.IndexOf("Btn",StringComparison.OrdinalIgnoreCase)>=0 || c.IndexOf("Tool",StringComparison.OrdinalIgnoreCase)>=0)
        list.Add(c + "|" + tx + "|" + (r.Right-r.Left) + "x" + (r.Bottom-r.Top) + "|" + (IsWindowVisible(h)?"v":"-"));
      return true;
    }, IntPtr.Zero);
    return list;
  }
  public static List<string> Tooltips(){
    var list = new List<string>();
    EnumWindows((h,l)=>{
      var c = Cls(h);
      if(c.IndexOf("THintWindow",StringComparison.OrdinalIgnoreCase)>=0 || c=="#32768"){
        list.Add(c + "|" + Text(h));
      }
      return true;
    }, IntPtr.Zero);
    return list;
  }
  public static string HoverAt(int x, int y){
    SetCursorPos(x, y);
    return "moved";
  }
  public static string ClickBtn(IntPtr btn){
    var r = new RECT();
    GetWindowRect(btn, out r);
    int w = r.Right - r.Left, h = r.Bottom - r.Top;
    if(w <= 0 || h <= 0) return "rect-invalid";
    SendMessage(btn, 0x00F5, IntPtr.Zero, IntPtr.Zero);
    System.Threading.Thread.Sleep(400);
    return "bm_click";
  }
  public static void ClickAt(int x, int y){
    SetCursorPos(x, y);
    System.Threading.Thread.Sleep(120);
    mouse_event(0x0002, 0, 0, 0, IntPtr.Zero);
    System.Threading.Thread.Sleep(60);
    mouse_event(0x0004, 0, 0, 0, IntPtr.Zero);
  }
}
"@

$label = [string]$env:NB_UI_LABEL
$want = [string]$env:NB_UI_BTN
$shot = [string]$env:NB_UI_ACT_SHOT
$listOnly = [string]$env:NB_UI_LIST

$form = [NBAct]::FindForm($label)
if ($form -eq [IntPtr]::Zero) { [pscustomobject]@{ ok=$false; error=('没找到单据：'+$label) } | ConvertTo-Json -Compress; exit }

$texts = [NBAct]::ButtonTexts($form)
if ($env:NB_UI_CLICKAT -eq '1') {
    $x = [int]$env:NB_UI_X
    $y = [int]$env:NB_UI_Y
    $minimized = 0
    if ($env:NB_UI_MINIMIZE -eq '1') {
        $minimized = [NBAct]::MinimizeOurApp()
        Start-Sleep -Milliseconds 600
    }
    $fgInfo = [NBAct]::ForceForeground($form)
    Start-Sleep -Milliseconds 300
    $fr = New-Object NBAct+RECT
    [void][NBAct]::GetWindowRect($form, [ref]$fr)
    $mode = 'mouse'
    if ($env:NB_UI_SENDINPUT -eq '1') {
        $mode = [NBAct]::SendClick(($fr.Left + $x), ($fr.Top + $y))
    } elseif ($env:NB_UI_POST -eq '1') {
        $tb = [NBAct]::FindToolbar($form)
        if ($tb -eq [IntPtr]::Zero) {
            [pscustomobject]@{ ok=$false; error='没找到工具栏窗口' } | ConvertTo-Json -Compress
            exit
        }
        $mode = [NBAct]::PostClick($tb, ($fr.Left + $x), ($fr.Top + $y))
    } else {
        [NBAct]::ClickAt(($fr.Left + $x), ($fr.Top + $y))
    }
    Start-Sleep -Milliseconds 1200
    if ($shot) {
        $bmp = New-Object System.Drawing.Bitmap ($fr.Right-$fr.Left), ($fr.Bottom-$fr.Top)
        $g = [System.Drawing.Graphics]::FromImage($bmp)
        $dc = $g.GetHdc(); [void][NBAct]::PrintWindow($form, $dc, 0); $g.ReleaseHdc($dc); $g.Dispose()
        $bmp.Save($shot, [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
    }
    [pscustomobject]@{ ok=$true; form=[NBAct]::Text($form); x=$x; y=$y; mode=$mode; minimized=$minimized; fg=$fgInfo; shot=$shot } | ConvertTo-Json -Compress
    exit
}

if ($env:NB_UI_HOVER -eq '1') {
    $x = [int]$env:NB_UI_X
    $y = [int]$env:NB_UI_Y
    $fr = New-Object NBAct+RECT
    [void][NBAct]::GetWindowRect($form, [ref]$fr)
    [NBAct]::HoverAt(($fr.Left + $x), ($fr.Top + $y)) | Out-Null
    Start-Sleep -Milliseconds 1200
    $tt = [NBAct]::Tooltips()
    [pscustomobject]@{ ok=$true; x=$x; y=$y; tooltips=$tt } | ConvertTo-Json -Compress
    exit
}

if ($env:NB_UI_DUMP -eq '1') {
    [pscustomobject]@{ ok=$true; form=[NBAct]::Text($form); items=[NBAct]::DumpAll($form) } | ConvertTo-Json -Compress
    exit
}

if ($listOnly -eq '1') {
    [pscustomobject]@{ ok=$true; form=[NBAct]::Text($form); count=$texts.Count; buttons=$texts } | ConvertTo-Json -Compress
    exit
}

[void][NBAct]::ShowWindow($form, 9)
[void][NBAct]::SetForegroundWindow($form)
Start-Sleep -Milliseconds 250

$btn = [IntPtr]::Zero
$hit = ''
foreach ($t in ($want -split '\|')) {
    if (-not $t) { continue }
    $b = [NBAct]::ButtonByText($form, $t.Trim())
    if ($b -ne [IntPtr]::Zero) { $btn = $b; $hit = $t.Trim(); break }
}
if ($btn -eq [IntPtr]::Zero) {
    [pscustomobject]@{ ok=$false; error=('没找到按钮：'+$want); buttons=$texts } | ConvertTo-Json -Compress
    exit
}

$enabled = [NBAct]::IsWindowEnabled($btn)
$mode = [NBAct]::ClickBtn($btn)
Start-Sleep -Milliseconds 900

$fr = New-Object NBAct+RECT
[void][NBAct]::GetWindowRect($form, [ref]$fr)
if ($shot) {
    $bmp = New-Object System.Drawing.Bitmap ($fr.Right-$fr.Left), ($fr.Bottom-$fr.Top)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $dc = $g.GetHdc(); [void][NBAct]::PrintWindow($form, $dc, 0); $g.ReleaseHdc($dc); $g.Dispose()
    $bmp.Save($shot, [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
}
[pscustomobject]@{
    ok = $true
    form = [NBAct]::Text($form)
    clicked = $hit
    enabled = $enabled
    mode = $mode
    shot = $shot
} | ConvertTo-Json -Compress
