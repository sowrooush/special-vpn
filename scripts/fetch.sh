#!/bin/bash
# usage: fetch.sh outdir ; downloads release assets from the official repos and checks GitHub's published sha256
cd "$1" || exit 1
get(){ # repo regex
 curl -sS -m 40 "https://api.github.com/repos/$1/releases/latest" | python -I -c "
import sys,json,re
r=json.load(sys.stdin)
for a in r['assets']:
  if re.search(r'''$2''',a['name']): print(r['tag_name'],a['name'],a['browser_download_url'],(a.get('digest') or 'none').replace('sha256:',''))" | tr -d '\r' | while read -r tag name url dig; do
   curl -sSL --retry 5 --retry-all-errors -C - -o "$name" "$url"
   h=$(sha256sum "$name" | cut -d' ' -f1); [ "$h" = "$dig" ] && s=OK || s="MISMATCH($dig)"
   echo "$1 $tag $name $(stat -c%s "$name") sha256 $s"
 done; }
get XTLS/Xray-core '^Xray-windows-64\.zip$'
get Chocolate4U/Iran-v2ray-rules '^(geoip|geosite)\.dat$'
get 2dust/AndroidLibXrayLite '^libv2ray\.aar$'
get adoptium/temurin21-binaries 'jdk_x64_windows_hotspot_[^-]*\.zip$'
curl -sSL --retry 5 -C - -o gradle.zip https://services.gradle.org/distributions/gradle-9.9.4-bin.zip
echo "b2e9488498a2495d12f499d55c9a16fc48b1961ef051d384e13276e333de9f9b  gradle.zip" | sha256sum -c
