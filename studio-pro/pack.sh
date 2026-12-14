#!/bin/sh
# The extension as two zips, each one folder (MxReview/) to put in an app's extensions folder:
#   mxreview-studio-pro-10.18-11.6.zip  for Studio Pro 10.18 to 11.6 (.NET 8)
#   mxreview-studio-pro-11.7.zip        for Studio Pro 11.7 and later (.NET 10)
set -e
cd "$(dirname "$0")"
out="${1:-../build}"
mkdir -p "$out"
out="$(cd "$out" && pwd)"
version=$(node -p "require('../package.json').version")
dotnet build MxReview.StudioPro.csproj -c Release -v q -nologo -p:Version="$version"
for pair in "net8.0 10.18-11.6" "net10.0 11.7"; do
  set -- $pair
  stage="$(mktemp -d)"
  mkdir "$stage/MxReview"
  cp "bin/Release/$1/MxReview.StudioPro.dll" "bin/Release/$1/manifest.json" "$stage/MxReview/"
  rm -f "$out/mxreview-studio-pro-$2.zip"
  (cd "$stage" && zip -qr "$out/mxreview-studio-pro-$2.zip" MxReview)
  rm -rf "$stage"
  echo "$out/mxreview-studio-pro-$2.zip"
done
