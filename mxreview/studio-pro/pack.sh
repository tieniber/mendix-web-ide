#!/bin/sh
# The extension as two zips, each one folder (MxReview/) to put in an app's extensions folder:
#   mxreview-studio-pro-10.24-11.6.zip  for Studio Pro 10.24 to 11.6 (.NET 8)
#   mxreview-studio-pro-11.7.zip        for Studio Pro 11.7 and later (.NET 10)
# Each carries license.txt (the Marketplace wants it in the .mpk) and mxreview itself
# (MxReview/mxreview/: scripts/build-js.mjs), which the extension runs on the Node.js that comes
# with Studio Pro. Needs npm ci done, and the .NET 10 SDK.
set -e
cd "$(dirname "$0")"
out="${1:-../build}"
mkdir -p "$out"
out="$(cd "$out" && pwd)"
version=$(node -p "require('../package.json').version")
(cd .. && npm run -s build && node scripts/build-js.mjs build/mxreview-js)
dotnet build MxReview.StudioPro.csproj -c Release -v q -nologo -p:Version="$version"
for pair in "net8.0 10.24-11.6" "net10.0 11.7"; do
  set -- $pair
  stage="$(mktemp -d)"
  mkdir "$stage/MxReview"
  cp "bin/Release/$1/MxReview.StudioPro.dll" "bin/Release/$1/manifest.json" "$stage/MxReview/"
  cp ../LICENSE "$stage/MxReview/license.txt"
  cp -R ../build/mxreview-js "$stage/MxReview/mxreview"
  rm -f "$out/mxreview-studio-pro-$2.zip"
  (cd "$stage" && zip -qr "$out/mxreview-studio-pro-$2.zip" MxReview)
  rm -rf "$stage"
  echo "$out/mxreview-studio-pro-$2.zip ($(($(wc -c < "$out/mxreview-studio-pro-$2.zip") / 1024)) KB)"
done
