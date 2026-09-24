#!/usr/bin/env bash
# Put the bus that ships with connecture where the crew expects it, start it,
# and print the connection card an agent needs.
#
# This is the shell path, for a machine where nobody is watching the status
# board: it deploys server/bus/bus_server.py to ${AIBUS_DIR:-$HOME/aibus},
# restarts the bus there, and registers this host. The board's Start button does
# the same job without the copy step, and is the one that records a pid so it can
# stop the bus again — prefer it while you are at the keyboard.
#
#   AIBUS_DIR   where the bus lives (default ~/aibus)
#   AIBUS_PORT  port to bind (default 8787)
#   CONNECTURE_PYTHON  interpreter to use (default python3)
set -u

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
src="$here/../bus/bus_server.py"
dest="${AIBUS_DIR:-$HOME/aibus}"
port="${AIBUS_PORT:-8787}"
python="${CONNECTURE_PYTHON:-python3}"

if [ ! -f "$src" ]; then
  echo "no bus to deploy at $src" >&2
  exit 1
fi

mkdir -p "$dest"
cp -f "$src" "$dest/bus_server.py"
"$python" -m py_compile "$dest/bus_server.py" || exit 1

# Only the bus in this directory: a bus started by hand elsewhere, or by the
# status board, is not ours to kill from here.
pkill -f "$dest/bus_server.py" 2>/dev/null || true
sleep 1

cd "$dest"
AIBUS_PORT="$port" setsid nohup "$python" "$dest/bus_server.py" > "$dest/bus.out" 2>&1 < /dev/null &
sleep 2

echo "=== bus.out ==="
cat "$dest/bus.out"
echo "=== health ==="
curl -sS --max-time 5 "http://127.0.0.1:$port/health" || true
echo
key="$("$python" -c "import json,sys;print(json.load(open(sys.argv[1]))['keys'][0]['key'])" "$dest/bus_keys.json")"
echo "=== register this host ==="
curl -sS --max-time 5 -X POST -H "Authorization: Bearer $key" -H 'Content-Type: application/json' \
  -d '{"name":"connecture","role":"hub"}' "http://127.0.0.1:$port/v1/register" || true
echo
echo "AIBUS_DIR=$dest  (keys: $dest/bus_keys.json — do not delete it, it is what every agent holds)"
