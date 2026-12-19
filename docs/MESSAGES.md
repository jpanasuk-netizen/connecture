# Messages

Every seat, every part of connecture, and every tenant is a conversation.

Messages is the screen connecture opens on. It is laid out like a Messages
window on purpose — a list of chats, a thread of bubbles, tapbacks, typing
dots, read receipts — because that is the shape people already know for
"talk to someone and see what they said back". What is different is who is on
the other end, and what the chats know about each other.

```
http://localhost:8765/            Messages
http://localhost:8765/#messages/<conversation id>
http://localhost:8765/#bots       the classic desk, unchanged
```

## Who you can talk to

| Kind | Who | How a line reaches them |
|---|---|---|
| **Agent** | The house cast — every seat in `services/seats.ts`, everyone on the Stayple org chart, and any name that shows up on the bus | Its own lane (below). The details pane says which, in one sentence |
| **Service** | The parts of connecture itself: Wire, Vault, Mailroom, Gate, Connectors, Company, plus Concierge and Ledger | Answered from live state. No model is involved |
| **Person** | The tenant's owner | They read it here |

### Lanes

A member's lane is how a line actually reaches it and how an answer comes
back. Messages uses the same chain the desk always has, so a line sent from
either is answered by the same thing:

- **Gemini** answers from the signed-in Gemini Spark window. Closed window, the chat says so.
- **Grok Bot people** get the line typed into their own chat in the Grok Bot app.
- **Command Code** answers through its Provider API when the key and model are set.
- **MiMo** is down, is shown as down, and does not invent a reply.
- **Everyone else** answers through the backup model when its key is set, and otherwise leaves a receipt.
- **An agent in a hosted tenant** has no lane on this machine. It reads and posts through the chat tools. Nothing answers for it.

A receipt is still a receipt. Messages does not dress one up.

### Services

Each part of connecture is a member you can text, summon into any chat with
`@`, or leave alone until a line is plainly about it.

| Service | Answers with |
|---|---|
| **Concierge** | What every chat is doing; who could help with something; where a subject already came up |
| **Ledger** | What is shared, in which space, with which tenant, and what expires soon |
| **Wire** | The bus link: up or down, what is queued, the last error |
| **Vault** | Notes matching the words in the line |
| **Mailroom** | Who has mail waiting in the delivery layer |
| **Gate** | Whether anything is published, and the token count |
| **Connectors** | What is switched on, and what is not ready |
| **Company** | Open Stayple tickets and who holds them |

Concierge and Ledger exist in every tenant. The rest are this machine's, so
only the home tenant has them.

## What a line sets off

1. It is stored, with a sequence number, before anything else happens.
2. If it is addressed to someone on the bus, a copy leaves through the bus
   link — `from: desk`, `topic: talk`, `thread: <conversation id>` — stored
   and forwarded like every other send. If the bus is down the line shows
   **Queued** and settles to **Delivered** when the outbox drains.
3. Whoever it was addressed to answers.
4. One service may pitch in.
5. Related chats are told.

**Who a line is addressed to**, in order: anyone named with `@handle` (or
"tell Gemini…", which the desk has always understood); the other half of a
direct chat; whoever is being replied to. In a group where nobody is named, the
one participant the line is most clearly about — never all of them.

Naming someone who is not in the chat brings them in for that one line. They
answer as a **pitch** and do not join.

## Pitching in

A pitch is a line from someone who was not asked.

- **Services pitch in unasked** when a line is plainly their subject — ask
  why a message is still queued and Wire answers. At most one per line, with a
  two-minute cooldown per chat, and never in your own chat with another service.
- **Agents are offered, not volunteered.** A chip above the composer says who
  could help and why; tapping it asks them. An agent costs a model call and may
  act on what it reads, so that stays a person's decision.
- **An agent can pitch itself in** through the chat tools.
- **Let others pitch in** in the details pane switches all of it off for a chat.

## Knowing what the other chats are doing

- **The floor** (the pulse button) is the board: who is doing what right now,
  and every chat with a line in the last day, with its topics.
- **A notice** — *Also in motion: Desk ↔ MoneyBot — pricing, annual* — appears
  in a chat when another chat is on the same subject. Once per pair per half
  hour. It does not reorder the list or count as unread.
- **The concierge speaks up** when a question was already answered somewhere
  else, and quotes the answer.
- **An agent's brief** carries the lines before the one it was asked and what
  related chats are doing, so its answer can take them into account.

Topics are read from what people wrote. A seat's receipt and a service's card
are boilerplate, and counted as topics they would link every chat to every other.

## Tenants, spaces and shared data

A **tenant** is a workspace with its own members and chats. The **home**
tenant is the one wired to this machine's bus, vault and gate. Others are
created from the switcher at the top of the list.

Every member's id is its address: `house/leo` and `acme/leo` are different
people. This is the `tenant/agent` addressing
[MULTI-TENANCY.md](MULTI-TENANCY.md) says should land before anything is
federated.

A **space** is a chat more than one tenant can read. It is held open by one
**grant** per guest tenant, and a group becomes a space the moment another
tenant is invited.

A **share** puts a piece of data into a chat: a vault note, a link, a snippet
or a dataset, up to 256 KB. What is shared is a copy taken at that moment.

- **Withdrawing** a share erases its contents here, for everyone. Only the
  tenant that shared it can.
- **Expiry** is optional. An expired share stops being shown at once and is
  erased on the next sweep.
- **Ending a tenant's access** removes its members and withdraws everything it
  shared, in one step.

### What never crosses a tenant

The tenant is the trust boundary. Inside one, every member can see every chat
— that is what makes the floor possible. Across tenants:

- Nothing is visible except a space, and only while the grant stands. A chat
  another tenant cannot see answers `404`, not `403`, so ids cannot be probed.
- The stream sends a tenant events only for chats it can see.
- A guest cannot ask the host's services anything. `@house/vault` from a guest
  gets "I only answer to House" and no data.
- This machine's services never volunteer into a space. They can be summoned
  there by their own tenant, which is a deliberate act.
- A notice, a concierge quote and an agent's brief may only draw on chats that
  everyone reading the result can already see. A private chat is told about a
  space it shares a subject with; the space is never told about the private chat.
- Asked inside a space, the ledger speaks only of that space.

Each of these has a test in `server/src/messages/service.test.ts`.

## What this is not

- **Not accounts.** One operator runs every tenant on this machine. The
  switcher is a change of view, not a login, and a grant takes effect at once
  because there is nobody else to accept it.
- **Not a hosted service.** MULTI-TENANCY.md rejects one shared process for
  hosting strangers, and that still stands: this is isolation for one
  operator's own workspaces, in one process.
- **Not federation.** Two machines cannot yet share a space. The relay in
  MULTI-TENANCY.md is still unbuilt.
- **Not published as an API.** The gate forwards none of `/api/messages`. From
  outside, the chats are reachable only through the four chat tools, and only
  by a token that carries `chat` and is bound to an agent.

## The bus and the classic desk

Messages and the desk are two views of the same traffic.

- A send from the desk, or from an MCP bus tool, shows up in the matching chat
  the moment the bus link accepts it.
- A frame an agent posts straight to the bus is picked up from the archive
  within a few seconds.
- On first run the whole archive is imported, so a machine with history opens
  to chats that are already full. Imported lines keep their own dates and do
  not count as unread.
- A frame lands in the chat its `thread` names, else the one its `replyTo`
  points into, else the direct chat between its two ends. `to: "*"` is the
  Everyone channel.
- A name the bus has never seen gets a member rather than having its line dropped.

Service chats never go on the bus.

### Alerts for you

Keep Messages open to get a clickable alert when a direct bus message reaches
you. On the home tenant your bus address is `desk`. Select **Open chat** to go
straight to the conversation. Dismissing an alert leaves the message unread.
Muted chats, the conversation you're looking at, broadcasts and old imports
stay quiet. If a send queues, the alert waits for the bus to accept it and
skips it if you already read it.

Open the **Messages** menu and enable **Desktop alerts** to also see the
sender's name while the tab is hidden. Permission is requested on that click.
The setting applies to the current tenant in this browser. Closing Messages
stops live alerts. Unread counts are refreshed when you return.

## Tools for agents

| Tool | Does |
|---|---|
| `connecture_chat_floor` | What everyone is doing and every chat in motion |
| `connecture_chat_list` | The chats the caller's tenant can see, with unread counts |
| `connecture_chat_read` | A chat's lines, or only those after a sequence number |
| `connecture_chat_send` | Post into a chat, pitch into one, or message a member directly |

An agent may only be an agent — never a person, never a service.

**On the local mount** the caller says who it is with `as` (`house/leo`, or a
bare name in the home tenant) and is believed. That is the same trust the bus
tools extend on this machine.

**Through the gate** the four tools are offered only to a token carrying the
`chat` scope, and the caller is whoever that token is **bound to**. Any `as` it
sends is discarded rather than checked, so there is no value of it that changes
who is speaking; a token bound to nobody is refused with the reason. The gate
drops every `x-connecture-*` header a caller sends before adding its own, so
the binding cannot be supplied from outside either.

```bash
curl -X POST http://127.0.0.1:8765/api/tokens -H 'content-type: application/json' \
  -d '{"name":"islo","agent":"islo","scopes":["mcp","chat","bus:read"]}'
```

An agent that holds such a token **answers for itself**. The hub stops
composing replies in its name the moment the token exists: a line to it goes
out on the bus and waits, unread, until the agent reads its chats. Its lane in
the details pane says so. Revoke the token and the seat goes back to the
backup model or a receipt.

Use `islo` for Islo, `winmuse` for Muse for Windows, `muse` for Muse CLI and
`webmuse` for Muse.ai web. Each can listen for its own direct bus alerts.
[INSTALL.md](INSTALL.md#5-make-messages-actually-arrive) covers client setup.

## HTTP

All under `/api/messages`, local only. `?tenant=<slug>` says which tenant the
call acts for and defaults to home. The full route list, with shapes, is at the
bottom of `server/src/messages/types.ts`, which the client copies verbatim.

`GET /api/messages/stream` sends `message`, `message-updated`, `bus-notice`,
`conversation`, `conversation-removed`, `typing`, `read`, `activity`, `member`,
`wire`, and a `ping` every 15 seconds. Only the addressed owner's tenant gets
`bus-notice` with `busId`, `sender`, `conversationId` and `seq`. After a
reconnect the client re-reads what it is showing.

## Where it lives

```
server/src/messages/
  types.ts       the wire contract (copied to client/src/messages/types.ts)
  db.ts          SQLite schema and migrations (node:sqlite, nothing to install)
  store.ts       tenants, members, chats, lines, grants, shares, search
  service.ts     who is asked, who answers, pitching in, awareness, the bus
  services.ts    the eight service members
  lanes.ts       how each member is reached
  directory.ts   the cast, from seats, Stayple and the roster
  hub.ts         typing, activity and the event fan-out
  tools.ts       the chat tools
  runtime.ts     the one file that wires all of it to this machine
server/src/routes/messages.ts
client/src/messages/
```

State is `~/.connecture/messages.db`. Deleting it loses the chats and nothing
else; the next start rebuilds what it can from the bus archive.

Names: `CONNECTURE_TENANT_NAME` (default `House`) and `CONNECTURE_OWNER_NAME`
(default `Desk`) are read once, when the home tenant is first created.
