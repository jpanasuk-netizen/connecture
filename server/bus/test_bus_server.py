#!/usr/bin/env python3
"""Smoke test for bus_server.py: boots a bus on a scratch port with a scratch
data dir and exercises every endpoint, including cursor reads, long-poll and
SSE. Run: python3 server/bus/test_bus_server.py
"""
from __future__ import annotations

import json
import os
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent


def free_port() -> int:
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


def main() -> int:
    port = free_port()
    tmp = Path(tempfile.mkdtemp(prefix="bus-test-"))
    env = dict(os.environ, AIBUS_PORT=str(port), AIBUS_HOST="127.0.0.1", AIBUS_DIR=str(tmp))
    proc = subprocess.Popen([sys.executable, str(HERE / "bus_server.py")], env=env,
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    base = f"http://127.0.0.1:{port}"
    try:
        for _ in range(50):
            try:
                urllib.request.urlopen(base + "/health", timeout=1).read()
                break
            except Exception:
                time.sleep(0.1)
        else:
            print("bus did not come up"); print(proc.stdout.read()); return 1

        key = json.loads((tmp / "bus_keys.json").read_text())["keys"][0]["key"]
        hdr = {"Authorization": "Bearer " + key, "Content-Type": "application/json"}

        def call(method, path, body=None, headers=hdr, timeout=10):
            data = json.dumps(body).encode() if body is not None else None
            req = urllib.request.Request(base + path, data=data, headers=headers, method=method)
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.status, json.loads(r.read().decode() or "{}")

        failures = []

        def check(cond, label):
            print(("ok   " if cond else "FAIL ") + label)
            if not cond:
                failures.append(label)

        # health is open; everything else needs the key
        st, h = call("GET", "/health", headers={})
        check(st == 200 and h["ok"] and "since" in h["features"], "health open, features advertised")
        try:
            call("GET", "/v1/info", headers={})
            check(False, "info without key rejected")
        except urllib.error.HTTPError as e:
            check(e.code == 401, "info without key rejected (401)")

        # register + roster
        call("POST", "/v1/register", {"name": "alpha", "role": "tester"})
        call("POST", "/v1/register", {"name": "beta", "role": "tester", "model": "x"})
        st, info = call("GET", "/v1/info")
        names = {a["agent"] for a in info["agents"]}
        check({"alpha", "beta"} <= names, "roster lists registrations")

        # post with relay/thread fields
        st, r1 = call("POST", "/v1/messages", {"from": "alpha", "to": "beta", "text": "hello", "mid": "m" * 80, "thread": "t1"})
        check(r1["echo"]["mid"] == "m" * 80, "preserves the hub's full message id for deduplication")
        st, r2 = call("POST", "/v1/messages", {"from": "beta", "to": "alpha", "text": "hi back", "replyTo": r1["id"], "thread": "t1", "mid": "m-2"})
        check(r2["echo"]["replyTo"] == r1["id"] and r2["echo"]["mid"] == "m-2" and r2["echo"]["thread"] == "t1", "mid/replyTo/thread stored")

        # window read (legacy shape)
        st, w = call("GET", "/v1/messages?limit=5")
        check(isinstance(w["messages"], list) and w["messages"][-1]["id"] == r2["id"], "window read, newest last")

        # since read
        st, s = call("GET", f"/v1/messages?since={r1['id']}")
        check([m["id"] for m in s["messages"]] == [r2["id"]] and s["lastId"] == r2["id"], "since read returns only newer frames")
        st, s0 = call("GET", "/v1/messages?since=0&limit=2")
        check(len(s0["messages"]) == 2 and s0["messages"][0]["type"] == "register", "since=0 pages from the start")

        # roster lastSeen
        st, info = call("GET", "/v1/info")
        alpha = next(a for a in info["agents"] if a["agent"] == "alpha")
        check(alpha.get("lastMessageId") == r1["id"], "roster carries lastMessageId")

        # long-poll: a waiter gets woken by a post
        got = {}

        def waiter():
            t0 = time.time()
            st, res = call("GET", f"/v1/messages?since={r2['id']}&wait=10", timeout=15)
            got["rows"] = res["messages"]; got["dt"] = time.time() - t0

        th = threading.Thread(target=waiter); th.start()
        time.sleep(0.5)
        st, r3 = call("POST", "/v1/messages", {"from": "alpha", "text": "wake up"})
        th.join(timeout=12)
        check(got.get("rows") and got["rows"][0]["id"] == r3["id"] and got["dt"] < 5, f"long-poll woke in {got.get('dt', 0):.2f}s")

        # long-poll timeout returns empty
        t0 = time.time()
        st, res = call("GET", f"/v1/messages?since={r3['id']}&wait=1", timeout=5)
        check(res["messages"] == [] and 0.9 <= time.time() - t0 < 3, "long-poll times out empty")

        # SSE stream: replay from since, then live
        req = urllib.request.Request(base + f"/v1/stream?since={r2['id']}&key={key}")
        resp = urllib.request.urlopen(req, timeout=10)
        lines = []
        deadline = time.time() + 8

        def reader():
            while time.time() < deadline:
                line = resp.readline()
                if not line:
                    break
                lines.append(line.decode().rstrip("\n"))
                if sum(1 for l in lines if l.startswith("data:")) >= 2:
                    break

        rt = threading.Thread(target=reader, daemon=True); rt.start()
        time.sleep(0.5)
        st, r4 = call("POST", "/v1/messages", {"from": "beta", "text": "live frame"})
        rt.join(timeout=9)
        datas = [json.loads(l[5:].strip()) for l in lines if l.startswith("data:")]
        ids = [d["id"] for d in datas]
        check(ids == [r3["id"], r4["id"]], f"SSE replayed {r3['id']} then pushed {r4['id']} (got {ids})")
        check(any(l == f"id: {r4['id']}" for l in lines), "SSE sets id: for EventSource resume")
        resp.close()

        # restart: ids survive, roster survives
        proc.terminate(); proc.wait(timeout=5)
        proc = subprocess.Popen([sys.executable, str(HERE / "bus_server.py")], env=env,
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        for _ in range(50):
            try:
                urllib.request.urlopen(base + "/health", timeout=1).read(); break
            except Exception:
                time.sleep(0.1)
        st, h2 = call("GET", "/health", headers={})
        st, r5 = call("POST", "/v1/messages", {"from": "alpha", "text": "after restart"})
        check(h2["lastId"] == r4["id"] and r5["id"] == r4["id"] + 1, "ids monotonic across restart")
        st, info = call("GET", "/v1/info")
        check({"alpha", "beta"} <= {a["agent"] for a in info["agents"]}, "roster survives restart")

        # bounds
        try:
            call("POST", "/v1/messages", {"from": "alpha", "text": "x", "payload": "y" * 70_000})
            check(False, "oversize payload rejected")
        except urllib.error.HTTPError as e:
            check(e.code == 413, "oversize payload rejected (413)")

        print()
        print("FAILURES:", failures if failures else "none")
        return 1 if failures else 0
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()


if __name__ == "__main__":
    sys.exit(main())
