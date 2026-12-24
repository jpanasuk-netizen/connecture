#!/usr/bin/env bash
# Exercise the shortcut's Ubuntu script without touching Docker or making network requests.
set -euo pipefail
HOME=$(mktemp -d)
export HOME
trap 'rm -rf "$HOME"' EXIT
export PATH="$HOME:$PATH"
cat >"$HOME/docker" <<'DOCKER'
#!/usr/bin/env bash
set -eu
[[ "$1" == --host && "$2" == unix://* ]]
shift 2
case "$1" in
 info) exit 0 ;;
 ps) if [[ -f "$HOME/created" ]]; then echo connecture-search-wsl-v1; fi ;;
 run) [[ "$*" == *127.0.0.1:18081:8080* && "$*" == *docker.io/searxng/searxng:latest* ]]
      [[ ! -f "$HOME/created" ]]; touch "$HOME/created" ;;
 inspect) echo "${OWNER:-wsl-v1}" ;;
 start) [[ "$2" == connecture-search-wsl-v1 ]]; touch "$HOME/reused" ;;
 *) exit 2 ;;
esac
DOCKER
cat >"$HOME/curl" <<'CURL'
#!/bin/bash
echo '{"instance_name":"Connecture Search"}'
CURL
chmod +x "$HOME/docker" "$HOME/curl"
script="$(dirname "$0")/start-search-wsl.sh"
bash "$script"
config="$HOME/.local/share/connecture/search-wsl-v1/config/settings.yml"
grep -Fq 'formats: [html, json]' "$config"
cp "$config" "$HOME/original"
bash "$script"
test -f "$HOME/reused"
cmp "$config" "$HOME/original"
if OWNER=other bash "$script"; then exit 1; fi
echo 'Creation, reuse and collision checks passed'
