# 逐页截图：用 UI Automation 点导航按钮，再抓窗口（截图用，不做任何数据操作）
# 用法：pwsh -File scripts/shoot-pages.ps1 -OutDir website\assets\shots
param(
  [string]$OutDir = "website\assets\shots",
  [int]$WaitMs = 1500
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes

$pages = @(
  @('总览', 'overview'),
  @('安全日志', 'logs'),
  @('检查记录', 'inspect'),
  @('隐患台账', 'hazard'),
  @('违约处罚', 'penalty'),
  @('基础数据', 'basic'),
  @('有限空间', 'limited'),
  @('资料清单', 'docs'),
  @('操作规程', 'procedures'),
  @('风险辨识', 'risk'),
  @('知识合集', 'kb'),
  @('数据备份', 'backup')
)

$p = Get-Process -ErrorAction Stop |
  Where-Object { $_.ProcessName -match '^urbsafe$|^UrbanSafe$' -and $_.MainWindowHandle -ne 0 } |
  Select-Object -First 1
if (-not $p) { throw '没找到 UrbanSafe 窗口' }
$root = [System.Windows.Automation.AutomationElement]::FromHandle($p.MainWindowHandle)

$out = (Resolve-Path -LiteralPath $OutDir).Path
Push-Location $out
try {
  foreach ($pg in $pages) {
    $name = $pg[0]; $file = $pg[1] + '.png'
    $cond = New-Object System.Windows.Automation.PropertyCondition(
      [System.Windows.Automation.AutomationElement]::NameProperty, $name)
    $el = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $cond)
    if (-not $el) { Write-Host "跳过（找不到导航项）：$name"; continue }
    try {
      $el.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
    } catch {
      Write-Host "跳过（不能点击）：$name"; continue
    }
    Start-Sleep -Milliseconds $WaitMs
    & pwsh -NoProfile -File (Join-Path $PSScriptRoot 'shot.ps1') -Out $file | Out-Null
    Write-Host "已截 $name -> $file"
  }
} finally {
  Pop-Location
}