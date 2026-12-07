#!/usr/bin/env bash
# Builds the unpacked PointWise Cards extension into extension-offers/dist (load it from chrome://extensions with
# Developer mode on → Load unpacked).
set -euo pipefail
cd "$(dirname "$0")"
TSC="../backend/node_modules/typescript/bin/tsc"
rm -rf dist
node ../backend/node_modules/.bin/ts-node --project ../backend/tsconfig.json --transpile-only scripts/gen-issuers.ts > src/issuers.generated.ts
node "$TSC" -p tsconfig.json
# the panel styles are the loyalty extension's, plus cards.css
cp manifest.json popup.html panel.html cards.css dist/
cp ../extension/panel.css dist/panel.css
# notification icons (shared with the loyalty extension)
mkdir -p dist/icons && cp ../extension/icons/*.png dist/icons/
echo "Built extension-offers/dist"
