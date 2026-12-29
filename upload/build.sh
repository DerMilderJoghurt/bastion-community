#!/bin/bash
# Baut beide Programme nach dist/. Braucht Go, go-winres, makefat und zum Versiegeln der Mac-App rcodesign (oder codesign am Mac).
#   go install github.com/tc-hib/go-winres@latest github.com/randall77/makefat@latest
set -euo pipefail
cd "$(dirname "$0")"
export PATH="$PATH:$(go env GOPATH)/bin" CGO_ENABLED=0
version=$(cat VERSION) out=$PWD/dist name="Bastion Community Upload"
rm -rf dist && mkdir dist
build() { GOOS=$1 GOARCH=$2 go build -tags "${TAGS:-}" -trimpath -ldflags "$3" -o "$4" .; }

go-winres make --arch amd64 --product-version "$version" --file-version "$version"
build windows amd64 "-s -w -H windowsgui" "$out/Bastion-Community-Upload.exe"
rm -f rsrc_windows_*.syso

app="$out/mac/$name.app" && mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
build darwin arm64 "-s -w" "$out/arm64" && build darwin amd64 "-s -w" "$out/amd64"
makefat "$app/Contents/MacOS/bastion-community-upload" "$out/arm64" "$out/amd64" && chmod 755 "$app/Contents/MacOS/bastion-community-upload"
sed "s/@VERSION@/$version/" Info.plist > "$app/Contents/Info.plist" && cp icon.icns "$app/Contents/Resources/"
install -m 644 "$(go list -m -f '{{.Dir}}' github.com/ebitengine/purego)/LICENSE" "$app/Contents/Resources/LICENSE-purego.txt"
# Ohne Zertifikat, nur damit macOS die App nicht für beschädigt hält.
if command -v codesign > /dev/null; then codesign --force --sign - "$app"; else rcodesign sign "$app"; fi
(cd "$out/mac" && zip -qry "$out/Bastion-Community-Upload-Mac.zip" "$name.app")
rm -rf "$out/mac" "$out/arm64" "$out/amd64" && ls -l "$out"
