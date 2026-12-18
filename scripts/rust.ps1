# UrbanSafe Rust 辅助脚本
# 作用：把本机的 MinGW-w64（Tauri 侧需要的 C 编译器/链接器）临时加入 PATH，
#       再在 src-tauri 目录执行任意 cargo 子命令。
#
# 用法：
#   pwsh -File scripts/rust.ps1 "test -p urbsafe-core"
#   pwsh -File scripts/rust.ps1 check
#   pwsh -File scripts/rust.ps1 run            # 相当于 tauri dev 的裸跑，一般用 npm run app:dev
#
# 注意：PowerShell 会把 -p 之类当成脚本自身参数名（报 ambiguous），
#       所以带短选项的命令请整串用引号传入，脚本内部再拆分。
param([Parameter(ValueFromRemainingArguments = $true)][string[]]$CargoArgs)

$ErrorActionPreference = 'Stop'

# 把 "test -p urbsafe-core" 这样的整串拆成数组
if ($CargoArgs -and $CargoArgs.Count -eq 1 -and $CargoArgs[0] -match '\s') {
    $CargoArgs = $CargoArgs[0] -split '\s+'
}

# 1. 找 MinGW 的 gcc（winget 安装的 WinLibs）
$gcc = Get-ChildItem "$env:LOCALAPPDATA\Microsoft\WinGet\Packages" -Recurse -Filter gcc.exe -ErrorAction SilentlyContinue |
    Select-Object -First 1

if ($gcc) {
    $env:PATH = "$($gcc.DirectoryName);$env:USERPROFILE\.cargo\bin;$env:PATH"
    Write-Host "使用 MinGW: $($gcc.DirectoryName)" -ForegroundColor DarkGray
} else {
    Write-Warning "未找到 MinGW gcc，rusqlite 的 bundled 编译会失败。安装：winget install BrechtSanders.WinLibs.POSIX.UCRT"
}

$root = Join-Path $PSScriptRoot '..\src-tauri'
Push-Location $root
try {
    if (-not $CargoArgs -or $CargoArgs.Count -eq 0) { $CargoArgs = @('check') }
    & cargo @CargoArgs
    exit $LASTEXITCODE
} finally {
    Pop-Location
}