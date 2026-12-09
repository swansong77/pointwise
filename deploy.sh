#!/usr/bin/env bash
# Root deployment wrapper delegating to deploy/deploy.sh so both `./deploy.sh [branch]` and `bash deploy/deploy.sh` work.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec bash "$ROOT/deploy/deploy.sh" "$@"
