# Makes the key that signs what is uploaded to Google Play, and saves it in this
# repository's GitHub secrets. Run it once, yourself. Nothing secret is shown, and
# nothing is left on this computer.
#
# Google keeps the key that signs what people install. If this one is ever lost or
# leaked, reset it in Play Console under App integrity, then run this with -Replace.
param([switch]$Replace)
$ErrorActionPreference = "Stop"

foreach ($tool in "keytool", "gh") { if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { throw "$tool is not installed." } }
Push-Location (Split-Path $PSScriptRoot)
$folder = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid())
try {
  $saved = gh secret list --json name --jq ".[].name"
  if ($LASTEXITCODE) { throw "Could not reach GitHub. Sign in with: gh auth login" }
  if ($saved -contains "ANDROID_UPLOAD_KEY" -and -not $Replace) { throw "There is already an upload key. Google Play refuses a different one unless you reset it there first. To replace it anyway, use -Replace." }

  New-Item -ItemType Directory $folder | Out-Null
  $file = Join-Path $folder "upload.p12"
  $env:SPARROW_KEY_PASSWORD = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(24))
  keytool -genkeypair -storetype PKCS12 -keystore $file -alias upload -keyalg RSA -keysize 4096 -validity 10950 -dname "CN=Sparrow, O=Anchorlight, C=AU" -storepass:env SPARROW_KEY_PASSWORD 2>$null
  if ($LASTEXITCODE) { throw "Could not make the key." }

  [Convert]::ToBase64String([IO.File]::ReadAllBytes($file)) | gh secret set ANDROID_UPLOAD_KEY
  if ($LASTEXITCODE) { throw "Could not save the key in GitHub." }
  $env:SPARROW_KEY_PASSWORD | gh secret set ANDROID_UPLOAD_KEY_PASSWORD
  if ($LASTEXITCODE) { throw "Could not save the key's password in GitHub. Run this again with -Replace." }

  $print = keytool -list -v -keystore $file -alias upload -storepass:env SPARROW_KEY_PASSWORD 2>$null | Select-String "SHA256:\s*([0-9A-F:]{95})"
  "Saved. This fingerprint is not secret, and the website needs it:"
  $print.Matches[0].Groups[1].Value
} finally {
  Remove-Item Env:SPARROW_KEY_PASSWORD -ErrorAction SilentlyContinue
  if (Test-Path $folder) { Remove-Item -Recurse -Force $folder }
  Pop-Location
}
