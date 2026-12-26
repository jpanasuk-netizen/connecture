#!/usr/bin/env bash
# Run as the local service owner. Only explicit, pinned revisions are accepted.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
mode=${1:-}
target=${2:-}
[[ "$mode" == deploy || "$mode" == rollback ]] && [[ "$target" =~ ^[a-f0-9]{40}$ ]] || { echo 'Usage: bash desktop/bridge-release.sh deploy|rollback FULL_SHA'; exit 2; }
root=${CONNECTURE_HOME:-"$HOME/.connecture"}
mkdir -p "$root"
exec 9>"$root/bridge.lock"
flock -n 9 || exit 1
[[ -z $(git status --porcelain) ]] && [[ $(git branch --show-current) == main ]] || { echo 'Need a clean main checkout'; exit 1; }
before=$(git rev-parse HEAD)
if [[ $mode == deploy ]]; then
 git fetch origin main
 [[ $target == "$(git rev-parse origin/main)" ]] && git merge-base --is-ancestor "$before" "$target" || exit 1
else
 [[ $target == "$(cat "$root/bridge-previous")" ]] && git merge-base --is-ancestor "$target" "$before" || exit 1
fi
[[ "$before" != "$target" ]] || { echo 'Already at requested revision'; exit 0; }
git diff --stat "$before" "$target"
read -r -p "Type the full destination revision to approve building and restarting: " answer
[[ "$answer" == "$target" ]] || exit 1
dir=$(mktemp -d "$root/bridge-XXXXXXXX")
echo "$before" > "$dir/before"
echo "$target" > "$dir/target"
echo "Private receipt directory $dir"
stage="$dir/stage"
git worktree add --detach "$stage" "$target"
trap 'git worktree remove --force "$stage" >/dev/null 2>&1 || true' EXIT
(cd "$stage"
 npm ci
 npm run build
 npm test
 if command -v cargo >/dev/null && [[ -f core/Cargo.lock ]]; then
   cargo test --locked --manifest-path core/Cargo.toml
   cargo build --locked --release --manifest-path core/Cargo.toml
 fi
) >"$dir/build.log" 2>&1
[[ -z $(git status --porcelain) && $(git rev-parse HEAD) == "$before" ]] || exit 1
systemctl --user stop connecture-api
trap 'echo "Interrupted, see $dir"; systemctl --user start connecture-api || true' ERR
if [[ -f "$root/messages.db" ]]; then
 python3 - "$root/messages.db" "$dir/messages.db" <<'BACKUP'
import sqlite3, sys
with sqlite3.connect(sys.argv[1]) as source, sqlite3.connect(sys.argv[2]) as dest:
    source.backup(dest)
    if dest.execute("PRAGMA quick_check").fetchone() != ("ok",):
        raise RuntimeError("SQLite backup failed verification")
BACKUP
fi
if [[ -d "$HOME/.config/systemd/user/connecture-api.service.d" ]];then cp -r "$HOME/.config/systemd/user/connecture-api.service.d" "$dir/";fi
echo "$before" > "$root/bridge-previous"
if [[ $mode == deploy ]]; then git merge --ff-only "$target"; else git reset --keep "$target"; fi
npm ci >>"$dir/build.log" 2>&1
npm run build >>"$dir/build.log" 2>&1
if command -v cargo >/dev/null && [[ -f core/Cargo.lock ]];then cargo build --locked --release --manifest-path core/Cargo.toml >>"$dir/build.log" 2>&1;fi
systemctl --user start connecture-api
curl --noproxy '*' -fsS --max-time 5 --retry 8 --retry-connrefused http://127.0.0.1:8765/api/health >"$dir/health.json"
echo "$target healthy" | tee "$dir/result"
