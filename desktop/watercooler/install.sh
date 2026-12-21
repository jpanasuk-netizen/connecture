#!/usr/bin/env bash
# Runs in the user's Ubuntu distro. The archive has only production files.
set -euo pipefail
umask 077
cd -- "$(dirname -- "$0")"
base="$HOME/.local/share/connecture-watercooler"
target="$base/@BUILD@"
mkdir -p -- "$base"
exec 8>"$base/install.lock"
flock 8
stage=$(mktemp -d "$base/stage.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
# Verify the Linux-side copy so the file cannot change between check and extraction.
cp -- watercooler.tar.gz "$stage/"
cd -- "$stage"
printf '%s  watercooler.tar.gz\n' '@SHA256@' | sha256sum --check --quiet || {
  echo 'The package check failed. Extract the ZIP again.' >&2
  exit 1
}
mkdir runtime
tar -xzf watercooler.tar.gz -C runtime --no-same-owner --no-same-permissions
cd runtime
sha256sum --check --quiet SHA256SUMS
/bin/bash start.sh --check
if [[ -e "$target" ]]; then
  # Reopening the same build is safe. Never replace a modified installation.
  (cd -- "$target" && sha256sum --check --quiet "$stage/runtime/SHA256SUMS")
else
  mv -T -- "$stage/runtime" "$target"
fi
echo 'Connecture is ready in your WSL home folder.'
