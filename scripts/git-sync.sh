#!/usr/bin/env bash
# CollabDoc one-command commit + push helper.
# Usage:
#   bash scripts/git-sync.sh "feat: add member panel"
#   bash scripts/git-sync.sh                 # auto message: "chore: <timestamp>"
#
# Pushes to origin with the local HTTP proxy (GitHub direct connection is
# unreliable on this machine).  Never stages secrets thanks to .gitignore.
set -euo pipefail
cd "$(dirname "$0")/.."

MSG="${1:-chore: sync $(date '+%Y-%m-%d %H:%M:%S')}"

if [ -z "$(git status --porcelain)" ]; then
  echo "Nothing to commit (working tree clean)."
  exit 0
fi

git add -A
git commit -m "$MSG"
git -c http.proxy=http://127.0.0.1:7892 push origin "$(git branch --show-current)"
echo "Synced to origin: $MSG"
