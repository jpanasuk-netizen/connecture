#!/usr/bin/env bash
cd ~/connecture/server || exit 1
echo '== src tree'; find src -type f | sort
echo; echo '== line counts'; wc -l src/index.ts src/routes/*.ts src/services/*.ts src/store.ts src/types.ts src/protocol.ts src/registry.ts 2>/dev/null
echo; echo '== systemd units'
for u in connecture-api connecture-bus connecture-client connecture-lan; do echo "--- $u"; cat ~/.config/systemd/user/$u.service; done
echo; echo '== start-bus.sh'; cat scripts/start-bus.sh
echo; echo '== docs/PRODUCTION.md'; cat ../docs/PRODUCTION.md
echo; echo '== .env.example'; cat ../.env.example
echo; echo '== store size'; ls -la ~/.connecture/ 2>/dev/null; ls -la ~/aibus/ 2>/dev/null
