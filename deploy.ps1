# Rebuild and restart Sparrow, reliably picking up code changes.
Set-Location $PSScriptRoot
$env:CACHEBUST = [DateTimeOffset]::Now.ToUnixTimeMilliseconds().ToString()
Write-Host "Rebuilding Sparrow (CACHEBUST=$($env:CACHEBUST)) ..."
docker compose up -d --build
Write-Host "Done. Sparrow is updated. Reload sparrowapp.au."
