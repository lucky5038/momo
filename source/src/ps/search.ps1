$ErrorActionPreference = 'Continue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class NBSearch {
  public delegate bool P(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(P cb, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr p, P cb, IntPtr l);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int c);
  [DllImport("user32.dll")] public static extern int GetClassName(IntPtr h, StringBuilder s, int c);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, StringBuilder l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, string l);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern IntPtr GetFocus();
  [DllImport("user32.dll")] public static extern IntPtr SetFocus(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, IntPtr pid);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool f);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint f);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  public struct RECT { public int Left, Top, Right, Bottom; }
  public static string Text(IntPtr h){ var s=new StringBuilder(512); GetWindowText(h,s,512); return s.ToString(); }
  public static string Cls(IntPtr h){ var s=new StringBuilder(160); GetClassName(h,s,160); return s.ToString(); }
  public static string GetText(IntPtr h){ var s=new StringBuilder(512); SendMessage(h, 0x000D, (IntPtr)512, s); return s.ToString(); }
  public static IntPtr FindDoc(string label){
    IntPtr f=IntPtr.Zero;
    EnumWindows((h,l)=>{ if(!IsWindowVisible(h)) return true; if(Text(h).StartsWith(label)){ f=h; return false;} return true;}, IntPtr.Zero);
    if(f!=IntPtr.Zero) return f;
    IntPtr main=IntPtr.Zero;
    EnumWindows((h,l)=>{ if(Text(h).IndexOf("易助",StringComparison.Ordinal)>=0){ main=h; return false;} return true;}, IntPtr.Zero);
    if(main==IntPtr.Zero) return IntPtr.Zero;
    EnumChildWindows(main,(h,l)=>{ var t=Text(h); var c=Cls(h); if((t==label||t.StartsWith(label))&&c.IndexOf("frm",StringComparison.OrdinalIgnoreCase)>=0){ f=h; return false;} return true;}, IntPtr.Zero);
    return f;
  }
  public static IntPtr FindCls(IntPtr root, string cls){
    IntPtr f=IntPtr.Zero;
    EnumChildWindows(root,(h,l)=>{ if(Cls(h)==cls){ f=h; return false;} return true;}, IntPtr.Zero);
    return f;
  }
  public static void Focus(IntPtr form, IntPtr ctl){
    var fg = GetForegroundWindow();
    uint ft = GetWindowThreadProcessId(fg, IntPtr.Zero);
    uint my = GetCurrentThreadId();
    if (ft != my) AttachThreadInput(my, ft, true);
    ShowWindow(form, 9);
    SetForegroundWindow(form);
    SetFocus(ctl);
    if (ft != my) AttachThreadInput(my, ft, false);
  }
  public static void Char(IntPtr h, int ch){ SendMessage(h, 0x0102, (IntPtr)ch, (IntPtr)1); }
  public static void Key(IntPtr h, int vk){
    SendMessage(h, 0x0100, (IntPtr)vk, IntPtr.Zero);
    SendMessage(h, 0x0101, (IntPtr)vk, IntPtr.Zero);
  }
}
"@

$label = [string]$env:NB_UI_LABEL
$key = [string]$env:NB_UI_KEY
$shot = [string]$env:NB_UI_SEARCH_SHOT
$doEnter = [string]$env:NB_UI_ENTER
if (-not $doEnter) { $doEnter = '1' }

$form = [NBSearch]::FindDoc($label)
if ($form -eq [IntPtr]::Zero) {
    [pscustomobject]@{ ok = $false; error = ('没找到单据窗口：' + $label) } | ConvertTo-Json -Compress
    exit
}
$search = [NBSearch]::FindCls($form, 'TurSearch')
if ($search -eq [IntPtr]::Zero) {
    [pscustomobject]@{ ok = $false; error = '这个单据没有速查框（TurSearch）' } | ConvertTo-Json -Compress
    exit
}

$before = [NBSearch]::GetText($search)
[NBSearch]::Focus($form, $search)
Start-Sleep -Milliseconds 400

# 直接 WM_SETTEXT 试一次（TurSearch 若支持就直接成）
[void][NBSearch]::SendMessage($search, 0x000C, [IntPtr]::Zero, $key)
Start-Sleep -Milliseconds 250
$afterSet = [NBSearch]::GetText($search)

$usedChar = $false
if ($afterSet -ne $key) {
    # 不支持 WM_SETTEXT → 清空后逐字 WM_CHAR
    for ($i = 0; $i -lt 24; $i++) { [NBSearch]::Char($search, 0x0008) }
    Start-Sleep -Milliseconds 150
    foreach ($ch in $key.ToCharArray()) {
        [NBSearch]::Char($search, [int][char]$ch)
        Start-Sleep -Milliseconds 30
    }
    Start-Sleep -Milliseconds 250
    $usedChar = $true
}
$afterType = [NBSearch]::GetText($search)

if ($doEnter -eq '1') {
    [NBSearch]::Key($search, 0x0D)
    Start-Sleep -Milliseconds 1300
}

$r = New-Object NBSearch+RECT
[void][NBSearch]::GetWindowRect($form, [ref]$r)
if ($shot) {
    $bmp = New-Object System.Drawing.Bitmap ($r.Right-$r.Left), ($r.Bottom-$r.Top)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $dc = $g.GetHdc(); [void][NBSearch]::PrintWindow($form, $dc, 2); $g.ReleaseHdc($dc); $g.Dispose()
    $bmp.Save($shot, [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
}
[pscustomobject]@{
    ok = $true
    form = [NBSearch]::Text($form)
    key = $key
    before = $before
    afterSetText = $afterSet
    afterType = $afterType
    usedChar = $usedChar
    focusClass = [NBSearch]::Cls([NBSearch]::GetFocus())
    shot = $shot
} | ConvertTo-Json -Compress
