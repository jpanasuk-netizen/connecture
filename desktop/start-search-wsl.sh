#!/usr/bin/env bash
# Independent of Docker Desktop, Compose, the old Tabby stack and Windows Ollama.
set -euo pipefail
umask 077
name=connecture-search-wsl-v1
dir="$HOME/.local/share/connecture/search-wsl-v1"
mkdir -p "$dir"
exec 9>"$dir/launch.lock"
flock -w 120 9
unset DOCKER_CONTEXT DOCKER_HOST DOCKER_TLS_VERIFY DOCKER_CERT_PATH
socket=/var/run/docker.sock
if [[ -S "/run/user/$UID/docker.sock" ]]; then socket="/run/user/$UID/docker.sock"; fi
engine=(docker --host "unix://$socket")
if ! "${engine[@]}" info >/dev/null 2>&1; then
  echo 'Ubuntu Docker is not accessible. Check the local daemon and user permissions.' >&2
  exit 1
fi
names=$("${engine[@]}" ps -a --format '{{.Names}}')
if grep -Fxq "$name" <<<"$names"; then
  owner=$("${engine[@]}" inspect --format '{{index .Config.Labels "connecture.search"}}' "$name")
  [[ "$owner" == wsl-v1 ]] || { echo 'Container name in use. Leaving it alone.' >&2; exit 1; }
  "${engine[@]}" start "$name" >/dev/null
else
  mkdir -p "$dir/config"
  if [[ ! -e "$dir/config/settings.yml" ]]; then
    tmp=$(mktemp "$dir/settings.XXXXXX")
    cat >"$tmp" <<YAML
use_default_settings: true
general:
  instance_name: "Connecture Search"
server:
  secret_key: "$(openssl rand -hex 32)"
  bind_address: "0.0.0.0"
  port: 8080
  public_instance: false
  limiter: false
search:
  formats: [html, json]
YAML
    grep -Eq '^  secret_key: "[a-f0-9]{64}"$' "$tmp" || { rm "$tmp"; exit 1; }
    # The private parent keeps this readable only by the owner on the host.
    chmod 755 "$dir/config"
    chmod 644 "$tmp"
    mv "$tmp" "$dir/config/settings.yml"
  fi
  "${engine[@]}" run -d --name "$name" --label connecture.search=wsl-v1 \
    --restart unless-stopped -p 127.0.0.1:18081:8080 \
    -v "$dir/config:/etc/searxng" docker.io/searxng/searxng:latest >/dev/null
fi
for ((n=0;n<30;n++)); do
  if curl -q --noproxy '*' -fsS --max-time 2 http://127.0.0.1:18081/config 2>/dev/null |
    python3 -c 'import json,sys; sys.exit(json.load(sys.stdin).get("instance_name")!="Connecture Search")' 2>/dev/null; then
    echo 'Connecture Search ready in Ubuntu on 127.0.0.1:18081'
    exit 0
  fi
  sleep 2
done
echo "Search unavailable. Inspect Ubuntu Docker logs for $name." >&2
exit 1
