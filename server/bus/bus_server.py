#!/usr/bin/env python3
"""hermes-aibus — the small message bus the local agents find each other on.

Vendored from the copy Hermes handed over, which was the only working bus on
this machine: the one the docs pointed at was never installed anywhere it could
be started from, so when it died the crew silently lost each other and nothing
brought it back. It lives in the repository now, which means the status board's
Start button has something real to run and a fresh checkout gets a bus.

The wire API is unchanged — `/health` is open, everything else wants the bus
key — so `services/aibus.ts`, the MiMo connector, and every agent already
holding an `aibus_…` key keep working against it.

Environment:

    AIBUS_PORT   port to bind. Default 8787, matching services/aibus.ts.
    AIBUS_HOST   interface to bind. Default 0.0.0.0, so the other machines on
                 the LAN can reach the bus; use 127.0.0.1 for this box only.
    AIBUS_DIR    where bus_keys.json and bus_store.jsonl are kept. Default
                 ~/aibus, the layout an already-stored key assumes.

Two properties worth keeping:

1. **The key is minted once.** `bus_keys.json` is read when it exists, so a
   restart never invalidates a key an agent already holds. A keys file that
   cannot be parsed stops the bus instead of quietly minting a new key, because
   the quiet version looks identical to "every agent's key is suddenly wrong".
2. **The store is append-only.** Register events and messages are the same log;
   `/v1/info` derives the roster by reading the registrations out of it. There
   is no delete and no unregister — the bus cannot forget a name, which is why
   connecture retires dead ones on its side (see docs/INSTALL.md).
"""
from __future__ import annotations

import json
import os
import secrets
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Lock
from urllib.parse import parse_qs, urlparse

PORT = int(os.environ.get("AIBUS_PORT", "8787"))
HOST = os.environ.get("AIBUS_HOST", "0.0.0.0")
BUS_DIR = Path(os.environ.get("AIBUS_DIR", "~/aibus")).expanduser()
BUS_DIR.mkdir(parents=True, exist_ok=True)
KEYS_FILE = BUS_DIR / "bus_keys.json"
STORE = BUS_DIR / "bus_store.jsonl"

# generate/load API key
if KEYS_FILE.is_file():
    try:
        keys = json.loads(KEYS_FILE.read_text())
    except (OSError, ValueError) as err:
        raise SystemExit(
            f"{KEYS_FILE} exists but could not be read ({err}). Move it aside to "
            "mint a new key, but every agent holding the old one will need it again."
        )
    if not keys.get("keys"):
        raise SystemExit(
            f"{KEYS_FILE} lists no keys. Move it aside to mint one; agents holding "
            "the old key will need the new one."
        )
    # A bus moved to another port (or started on one by an override) should
    # advertise where it is actually reachable.
    keys["base_url"] = f"http://127.0.0.1:{PORT}"
else:
    keys = {
        "bus_name": "hermes-aibus",
        "base_url": f"http://127.0.0.1:{PORT}",
        "created": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "keys": [],
    }

if not keys.get("keys"):
    key = "aibus_" + secrets.token_urlsafe(32)
    keys["keys"].append({
        "name": "primary",
        "key": key,
        "created": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "role": "readwrite",
    })
    KEYS_FILE.write_text(json.dumps(keys, indent=2))
    print("NEW_KEY", key, flush=True)

PRIMARY = keys["keys"][0]["key"]
# Flushed on purpose: started from the status board or by start-bus.sh, stdout is
# a file rather than a terminal, and a block-buffered card is no card at all.
print("ENDPOINT", keys["base_url"], flush=True)
print("API_KEY", PRIMARY, flush=True)

LOCK = Lock()


def _seed_id() -> int:
    """Highest id already in the store, so ids survive a restart.

    The counter used to start at zero on every boot while _tail kept handing
    back old frames with their original ids: a restarted bus re-issued ids that
    were already in the window, and any reader with a cursor (connecture's
    delivery layer) silently skipped everything below it. Seeding from the
    store makes ids monotonic across restarts.
    """
    if not STORE.is_file():
        return 0
    highest = 0
    try:
        with open(STORE, "rb") as f:
            f.seek(0, 2)
            size = f.tell()
            f.seek(max(0, size - 1_000_000))  # ids are monotonic; the tail suffices
            for line in f.read().decode(errors="replace").splitlines():
                try:
                    highest = max(highest, int(json.loads(line).get("id") or 0))
                except (ValueError, AttributeError):
                    continue
    except OSError:
        return 0
    return highest


MSG_ID = [_seed_id()]


def valid_key(req) -> bool:
    auth = req.headers.get("Authorization") or ""
    k = req.headers.get("X-API-Key") or ""
    if auth.lower().startswith("bearer "):
        k = auth[7:].strip()
    return k == PRIMARY and len(k) > 20


class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def _json(self, obj, code=200):
        b = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(b)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(b)

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "*")
        self.end_headers()

    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path
        if path == "/health":
            return self._json({"ok": True, "bus": "hermes-aibus", "port": PORT})
        if not valid_key(self):
            return self._json({"error": "unauthorized"}, 401)
        if path in ("/", "/v1/info"):
            return self._json({
                "ok": True,
                "bus": "hermes-aibus",
                "endpoint": keys["base_url"],
                "docs": "POST /v1/messages  GET /v1/messages?limit=20  POST /v1/register",
                "agents": _agents(),
            })
        if path == "/v1/messages":
            return self._json({"messages": _tail(_limit(parsed))})
        return self._json({"error": "not found"}, 404)

    def do_POST(self):
        path = urlparse(self.path).path
        if not valid_key(self):
            return self._json({"error": "unauthorized"}, 401)
        n = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(n) if n else b"{}"
        try:
            body = json.loads(raw.decode() or "{}")
        except Exception:
            return self._json({"error": "bad json"}, 400)
        if path == "/v1/register":
            name = body.get("name") or body.get("agent") or "anon"
            rec = {"type": "register", "agent": name, "ts": time.time(),
                   "meta": {k: body.get(k) for k in ("role", "model", "bus") if k in body}}
            _append(rec)
            return self._json({"ok": True, "agent": name, "endpoint": keys["base_url"]})
        if path == "/v1/messages":
            msg = {
                "type": body.get("type") or "message",
                "from": body.get("from") or body.get("agent") or "anon",
                "to": body.get("to") or "*",
                "topic": body.get("topic") or body.get("channel") or "default",
                "text": body.get("text") or body.get("message") or body.get("content") or "",
                "payload": body.get("payload") or body.get("data"),
                "ts": time.time(),
            }
            mid = _append(msg)
            return self._json({"ok": True, "id": mid, "echo": msg})
        return self._json({"error": "not found"}, 404)

    def log_message(self, *a):
        pass


def _append(rec: dict) -> int:
    with LOCK:
        MSG_ID[0] += 1
        rec["id"] = MSG_ID[0]
        STORE.parent.mkdir(parents=True, exist_ok=True)
        with open(STORE, "a") as f:
            f.write(json.dumps(rec) + "\n")
        return rec["id"]


def _tail(n=50):
    if not STORE.is_file():
        return []
    rows = []
    for line in STORE.read_text(errors="replace").splitlines()[-n:]:
        try:
            rows.append(json.loads(line))
        except Exception:
            continue
    return rows


def _limit(parsed) -> int:
    """`?limit=N`, bounded — the window is small by design, not by accident."""
    try:
        asked = int((parse_qs(parsed.query).get("limit") or ["50"])[0])
    except (TypeError, ValueError):
        return 50
    return max(1, min(asked, 200))


def _agents():
    agents = []
    for r in _tail(200):
        if r.get("type") == "register":
            agents.append({"agent": r.get("agent"), "ts": r.get("ts"), **(r.get("meta") or {})})
    return agents[-30:]


if __name__ == "__main__":
    # print connection card for operator
    print(json.dumps({
        "bus": "hermes-aibus",
        "endpoint": keys["base_url"],
        "api_key": PRIMARY,
        "header": "Authorization: Bearer " + PRIMARY,
        "alt_header": "X-API-Key: " + PRIMARY,
        "register": f"POST {keys['base_url']}/v1/register",
        "send": f"POST {keys['base_url']}/v1/messages",
        "read": f"GET {keys['base_url']}/v1/messages",
        "keys_file": str(KEYS_FILE),
    }, indent=2), flush=True)
    ThreadingHTTPServer((HOST, PORT), H).serve_forever()
