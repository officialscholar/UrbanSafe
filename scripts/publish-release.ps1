<#
  发布一个版本到 GitHub：打标签 → 建 Release → 上传便携包。

  用法：
    pwsh -NoProfile -File scripts/publish-release.ps1 -Version 0.1.1
    pwsh -NoProfile -File scripts/publish-release.ps1 -Version 0.1.1 -Asset release\UrbanSafe_0.1.1_portable.zip -Notes notes.md

  前置：
    1. 先 npm run app:build 与 scripts\make-portable.ps1 出包
    2. git 已配好 origin，且 Windows 凭据管理器里有该仓库的 GitHub 凭据
       （随便 push 一次就会存下；没有会让 GCM 弹出登录）
  凭据只在本进程内存里用，不落盘、不打印。
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$Version,
  [string]$Asset = '',
  [string]$Notes = '',
  [string]$Repo = 'officialscholar/UrbanSafe'
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$tag = if ($Version.StartsWith('v')) { $Version } else { "v$Version" }
$ver = $tag.TrimStart('v')

if (-not $Asset) { $Asset = Join-Path $root "release\UrbanSafe_${ver}_portable.zip" }
if (-not (Test-Path -LiteralPath $Asset)) { throw "找不到发布包：$Asset（先跑 npm run app:build 与 scripts\make-portable.ps1）" }
$Asset = (Resolve-Path -LiteralPath $Asset).Path

$git = 'git'
$cred = "protocol=https`nhost=github.com`n`n" | & $git credential fill
$token = ($cred | Where-Object { $_ -like 'password=*' }) -replace 'password=', ''
if (-not $token) { throw '取不到 GitHub 凭据：先在仓库里手动 push 一次让 GCM 存下登录信息' }

$headers = @{
  Authorization          = "Bearer $token"
  Accept                 = 'application/vnd.github+json'
  'X-GitHub-Api-Version' = '2022-11-28'
}

# 1. 标签
Push-Location $root
try {
  $exists = & $git tag -l $tag
  if (-not $exists) {
    & $git -c user.name='UrbanSafe' -c user.email='urbsafe@local' tag -a $tag -m "UrbanSafe $ver" | Out-Null
    Write-Host "[标签] 已创建 $tag"
  } else { Write-Host "[标签] $tag 已存在" }
  & $git push origin $tag 2>&1 | Select-Object -Last 1
} finally { Pop-Location }

# 2. Release
$relUrl = "https://api.github.com/repos/$Repo/releases"
$rel = $null
try { $rel = Invoke-RestMethod -Uri "$relUrl/tags/$tag" -Headers $headers } catch { $rel = $null }
if (-not $rel) {
  $body = if ($Notes -and (Test-Path -LiteralPath $Notes)) { Get-Content -LiteralPath $Notes -Raw -Encoding utf8 } else { "UrbanSafe $ver" }
  $payload = @{ tag_name = $tag; name = "UrbanSafe $ver"; body = $body; draft = $false; prerelease = $false } | ConvertTo-Json -Depth 4
  $rel = Invoke-RestMethod -Uri $relUrl -Headers $headers -Method Post `
    -Body ([System.Text.Encoding]::UTF8.GetBytes($payload)) -ContentType 'application/json; charset=utf-8'
  Write-Host "[Release] 已创建 $($rel.html_url)"
} else { Write-Host "[Release] 已存在 $($rel.html_url)" }

# 3. 资产
$name = Split-Path -Leaf $Asset
$assets = Invoke-RestMethod -Uri $rel.assets_url -Headers $headers
if ($assets | Where-Object { $_.name -eq $name }) {
  Write-Host "[资产] $name 已存在，跳过"
} else {
  $up = $rel.upload_url.Replace('{?name,label}', '') + '?name=' + [uri]::EscapeDataString($name)
  $a = Invoke-RestMethod -Uri $up -Headers $headers -Method Post -InFile $Asset -ContentType 'application/zip' -TimeoutSec 900
  Write-Host ("[资产] 已上传 {0}（{1} MB）" -f $a.name, [math]::Round($a.size / 1MB, 2))
}
Write-Host "完成：https://github.com/$Repo/releases/tag/$tag"