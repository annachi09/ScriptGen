<#
ScriptGen team launcher + auto-updater (RJ 2026-12-03).

RJ: "i want to have the app auto update from github, when there is a new version. i will share with my team. how can
they use it using github download" + "i want it to download the new updates, when it is available in github".

Started by ScriptGen.bat (double-click). Every start:
  1. Update   - asks GitHub for the LATEST RELEASE of annachi09/ScriptGen. If its tag (v1.2.0) is newer than the local
                VERSION file, downloads that release's source zip and replaces the code. Never touched: data\ (connection,
                passwords, logins, history), exports\, runtime\ and ScriptGen.bat. A new version = a GitHub Release
                (tools\make_release.ps1), NOT every auto-commit to main - the team only gets what was released.
                Skipped in a git working copy (RJ's own dev folder) and when GitHub can't be reached (then the current
                version just starts).
  2. Python   - portable Python (python.org "embeddable" zip) in runtime\python - nothing installed on the PC, no admin
                rights. Set up on the first run only.
  3. Packages - pip install -r requirements-web.txt every run (fast when already satisfied).
  4. Start    - runs run_web.py (opens the browser at http://127.0.0.1:8420/).

Private repo: needs a GitHub token (read-only, "Contents: Read" on this repo), made by the repo owner. Asked here when there
is none, or saved in the app (Settings > Updates > GitHub access, RJ 2026-12-28) - both use data\github_token.dpapi,
encrypted for this Windows user only (DPAPI). Public repo: no token needed - just press Enter.

Options:  -NoUpdate (skip the GitHub check)   -NoRun (update / set up only)   -ResetToken (ask for a new token)
#>
param([switch]$NoUpdate, [switch]$NoRun, [switch]$ResetToken)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'      # Invoke-WebRequest is 10x slower with the progress bar on PS 5.1

$Repo      = 'annachi09/ScriptGen'
$PyVersion = '3.12.8'
$Root      = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)    # tools\launcher -> app root
$DataDir   = Join-Path $Root 'data'
$Runtime   = Join-Path $Root 'runtime'
$PyDir     = Join-Path $Runtime 'python'
$PyExe     = Join-Path $PyDir 'python.exe'
$TokenFile = Join-Path $DataDir 'github_token.dpapi'
$LogFile   = Join-Path $DataDir 'launcher.log'
New-Item -ItemType Directory -Force -Path $DataDir | Out-Null

[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
try {   # corporate proxy: use the Windows proxy with the logged-in user's credentials
    [Net.WebRequest]::DefaultWebProxy.Credentials = [Net.CredentialCache]::DefaultNetworkCredentials
} catch { }

function Say([string]$msg, [string]$color = 'Gray') {
    Write-Host $msg -ForegroundColor $color
    try { Add-Content -Path $LogFile -Value "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')  $msg" } catch { }
}

function Get-LocalVersion {
    $f = Join-Path $Root 'VERSION'
    if (Test-Path $f) { return (Get-Content $f -Raw).Trim() }
    return '0.0.0'
}

function ConvertTo-Ver([string]$s) {
    $s = ($s -replace '^[vV]', '').Trim()
    $s = ($s -split '[-+ ]')[0]
    if (($s -split '\.').Count -lt 2) { $s = "$s.0" }
    try { return [version]$s } catch { return [version]'0.0' }
}

# ---------------- GitHub token (only needed for a private repo) ----------------
function Read-Token {
    if (-not (Test-Path $TokenFile)) { return $null }
    try {
        $sec  = (Get-Content $TokenFile -Raw).Trim() | ConvertTo-SecureString
        $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
        try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) }
        finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
    } catch {
        Say 'Saved GitHub token could not be read (other Windows user / PC?) - it will be asked again.' 'Yellow'
        return $null
    }
}

function Ask-Token {
    Write-Host ''
    Write-Host 'The ScriptGen repository is private (or you have no access yet).' -ForegroundColor Yellow
    Write-Host 'Paste a GitHub token with READ access to annachi09/ScriptGen, or just press Enter to skip:' -ForegroundColor Yellow
    Write-Host '  Ask RJ for the token, or press Enter and import the setup file he sent you (Settings > Share setup).' -ForegroundColor DarkGray
    $sec = Read-Host -AsSecureString 'Token'
    if ($sec.Length -eq 0) { return $null }
    $sec | ConvertFrom-SecureString | Set-Content -Path $TokenFile -Encoding ASCII
    Say 'Token saved (encrypted for this Windows user).' 'Green'
    return Read-Token
}

function Invoke-GitHub([string]$url, [string]$token, [string]$outFile = $null) {
    $h = @{ 'User-Agent' = 'ScriptGen-Launcher'; 'Accept' = 'application/vnd.github+json'; 'X-GitHub-Api-Version' = '2022-11-28' }
    if ($token) { $h['Authorization'] = "Bearer $token" }
    if ($outFile) {
        Invoke-WebRequest -Uri $url -Headers $h -OutFile $outFile -UseBasicParsing -TimeoutSec 300 | Out-Null
        return $null
    }
    return Invoke-RestMethod -Uri $url -Headers $h -TimeoutSec 20
}

function Get-StatusCode($err) {
    try { return [int]$err.Exception.Response.StatusCode } catch { return 0 }
}

# ---------------- 1. Update ----------------
function Update-App([string]$token) {
    if (Test-Path (Join-Path $Root '.git')) {
        Say 'Git working copy (developer folder) - auto-update skipped.' 'DarkGray'
        return $token
    }
    $local = Get-LocalVersion
    Say "Installed version: $local - checking GitHub for a new release..."
    $rel = $null
    try {
        $rel = Invoke-GitHub "https://api.github.com/repos/$Repo/releases/latest" $token
    } catch {
        $code = Get-StatusCode $_
        if (($code -eq 401 -or $code -eq 403 -or $code -eq 404) -and -not $token) {
            # 404 = private repo without access, OR a public repo with no release yet - check which
            $public = $false
            try { Invoke-GitHub "https://api.github.com/repos/$Repo" $null | Out-Null; $public = $true } catch { }
            if ($public) { Say 'No release published yet - starting the installed version.' 'Yellow'; return $token }
            $token = Ask-Token
            if (-not $token) { Say 'No token - update check skipped.' 'Yellow'; return $token }
            try { $rel = Invoke-GitHub "https://api.github.com/repos/$Repo/releases/latest" $token }
            catch {
                Say "GitHub refused the token or there is no release yet (HTTP $(Get-StatusCode $_)) - starting the installed version. New token: ScriptGen.bat -ResetToken" 'Red'
                return $token
            }
        } elseif ($code -eq 401 -or $code -eq 403) {
            Say "GitHub refused the saved token (HTTP $code) - expired? Save a new one in Settings > Updates, or run ScriptGen.bat -ResetToken. Starting the installed version." 'Red'
            return $token
        } elseif ($code -eq 404) {
            Say 'The saved token has no access to the repository, or no release is published yet - starting the installed version.' 'Yellow'
            return $token
        } else {
            Say "GitHub not reachable ($($_.Exception.Message)) - starting the installed version." 'Yellow'
            return $token
        }
    }
    $latest = ($rel.tag_name -replace '^[vV]', '').Trim()
    if ((ConvertTo-Ver $latest) -le (ConvertTo-Ver $local)) {
        Say "Up to date ($local)." 'Green'
        return $token
    }
    Say "New version $latest available (installed $local) - downloading..." 'Cyan'
    $tmp = Join-Path $env:TEMP ('scriptgen_update_' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Force -Path $tmp | Out-Null
    try {
        $zip = Join-Path $tmp 'release.zip'
        Invoke-GitHub $rel.zipball_url $token $zip
        Expand-Archive -Path $zip -DestinationPath (Join-Path $tmp 'x') -Force
        $src = Get-ChildItem (Join-Path $tmp 'x') -Directory | Select-Object -First 1
        if (-not $src -or -not (Test-Path (Join-Path $src.FullName 'run_web.py'))) {
            throw 'the downloaded release does not look like ScriptGen (no run_web.py)'
        }
        # Replace the code. data / exports / runtime / ScriptGen.bat are never touched (excluded = not copied, not deleted).
        & robocopy $src.FullName $Root /MIR /XD data exports runtime .git /XF ScriptGen.bat /R:2 /W:2 /NFL /NDL /NJH /NJS /NP | Out-Null
        if ($LASTEXITCODE -ge 8) { throw "copying the new files failed (robocopy code $LASTEXITCODE) - close any file open in the ScriptGen folder and try again" }
        Set-Content -Path (Join-Path $Root 'VERSION') -Value $latest -Encoding ASCII
        Say "Updated to $latest." 'Green'
        if ($rel.body) { Write-Host "What's new:`n$($rel.body)" -ForegroundColor DarkCyan }
    } catch {
        Say "Update failed: $($_.Exception.Message) - starting the installed version $local." 'Red'
    } finally {
        Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
    }
    return $token
}

# ---------------- 2. Portable Python ----------------
function Install-Python {
    if (Test-Path $PyExe) { return }
    Say "First run: setting up portable Python $PyVersion in runtime\python (one time, about 1-2 minutes)..." 'Cyan'
    New-Item -ItemType Directory -Force -Path $PyDir | Out-Null
    $zip = Join-Path $env:TEMP "python-$PyVersion-embed-amd64.zip"
    Invoke-WebRequest -Uri "https://www.python.org/ftp/python/$PyVersion/python-$PyVersion-embed-amd64.zip" -OutFile $zip -UseBasicParsing -TimeoutSec 300
    Expand-Archive -Path $zip -DestinationPath $PyDir -Force
    Remove-Item $zip -Force -ErrorAction SilentlyContinue
    # The embeddable Python ignores PYTHONPATH and only knows the paths in its ._pth file:
    # add the app root (..\..) so "import app / web" works, site-packages for pip, and enable site.
    $pth = Get-ChildItem $PyDir -Filter 'python*._pth' | Select-Object -First 1
    $zipName = $pth.BaseName + '.zip'
    Set-Content -Path $pth.FullName -Encoding ASCII -Value @($zipName, '.', '..\..', 'Lib\site-packages', 'import site')
    $getPip = Join-Path $env:TEMP 'get-pip.py'
    Invoke-WebRequest -Uri 'https://bootstrap.pypa.io/get-pip.py' -OutFile $getPip -UseBasicParsing -TimeoutSec 300
    & $PyExe $getPip --no-warn-script-location --disable-pip-version-check -q
    if ($LASTEXITCODE -ne 0) {
        Remove-Item -Recurse -Force $PyDir -ErrorAction SilentlyContinue   # retry from scratch next time
        throw 'pip setup failed - check the internet / proxy and start ScriptGen.bat again'
    }
    Remove-Item $getPip -Force -ErrorAction SilentlyContinue
    Say 'Portable Python ready.' 'Green'
}

# ---------------- 3. Packages ----------------
function Install-Packages {
    $req = Join-Path $Root 'requirements-web.txt'
    if (-not (Test-Path $req)) { $req = Join-Path $Root 'requirements.txt' }
    Say 'Checking packages...'
    & $PyExe -m pip install -r $req --no-warn-script-location --disable-pip-version-check -q
    if ($LASTEXITCODE -ne 0) { throw "package install failed (pip exit code $LASTEXITCODE) - check the internet / proxy and try again" }
}

# ---------------- main ----------------
try {
    Write-Host ''
    Write-Host '  ScriptGen' -ForegroundColor Cyan
    Write-Host '  ---------' -ForegroundColor Cyan
    if ($ResetToken) { Remove-Item $TokenFile -Force -ErrorAction SilentlyContinue }
    $token = Read-Token
    if (-not $NoUpdate) { $token = Update-App $token }
    Install-Python
    Install-Packages
    if ($NoRun) { Say 'Setup done (-NoRun).' 'Green'; exit 0 }

    $first   = Join-Path $DataDir 'web_admin_first_run.txt'
    $isFirst = -not (Test-Path (Join-Path $DataDir 'web_users.json'))
    $env:SCRIPTGEN_LAUNCHER = '1'                          # the app shows the "new version" banner only when started here
    Set-Location $Root
    if ($isFirst) {
        # first start: open the generated admin login in Notepad once the app has created it
        Start-Job -ScriptBlock {
            param($f)
            for ($i = 0; $i -lt 90 -and -not (Test-Path $f); $i++) { Start-Sleep -Seconds 1 }
            if (Test-Path $f) { Start-Process notepad.exe $f }
        } -ArgumentList $first | Out-Null
    }
    # RJ 2026-12-04: Settings > Updates (Update now / Roll back / auto-update) swaps the code and exits with 75 ->
    # re-check the packages (requirements may have changed) and start again, without opening another browser tab.
    while ($true) {
        # re-read on every start: the app may have saved, changed or removed the token (Settings > Updates)
        $env:SCRIPTGEN_GITHUB_TOKEN = Read-Token              # in-app update check for a private repo (process memory only)
        Say "Starting ScriptGen $(Get-LocalVersion)..." 'Green'
        & $PyExe (Join-Path $Root 'run_web.py')
        if ($LASTEXITCODE -ne 75) { break }
        Say "Updated to $(Get-LocalVersion) from inside the app - restarting..." 'Cyan'
        $env:SCRIPTGEN_NO_BROWSER = '1'
        Install-Packages
    }
} catch {
    Say "ERROR: $($_.Exception.Message)" 'Red'
    Write-Host "Details are in $LogFile" -ForegroundColor DarkGray
    exit 1
}
