<#
  生成便携版（免安装）压缩包：release\UrbanSafe_<版本>_portable.zip
  包内有：UrbanSafe.exe、WebView2Loader.dll、urbsafe-cli.exe、plugins\、knowledge\、
          LICENSE、THIRD-PARTY-NOTICES.md、使用说明.txt
  数据不在包里：首次运行建到 %LOCALAPPDATA%\UrbanSafe\data（exe 旁放 portable.txt 才用 exe\data）

  用法：
    pwsh -NoProfile -File scripts/make-portable.ps1              # 用现有 exe 打包
    pwsh -NoProfile -File scripts/make-portable.ps1 -BuildApp    # 先构建再打包
#>
[CmdletBinding()]
param(
  [switch]$BuildApp,
  # 已有 exe 的目录（默认 target\release）；想用现成便携版里的 exe 重打包时传它
  [string]$ExeDir = ''
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$relDir = if ($ExeDir) { $ExeDir } else { Join-Path $root 'src-tauri\target\release' }
$exe = Join-Path $relDir 'urbsafe.exe'
if (-not (Test-Path -LiteralPath $exe)) {
  # 便携版目录里是 UrbanSafe.exe（分发给客户的命名），也认
  $alt = Join-Path $relDir 'UrbanSafe.exe'
  if (Test-Path -LiteralPath $alt) { $exe = $alt }
}
$cliExe = Join-Path $relDir 'urbsafe-cli.exe'
$dll = Join-Path $relDir 'WebView2Loader.dll'
$outRoot = Join-Path $root 'release'

if ($BuildApp) {
  & (Join-Path $PSScriptRoot 'build-app.ps1') -NoPackage
}

if (-not (Test-Path -LiteralPath $exe)) { throw "找不到 $exe，先跑一次 npm run app:build" }
if (-not (Test-Path -LiteralPath $dll)) { throw "找不到 $dll，安装后会以 0xC0000135 退出" }

$version = (Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).version
$pkgName = "UrbanSafe_${version}_portable"
$pkgDir = Join-Path $outRoot $pkgName
$zip = Join-Path $outRoot "$pkgName.zip"
# 先在一个干净的暂存目录里拼包：只放程序文件与插件，绝不碰用户正在用的 data\
$stage = Join-Path $outRoot "_stage_$version"

Write-Host "[打包] $pkgName" -ForegroundColor Cyan
if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
New-Item -ItemType Directory -Path $stage -Force | Out-Null

Copy-Item -LiteralPath $exe -Destination (Join-Path $stage 'UrbanSafe.exe') -Force
Copy-Item -LiteralPath $dll -Destination (Join-Path $stage 'WebView2Loader.dll') -Force
# agent / 脚本用的无界面 CLI（只链数据底座）：没有就先 npm run core:cli
if (Test-Path -LiteralPath $cliExe) {
  Copy-Item -LiteralPath $cliExe -Destination (Join-Path $stage 'urbsafe-cli.exe') -Force
} else {
  Write-Host '[提醒] 没找到 urbsafe-cli.exe，包里将不带命令行；要带就先跑 npm run core:cli' -ForegroundColor Yellow
}

# 插件：仓库根的 plugins\ 整个搬进包里，放进去就在导航出现，不用重编 exe
# 例外：以 _ 开头的目录（如 _backup）是本地备份/停用插件，属于开发机内部物件，不进发布包
$pluginSrc = Join-Path $root 'plugins'
if (Test-Path -LiteralPath $pluginSrc) {
  $pluginDst = Join-Path $stage 'plugins'
  New-Item -ItemType Directory -Path $pluginDst -Force | Out-Null
  $shipped = @()
  foreach ($dir in Get-ChildItem -LiteralPath $pluginSrc -Directory | Where-Object { $_.Name -notlike '_*' }) {
    Copy-Item -LiteralPath $dir.FullName -Destination (Join-Path $pluginDst $dir.Name) -Recurse -Force
    $shipped += $dir.Name
  }
  foreach ($file in Get-ChildItem -LiteralPath $pluginSrc -File) {
    Copy-Item -LiteralPath $file.FullName -Destination (Join-Path $pluginDst $file.Name) -Force
  }
  Write-Host ("[插件] 已带上 " + ($shipped -join '、')) -ForegroundColor Cyan
} else {
  New-Item -ItemType Directory -Path (Join-Path $stage 'plugins') -Force | Out-Null
}

# 知识合集：仓库根的 knowledge\ 是用户自己的 markdown 资料架（「知识合集」工具读这里），
# 目录必须存在，否则界面只能提示路径。里面只有一份使用说明，用户的 md 自己往里放。
$kbSrc = Join-Path $root 'knowledge'
if (Test-Path -LiteralPath $kbSrc) {
  Copy-Item -LiteralPath $kbSrc -Destination (Join-Path $stage 'knowledge') -Recurse -Force
  Write-Host '[知识合集] 已带上 knowledge\' -ForegroundColor Cyan
} else {
  New-Item -ItemType Directory -Path (Join-Path $stage 'knowledge') -Force | Out-Null
}

# 许可：AGPL 第 4/6 条——分发二进制必须随附许可证，并让拿到程序的人知道去哪儿取对应源码。
# 少带这两份，别人转发这个压缩包就是不合规分发。
foreach ($legal in @('LICENSE', 'NOTICE', 'THIRD-PARTY-NOTICES.md')) {
  $src = Join-Path $root $legal
  if (Test-Path -LiteralPath $src) {
    Copy-Item -LiteralPath $src -Destination (Join-Path $stage $legal) -Force
  } else {
    Write-Host "[许可] 缺少 $legal，打包中止" -ForegroundColor Red
    exit 1
  }
}
Write-Host '[许可] 已带上 LICENSE 与 THIRD-PARTY-NOTICES.md' -ForegroundColor Cyan

$readme = @"
UrbanSafe v$version · 便携版（免安装）

一、怎么启动
双击 UrbanSafe.exe 即可，不安装、不写注册表、不需要管理员权限。

二、数据在哪
数据**不在**程序目录里：第一次运行会在用户目录下建一份，所有台账都在里面
（在资源管理器地址栏粘 %LOCALAPPDATA%\UrbanSafe\data 就能打开）：
  urbsafe.db    数据库（工程、单位、人员、部位、安全日志、处罚单、检查记录）
  photos\       照片、电子签名、企业 Logo（库文件里只存相对路径）
  backups\      自动备份（每日 1 份留 7 天 / 手动 1 份留 20 份，迁移前快照只留最近 2 份）
  exports\      导出文件，按类别分文件夹（安全日志 / 检查记录 / 隐患台账 / 违约处罚单 / 基础数据）

所以删掉、覆盖、换成新版本的这个文件夹，台账和备份都不受影响。

想让数据跟着文件夹走（U 盘、绿色版）：在本目录放一个空的 portable.txt，
数据就改用到本目录的 data\，把整个文件夹拷走数据也跟着走。
从旧版本升上来（数据原本在程序目录 data\）时，第一次启动会自动搬到用户目录，
原目录改名成 data.before-move-<时间> 留着，确认没问题后自己删。

换电脑：拷 %LOCALAPPDATA%\UrbanSafe\data 整个目录过去；用便携模式时拷 data\ 即可。
做备份：复制整个 data\，或只复制 urbsafe.db。
浏览器的缓存在 %LOCALAPPDATA%\UrbanSafe\webview2，删了只会让主题/列宽回默认。

三、注意
1. 请放在有写权限的位置（桌面、D 盘、U 盘都行），不要放 C:\Program Files 这类只读目录。
2. 运行需要 WebView2 运行时：Win10/11 一般自带；老系统装一次 Microsoft Edge WebView2 Runtime。
3. 安装版与便携版现在共用同一份数据（%LOCALAPPDATA%\UrbanSafe\data），互相换不用搬数据；
   想让便携版自带数据，见上面「二、数据在哪」里的 portable.txt。
4. WebView2Loader.dll 必须和 exe 放在一起，删掉程序会直接退出且没有任何提示。
5. 安全日志导出 PDF 用的是系统自带的 Microsoft Edge（无头打印），导出时 Edge 不弹窗，生成完到 data\exports\ 里取。
6. urbsafe-cli.exe 是给脚本 / agent 用的命令行，与界面共用同一套实现：
   urbsafe-cli.exe --list                         看全部命令
   urbsafe-cli.exe --cmd hazard_ledger            读隐患台账
   写命令会自动留快照 data\agent-backups\、留审计 data\agent-log.jsonl。

四、许可与源码
本程序以 GNU Affero 通用公共许可证第 3 版（AGPL-3.0-or-later）发布，详见同目录 LICENSE。
你可以自由使用、修改、分发（含商业使用），但分发（含修改版）时必须一并提供完整对应源码，
或按 AGPL 规定作出书面承诺；把修改版做成联网服务供他人使用时，也须向使用者提供源码。
本程序不附带任何担保（NO WARRANTY），作者不承担使用后果。

对应源码：https://github.com/officialscholar/UrbanSafe （与发布包同版本 tag 对应）
随包第三方组件（Tauri / React / SQLite 等）仍按其自身许可分发，见 THIRD-PARTY-NOTICES.md。

五、文件清单
UrbanSafe.exe          主程序
urbsafe-cli.exe        命令行（无界面，给脚本 / agent 用；不需要可以删）
WebView2Loader.dll     运行库加载器（必需）
LICENSE                许可证全文（AGPL-3.0，转发时必须保留）
NOTICE                 版权人、许可声明与源码地址
THIRD-PARTY-NOTICES.md 第三方组件与资料许可
plugins\               插件目录（每个文件夹一个工具，删除即停用；见 docs\插件开发指南.md）
knowledge\             自己的 markdown 资料架（「知识合集」工具读这里，只读不改）
portable.txt           （可选）放一个空的就能让数据改放本目录 data\，变成绿色版
"@
$readmePath = Join-Path $stage '使用说明.txt'
[System.IO.File]::WriteAllText($readmePath, ($readme -replace "`r?`n", "`r`n"), (New-Object System.Text.UTF8Encoding($true)))

# 兜底：暂存目录里出现 data\ 或 .db 一律视为打包错误，免得把真实台账封进发布包
# 例外：插件自带的静态数据 plugins\<id>\data\（只是 .js 资源，不是台账），不拦
$leak = Get-ChildItem -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue |
  Where-Object {
    ($_.Name -eq 'data' -or $_.Extension -eq '.db' -or $_.Name -like 'EBWebView') -and
    ($_.FullName -notmatch '\\plugins\\[^\\]+\\data(\\|$)')
  }
if ($leak) { throw "暂存目录里混进了数据文件：$($leak.FullName -join '、')" }

if (Test-Path -LiteralPath $zip) { Remove-Item -LiteralPath $zip -Force }
Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $zip -CompressionLevel Optimal

# 解压目录：只有在没有真库（即不是用户正在用的那份）时才同步，避免删掉 data\
$liveDb = Join-Path $pkgDir 'data\urbsafe.db'
if (Test-Path -LiteralPath $liveDb) {
  Write-Host "[跳过] $pkgName\ 里有正在使用的 data\urbsafe.db，不覆盖解压目录，只更新 zip" -ForegroundColor Yellow
} else {
  if (Test-Path -LiteralPath $pkgDir) { Remove-Item -LiteralPath $pkgDir -Recurse -Force }
  New-Item -ItemType Directory -Path $pkgDir -Force | Out-Null
  Copy-Item -Path (Join-Path $stage '*') -Destination $pkgDir -Recurse -Force
}

$exeKB = [math]::Round((Get-Item -LiteralPath (Join-Path $stage 'UrbanSafe.exe')).Length / 1KB)
$dirKB = [math]::Round((Get-ChildItem -LiteralPath $stage -Recurse -File | Measure-Object Length -Sum).Sum / 1KB)
$zipKB = [math]::Round((Get-Item -LiteralPath $zip).Length / 1KB)
Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue
Write-Host ("exe {0} KB ｜ 解压后合计 {1} KB ｜ zip {2} KB" -f $exeKB, $dirKB, $zipKB) -ForegroundColor Green
Write-Host "输出：$zip" -ForegroundColor Green
$zip