# Builds outside OneDrive (dependencies and intermediate files are large) and puts the results in release/.
# usage: powershell -ExecutionPolicy Bypass -File scripts\build.ps1 [-Target bundle|win|android]
param([ValidateSet('bundle', 'win', 'android')][string]$Target = 'win')
$ErrorActionPreference = 'Stop'
$src = Split-Path $PSScriptRoot
$tools = "$env:USERPROFILE\.spicialvpn-tools"
$work = "$tools\work"

foreach ($d in 'src', 'electron', 'scripts', 'tests', 'resources\icons', 'android') {
  if (-not (Test-Path "$src\$d")) { continue }
  robocopy "$src\$d" "$work\$d" /MIR /XD build .gradle libs assets keystore /XF local.properties /NFL /NDL /NJH /NJS /NP | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "copy failed: $d" }
}
Copy-Item "$src\package.json", "$src\tsconfig.json" $work -Force
if (Test-Path "$src\package-lock.json") { Copy-Item "$src\package-lock.json" $work -Force }

New-Item -ItemType Directory -Force "$work\resources\core" | Out-Null
Copy-Item "$src\resources\installer.nsh" "$work\resources" -Force
Copy-Item "$tools\xray-win\xray.exe", "$tools\xray-win\wintun.dll", "$tools\xray-win\LICENSE", "$tools\xray-win\LICENSE-Wintun", "$tools\geo\geosite.dat", "$tools\geo\geoip.dat" "$work\resources\core" -Force

Push-Location $work
try {
  if (-not (Test-Path node_modules)) { npm install --no-fund --no-audit; if ($LASTEXITCODE) { throw 'npm install failed' } }
  node node_modules\typescript\bin\tsc; if ($LASTEXITCODE) { throw 'type errors' }
  node --test tests\core.test.ts | Select-String '^. (pass|fail) '; if ($LASTEXITCODE) { throw 'tests failed' }
  node scripts\bundle.mjs; if ($LASTEXITCODE) { throw 'bundle failed' }
  New-Item -ItemType Directory -Force "$src\release" | Out-Null

  if ($Target -eq 'win') {
    node node_modules\electron-builder\cli.js --win --publish never; if ($LASTEXITCODE) { throw 'electron-builder failed' }
    Copy-Item dist-app\SpecialVPN-Setup-*.exe "$src\release" -Force
  }
  if ($Target -eq 'android') {
    & "$work\android\build.ps1"
    Copy-Item "$work\android\app\build\outputs\apk\release\*.apk" "$src\release" -Force
  }
} finally { Pop-Location }
Get-ChildItem "$src\release" | Select-Object Name, @{n = 'MB'; e = { [math]::Round($_.Length / 1MB, 1) } }, LastWriteTime
