<#
  生成便携版（免安装）压缩包：release\UrbanSafe_<版本>_portable.zip
  包内有：UrbanSafe.exe、WebView2Loader.dll、urbsafe-cli.exe、plugins\、knowledge\、
          LICENSE、THIRD-PARTY-NOTICES.md、使用说明.txt
  数据在首次运行时自动建到 exe 同目录的 data\（见 tauri.conf.json 的 appDirectoriesOverride）

  用法：
    pwsh -NoProfile -File scripts/make-portable.ps1              # 用现有 exe 打包
    pwsh -NoProfile -File scripts/make-portable.ps1 -BuildApp    # 先构建再打包
    pwsh -NoProfile -File scripts/make-portable.ps1 -KeepUnpacked # 额外解一份到 UrbanSafe_<版本>_portable\

  产物约定：release\ 里同一时间只留**当前版本**的 zip 与发版说明；打好的包不再自动解压成目录
  （以前每发一版就多一个 UrbanSafe_<版本>_portable\，几个月就堆满 release\）。
  正在使用的那份程序放在 release\UrbanSafe_portable\（不带版本号，脚本永远不碰它）。
#>
[CmdletBinding()]
param(
  [switch]$BuildApp,
  # 已有 exe 的目录（默认 target\release）；想用现成便携版里的 exe 重打包时传它
  [string]$ExeDir = '',
  # 需要解压一份出来直接试跑时才开；默认只出 zip
  [switch]$KeepUnpacked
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
第一次运行会在本目录下自动生成 data\ 文件夹，所有台账都在里面：
  data\urbsafe.db    数据库（工程、单位、人员、部位、安全日志、处罚单、检查记录）
  data\photos\       照片、电子签名、企业 Logo（库文件里只存相对路径）
  data\exports\      导出文件，按类别分文件夹（安全日志 / 检查记录 / 隐患台账 / 违约处罚单 / 基础数据）

备份单独放在 文档\UrbanSafe备份\（每日 1 份留 7 天 / 手动 1 份留 20 份），
不跟程序文件夹放一起——删掉、替换整个程序文件夹，备份都还在。

换电脑：把整个文件夹拷走即可（备份想一起带走，再拷 文档\UrbanSafe备份\）。
做备份：在「数据底座 · 数据备份」点「立即备份」；手工做法是复制 data\ 里的 urbsafe.db 与 photos\。
data\ 里只放不可再生的东西：urbsafe.db（台账）、photos\（照片）、exports\（导出的文书）。
浏览器的缓存不在 data\ 里——它放在 %LOCALAPPDATA%\UrbanSafe\webview2，删了只会让主题/列宽回默认。

三、注意
1. 请放在有写权限的位置（桌面、D 盘、U 盘都行），不要放 C:\Program Files 这类只读目录。
2. 运行需要 WebView2 运行时：Win10/11 一般自带；老系统装一次 Microsoft Edge WebView2 Runtime。
3. 从安装版换到便携版：把安装目录（%LOCALAPPDATA%\Programs\UrbanSafe）里的 data\ 整个复制到本目录即可。
   反过来也一样：便携版想要安装包，跑 scripts\build-installer.ps1 生成 setup.exe，
   装到当前用户目录，升级只覆盖程序、data\ 不动。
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
data\                  数据目录（首次运行自动生成）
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

# 解压目录是可选产物：默认不出，需要直接试跑时加 -KeepUnpacked
# 谁才是"正在用的那份"由有没有 data\urbsafe.db 判定，命中就绝不覆盖
if ($KeepUnpacked) {
  $liveDb = Join-Path $pkgDir 'data\urbsafe.db'
  if (Test-Path -LiteralPath $liveDb) {
    Write-Host "[跳过] $pkgName\ 里有正在使用的 data\urbsafe.db，不覆盖解压目录，只更新 zip" -ForegroundColor Yellow
  } else {
    if (Test-Path -LiteralPath $pkgDir) { Remove-Item -LiteralPath $pkgDir -Recurse -Force }
    New-Item -ItemType Directory -Path $pkgDir -Force | Out-Null
    Copy-Item -Path (Join-Path $stage '*') -Destination $pkgDir -Recurse -Force
  }
}

# 只留当前版本的 zip：旧版本包占着几 MB 又没人回滚，留着只会让 release\ 认不出哪个是新的
Get-ChildItem -LiteralPath $outRoot -File -Filter 'UrbanSafe_*_portable.zip' |
  Where-Object { $_.FullName -ne $zip } |
  ForEach-Object {
    Remove-Item -LiteralPath $_.FullName -Force
    Write-Host "[清理] 旧版本包 $($_.Name)" -ForegroundColor DarkGray
  }

$exeKB = [math]::Round((Get-Item -LiteralPath (Join-Path $stage 'UrbanSafe.exe')).Length / 1KB)
$dirKB = [math]::Round((Get-ChildItem -LiteralPath $stage -Recurse -File | Measure-Object Length -Sum).Sum / 1KB)
$zipKB = [math]::Round((Get-Item -LiteralPath $zip).Length / 1KB)
Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue
Write-Host ("exe {0} KB ｜ 解压后合计 {1} KB ｜ zip {2} KB" -f $exeKB, $dirKB, $zipKB) -ForegroundColor Green
Write-Host "输出：$zip" -ForegroundColor Green
$zip