# Launch the 8h Architect build in this visible terminal. Do not print secrets.
$ErrorActionPreference = "Continue"
try { $Host.UI.RawUI.WindowTitle = "Architect 8h full build" } catch {}
$wt = "C:\Users\1\Documents\github\_wt-claude-architect-8h"
Set-Location $wt
$log = Join-Path $wt ".cursor-architect\agent.log"
function Log([string]$m) {
  $line = "{0} {1}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss"), $m
  Add-Content -Path $log -Value $line -ErrorAction SilentlyContinue
  Write-Host $line
}
Log "Starting 8h Architect SCALVS+OpenBot build in $wt"
$keyPath = "C:\Users\1\AppData\Roaming\omniroute\_agent_secrets\OMNIROUTE_API_KEY"
if (Test-Path $keyPath) {
  $key = (Get-Content -Raw $keyPath).Trim()
  if (-not [string]::IsNullOrWhiteSpace($key)) {
    $env:OPENAI_API_KEY = $key
    $env:OPENAI_BASE_URL = "http://127.0.0.1:20128/v1"
    Log "OmniRoute env set (OPENAI_BASE_URL=http://127.0.0.1:20128/v1). Key not printed."
  }
}
$env:ARCHITECT_MODEL = "auto/best-coding"
$env:ARCHITECT_HOURS = "8"
$model = $env:ARCHITECT_MODEL
Log "Model: $model (auto/best-coding via OmniRoute http://127.0.0.1:20128/v1)"
Log "Branch/worktree should be feat/architect-coding-suite at $wt"
Write-Host ""
Write-Host "============================================================"
Write-Host "  Architect 8h full build"
Write-Host "  Model: auto/best-coding via OmniRoute http://127.0.0.1:20128/v1"
Write-Host "  Path:  $wt"
Write-Host "============================================================"
Write-Host ""
$py = Join-Path $wt ".cursor-architect\architect-agent.py"
Log "Launching Python agent: $py"
python $py
Log ("agent exit=" + $LASTEXITCODE)
