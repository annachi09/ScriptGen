<#
Publish a new ScriptGen version for the team (RJ 2026-12-03).

  powershell -ExecutionPolicy Bypass -File tools\make_release.ps1 -Version 1.1.0 -Notes "Reading Validation fixes"

What it does, in this repo (your dev folder):
  1. writes VERSION = 1.1.0
  2. git add -A + commit "Release v1.1.0" + tag v1.1.0 + push main and the tag to GitHub
  3. creates the GitHub Release v1.1.0 (with GitHub CLI "gh" if installed; otherwise opens the "new release" page in
     the browser with the tag filled in - click "Publish release")
Release text (RJ 2026-12-10): same two sections as Settings > Updates > Publish - Section 1 = docs\release_about.md
(description + credits), Section 2 = "What's new in vX.Y.Z" + -Notes. Built by web\release_text.py, which also
refreshes README.md's About / What's new blocks before the commit.
Teammates get it the next time they start ScriptGen.bat. Only a RELEASE counts as a new version - the twice-daily
auto-commit (tools\auto_git_commit.ps1) keeps pushing to main as before, but does not reach the team.
#>
param(
    [Parameter(Mandatory = $true)][string]$Version,
    [string]$Notes = ''
)
$ErrorActionPreference = 'Stop'
$Repo = 'annachi09/ScriptGen'
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

$Version = ($Version -replace '^[vV]', '').Trim()
if ($Version -notmatch '^\d+\.\d+\.\d+$') { throw "Version must look like 1.2.0 (got '$Version')" }
$Tag = "v$Version"

$current = if (Test-Path VERSION) { (Get-Content VERSION -Raw).Trim() } else { '0.0.0' }
if ([version]$Version -le [version]$current) { throw "Version $Version must be higher than the current $current" }
if (git tag --list $Tag) { throw "Tag $Tag already exists" }
$branch = (git rev-parse --abbrev-ref HEAD).Trim()
if ($branch -ne 'main') { throw "Releases are made from main (you are on '$branch')" }

Write-Host "Releasing ScriptGen $current -> $Version" -ForegroundColor Cyan
Set-Content -Path VERSION -Value $Version -Encoding ASCII

# RJ 2026-12-10: two-section release text + README blocks (web\release_text.py)
$py = @("$Root\.venv\Scripts\python.exe", "$Root\runtime\python\python.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $py) { $py = (Get-Command python -ErrorAction SilentlyContinue).Source }
if (-not $py) { throw 'Python not found (.venv, runtime or PATH) - needed to build the release text' }
$notesFile = [IO.Path]::GetTempFileName()
$bodyFile = [IO.Path]::GetTempFileName()
[IO.File]::WriteAllText($notesFile, $Notes, (New-Object Text.UTF8Encoding $false))
& $py -m web.release_text --version $Version --notes-file $notesFile --body-out $bodyFile --write-readme | Out-Host
if ($LASTEXITCODE -ne 0) { Write-Host 'README.md blocks not updated (markers missing) - release text still built.' -ForegroundColor Yellow }
$Body = [IO.File]::ReadAllText($bodyFile, [Text.Encoding]::UTF8)

git add -A
git commit -m "Release $Tag" | Out-Host
git tag -a $Tag -m "ScriptGen $Tag"
git push origin main | Out-Host
git push origin $Tag | Out-Host
if ($LASTEXITCODE -ne 0) { throw 'git push failed' }

if (Get-Command gh -ErrorAction SilentlyContinue) {
    gh release create $Tag --repo $Repo --title "ScriptGen $Tag" --notes-file $bodyFile | Out-Host
    if ($LASTEXITCODE -ne 0) { throw 'gh release create failed' }
    Write-Host "Release $Tag published - the team gets it on their next ScriptGen.bat start." -ForegroundColor Green
} else {
    $url = "https://github.com/$Repo/releases/new?tag=$Tag&title=" + [uri]::EscapeDataString("ScriptGen $Tag") +
           "&body=" + [uri]::EscapeDataString($Body)
    Start-Process $url
    Write-Host "Tag $Tag pushed. GitHub CLI (gh) is not installed, so the release page opened in your browser:" -ForegroundColor Yellow
    Write-Host "click 'Publish release' there. (Optional: winget install GitHub.cli, then gh auth login - next time it is automatic.)" -ForegroundColor Yellow
}
