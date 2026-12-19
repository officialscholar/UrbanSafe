<#
  打 UrbanSafe 安装包（NSIS，当前用户安装，免管理员）。

  为什么自己写 NSIS 脚本：tauri build 的 nsis 目标要从 GitHub 下载 nsis + 插件，
  本机直连超时且插件会被 Defender 误判隔离；本机已有解压好的 NSIS 3.13 可用。

  安装包做的事：
  - 装到 %LOCALAPPDATA%\Programs\UrbanSafe（可写，因为 data\ 就放在 exe 旁边）；
  - 覆盖安装 = 升级，data\ 一个字不动；安装前若旧版本还开着，会先请它正常退出；
  - 卸载时把 data\ 先挪到 %LOCALAPPDATA%\UrbanSafe\data-保留-<日期> 再删程序。

  用法：
    pwsh -NoProfile -File scripts/build-installer.ps1            # 用现有 exe 打安装包
    pwsh -NoProfile -File scripts/build-installer.ps1 -BuildApp  # 先构建 exe 再打
#>
[CmdletBinding()]
param(
  [switch]$BuildApp
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$exe = Join-Path $root 'src-tauri\target\release\urbsafe.exe'
$exeDir = Split-Path -Parent $exe
$nsi = Join-Path $root 'installer\urbsafe.nsi'
$icon = Join-Path $root 'src-tauri\icons\icon.ico'
$outDir = Join-Path $root 'src-tauri\target\release\bundle\nsis'

function Resolve-Makensis {
  $candidates = @()
  if ($env:NSIS_PATH) { $candidates += (Join-Path $env:NSIS_PATH 'makensis.exe') }
  $candidates += (Join-Path $env:LOCALAPPDATA 'tauri\NSIS\nsis-3.13\makensis.exe')
  $candidates += (Join-Path ${env:ProgramFiles(x86)} 'NSIS\makensis.exe')
  $candidates += (Join-Path $env:ProgramFiles 'NSIS\makensis.exe')
  foreach ($c in $candidates) {
    if ($c -and (Test-Path -LiteralPath $c)) { return $c }
  }
  throw '找不到 makensis.exe：请设置 NSIS_PATH 指向 NSIS 安装目录（含 makensis.exe）。'
}

if ($BuildApp) {
  Write-Host '[1/3] tauri build --no-bundle ...' -ForegroundColor Cyan
  Push-Location $root
  try {
    & npm run tauri -- build --no-bundle
    if ($LASTEXITCODE -ne 0) { throw "tauri build 失败（exit $LASTEXITCODE）" }
  } finally { Pop-Location }
}

if (-not (Test-Path -LiteralPath $exe)) {
  throw "找不到 $exe，先跑一次 npm run app:build 或带 -BuildApp 参数。"
}
if (-not (Test-Path -LiteralPath (Join-Path $exeDir 'WebView2Loader.dll'))) {
  throw "缺少 $exeDir\WebView2Loader.dll，装完会以 0xC0000135 退出；先完整构建一次。"
}

$version = (Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).version
$outFile = "UrbanSafe_${version}_x64-setup.exe"
New-Item -ItemType Directory -Path $outDir -Force | Out-Null

$makensis = Resolve-Makensis
Write-Host "[2/3] makensis: $makensis" -ForegroundColor Cyan
Write-Host "[3/3] 编译安装包 $outFile ..." -ForegroundColor Cyan

# makensis 需要 UTF-8 BOM 才能识别脚本里的中文，否则报 Bad text encoding
$bytes = [System.IO.File]::ReadAllBytes($nsi)
if (-not ($bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF)) {
  $text = [System.IO.File]::ReadAllText($nsi, [System.Text.Encoding]::UTF8)
  [System.IO.File]::WriteAllText($nsi, $text, (New-Object System.Text.UTF8Encoding($true)))
}

$nsisArgs = @(
  '/V2',
  "/DAPP_VERSION=$version",
  "/DSRCDIR=$exeDir",
  "/DSRCEXE=$exe",
  "/DICONFILE=$icon",
  "/DOUTFILE=$outDir\$outFile",
  $nsi
)
& $makensis @nsisArgs
if ($LASTEXITCODE -ne 0) { throw "makensis 失败（exit $LASTEXITCODE）" }

$result = Join-Path $outDir $outFile
if (-not (Test-Path -LiteralPath $result)) { throw "编译完成但没有找到 $result" }
$item = Get-Item -LiteralPath $result
Write-Host ("完成：{0}（{1:N1} MB）" -f $item.FullName, ($item.Length / 1MB)) -ForegroundColor Green
$item.FullName