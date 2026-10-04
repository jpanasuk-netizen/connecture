#!/usr/bin/env bash
cd ~/connecture/server || exit 1
echo '== bus-archive exports'; grep -n '^export\|^  [a-z][A-Za-z]*(.*{$\|^  async [a-z]' src/services/bus-archive.ts | head -60
echo; echo '== roster exports'; grep -n '^export' src/services/roster.ts
echo; echo '== system.ts exports'; grep -n '^export' src/services/system.ts
echo; echo '== delivery.json subscriptions (names/channels only)'
python3 - <<'PY'
import json
d = json.load(open('/home/jpanasuk/.connecture/delivery.json'))
for k, v in d['subscriptions'].items():
    st = d['agents'].get(k, {})
    print(f"{k:16} aliases={v.get('aliases')} webhook={'y' if v.get('webhook') else '-'} command={'y' if v.get('command') else '-'} topics={v.get('topics')} broadcasts={v.get('broadcasts')} pending={len(st.get('messages', []))} cursor={st.get('cursor')}")
import re
cmds = {v.get('command') for v in d['subscriptions'].values() if v.get('command')}
print('distinct commands:')
for c in cmds:
    print('  ', re.sub(r'sk-[A-Za-z0-9_-]+', 'sk-REDACTED', c))
PY
echo; echo '== inbox-reply.py (secrets redacted)'
sed -E 's/sk-[A-Za-z0-9_-]+/sk-REDACTED/g; s/aibus_[A-Za-z0-9_-]+/aibus_REDACTED/g' scripts/inbox-reply.py
echo; echo '== stayple.json busNames'
python3 -c "import json;d=json.load(open('/home/jpanasuk/.connecture/stayple.json'));print(json.dumps(d, indent=1)[:1500])"
echo; echo '== bus store stats'
python3 - <<'PY'
import json, collections
rows = [json.loads(l) for l in open('/home/jpanasuk/aibus/bus_store.jsonl') if l.strip()]
print('rows', len(rows), 'max id', max(r.get('id', 0) for r in rows))
print('types', collections.Counter(r.get('type') for r in rows))
print('from', collections.Counter(r.get('from') or r.get('agent') for r in rows).most_common(25))
print('to', collections.Counter(r.get('to') for r in rows).most_common(15))
PY
echo; echo '== which bus_server is pid 548'; ls -l /proc/548/cwd 2>/dev/null; tr '\0' ' ' < /proc/548/cmdline; echo
echo; echo '== lan-forwarder'; cat ~/.connecture/lan-forwarder.py
echo; echo '== node version'; ~/.local/bin/node --version; echo '== client components'; ls client/src/components 2>/dev/null || ls ../client/src/components
