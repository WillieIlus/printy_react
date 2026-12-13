#!/usr/bin/env bash
# Restores a backup produced by backup.sh. Verifies the checksum, refuses to run against a
# production configuration, and keeps the previous database as a timestamped file.
set -euo pipefail

SOURCE="${1:-}"
DATA_DIR="${PRINTY_DATA_DIR:-$(pwd)/.data}"
DB_PATH="${PRINTY_DB_PATH:-$DATA_DIR/printy.db}"

if [[ -z "$SOURCE" || ! -f "$SOURCE/printy.db" ]]; then
  echo "Usage: scripts/restore.sh <backup-directory>" >&2
  exit 1
fi
if [[ "${NODE_ENV:-development}" == "production" ]]; then
  echo "Refusing to restore over a production configuration" >&2
  exit 1
fi
if [[ -f "$SOURCE/SHA256SUMS" ]]; then
  (cd "$SOURCE" && shasum -a 256 -c SHA256SUMS)
fi

mkdir -p "$DATA_DIR"
if [[ -f "$DB_PATH" ]]; then
  mv "$DB_PATH" "$DB_PATH.pre-restore.$(date -u +%Y%m%dT%H%M%SZ)"
fi
cp "$SOURCE/printy.db" "$DB_PATH"
if [[ -d "$SOURCE/media" ]]; then
  rm -rf "$DATA_DIR/media"
  cp -a "$SOURCE/media" "$DATA_DIR/media"
fi
echo "Restored $SOURCE into $DATA_DIR"
