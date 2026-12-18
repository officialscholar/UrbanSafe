# 用 UI Automation 点界面上某个元素（WebView2 里 SendKeys 比 InvokePattern 稳）
# 用法：
#   pwsh -File scripts/uia-act.ps1 -Name "基础数据"                  # 找到就 SetFocus + ENTER
#   pwsh -File scripts/uia-act.ps1 -Name "基础数据" -Type "文字"      # 先聚焦再输入
#   pwsh -File scripts/uia-act.ps1 -List                             # 列出可点元素，找名字用
param(
  [string]$Name,
  [string]$Type,
  [string]$Keys,
  [switch]$List,
  [int]$TimeoutSec = 20
)

Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms

$root = [System.Windows.Automation.AutomationElement]::RootElement
$cond = New-Object System.Windows.Automation.PropertyCondition(
  [System.Windows.Automation.AutomationElement]::ProcessIdProperty,
  (Get-Process urbsafe -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1).Id
)
$win = $root.FindFirst([System.Windows.Automation.TreeScope]::Children, $cond)
if (-not $win) { throw "没找到 UrbanSafe 窗口，先启动 urbsafe.exe" }

if ($List) {
  $all = $win.FindAll([System.Windows.Automation.TreeScope]::Descendants,
    [System.Windows.Automation.Condition]::TrueCondition)
  foreach ($e in $all) {
    $n = $e.Current.Name
    if ($n) { "{0,-10} {1}" -f $e.Current.ControlType.ProgrammaticName.Replace('ControlType.',''), $n }
  }
  return
}

if (-not $Name) { throw "要给 -Name，或加 -List 先看名字" }

$deadline = (Get-Date).AddSeconds($TimeoutSec)
$target = $null
while ((Get-Date) -lt $deadline -and -not $target) {
  $all = $win.FindAll([System.Windows.Automation.TreeScope]::Descendants,
    [System.Windows.Automation.Condition]::TrueCondition)
  $target = $all | Where-Object { $_.Current.Name -eq $Name } | Select-Object -First 1
  if (-not $target) { Start-Sleep -Milliseconds 400 }
}
if (-not $target) { throw "没找到名字叫「$Name」的元素（先用 -List 看看）" }

$target.SetFocus()
Start-Sleep -Milliseconds 150
if ($Keys) {
  [System.Windows.Forms.SendKeys]::SendWait($Keys)
  "已发送按键：$Keys"
} elseif ($Type) {
  [System.Windows.Forms.SendKeys]::SendWait($Type)
  "已输入：$Type"
} else {
  [System.Windows.Forms.SendKeys]::SendWait("{ENTER}")
  "已点击：$Name"
}
Start-Sleep -Milliseconds 500