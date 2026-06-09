# Package extension for Chrome Web Store (excludes dev/test files).
$ErrorActionPreference = "Stop"
$root = $PSScriptRoot
$outDir = Join-Path (Split-Path $root -Parent) "dist"
$zipPath = Join-Path $outDir "yt-studio-realtime-tracker.zip"

$include = @(
  "manifest.json",
  "background.js",
  "content.js",
  "bridge.js",
  "popup.html",
  "popup.js",
  "icon-16.png",
  "icon-48.png",
  "icon-128.png",
  "telegram.js",
  "telegram-alert-format.js",
  "api-call-state.js",
  "studio-tab-registry.js",
  "auth-logout-utils.js",
  "channel-name-utils.js"
)

New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$stage = Join-Path $outDir "extension-stage"
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Force -Path $stage | Out-Null

foreach ($file in $include) {
  $src = Join-Path $root $file
  if (-not (Test-Path $src)) {
    throw "Missing required file: $file"
  }
  Copy-Item $src (Join-Path $stage $file)
}

if (Test-Path $zipPath) { Remove-Item $zipPath -Force }
Compress-Archive -Path (Join-Path $stage "*") -DestinationPath $zipPath -Force
Remove-Item $stage -Recurse -Force

Write-Host "Created: $zipPath"
Write-Host "Upload this zip at https://chrome.google.com/webstore/devconsole"
