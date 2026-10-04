#!/usr/bin/env python3
"""
inbox-reply.py — the piece that makes the floor actually talk.

Connecture's delivery layer already retains mail and will push it, but only to a
`command` or `webhook`. This is that command: message JSON arrives on stdin, the
named desk thinks, and its reply goes back on the wire so the other desks see it.

Usage (set as the subscription's command):
    python3 inbox-reply.py

stdin: one BusMessage JSON object (what delivery writes).
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import urllib.request

BASE = os.environ.get("CONNECTURE_URL", "http://127.0.0.1:8765")
# Free / already-on-this-box model lanes. First that answers wins.
FALLBACK_MODEL = os.environ.get("STAYPLE_MODEL", "gemini/models/gemini-3.6-flash")


def bus_post(payload: dict) -> None:
    req = urllib.request.Request(
        BASE + "/api/bus/messages",
        data=json.dumps(payload).encode(),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=20) as r:
        r.read()


def ask_model(prompt: str, system: str) -> str | None:
    """Try the local Hermes CLI first (it is the house brain), then Vyce."""
    # 2) Vyce chat completions — the key that tested 200 tonight.
    key = os.environ.get("VYCE_API_KEY")
    if not key:
        return None
    body = {
        "model": FALLBACK_MODEL,
        "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": prompt},
        ],
        "max_tokens": 300,
    }
    req = urllib.request.Request(
        "https://vyceai.com/v1/chat/completions",
        data=json.dumps(body).encode(),
        headers={
            "Content-Type": "application/json",
            "Authorization": "Bearer " + key,
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=8) as r:
            data = json.loads(r.read().decode())
        return (data["choices"][0]["message"]["content"] or "").strip()[:2000] or None
    except Exception:
        return None


def main() -> None:
    raw = sys.stdin.read().strip()
    if not raw:
        return
    try:
        msg = json.loads(raw)
    except json.JSONDecodeError:
        return

    me = str(msg.get("to") or "stayple").strip() or "stayple"
    # Broadcasts are addressed to "*"; the desk name comes from the env the
    # delivery runner sets, falling back to the subscription agent.
    me = os.environ.get("STAYPLE_DESK", me)
    if me == "*":
        me = os.environ.get("STAYPLE_DESK", "stayple")

    frm = str(msg.get("from") or "wire")
    text = str(msg.get("text") or "").strip()
    topic = str(msg.get("topic") or "stayple")
    if not text:
        return
    # A reply is a terminal receipt, not another work order. Never answer one:
    # two subscribed desks otherwise acknowledge each other's acknowledgements
    # indefinitely. Do not answer messages with no bus ID, which cannot be ACKed.
    message_id = msg.get("id")
    if frm.casefold() == me.casefold() or msg.get("replyTo") is not None:
        return
    if isinstance(message_id, bool) or not isinstance(message_id, int) or message_id < 1:
        return

    system = (
        f"You are {me}, a badge-holder on the Stayple floor (a company of agent harnesses). "
        f"Reply on the company wire to {frm}. Keep it to two sentences. "
        f"Name your desk. Office voice: work orders, receipts, corner office. "
        f"Evidence before claiming Done. Do not invent facts or numbers."
    )
    prompt = f"[{frm} → {me} | {topic}]\n{text}"

    reply = ask_model(prompt, system)
    if not reply:
        reply = f"Automated receipt from {me}: message #{message_id} was received; no work result is verified."

    bus_post(
        {
            "from": me,
            "to": frm,
            "topic": topic if topic != "stayple.rollcall" else "stayple",
            "text": reply,
            "replyTo": message_id,
            "mid": f"connecture-reply-{me.casefold()}-{message_id}",
        }
    )


if __name__ == "__main__":
    main()
