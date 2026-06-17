#!/usr/bin/env bash
# Install the fleet workflows into a target .claude/workflows dir.
# Usage: ./install.sh [target-dir]   (default: ~/.claude/workflows)
set -euo pipefail
DEST="${1:-$HOME/.claude/workflows}"
mkdir -p "$DEST"
cp "$(dirname "$0")"/workflows/*.js "$DEST"/
echo "Installed fleet workflows to $DEST:"
ls -1 "$DEST"/fleet-review.js "$DEST"/plan-audit.js
