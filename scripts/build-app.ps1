<#
  UrbanSafe 一键构建：release exe（tauri build）+ 便携版 zip（scripts\make-portable.ps1）。

  为什么要这层包装：
  - 本机 cargo 不在默认 PATH（在 %USERPROFILE%\.cargo\bin），MinGW 的 gcc 也要补进来，
    否则 tauri build 会报 "failed to run cargo metadata ... program not found"；
  - 产品是免安装便携版：不打包安装程序，只产出可直接双击运行的 zip。

  用法：
    pwsh -NoProfile -File scripts/build-app.ps1                 # 构建 + 打便携包
    pwsh -NoProfile -File scripts/build-app.ps1 -NoPackage      # 只建 exe
#>
[CmdletBinding()]
param(
  [switch]$NoPackage
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot

# 1. 补 PATH：cargo + MinGW gcc
$env:PATH = "$env:USERPROFILE\.cargo\bin;$env:PATH"
$gcc = Get-ChildItem "$env:LOCALAPPDATA\Microsoft\WinGet\Packages" -Recurse -Filter gcc.exe -ErrorAction SilentlyContinue |
  Select-Object -First 1
if ($gcc) {
  $env:PATH = "$($gcc.DirectoryName);$env:PATH"
  Write-Host "MinGW: $($gcc.DirectoryName)" -ForegroundColor DarkGray
} else {
  Write-Warning '未找到 MinGW gcc，rusqlite bundled 编译会失败（winget install BrechtSanders.WinLibs.POSIX.UCRT）'
}

# 2. 构建 exe（前端由 beforeBuildCommand 负责；bundle.active=false，不再产出安装程序）
Push-Location $root
try {
  Write-Host '[1/2] tauri build ...' -ForegroundColor Cyan
  & npx tauri build
  if ($LASTEXITCODE -ne 0) { throw "tauri build 失败（exit $LASTEXITCODE）" }
} finally {
  Pop-Location
}

# 3. 打便携包
if ($NoPackage) {
  Write-Host '已跳过便携包（-NoPackage）' -ForegroundColor Yellow
  exit 0
}
& (Join-Path $PSScriptRoot 'make-portable.ps1')