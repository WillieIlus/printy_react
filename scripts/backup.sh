#!/usr/bin/env bash
# Thin wrapper: see scripts/backup.mjs for the snapshot logic.
set -euo pipefail
exec node "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/backup.mjs" "${1:-}"
