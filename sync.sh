#!/usr/bin/env bash
# PointWise Sync: automatic status updates for your own loyalty programs and cards, through LoyaltySync and
# BenefitSync. Run `bash start.sh` first, then:
#
#   bash sync.sh setup            pick your programs, turn each one on (you see its terms note and type yes),
#                                 pair this computer, start the runner
#   bash sync.sh help             every command
#
# Programs run either in your own browser on this computer (the default for airlines, hotels and banks: you sign in
# there yourself, or it fills in the saved sign-in you allowed on the Connect page) or headless inside the service. Nothing ever solves a CAPTCHA or skips a
# verification code: the window comes forward and you do it.
# Works with the bash that ships with macOS (3.2). Needs Node.js 20 or newer.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RUNNER="$ROOT/sync-runner"
CLI="$RUNNER/dist/src/cli.js"

die() { printf '\033[1;31m✗\033[0m %s\n' "$*" >&2; exit 1; }
say() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }

command -v node >/dev/null 2>&1 || die "Node.js 20 or newer is needed (https://nodejs.org, or: brew install node)."
major="$(node -p 'process.versions.node.split(".")[0]')"
[ "$major" -ge 20 ] || die "Node.js 20 or newer is needed (this is $(node -v))."
command -v npm >/dev/null 2>&1 || die "npm is needed (it comes with Node.js)."

# build the runner the first time, and again whenever its sources are newer than the build
needs_build=0
if [ ! -f "$CLI" ] || [ ! -d "$RUNNER/node_modules" ]; then
  needs_build=1
elif [ -n "$(find "$RUNNER/src" "$RUNNER/package.json" -newer "$CLI" -print -quit 2>/dev/null)" ]; then
  needs_build=1
fi
if [ "$needs_build" = 1 ]; then
  say "Preparing PointWise Sync (once)"
  ( cd "$RUNNER" && npm ci --no-audit --no-fund --loglevel=error >/dev/null && npx tsc -p tsconfig.json ) || die "Could not build sync-runner (cd sync-runner && npm ci && npx tsc)."
fi

# a browser: your installed Google Chrome, or Playwright's Chromium (downloaded once, about 150 MB)
case "${1:-}" in
  setup|test|teach|runner|enable)
    if [ ! -d "/Applications/Google Chrome.app" ] && [ -z "${PLAYWRIGHT_CHROMIUM_PATH:-}" ]; then
      if ! ( cd "$RUNNER" && node -e "require('fs').accessSync(require('playwright-core').chromium.executablePath())" ) 2>/dev/null; then
        say "Google Chrome is not installed: downloading Playwright's Chromium (once)"
        ( cd "$RUNNER" && npx playwright-core install chromium ) || die "Could not download Chromium. Install Google Chrome, or run: cd sync-runner && npx playwright-core install chromium"
      fi
    fi
    ;;
esac

exec node "$CLI" "$@"
