# Sends Nav Cam to GitHub: github.com/kienhui77/ellonavi (branch main).
# Run from the navcam folder after every change:
#   powershell -NoProfile -ExecutionPolicy Bypass -File tools\push-github.ps1 "what changed"
# The navcam folder is itself the Git folder, so new files are picked up by themselves.
# The repository is PUBLIC: nothing private (keys, passwords, personal places) may be put in these files.
param([string]$Message = 'Update Nav Cam', [string]$Trailer = '')
$ErrorActionPreference = 'Stop'
$git = 'C:\Program Files\Git\cmd\git.exe'
$dir = Split-Path $PSScriptRoot -Parent
$env:GIT_TERMINAL_PROMPT = '0'
Set-Location $dir

& $git add -A
$staged = @(& $git diff --cached --name-only)
if (-not $staged.Count) { 'Nothing to send: GitHub already has these files.'; exit 0 }

$bad = @($staged | Where-Object { $_ -match '(^|/)(data|cert)/|config\.json$|\.pfx$|\.pem$|\.key$|\.env$' })
if ($bad.Count) { & $git reset -q; "STOPPED: these must not go to GitHub: $($bad -join ', ')"; exit 2 }

if ($Trailer) { & $git commit -q -m $Message -m $Trailer } else { & $git commit -q -m $Message }
cmd /c "`"$git`" push -q origin main 2>&1" | Out-Null
if ($LASTEXITCODE) { 'PUSH FAILED (saved on this PC; run the same command again later)'; exit 1 }
"Sent $($staged.Count) file(s) to github.com/kienhui77/ellonavi: $($staged -join ', ')"
