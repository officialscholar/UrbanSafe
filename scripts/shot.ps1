# 抓取 UrbanSafe 窗口截图（真机核验用）
# 用法：pwsh -File scripts/shot.ps1 -Out shot-basic-io.png
# 前置：vite dev 在 http://127.0.0.1:1420 跑着，urbsafe.exe 已启动
param(
  [string]$Out = "shot.png",
  [string]$Title = "UrbanSafe"
)

Add-Type -AssemblyName System.Drawing

$sig = @'
using System;
using System.Runtime.InteropServices;
public class W {
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
}
'@
if (-not ("W" -as [type])) { Add-Type $sig }

$proc = Get-Process -ErrorAction SilentlyContinue |
  Where-Object { $_.ProcessName -match '^urbsafe$|^UrbanSafe$' -and $_.MainWindowHandle -ne 0 } |
  Select-Object -First 1
if (-not $proc) { throw "没找到 UrbanSafe 窗口，先启动程序（urbafe.exe / UrbanSafe.exe 均可）" }

$h = $proc.MainWindowHandle
[void][W]::ShowWindow($h, 9)      # SW_RESTORE
[void][W]::SetForegroundWindow($h)
Start-Sleep -Milliseconds 700

$r = New-Object W+RECT
[void][W]::GetWindowRect($h, [ref]$r)
$w = $r.Right - $r.Left
$ht = $r.Bottom - $r.Top
if ($w -le 0 -or $ht -le 0) { throw "窗口尺寸异常：$w x $ht" }

$bmp = New-Object System.Drawing.Bitmap($w, $ht)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$hdc = $g.GetHdc()
[void][W]::PrintWindow($h, $hdc, 2)   # PW_RENDERFULLCONTENT
$g.ReleaseHdc($hdc)
$g.Dispose()
$target = Join-Path (Get-Location) $Out
$bmp.Save($target, [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
"已保存 $target ($w x $ht)"