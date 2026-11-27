param(
  [Parameter(Mandatory = $true)]
  [string]$GithubRepo,
  [string]$Notes = "常规优化与功能更新"
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$KeyPath = Join-Path $Root "keys\updater.key"

if (-not (Test-Path $KeyPath)) {
  throw "未找到签名私钥: $KeyPath"
}

$env:TAURI_SIGNING_PRIVATE_KEY = Get-Content $KeyPath -Raw
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = ""

Write-Host "1/3 构建前端资源..." -ForegroundColor Cyan
cmd /c "cd /d `"$Root\web`" && npm.cmd run build"
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "2/3 打包并签名 Windows 安装包 (NSIS)..." -ForegroundColor Cyan
$TauriCli = Join-Path $Root "web\node_modules\.bin\tauri.cmd"
cmd /c "cd /d `"$Root\crates\desktop`" && `"$TauriCli`" build"
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "3/3 生成 GitHub Releases 更新清单 latest.json..." -ForegroundColor Cyan
$Conf = Get-Content (Join-Path $Root "crates\desktop\tauri.conf.json") -Raw | ConvertFrom-Json
$Version = $Conf.version
$NsisDir = Join-Path $Root "target\release\bundle\nsis"
$SetupExe = Get-ChildItem $NsisDir -Filter "*-setup.exe" | Sort-Object LastWriteTime -Descending | Select-Object -First 1
$SigFile = Get-ChildItem $NsisDir -Filter "*.sig" | Sort-Object LastWriteTime -Descending | Select-Object -First 1

if (-not $SetupExe -or -not $SigFile) {
  throw "在 $NsisDir 未找到 NSIS 安装包或 .sig 签名文件"
}

$Signature = (Get-Content $SigFile.FullName -Raw).Trim()
$AssetName = $SetupExe.Name -replace '\s+', '.'
$DownloadUrl = "https://github.com/$GithubRepo/releases/latest/download/$AssetName"

$Manifest = [ordered]@{
  version  = "v$Version"
  notes    = $Notes
  pub_date = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
  platforms = @{
    "windows-x86_64" = @{
      signature = $Signature
      url       = $DownloadUrl
    }
  }
}

$LatestPath = Join-Path $NsisDir "latest.json"
$JsonContent = $Manifest | ConvertTo-Json -Depth 5
[System.IO.File]::WriteAllText($LatestPath, $JsonContent, [System.Text.UTF8Encoding]::new($false))

Write-Host ""
Write-Host "打包完成！请将以下 2 个文件上传到 GitHub Release (Tag 例如 v$Version)：" -ForegroundColor Green
Write-Host "  1. $($SetupExe.FullName)"
Write-Host "  2. $LatestPath"
