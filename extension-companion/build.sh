#!/usr/bin/env bash
# Builds unpacked PointWise Companion bundles:
#   - extension-companion/dist          (Chrome, Edge, Safari Web Extension MV3)
#   - extension-companion/dist-firefox  (Firefox Add-on with sidebar_action & gecko id)
set -euo pipefail
cd "$(dirname "$0")"
TSC="../backend/node_modules/typescript/bin/tsc"
TSNODE="../backend/node_modules/.bin/ts-node"

rm -rf dist dist-firefox
node "$TSNODE" --project ../backend/tsconfig.json --transpile-only scripts/gen-programs.ts > src/programs.generated.ts
node "$TSNODE" --project ../backend/tsconfig.json --transpile-only scripts/gen-issuers.ts > src/issuers.generated.ts
node "$TSNODE" --project ../backend/tsconfig.json --transpile-only scripts/gen-merchants.ts > src/merchants.generated.ts

node "$TSC" -p tsconfig.json
cp manifest.json popup.html panel.html panel.css popup.css cards.css dist/
mkdir -p dist/icons && cp icons/*.png dist/icons/

mkdir -p dist-firefox
cp -R dist/. dist-firefox/
cp manifest.firefox.json dist-firefox/manifest.json

echo "Built extension-companion/dist (Chrome/Edge/Safari) and extension-companion/dist-firefox (Firefox)"
