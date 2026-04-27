# Windows sideload for the Cowork Office add-in.
#
# Office's "Developer" sideload path on Windows is a registry key under
# HKCU\Software\Microsoft\Office\16.0\WEF\Developer\. Each registered
# value points at either a manifest XML on disk OR a manifest URL. The
# Office host scans this key on startup and surfaces every entry as a
# usable add-in under Insert > My Add-ins.
#
# We point the manifest at the URL the Cowork backend serves
# (http://localhost:3001/office-addin/manifest.xml). Office Desktop
# fetches the manifest fresh on every Office startup, so the
# Cache-Control: no-store on the manifest route picks up edits without
# requiring a re-run of this script.
#
# Usage:
#
#   .\scripts\install-addin.ps1                 # default - http://localhost:3001
#   .\scripts\install-addin.ps1 -ServerUrl http://192.168.1.50:3001  # remote backend
#   .\scripts\install-addin.ps1 -Uninstall      # remove the registration
#
# Requirements: Microsoft 365 / Office 2016+ on Windows. Run from PowerShell
# (any user - no admin needed; HKCU is per-user).

[CmdletBinding()]
param(
    [string] $ServerUrl = 'http://localhost:3001',
    [switch] $Uninstall
)

$ErrorActionPreference = 'Stop'

# Stable identifier - must match the GUID in office-addin/manifest.xml.
# Changing this would force users to re-sideload from scratch.
$AddinId    = '7b9e2c11-4c1f-4a4b-9bf8-3d5d1e6f0a91'
$AddinName  = 'Cowork (sideloaded)'
$BaseKey    = 'HKCU:\Software\Microsoft\Office\16.0\WEF\Developer'

# Trusted Catalog id (separate from the add-in id - it identifies the
# CATALOG entry in the registry, not the add-in itself). Stable so re-runs
# overwrite the same key instead of polluting the registry with copies.
$CatalogsKey = 'HKCU:\Software\Microsoft\Office\16.0\WEF\TrustedCatalogs'
$CatalogId   = '{c0807c4c-c0c0-c0c0-c0c0-c0c0c0c0c0c0}'

function Ensure-Key {
    param([string] $Path)
    if (-not (Test-Path -Path $Path)) {
        New-Item -Path $Path -Force | Out-Null
    }
}

function Remove-Registration {
    $removed = $false
    # 1. Developer-registry entry (URL or file-path sideload).
    if (Test-Path -Path $BaseKey) {
        $values = (Get-Item -Path $BaseKey -ErrorAction SilentlyContinue).Property
        if ($values -contains $AddinId) {
            Remove-ItemProperty -Path $BaseKey -Name $AddinId -ErrorAction SilentlyContinue
            Write-Host "Removed Developer registry entry ($AddinId)." -ForegroundColor Green
            $removed = $true
        }
    }
    # 2. Trusted Catalog entry (Shared Folder sideload).
    $catalogKey = "$CatalogsKey\$CatalogId"
    if (Test-Path $catalogKey) {
        Remove-Item -Path $catalogKey -Recurse -Force -ErrorAction SilentlyContinue
        Write-Host "Removed Trusted Catalog entry ($CatalogId)." -ForegroundColor Green
        $removed = $true
    }
    # 3. Cached manifest folder. Idempotent - silently no-ops if absent.
    $manifestDir = Join-Path $env:LOCALAPPDATA 'Cowork\office-addin'
    if (Test-Path $manifestDir) {
        Remove-Item -Path $manifestDir -Recurse -Force -ErrorAction SilentlyContinue
        Write-Host "Removed cached manifest folder: $manifestDir" -ForegroundColor Green
        $removed = $true
    }
    if (-not $removed) {
        Write-Host "No Cowork add-in registration found - nothing to remove." -ForegroundColor Yellow
    }
    return $removed
}

if ($Uninstall.IsPresent) {
    Remove-Registration | Out-Null
    Write-Host ""
    Write-Host "Restart any open Word/PowerPoint windows to pick up the removal." -ForegroundColor Cyan
    exit 0
}

# Trim trailing slash so we never end up with double slashes in the URL.
$ServerUrl = $ServerUrl.TrimEnd('/')
$ManifestUrl = "$ServerUrl/office-addin/manifest.xml"

# Verify reachability up front - a 404 here usually means the backend
# isn't running or is on a different port. Better to surface that now
# than to find out from a silent Office "couldn't load add-in" dialog.
Write-Host "Checking $ManifestUrl ..." -ForegroundColor Cyan
try {
    $resp = Invoke-WebRequest -Uri $ManifestUrl -UseBasicParsing -TimeoutSec 5
    if ($resp.StatusCode -ne 200) {
        throw "HTTP $($resp.StatusCode) from $ManifestUrl"
    }
    if ($resp.Content -notmatch '<OfficeApp') {
        $preview = $resp.Content.Substring(0, [Math]::Min(120, $resp.Content.Length))
        throw "URL responded but the body does not look like an Office manifest. Got: $preview..."
    }
    Write-Host "  manifest reachable (length $($resp.Content.Length) bytes)" -ForegroundColor DarkGreen
} catch {
    Write-Host ""
    Write-Host "Could not fetch the manifest:" -ForegroundColor Red
    Write-Host "  $($_.Exception.Message)" -ForegroundColor Red
    Write-Host ""
    Write-Host "Make sure the Cowork backend is running:" -ForegroundColor Yellow
    Write-Host "  npm run dev:server" -ForegroundColor Yellow
    Write-Host "  (or)  npm --prefix server start"   -ForegroundColor Yellow
    Write-Host ""
    Write-Host "If the backend is on a different host/port, pass it explicitly:" -ForegroundColor Yellow
    Write-Host "  .\scripts\install-addin.ps1 -ServerUrl http://localhost:4002" -ForegroundColor Yellow
    exit 1
}

# Save the manifest to a stable local path and register THAT in the
# Developer registry instead of the http://localhost URL. Microsoft 365
# silently rejects http(s)://localhost manifest URLs in the developer
# sideload path (a security policy not present in older Office versions),
# so a file path is the only reliable cross-build sideload source. The
# manifest's SourceLocation still points at http://localhost:3001 — that
# fetch happens AFTER Office has loaded the (trusted) manifest.
$ManifestDir  = Join-Path $env:LOCALAPPDATA 'Cowork\office-addin'
$ManifestPath = Join-Path $ManifestDir 'manifest.xml'
New-Item -ItemType Directory -Path $ManifestDir -Force | Out-Null
Set-Content -Path $ManifestPath -Value $resp.Content -Encoding UTF8 -Force
Write-Host "  cached manifest -> $ManifestPath" -ForegroundColor DarkGreen

Ensure-Key -Path $BaseKey
New-ItemProperty -Path $BaseKey -Name $AddinId -Value $ManifestPath -PropertyType String -Force | Out-Null

Write-Host ""
Write-Host "Cowork add-in registered." -ForegroundColor Green
Write-Host "  Registry: $BaseKey\$AddinId" -ForegroundColor DarkGray
Write-Host "  Local manifest: $ManifestPath" -ForegroundColor DarkGray
Write-Host "  Backend:        $ServerUrl" -ForegroundColor DarkGray
Write-Host ""
Write-Host "Next steps:" -ForegroundColor Cyan
Write-Host "  1. Quit and reopen Word or PowerPoint." -ForegroundColor White
Write-Host "  2. Open any .pptx or .docx file." -ForegroundColor White
Write-Host "  3. On the Home tab, click 'Open Cowork'." -ForegroundColor White
Write-Host ""
Write-Host "If the button does not show up:" -ForegroundColor DarkYellow
Write-Host "  - Insert > Get Add-ins > My Add-ins > Shared Folder > Cowork (sideloaded)" -ForegroundColor White
Write-Host "  - Or run: $PSCommandPath -Uninstall   then re-run this script." -ForegroundColor White
