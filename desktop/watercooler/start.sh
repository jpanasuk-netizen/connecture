#!/usr/bin/env bash
# The shortcut also works after the downloaded installer folder is removed.
set -euo pipefail
umask 077
cd -- "$(dirname -- "$0")"
node_bin=''
# WSL launches the shortcut without an interactive shell. Include common
# per-user Node locations even when shell initialization did not run.
for candidate in "$(command -v node || true)" "$HOME/.volta/bin/node" \
    "${NVM_DIR:-$HOME/.nvm}"/versions/node/v*/bin/node \
    "$HOME"/.local/share/fnm/node-versions/*/installation/bin/node; do
  if [[ -x "$candidate" ]] && "$candidate" -e "if(process.platform !== 'linux') process.exit(1); require('node:sqlite')" 2>/dev/null; then
    node_bin="$candidate"
    break
  fi
done
if [[ -z "$node_bin" ]]; then
  echo 'Install Node.js 22.13 or later in Ubuntu with node:sqlite available, then try again.' >&2
  exit 1
fi
export PATH="$(dirname -- "$node_bin"):$PATH"
if [[ "${1:-}" == --check ]]; then
  "$node_bin" -e "require('express');require('cors');require('nodemailer');require('gpt-tokenizer/encoding/o200k_base')"
  exit 0
fi
# Stop a second double-click racing the first one through the port check.
exec 9>../server.lock
mode=start
flock -n 9 || mode=reuse
export CONNECTURE_DESKTOP_KEY=off
export PORT=8765
if "$node_bin" start.mjs "$mode"; then
  exit 0
else
  result=$?
  if [[ -t 0 ]]; then read -r -p "Press Enter to close. " _ || true; fi
  exit "$result"
fi
