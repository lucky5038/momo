$ErrorActionPreference = 'Continue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class NBQuery {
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
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, string l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, StringBuilder l);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  public struct RECT { public int Left, Top, Right, Bottom; }
  public static string Text(IntPtr h){ var s=new StringBuilder(512); GetWindowText(h,s,512); return s.ToString(); }
  public static string Cls(IntPtr h){ var s=new StringBuilder(160); GetClassName(h,s,160); return s.ToString(); }
  public static IntPtr ByTitle(string title){
    IntPtr f=IntPtr.Zero;
    EnumWindows((h,l)=>{ if(!IsWindowVisible(h)) return true; if(Text(h)==title){ f=h; return false;} return true;}, IntPtr.Zero);
    return f;
  }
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
  public static IntPtr FirstChildOfClass(IntPtr root, string cls){
    IntPtr f=IntPtr.Zero;
    EnumChildWindows(root,(h,l)=>{ if(IsWindowVisible(h) && Cls(h)==cls){ f=h; return false;} return true;}, IntPtr.Zero);
    return f;
  }
  public static IntPtr ButtonByText(IntPtr root, string text){
    IntPtr f=IntPtr.Zero;
    EnumChildWindows(root,(h,l)=>{ if(!IsWindowVisible(h)) return true; var c=Cls(h); if(c.StartsWith("TBitBtn")||c.StartsWith("TButton")){ var t=Text(h); if(t.StartsWith(text)){ f=h; return false;} } return true;}, IntPtr.Zero);
    return f;
  }
  public static void Click(int x, int y){
    SetCursorPos(x, y);
    System.Threading.Thread.Sleep(150);
    mouse_event(0x0002, 0, 0, 0, IntPtr.Zero);
    System.Threading.Thread.Sleep(80);
    mouse_event(0x0004, 0, 0, 0, IntPtr.Zero);
  }
  public static string GetText(IntPtr h){ var sb=new StringBuilder(512); SendMessage(h, 0x000D, (IntPtr)512, sb); return sb.ToString(); }
  public static void SetText(IntPtr h, string s){ SendMessage(h, 0x000C, IntPtr.Zero, s); }
  public static bool BmClick(IntPtr btn){ SendMessage(btn, 0x00F5, IntPtr.Zero, IntPtr.Zero); return true; }
}
"@

$label = [string]$env:NB_UI_LABEL
$field = [string]$env:NB_UI_FIELD
$value = [string]$env:NB_UI_VALUE
$shot = [string]$env:NB_UI_QUERY_SHOT
$doConfirm = [string]$env:NB_UI_CONFIRM
if (-not $doConfirm) { $doConfirm = '1' }

$form = [NBQuery]::FindForm($label)
if ($form -eq [IntPtr]::Zero) { [pscustomobject]@{ ok=$false; error=('没找到单据：'+$label) } | ConvertTo-Json -Compress; exit }
[void][NBQuery]::ShowWindow($form, 9)
[void][NBQuery]::SetForegroundWindow($form)
Start-Sleep -Milliseconds 250

# 1) 打开「信息查询」
$dlg = [NBQuery]::ByTitle('信息查询')
$openedByUs = $false
if ($dlg -eq [IntPtr]::Zero) {
    $fr = New-Object NBQuery+RECT
    [void][NBQuery]::GetWindowRect($form, [ref]$fr)
    [NBQuery]::Click($fr.Left + 64, $fr.Top + 35)
    $openedByUs = $true
    for ($i = 0; $i -lt 20; $i++) {
        Start-Sleep -Milliseconds 200
        $dlg = [NBQuery]::ByTitle('信息查询')
        if ($dlg -ne [IntPtr]::Zero) { break }
    }
}
if ($dlg -eq [IntPtr]::Zero) { [pscustomobject]@{ ok=$false; error='没打开「信息查询」对话框' } | ConvertTo-Json -Compress; exit }

Start-Sleep -Milliseconds 300
$edit = [NBQuery]::FirstChildOfClass($dlg, 'Edit')
$box = [NBQuery]::FirstChildOfClass($dlg, 'TEdit')

$target = if ($edit -ne [IntPtr]::Zero) { $edit } else { $box }
$before = ''
$after = ''
if ($target -ne [IntPtr]::Zero) {
    $before = [NBQuery]::GetText($target)
    [NBQuery]::SetText($target, $value)
    Start-Sleep -Milliseconds 200
    $after = [NBQuery]::GetText($target)
}

$ok = $false
if ($doConfirm -eq '1') {
    $btn = [NBQuery]::ButtonByText($dlg, '确定')
    if ($btn -ne [IntPtr]::Zero) { [void][NBQuery]::BmClick($btn); $ok = $true }
    Start-Sleep -Milliseconds 1500
}

$fr2 = New-Object NBQuery+RECT
[void][NBQuery]::GetWindowRect($form, [ref]$fr2)
if ($shot) {
    $bmp = New-Object System.Drawing.Bitmap ($fr2.Right-$fr2.Left), ($fr2.Bottom-$fr2.Top)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $dc = $g.GetHdc(); [void][NBQuery]::PrintWindow($form, $dc, 0); $g.ReleaseHdc($dc); $g.Dispose()
    $bmp.Save($shot, [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
}
[pscustomobject]@{
    ok = $true
    form = [NBQuery]::Text($form)
    dialogOpen = ([NBQuery]::ByTitle('信息查询') -ne [IntPtr]::Zero)
    openedByUs = $openedByUs
    valueBefore = $before
    valueAfter = $after
    confirmClicked = $ok
    shot = $shot
} | ConvertTo-Json -Compress
