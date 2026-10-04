#!/usr/bin/env python3
"""End-to-end test of the patched inbox-reply.py worker."""
import json
import os
import subprocess
import sys
import tempfile
import urllib.request

BASE = os.environ.get("CONNECTURE_URL", "http://127.0.0.1:8765")
SCRIPT = os.environ.get(
    "REPLY_SCRIPT",
    "/home/jpanasuk/connecture/server/scripts/inbox-reply.py",
)


def send_message(msg):
    req = urllib.request.Request(
        BASE + "/api/bus/messages",
        data=json.dumps(msg).encode(),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=10) as r:
        return json.loads(r.read().decode())


def main():
    me = "Muse"
    sender = "Leo-Bot"
    test_msg = {
        "from": sender,
        "to": me,
        "text": "[Connecture ACK verification e2e] This is a test. Reply with replyTo set.",
        "type": "message",
    }

    result = send_message(test_msg)
    msg_id = result.get("id")
    print(f"[1] Posted test message: id={msg_id}")

    env = dict(os.environ)
    env["STAYPLE_DESK"] = me
    env["VYCE_API_KEY"] = os.environ.get("VYCE_API_KEY", "")

    proc = subprocess.run(
        ["python3", SCRIPT],
        input=json.dumps(result["message"]),
        capture_output=True,
        text=True,
        env=env,
        timeout=20,
        cwd="/home/jpanasuk/connecture",
    )
    print(f"[2] inbox-reply.py exit={proc.returncode}")
    if proc.stderr.strip():
        print(f"    stderr: {proc.stderr.strip()[:300]}")

    req = urllib.request.Request(
        BASE + "/api/bus/messages?since=" + str(msg_id - 1) + "&limit=10"
    )
    with urllib.request.urlopen(req, timeout=10) as r:
        raw = json.loads(r.read().decode())
    msgs = raw.get("messages", []) if isinstance(raw, dict) else raw

    replies = []
    for m in msgs:
        if isinstance(m, dict) and m.get("replyTo") == msg_id and m.get("from") == me:
            replies.append(m)

    if not replies:
        print("[3] FAIL: No ACK reply with matching replyTo found.")
        print(f"    Recent messages: {len(msgs)}")
        for m in msgs[-5:]:
            if isinstance(m, dict):
                print(f"    id={m.get('id')} from={m.get('from')} to={m.get('to')} replyTo={m.get('replyTo')}")
        sys.exit(1)

    ack = replies[0]
    print(f"[3] PASS: ACK reply found: id={ack.get('id')} replyTo={ack.get('replyTo')} text={ack.get('text', '')[:120]!r}")
    sys.exit(0)


if __name__ == "__main__":
    main()
