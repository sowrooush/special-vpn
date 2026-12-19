# Builds the signed APKs. Called by scripts\build.ps1 -Target android, from the work folder.
# Needs access to dl.google.com (Android SDK and the Android Gradle plugin).
$ErrorActionPreference = 'Stop'
$tools = "$env:USERPROFILE\.spicialvpn-tools"
$sdk = "$tools\android-sdk"
$env:JAVA_HOME = (Get-ChildItem "$tools\jdk" -Directory | Select-Object -First 1).FullName
$env:ANDROID_HOME = $sdk
$env:GRADLE_USER_HOME = "$tools\gradle-home"

if (-not (Test-Path "$sdk\cmdline-tools\latest")) {
  $zip = "$tools\dl\cmdline-tools.zip"
  curl.exe -fSL --retry 5 -o $zip https://dl.google.com/android/repository/commandlinetools-win-13114758_latest.zip
  if ($LASTEXITCODE) { throw 'Android SDK download failed. Google blocks some VPN exits: switch to another server and try again.' }
  New-Item -ItemType Directory -Force "$sdk\cmdline-tools" | Out-Null
  Expand-Archive $zip "$sdk\cmdline-tools" -Force
  Rename-Item "$sdk\cmdline-tools\cmdline-tools" latest
}
if (-not (Test-Path "$sdk\platforms\android-36")) {
  (1..20 | ForEach-Object { 'y' }) | & "$sdk\cmdline-tools\latest\bin\sdkmanager.bat" 'platforms;android-36' 'build-tools;36.0.0' 'platform-tools'
  if ($LASTEXITCODE) { throw 'sdkmanager failed' }
}

# One signing key for all versions: Android only installs an update signed with the same key.
$keys = "$tools\keystore"
if (-not (Test-Path "$keys\release.jks")) {
  New-Item -ItemType Directory -Force $keys | Out-Null
  $bytes = New-Object byte[] 24
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $password = [BitConverter]::ToString($bytes) -replace '-'
  & "$env:JAVA_HOME\bin\keytool.exe" -genkeypair -keystore "$keys\release.jks" -alias release -keyalg RSA -keysize 3072 -validity 12000 -storepass $password -keypass $password -dname 'CN=Special VPN'
  if ($LASTEXITCODE) { throw 'keytool failed' }
  [IO.File]::WriteAllText("$keys\keystore.properties", "password=$password`n")
}

$app = "$PSScriptRoot\app"
New-Item -ItemType Directory -Force "$app\libs", "$app\src\main\assets" | Out-Null
Copy-Item "$tools\dl\libv2ray.aar" "$app\libs" -Force
Copy-Item "$tools\geo\geosite.dat", "$tools\geo\geoip.dat" "$app\src\main\assets" -Force
robocopy "$PSScriptRoot\..\dist\ui" "$app\src\main\assets\ui" /MIR /NFL /NDL /NJH /NJS /NP | Out-Null
if ($LASTEXITCODE -ge 8) { throw 'copy failed' }

$gradle = (Get-ChildItem "$tools\gradle" -Directory | Select-Object -First 1).FullName
& "$gradle\bin\gradle.bat" -p $PSScriptRoot assembleRelease --no-daemon --console=plain
if ($LASTEXITCODE) { throw 'gradle failed' }
