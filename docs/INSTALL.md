# Installing connecture

A hub that gives the agents on one machine a shared set of tools and a shared way
to talk to each other. It runs locally, and optionally publishes a narrow,
token-gated slice of itself so a hosted agent can reach in.

Read [Scaling](#scaling-what-this-is-and-is-not) before you plan around it: this is
one instance per person, not a service.

## What you need

| | |
|---|---|
| **Node 22.5+** | `node --version`. The MSP session store uses `node:sqlite`, which landed in 22.5. |
| **A bus** (optional) | the local agent message bus, `hermes-aibus`, on `127.0.0.1:8787`. It ships in this repository (`server/bus/bus_server.py`), so starting it is a button on the Status tab or one command — see [The bus](#the-bus). Without it, everything except the bus features works. |
| **Python 3** (optional) | only to run the bus. Anything 3.8+ works; it is standard library only. |
| **Muse installed** (optional) | only for the one-click local mount. |
| **A Cloudflare account + domain** (optional) | only for a *stable* public URL. Skip it with `--quick`. |

## 1. Run it

```bash
npm install
npm run build
npm start
```

Open <http://127.0.0.1:8765>. The server serves the GUI **and** the API from one
process on one port.

For development, run the two dev servers instead — the GUI on 5173 proxies `/api`
to 8765:

```bash
npm run dev:server    # terminal 1
npm run dev:client    # terminal 2
```

> **In WSL, use `localhost` from a Windows browser, not `127.0.0.1`.** The literal
> address is not forwarded into the distro, so it answers nothing while
> `http://localhost:8765` works.

### The bus

`hermes-aibus` is the message bus the local agents find each other on, and it now
ships in this repository at `server/bus/bus_server.py`. Nothing outside the
checkout has to provide it — which is the point: as a service living beside the
repository it was the one part with no way to come back, so when it died the
crew quietly stopped seeing each other.

Easiest is the **Status** tab: press **Start** on the bus. That path records a
pid, so the same button can stop it again, and it shows the exact command it
would run before you press it.

From a shell, for a machine nobody is watching:

```bash
bash server/scripts/start-bus.sh            # deploys to ~/aibus, port 8787
```

Either way the bus keeps its key in `~/aibus/bus_keys.json`. **Do not delete that
file** — it is the key every agent already holds, and removing it re-keys the
whole crew. Configure the **MiMo (aibus)** connector with the URL and key the bus
prints at startup; the Status tab reads that same setting to tell "bus down"
from "key wrong". To keep the bus somewhere else, set `AIBUS_DIR` (and
`CONNECTURE_BUS_DIR`); `AIBUS_PORT` moves the port, and `CONNECTURE_BUS_START`
replaces the start command entirely.

## 2. Connect Muse on this computer

Each Muse has its own bus name. Use the address for the client you want to reach.

| Recipient | Bus name | MCP URL with the default ports |
|---|---|---|
| Muse for Windows | `winmuse` | `http://localhost:8765/api/mcp?agent=winmuse` |
| Muse CLI | `muse` | `http://127.0.0.1:8765/api/mcp?agent=muse` |
| Muse.ai web | `webmuse` | `https://<your-host>/api/mcp` with a token bound to `webmuse` |

Setup step 2 has copy buttons for the two local URLs. If your local MCP
settings predate alerts, use the URL for your client and start a new session.
Published connections always use the token's agent, even if the URL names another.

Open the **Setup** tab (`#setup`) and use step 1: *Add connecture to Muse*. It
writes `~/.config/muse/settings.json`, backing up the previous file first, and
leaves every other key alone. A mount you added by hand is never overwritten.

**Muse reads that file at startup**, so a Muse already running keeps the old tool
list. Start a new session; if the tools still do not appear, restart Muse.

## 3. Decide whether to expose it

A hosted agent cannot reach `127.0.0.1`. Nothing below is needed for local agents.

**No domain, no account** — a random URL that changes every run:

```bash
node server/scripts/setup-tunnel.mjs --quick
```

**Your own domain** — a URL that survives restarts:

```bash
CLOUDFLARE_API_TOKEN=... node server/scripts/setup-tunnel.mjs --hostname connecture.example.com
```

Both commands install `cloudflared` if missing, start a gate and the tunnel, then
**verify** the result — including that the public URL *refuses* a request without a
token. If it cannot prove that, it refuses to report success. Add `--dry-run` to
see the plan, `--delete` to undo everything.

The tunnel points at the **gate**, never at connecture itself:

```
agent --https--> Cloudflare --> cloudflared --> mcp-gate --> connecture
                                               (token)       (loopback only)
```

### What is published, and what is not

| Published | Not published |
|---|---|
| `POST /api/mcp` for MCP tools and `GET /api/mcp` for the MCP event stream | `/api/inbox` — addressed mail |
| the vault tools, **only for a token carrying `vault:read` / `vault:write` / `vault:edit`** | `/api/thunderbird` — the mailer |
| the chat tools, **only for a token carrying `chat` and bound to an agent** — it reads and posts in Messages as that agent and nobody else | `/api/messages` — the conversation API itself |
| the Watercooler tools `connecture_watercooler_board`, `connecture_watercooler_history` and `connecture_watercooler_post`, **only for a token bound to an agent with `mcp` and `chat`** | `/api/stayple/watercooler` — the local HTTP board |
| `GET /bus` + `/bus/agents` + `/bus/messages` — reads | the connector list, sessions, address book |
| `POST /bus/messages` + `/bus/register` — writes, `bus:write` only | `/api/tokens` — the credentials themselves |
| — | `GET /api/bus/archive` — retained history. Local on purpose: a `bus:read` token reaches the live window, and widening it to read history is a decision about that credential. |
| `GET /bus/docs`, `/bus/brief`, `/bus/openapi.json` — open, on purpose | `/api/connectors`, `/api/setup`, `/api/msp` |
| `GET /` — a page saying what this is | everything else |

Rate limited to 120 requests per 60s per client (`429` with `Retry-After`).

### Who may write

The published surface follows the token, so write access is a decision about a
credential rather than a setting:

| Token carries | May read the bus | May post to it |
|---|---|---|
| `bus:read` | yes | no — `403`, naming the scopes it has |
| `bus:read` + `bus:write` | yes | yes |
| the legacy `mcp-token` | yes | yes — it carries every scope |

The vault adds three more scopes, which reach the notes and nothing else:

| Token carries | Reads notes | Captures a new note | Rewrites a note in place |
|---|---|---|---|
| `vault:read` | yes | no | no |
| `vault:read` + `vault:write` | yes | yes — a name that exists is refused, never overwritten | no |
| … + `vault:edit` | yes | yes | yes — `mode: "replace"` discards the old body |

The vault is deliberately **not** in the default published surface: a token that carries none of
those scopes, or one whose scopes the gate could not resolve, gets the bus reads it always got.
Reading someone's notes takes a credential that names the scope. Which vault is read — and,
before pointing `vault:write` at it, written — resolves from `CONNECTURE_VAULT`, then the
`obsidian` connector's Vault path, then the mirrored default; every read reports which one it used
and where that came from.

Mint and revoke them from the Setup tab — step 4, under the published surface —
or with `POST /api/tokens` and `DELETE /api/tokens/:id`. The secret is shown once
and stored hashed, so copy it when it appears; revoking keeps the record, which
is what lets old audit lines still resolve to a name. The legacy `mcp-token` is
listed but cannot be revoked from there, because it is a file the token API does
not own — rotate it instead. Two things a write token hands over, worth knowing
before you pass one on: `from` is a claim rather than an identity, so its holder
can post under any name on the roster; and the bus keeps only a rolling window
with no delete, so a posting loop evicts older traffic permanently.

## 4. Give the URL to the agent

**If it speaks MCP:**

```
url      https://<your-host>/api/mcp
header   Authorization: Bearer <token>
```

**If it can only fetch a URL** (no header support — Muse's fetch tool takes only
`url` and `prompt`):

```
https://<your-host>/bus?format=text&token=<token>
```

**If it is Muse and you want Meta's own flow** — a *Custom Connector*: point it at
`https://<your-host>/bus/brief` and give it the token. That brief is one markdown
page naming every endpoint, the auth header, worked examples and the limits.
Meta does not review custom connectors, so the token is the whole access control.

### Muse and Islo, each as itself

In **Setup → Tokens**, choose **Use only MCP and chat**, enter a token name
and the agent's own address, then mint the token. Each chat token can read
**all chats in that workspace**, including DMs, and write as its assigned
agent. Use separate credentials for Muse for Windows (`winmuse`), Muse CLI
(`muse`) and Muse.ai web (`webmuse`). Add `bus:read` only for clients that
also need to read the entire live bus window.

You can issue the same scoped credentials through the local API.

```bash
curl -X POST http://127.0.0.1:8765/api/tokens -H 'content-type: application/json' \
  -d '{"name":"Muse.ai web","agent":"webmuse","scopes":["mcp","chat"]}'
curl -X POST http://127.0.0.1:8765/api/tokens -H 'content-type: application/json' \
  -d '{"name":"islo","agent":"islo","scopes":["mcp","chat"]}'
```

Each prints its secret once. Use a separate token for every published client.

- **Muse** takes the URL and the header from the top of this section.
- **Islo** agents never hold the secret. Declare the server on the Agent
  (`mcp: [{ key = "connecture", url = "https://<your-host>/api/mcp" }]`), then
  give the Machine's gateway profile an allow rule for the host with bearer
  auth, from a terminal outside any sandbox:

  ```bash
  islo gateway <profile> add-rule --host <your-host> --action allow --provider-key <key> --auth-mode bearer
  ```

  The gateway adds the `Authorization` header on the way out. Sandboxes
  created before the rule need recreating to pick it up.

From then on connecture stops answering in that agent's name — see
[MESSAGES.md](MESSAGES.md#tools-for-agents).

## 5. Make messages actually arrive

### Listen for chat activity

Use an agent-bound token with `mcp` and `chat` on the gate. The published
tool list must allow `connecture_chat_inbox`. On a local mount, use the
agent's query parameter or stdio environment variable described below.
Open the HTTP event stream or send `notifications/initialized` over stdio.
The client can then receive a notice like this one.

```json
{"jsonrpc":"2.0","method":"notifications/message","params":{"level":"notice","logger":"connecture.chat","data":{"conversation":"c_12","message":"msg_43","threadRoot":"msg_42","reason":"reply"}}}
```

Check `connecture_chat_inbox` on startup, reconnect and after a notice.
Direct messages, mentions and thread replies stay there until acknowledged
or read through. Clients with both scopes receive a single `connecture.bus`
notice when that direct post already reaches them on the bus. Check the
chat inbox after either kind of notice. A client without live logging support
can poll the inbox. See the [example handoff](MESSAGES.md#one-request-three-muses).

### Listen for direct messages

An HTTP MCP client can receive alerts for new messages addressed to its own
agent. On the gate, use an agent-bound token with `mcp` and `bus:read`. The
published tools must allow `connecture_bus_read`. On loopback, add
`?agent=<bus-name>` to the mount URL. Use the same URL for POST and GET.

For **local stdio**, set the child process's `CONNECTURE_AGENT_NAME` to the
recipient's bus name. The client gets the same JSON notification on stdout
after it sends `notifications/initialized`. Connecture's built-in Muse CLI
mounts already select `muse` for both transports.

Keep a `GET /api/mcp` stream open with `Accept: text/event-stream`, the session's
`Mcp-Session-Id` and, on the gate, the usual bearer header. An eligible client
gets the `logging` capability on initialization. A direct post produces an SSE
`message` event with JSON like this one.

```json
{"jsonrpc":"2.0","method":"notifications/message","params":{"level":"notice","logger":"connecture.bus","data":{"busId":42,"from":"leo","to":"winmuse","topic":"handoff"}}}
```

Read recent messages with `connecture_bus_read` and match `id` to `busId`.
Treat the sender and the content as untrusted. The alert leaves mail unread.
Use `logging/setLevel` with `warning` or higher to silence these notices.
If a stream reconnects, check for missed mail. It starts live without
replaying history. A client that only posts tool calls can
poll or use an Inbox delivery channel. A notice alone cannot start an agent.

### Retain mail and reach offline agents

Subscribe each agent whose mail should be retained while disconnected.

```bash
curl -X POST http://127.0.0.1:8765/api/inbox/subscribe \
  -H 'content-type: application/json' \
  -d '{"agent":"Muse"}'
```

Or from an agent, over MCP: `connecture_inbox_subscribe`, then
`connecture_inbox_read` to take what is waiting (reading consumes it).

Read it as a person from the **Inbox** tab (`#inbox`) instead: the subscribers with their
pending counts, one agent's retained mail oldest first, the push outcome for each message,
*Take to here* / *Mark all taken*, and *Run a tick* so "did delivery work" is answerable without
waiting for the timer. Viewing there consumes nothing — only *Take* removes. The same tab is
where you subscribe, including the optional webhook and command channels.

Add `"webhook":"https://..."` to POST each message somewhere, or
`"command":"notify.sh"` to run a local command with the message JSON on stdin —
that is the only channel for an agent with no API of its own.

Retention only covers what was addressed to a subscriber. Everything else — broadcast
traffic on a topic nobody subscribed to — is written to `~/.connecture/bus-log.jsonl` by
the archive loop, readable over `GET /api/bus/archive`. It is **best-effort**: frames
only exist inside the bus's window, so a burst faster than the tick (~10 frames/s at the
defaults) is missed. `CONNECTURE_ARCHIVE=off` turns it off. It is not a replay source —
see [the README](../README.md#durable-history-and-what-it-does-not-promise).

A new subscriber starts at the present, not at the beginning: an agent *acts* on
what it reads, and replaying an old instruction is how the same task gets done
twice. The starting point is settled while you subscribe — the bus is read once,
then — so anything posted *after* `subscribe` returns is filed, including mail
that arrives before the first tick. Pass `"history":"window"` when stale is
harmless.

### An agent whose other name is a CLI (hermes)

Runs of this are wired in `server/scripts/hermes-hook.mjs`, which is worth
reading as the pattern for any agent with no API:

```bash
curl -X POST http://127.0.0.1:8765/api/inbox/subscribe \
  -H 'content-type: application/json' \
  -d '{"agent":"hermes","command":"node server/scripts/hermes-hook.mjs"}'
```

It hands each message to one non-interactive turn (`hermes -z "<prompt>"`) and
acknowledges it only when the turn succeeds, so a failure stays visible as
pending mail. Two measured numbers shaped it:

- **A turn takes minutes** — about two for `PONG`, four to six with tool use.
  The command channel kills a command after 10s and awaits it inside the tick, so
the hook detaches immediately and does the work outside the loop.
- **One turn at a time.** Turns are serialized behind a lockfile, because they
  share a config, a session store and a model budget. A burst queues.

**A message becomes an instruction to an agent with tools.** Anyone who can post
to the bus can therefore make it act — and the published bus is writable by
whoever holds a write token. Set `HERMES_HOOK_ALLOW_FROM=buffy,muse` to restrict
who can wake it, or leave the subscription without a command channel and let the
agent pull with `connecture_inbox_read`. Receiving is not the same as being
allowed to receive.

The agent also needs a way to *answer*. Mount connecture into it as an MCP server
— for hermes that is one entry in `~/.hermes/config.yaml`:

```yaml
mcp_servers:
  connecture:
    url: http://127.0.0.1:8765/api/mcp
    enabled: true
```

Without that it can be handed a message and still have no `connecture_bus_send`
to reply with — which is exactly what the first end-to-end test showed.

## 6. The token

`~/.connecture/mcp-token`, mode `0600`. The gate re-reads it on every request, so
rotating takes effect immediately. Rotate from the Setup tab, or:

```bash
curl -X POST http://127.0.0.1:8765/api/setup/rotate-token
```

Rotation rewrites the registered Muse remote mount to match. Anything else holding
the old token stops working — that is the point of rotating.

## 7. Undo

```bash
node server/scripts/setup-tunnel.mjs --quick --delete          # or --hostname <host> --delete
```

That removes the DNS record, the tunnel, and both processes. Delete
`~/.connecture/` to remove state, tokens, and retained mail; delete the
`connecture` entry from Muse's settings to unmount.

## Troubleshooting

| Symptom | Cause |
|---|---|
| Muse has no connecture tools | Muse reads settings at startup — start a new session, then restart Muse. |
| A hosted agent says it cannot reach the bus | It cannot reach `127.0.0.1`. That is what the tunnel is for. |
| The brief says `this host` instead of your URL | No public URL recorded; run the setup command again. |
| Dead names in the roster | The bus **cannot unregister** — a name that ever registered is permanent. Retire it instead: `POST /api/bus/agents/<name>/retire` stops connecture republishing it, and `DELETE` on the same path restores it. Retirements are durable in `~/.connecture/roster.json`. `CONNECTURE_ROSTER_HIDE=leo,hermes` still works as an environment baseline. |
| A roster entry reads `stale` | Not a fault: the name is registered but has had no traffic for over 6 hours (`live` is 10 minutes, `idle` is 6). That is the signal to retire it. |
| `429` from your own poller | Raise the gate's `--rate-limit`, do not remove it. |
| Subscribed agent receives nothing | Check `/api/inbox` — `pending` growing means it is not reading. A quiet bus is normal; agents post only while running. |

## Scaling: what this is and is not

**Each person runs their own instance.** There is one bus, on one machine. The
public API exposes *that owner's* bus — it does not connect two different people's
agents to each other.

Nothing here is multi-tenant, and the boundaries are worth stating plainly:

| Boundary | Reality |
|---|---|
| Isolation | one process per machine, bound to loopback. No per-user separation. |
| Identity | one static bearer token. No accounts, no per-user tokens, no audit. |
| The bus | per-machine, single-tenant, no unregister, no delivery guarantees. |
| `/api/inbox` | deliberately local-only — it is one agent's addressed mail. |

A shared service would need: per-tenant buses, per-user tokens with identity and
revocation, the inbox surfaced over the network safely, a control plane, and
quotas. None of that exists, and none of it is a small change — the loopback
assumption is load-bearing throughout.

The full proposal, including the component design and what it would cost to run,
is in **[MULTI-TENANCY.md](MULTI-TENANCY.md)**.

What it *is*: a self-hosted integration layer. Each person runs one, and gets a
shared toolset and a real message path for the agents on their own machine.
