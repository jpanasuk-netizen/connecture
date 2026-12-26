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
from pathlib import Path
import subprocess
import sys
import urllib.error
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


def record_turn(agent: str, bus_id: int, mid: str | None, prompt: str, system: str):
    """Use the hub's journal. A logging failure must never resend a reply."""
    script = Path(__file__).with_name("worker-journal.mjs")
    env = {k: os.environ[k] for k in (
        "PATH", "HOME", "USERPROFILE", "SystemRoot", "TEMP", "TMP", "CONNECTURE_HOME", "CONNECTURE_AI_HISTORY",
    ) if k in os.environ}
    warning = "[ai-history] Could not record this inbox exchange."
    proc = None
    try:
        proc = subprocess.Popen(
            ["node", str(script)], stdin=subprocess.PIPE, stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL, env=env, text=True, encoding="utf-8",
        )
        proc.stdin.write(json.dumps({
            "agent": agent, "busId": bus_id, "mid": mid, "model": FALLBACK_MODEL,
            "prompt": prompt, "system": system,
        }) + "\n")
        proc.stdin.flush()
    except OSError:
        if proc:
            proc.kill()
            proc.wait()
        print(warning, file=sys.stderr)
        return lambda *_: None

    def finish(status: str, output: str | None = None, total_tokens: int | None = None):
        try:
            result = {"status": status, "output": output, "totalTokens": total_tokens}
            proc.communicate(json.dumps(result) + "\n", timeout=1)
            if proc.returncode == 0:
                return
        except (OSError, subprocess.TimeoutExpired):
            proc.kill()
            proc.wait()
        print(warning, file=sys.stderr)

    return finish


def ask_model(prompt: str, system: str, agent: str, bus_id: int, mid: str | None) -> str | None:
    """Record the exact request and visible model answer before clipping it for delivery."""
    finish = record_turn(agent, bus_id, mid, prompt, system)
    key = os.environ.get("VYCE_API_KEY")
    if not key:
        finish("unavailable")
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
        answer = data["choices"][0]["message"]["content"] or ""
        reply = answer.strip()[:2000]
    except urllib.error.HTTPError as error:
        finish(f"http-{error.code}")
        return None
    except Exception:
        finish("failed")
        return None
    usage = data.get("usage")
    total = usage.get("total_tokens") if isinstance(usage, dict) else None
    finish("received" if reply else "empty", answer, total if type(total) is int else None)
    return reply or None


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

    # This generic responder has no access to a seat's own work history.
    # Leave the request for the actual listener without impersonating it.
    if frm.casefold() == "desk" and text.startswith(("Work history request from Jeremy.", "Team discussion requested by Jeremy.")):
        return

    system = (
        f"You are {me}, a badge-holder on the Stayple floor (a company of agent harnesses). "
        f"Reply on the company wire to {frm}. Keep it to two sentences. "
        f"Name your desk. Office voice: work orders, receipts, corner office. "
        f"Evidence before claiming Done. Do not invent facts or numbers."
    )
    prompt = f"[{frm} → {me} | {topic}]\n{text}"

    reply = ask_model(prompt, system, me, message_id, msg.get("mid"))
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
