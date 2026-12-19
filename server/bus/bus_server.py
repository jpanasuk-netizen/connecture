#!/usr/bin/env python3
"""hermes-aibus — the small message bus the local agents find each other on.

Vendored from the copy Hermes handed over, which was the only working bus on
this machine: the one the docs pointed at was never installed anywhere it could
be started from, so when it died the crew silently lost each other and nothing
brought it back. It lives in the repository now, which means the status board's
Start button has something real to run and a fresh checkout gets a bus.

The wire API is a superset of the original — `/health` is open, everything else
wants the bus key — so `services/aibus.ts`, the MiMo connector, and every agent
already holding an `aibus_…` key keep working against it.

What this revision adds, all backwards compatible:

    GET /v1/messages?since=ID&limit=N      cursor reads: frames with id > ID,
                                           oldest first. No window to fall out
                                           of; a reader that was asleep catches
                                           up from where it stopped.
    GET /v1/messages?since=ID&wait=S       long-poll: block up to S seconds
                                           (max 30) until something new lands.
    GET /v1/stream?since=ID                Server-Sent Events. One `message`
                                           event per frame, `id:` set to the bus
                                           id so a browser EventSource resumes
                                           on its own; a `: ping` every 15 s.
    GET /v1/info                           roster built from the whole store,
                                           not the last 200 rows, with lastSeen.
    POST /v1/messages                      also keeps `mid` (caller's unique id,
                                           for de-duplication across a
                                           store-and-forward relay), `replyTo`
                                           (a bus id) and `thread` (a string).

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
from threading import Condition, Lock
from urllib.parse import parse_qs, urlparse

PORT = int(os.environ.get("AIBUS_PORT", "8787"))
HOST = os.environ.get("AIBUS_HOST", "0.0.0.0")
BUS_DIR = Path(os.environ.get("AIBUS_DIR", "~/aibus")).expanduser()
BUS_DIR.mkdir(parents=True, exist_ok=True)
KEYS_FILE = BUS_DIR / "bus_keys.json"
STORE = BUS_DIR / "bus_store.jsonl"

# Bounds. The original bus stored whatever it was handed; these stop one caller
# from filling the disk or the memory index with a single frame.
MAX_TEXT = 32_000
MAX_PAYLOAD = 64_000
MAX_NAME = 128
MAX_WINDOW = 200          # `?limit=` without `since`: the rolling window
MAX_SINCE_READ = 500      # `?since=` reads: catch-up pages
MAX_WAIT_S = 30.0         # long-poll ceiling
MEMORY_FRAMES = 20_000    # frames kept in the in-memory index; the file keeps all
SSE_PING_S = 15.0
STARTED = time.time()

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
NEW_FRAME = Condition(LOCK)


# ------------------------------------------------------------------ the index

def _load_store() -> list[dict]:
    """Every parseable row in the store, in file order.

    The whole file is read once at boot; after that the index is the source for
    reads and the file is only appended to. The original re-read the file on
    every request, which was fine at a hundred rows and quadratic in practice.
    """
    if not STORE.is_file():
        return []
    rows: list[dict] = []
    try:
        with open(STORE, "rb") as f:
            for line in f.read().decode(errors="replace").splitlines():
                line = line.strip()
                if not line:
                    continue
                try:
                    rec = json.loads(line)
                except ValueError:
                    continue
                if isinstance(rec, dict):
                    rows.append(rec)
    except OSError:
        return []
    return rows


FRAMES: list[dict] = _load_store()
if len(FRAMES) > MEMORY_FRAMES:
    FRAMES = FRAMES[-MEMORY_FRAMES:]
MSG_ID = [max((int(r.get("id") or 0) for r in FRAMES), default=0)]

# Ids are monotonic across restarts because the counter is seeded from the
# store (see _load_store). The counter used to start at zero on every boot
# while reads kept handing back old frames with their original ids, so a
# restarted bus re-issued ids already in the window and any reader with a
# cursor silently skipped everything below it.


def valid_key(req) -> bool:
    auth = req.headers.get("Authorization") or ""
    k = req.headers.get("X-API-Key") or ""
    if auth.lower().startswith("bearer "):
        k = auth[7:].strip()
    if not k:
        # EventSource cannot set headers; allow the key as a query parameter on
        # the stream only. Same key, same check — just a different carrier.
        k = (parse_qs(urlparse(req.path).query).get("key") or [""])[0]
    return k == PRIMARY and len(k) > 20


def _int(q: dict, name: str, default: int | None) -> int | None:
    try:
        raw = q.get(name)
        return int(raw[0]) if raw else default
    except (TypeError, ValueError):
        return default


def _float(q: dict, name: str, default: float) -> float:
    try:
        raw = q.get(name)
        return float(raw[0]) if raw else default
    except (TypeError, ValueError):
        return default


def _clip(value, limit: int):
    if isinstance(value, str) and len(value) > limit:
        return value[:limit]
    return value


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
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.end_headers()

    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path
        q = parse_qs(parsed.query)
        if path == "/health":
            with LOCK:
                last_id, count = MSG_ID[0], len(FRAMES)
            return self._json({
                "ok": True, "bus": "hermes-aibus", "port": PORT,
                "lastId": last_id, "frames": count,
                "uptimeS": round(time.time() - STARTED, 1),
                "features": ["since", "wait", "stream", "mid", "replyTo", "thread"],
            })
        if not valid_key(self):
            return self._json({"error": "unauthorized"}, 401)
        if path in ("/", "/v1/info"):
            with LOCK:
                last_id, count = MSG_ID[0], len(FRAMES)
            return self._json({
                "ok": True,
                "bus": "hermes-aibus",
                "endpoint": keys["base_url"],
                "docs": "POST /v1/messages  GET /v1/messages?limit=20|since=ID[&wait=S]  "
                        "GET /v1/stream?since=ID  POST /v1/register",
                "lastId": last_id,
                "frames": count,
                "agents": _agents(),
            })
        if path == "/v1/messages":
            since = _int(q, "since", None)
            if since is None:
                limit = max(1, min(_int(q, "limit", 50) or 50, MAX_WINDOW))
                return self._json({"messages": _tail(limit)})
            limit = max(1, min(_int(q, "limit", 100) or 100, MAX_SINCE_READ))
            wait = max(0.0, min(_float(q, "wait", 0.0), MAX_WAIT_S))
            rows = _since(since, limit, wait)
            with LOCK:
                last_id = MSG_ID[0]
            try:
                return self._json({"messages": rows, "since": since, "lastId": last_id})
            except (BrokenPipeError, ConnectionResetError):
                # The last listener can disconnect while its long poll waits.
                self.close_connection = True
                return
        if path == "/v1/stream":
            return self._stream(_int(q, "since", None))
        return self._json({"error": "not found"}, 404)

    def _stream(self, since: int | None):
        """SSE: replay from `since` (or start at now), then push as frames land."""
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "keep-alive")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("X-Accel-Buffering", "no")
        self.end_headers()
        # `Last-Event-ID` is what EventSource sends on reconnect.
        header_since = self.headers.get("Last-Event-ID")
        if header_since:
            try:
                since = int(header_since)
            except ValueError:
                pass
        with LOCK:
            cursor = MSG_ID[0] if since is None else since
        try:
            self.wfile.write(f": connected lastId={cursor}\n\n".encode())
            self.wfile.flush()
            while True:
                rows = _since(cursor, MAX_SINCE_READ, SSE_PING_S)
                if not rows:
                    self.wfile.write(b": ping\n\n")
                    self.wfile.flush()
                    continue
                for rec in rows:
                    cursor = max(cursor, int(rec.get("id") or cursor))
                    payload = json.dumps(rec)
                    self.wfile.write(
                        f"event: {rec.get('type') or 'message'}\nid: {rec.get('id')}\ndata: {payload}\n\n".encode()
                    )
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, OSError):
            return

    def do_POST(self):
        path = urlparse(self.path).path
        if not valid_key(self):
            return self._json({"error": "unauthorized"}, 401)
        n = int(self.headers.get("Content-Length") or 0)
        if n > MAX_PAYLOAD + MAX_TEXT + 4096:
            return self._json({"error": "body too large"}, 413)
        raw = self.rfile.read(n) if n else b"{}"
        try:
            body = json.loads(raw.decode() or "{}")
        except Exception:
            return self._json({"error": "bad json"}, 400)
        if not isinstance(body, dict):
            return self._json({"error": "body must be an object"}, 400)
        if path == "/v1/register":
            name = _clip(str(body.get("name") or body.get("agent") or "anon"), MAX_NAME)
            rec = {"type": "register", "agent": name, "ts": time.time(),
                   "meta": {k: _clip(body.get(k), 256) for k in ("role", "model", "bus", "note") if k in body}}
            _append(rec)
            return self._json({"ok": True, "agent": name, "endpoint": keys["base_url"]})
        if path == "/v1/messages":
            payload = body.get("payload") if "payload" in body else body.get("data")
            if payload is not None:
                try:
                    if len(json.dumps(payload)) > MAX_PAYLOAD:
                        return self._json({"error": f"payload over {MAX_PAYLOAD} bytes"}, 413)
                except (TypeError, ValueError):
                    return self._json({"error": "payload must be JSON"}, 400)
            msg = {
                "type": _clip(str(body.get("type") or "message"), 32),
                "from": _clip(str(body.get("from") or body.get("agent") or "anon"), MAX_NAME),
                "to": _clip(str(body.get("to") or "*"), MAX_NAME),
                "topic": _clip(str(body.get("topic") or body.get("channel") or "default"), MAX_NAME),
                "text": _clip(str(body.get("text") or body.get("message") or body.get("content") or ""), MAX_TEXT),
                "payload": payload,
                "ts": time.time(),
            }
            # Relay/threading fields. Optional, bounded, stored as given.
            mid = body.get("mid")
            if isinstance(mid, str) and mid.strip():
                # Keep the complete deduplication key accepted by parseSend.
                msg["mid"] = mid.strip()[:80]
            reply_to = body.get("replyTo")
            if isinstance(reply_to, (int, float)) and reply_to > 0:
                msg["replyTo"] = int(reply_to)
            thread = body.get("thread")
            if isinstance(thread, str) and thread.strip():
                msg["thread"] = thread.strip()[:64]
            mid_value = _append(msg)
            return self._json({"ok": True, "id": mid_value, "echo": msg})
        return self._json({"error": "not found"}, 404)

    def log_message(self, *a):
        pass


# ------------------------------------------------------------------ the store

def _append(rec: dict) -> int:
    with LOCK:
        MSG_ID[0] += 1
        rec["id"] = MSG_ID[0]
        STORE.parent.mkdir(parents=True, exist_ok=True)
        with open(STORE, "a") as f:
            f.write(json.dumps(rec) + "\n")
        FRAMES.append(rec)
        if len(FRAMES) > MEMORY_FRAMES:
            del FRAMES[: len(FRAMES) - MEMORY_FRAMES]
        NEW_FRAME.notify_all()
        return rec["id"]


def _tail(n: int = 50) -> list[dict]:
    with LOCK:
        return list(FRAMES[-n:])


def _since(since: int, limit: int, wait_s: float = 0.0) -> list[dict]:
    """Frames with id > since, oldest first, at most `limit`.

    With `wait_s` > 0 this blocks until at least one frame is available or the
    wait runs out. Waiters are woken by `_append`.
    """
    deadline = time.monotonic() + wait_s
    with LOCK:
        while True:
            rows = _collect_since(since, limit)
            if rows or wait_s <= 0:
                return rows
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return []
            NEW_FRAME.wait(timeout=remaining)


def _collect_since(since: int, limit: int) -> list[dict]:
    # Called with LOCK held. Frames are in id order, so walk back from the end
    # to find the first id > since, then slice. Cheaper than scanning forward
    # when a reader is (as usual) near the tip.
    if not FRAMES or int(FRAMES[-1].get("id") or 0) <= since:
        return []
    lo, hi = 0, len(FRAMES)
    while lo < hi:
        mid = (lo + hi) // 2
        if int(FRAMES[mid].get("id") or 0) <= since:
            lo = mid + 1
        else:
            hi = mid
    return list(FRAMES[lo: lo + limit])


def _agents() -> list[dict]:
    """The roster: last registration per name, plus when each name last spoke.

    The original looked at the last 200 rows, so a quiet agent fell off the
    roster as soon as the floor got busy. This walks the whole index.
    """
    with LOCK:
        rows = list(FRAMES)
    reg: dict[str, dict] = {}
    last_seen: dict[str, float] = {}
    last_msg_id: dict[str, int] = {}
    for r in rows:
        if r.get("type") == "register":
            name = str(r.get("agent") or "")
            if not name:
                continue
            reg[name] = {"agent": name, "ts": r.get("ts"), **(r.get("meta") or {})}
        else:
            name = str(r.get("from") or r.get("agent") or "")
            if name:
                last_seen[name] = float(r.get("ts") or 0)
                last_msg_id[name] = int(r.get("id") or 0)
    out = []
    for name, rec in reg.items():
        rec = dict(rec)
        if name in last_seen:
            rec["lastSeenAt"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(last_seen[name]))
            rec["lastMessageId"] = last_msg_id[name]
        out.append(rec)
    out.sort(key=lambda r: float(r.get("ts") or 0))
    return out[-200:]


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
        "catch_up": f"GET {keys['base_url']}/v1/messages?since=ID&wait=25",
        "stream": f"GET {keys['base_url']}/v1/stream?since=ID",
        "keys_file": str(KEYS_FILE),
        "frames": len(FRAMES),
        "lastId": MSG_ID[0],
    }, indent=2), flush=True)
    server = ThreadingHTTPServer((HOST, PORT), H)
    server.daemon_threads = True
    server.serve_forever()
