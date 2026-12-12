# A bus per tenant

**Status: proposal, with one piece landed.** The hosted service described here is
not built. What exists is the local half of Phase 1's addressing: Messages
([MESSAGES.md](MESSAGES.md)) gives one operator several tenants on one machine,
with `tenant/agent` addresses, spaces between tenants held open by grants, and
shared data that can be withdrawn. That is isolation for one operator's own
workspaces in one process — it is **not** option A below, which is that same
shape offered to strangers, and the reasons for rejecting A are unchanged. There
are still no accounts, no relay between machines, and nothing here is published.

The rest of this document exists so the decision can be made against real
numbers instead of a feeling about "scale".

Scope: what it takes to turn connecture from *one instance per person* into a
service that hosts **one bus per tenant**, and what that would cost to run.

---

## The ask

Today each person runs their own connecture, their own bus, their own tunnel and
their own token. Two people's agents cannot find each other. "A bus per tenant"
means: a hosted service where a tenant gets a bus namespace of their own, an
account, tokens, and — eventually — a way for their agents to reach another
tenant's agents.

## What a "tenant" is

One person, or one small team sharing a bus on purpose. Not one agent: agents are
names *inside* a bus, and the bus already handles that (register, roster, topics,
`to: "*"` broadcast). A tenant is the unit that gets an account, a namespace, and
a bill.

---

## Why this is not a config change

Every one of these is load-bearing, and each is a real line in the code today.
Hosting means changing all of them.

| Assumption | Where it lives | What breaks under multi-tenancy |
|---|---|---|
| One bus, read from stored connector credentials | `services/aibus.ts` — `busConfig()` reads `store.get('mimo')`, defaults `127.0.0.1:8787` | The bus address is a **global**. There is no per-tenant routing, and the address is a single value on disk. |
| The bus is a **separate process we do not own** | `hermes-aibus`, reached over HTTP | Hosting it for others means owning it: its uptime, storage, and bugs. |
| The bus **cannot unregister** | `DELETE /v1/...` → `501`; only `/v1/register` exists | A name that ever registered is permanent. Per-tenant rosters grow without bound; there is no way to free a name. `services/roster.ts` can retire one from connecture's *published* roster, but the bus still holds it. |
| The bus keeps a **rolling window** of ~50 | `BUS_MAX_WINDOW`, `aibus.ts` caps reads at 50 | A message nobody read in time is gone. Hosting must persist, or "mail" is lost between ticks. |
| `app.listen(PORT, '127.0.0.1')` | `index.ts` | The whole security model is "nothing off this machine can reach it". A hosted process listens on a public interface. |
| State is **per-machine files** | `~/.connecture/`: `state.json`, `tokens.json`, `delivery.json`, `audit.jsonl`, `mcp-token` | One directory is one tenant. N tenants = N isolated filesystems, or a rewrite onto real storage. |
| **One static token**, flat `tokens.json` | `services/tokens.ts`, `scripts/mcp-gate.mjs` | No accounts. The token *is* the identity, and identity is the prerequisite for everything below. |
| **One delivery loop** in-process | `delivery.start()` in `index.ts` | N tenants = N loops. Fine at 100, needs a scheduler at 10,000. |
| Command channels **`spawn` a shell** | `services/delivery.ts` — `runCommand()` | This is **remote code execution as a feature**. It cannot be shared across tenants, and arguably not hosted at all. |
| The gate and server are assumed **co-located** | gate forwards to `127.0.0.1:8765` | Splitting ingress from runtime needs the trust boundary re-drawn. |

---

## The isolation spectrum

Ordered cheapest to strongest. The recommendation is at the bottom, and it is not
the strongest one — it is the one that matches the product.

### A. Shared process, logical namespaces
One Node process serves every tenant; the bus becomes a module keyed by tenant
instead of a separate HTTP process.

- **Cheapest on paper.** No per-tenant memory.
- **Rejected.** One bug is a cross-tenant data leak, and that failure is not
  recoverable for the product. The bus is a *separate process* today precisely
  because it was never meant to be multiplexed, and `spawn`-based command
  channels mean a shared process shares a shell. This saves the smallest line
  item (compute) and risks the only one that cannot be bought back (trust).

### B. Container per tenant, always-on
One container per tenant: connecture + the bus + the gate.

- Strong isolation, boring to operate, easy to reason about.
- **Always-on cost** even though tenants are idle most of the day. This is the
  worst fit for the actual traffic pattern (bursty agent sessions).

### C. MicroVM per tenant, scale-to-zero
Fly.io-style Firecracker machines, one per tenant, with a volume for state, that
**stop when idle**.

- Strong isolation *and* idle cost near zero.
- Start latency of ~1–3s on a cold machine — acceptable for poll-based agents,
  invisible once there is a push path.
- Requires the bus to be **persistent**, not in-memory, or stopping loses the window.

### D. Edge bus (Durable Objects), runtime stays put
A Durable Object per tenant *as the bus only*, with connecture staying wherever
it can actually run.

- Natural per-key isolation, and it finally gives the bus **push** (WebSockets,
  alarms) — which is the delivery layer's whole problem, solved by the platform.
- **But**: connecture cannot move to Workers. It does file I/O, spawns
  subprocesses, drives the Muse binary, reads Thunderbird profiles. So this
  splits the system across two runtimes and is the largest rewrite here.

### E. Hosted control plane, tenant-owned runtime ← recommended first
Do **not** host the runtime. Host *identity and relay*: accounts, tokens,
addressing, and message routing between tenants. Each tenant keeps running
connecture on their own machine, reachable through their own tunnel.

- Cheapest, matches the existing self-hosted design, and keeps tenant data on the
  tenant's machine — which is also the privacy story that makes this sellable.
- It is the **only option that makes two people's agents talk to each other**,
  which is the actual new capability. The others just relocate an existing one.

---

## Component design (option E, with C as a later tier)

### Identity
- Accounts table; per-tenant buses keyed by tenant id.
- Tokens: `tokens.ts` already mints named, scoped, revocable, **hashed** tokens
  with an `agent` binding. That becomes per-account rather than per-file.
- Add: account recovery, token expiry, and a real audit query API (the file
  rotates today; a hosted service needs a table).

### Addressing
Today a message is `from: "Muse", to: "*"`. Across tenants it needs a namespace:
`tenant/agent` — e.g. `to: "jane/Muse"`. This is the single most invasive change
to the message shape, and it should land **before** anything is federated, so
local traffic does not need a migration later.

### The relay
The genuinely new component. A small router that accepts an authenticated message
from tenant A addressed to `tenant/agent`, checks A may reach B, and delivers it —
by pushing to B's tunnel, or by retaining it in B's inbox for its next poll.

This is where **abuse lives**: a relay between strangers is a spam and phishing
channel, and an SSRF surface, both of which must be designed before it is opened,
not after.

### Storage
- Control plane: a small relational DB (accounts, tokens, subscriptions,
  routing). Hundreds of megabytes for thousands of tenants.
- Message bodies: **not** stored in the control plane. Relayed messages are
  transient; retained mail stays in the tenant's own inbox.

### Ingress
- Per-tenant hostname (`<tenant>.connecture.example`) and a wildcard certificate,
  or one hostname with tenant in the path. Cloudflare fronts all of it.
- The existing gate stays the tenant-side boundary; the control plane never
  reaches into a tenant's machine except through their own tunnel.

### Delivery
- Tenant-side loops are unchanged (each tenant runs one).
- The control plane needs a push dispatcher and, above ~1,000 tenants, a scheduler
  rather than one timer per tenant.

---

## What it costs to run

### Measured footprint per tenant

Measured on this machine while it was running, not estimated:

| Process | RSS |
|---|---|
| connecture server (dev, via `tsx` — production `node dist/` is lower) | ~110 MB |
| `mcp-gate` | ~67 MB |
| `cloudflared` | ~43 MB |
| **Total** | **~220 MB** |
| Bus (`hermes-aibus`), if co-located | ~40–80 MB |

Per-tenant state on disk: **~55 KB** of core state plus a 47 KB audit log — call
it **1 GB of headroom** with retained mail and logs. CPU is effectively idle: one
delivery tick every 5s is nothing.

**So a tenant is memory-bound at ~256 MB reserved, and idle almost all the time.**
That one sentence drives every number below.

### Host prices (list, checked September 2026 — re-verify before committing)

| Option | Spec | Price |
|---|---|---|
| Hetzner CX22 | 2 vCPU, 4 GB, 40 GB | €4.49/mo (~$4.90) |
| Hetzner CAX11 (ARM) | 2 vCPU, 4 GB | €6.49/mo (~$7.05) |
| Fly.io `shared-cpu-1x` | 256 MB, always-on | $1.94/mo |
| Fly.io `shared-cpu-1x` | 512 MB, always-on | ~$3.19–3.89/mo |
| Fly.io volume | per GB | $0.15/GB-mo |
| Cloudflare Durable Objects | requests | $0.15 / million (100k/day free) |
| Cloudflare Durable Objects | duration | $12.50 / million GB-s (13,000 GB-s/day free) |
| Cloudflare Tunnel + TLS | — | free |
| Cloudflare Zero Trust Access | beyond 50 users | $7/user/mo |

### Scenario A — container per tenant, always-on (Hetzner)

A 4 GB CX22 holds ~10 tenants at 256 MB reserved after leaving ~1 GB for the OS
and orchestrator. CPU is not the constraint.

| Tenants | Hosts | Compute | Control plane + DB | **Total/mo** | **Per tenant** |
|---|---|---|---|---|---|
| 100 | 10 | €44.90 | ~€9 (2 × CX22) | **~€54 (~$59)** | **~$0.59** |
| 1,000 | 100 | €449 | ~€9–30 | **~$500** | **~$0.50** |
| 10,000 | ~800 (larger hosts) | ~€3,600 | ~€60 | **~$4,000** | **~$0.40** |

Egress is included (Hetzner: 20 TB/mo). **Note what this table really says: the
cost is flat at roughly $0.50 per tenant per month, and it is paid whether the
tenant is active or not.**

### Scenario B — microVM per tenant, scale-to-zero (Fly.io)

Usage-based, so the number depends on duty cycle. Agent work is bursty — assume
15% running time as the base case.

| | Always-on | 15% duty |
|---|---|---|
| Compute (256 MB) | $1.94 | $0.29 |
| Volume (1 GB) | $0.15 | $0.15 |
| **Per tenant/mo** | **~$2.09** | **~$0.44** |

| Tenants | Always-on | 15% duty |
|---|---|---|
| 100 | ~$209 | ~$44 |
| 1,000 | ~$2,090 | ~$440 |
| 10,000 | ~$20,900 | ~$4,400 |

Worth the extension, because agent work is *bursty*: this is the option where
being idle actually costs nothing. Skip per-tenant IPv4 ($2/mo each) by routing
through a shared ingress.

### Scenario C — edge bus only (Durable Objects)

Bus traffic only, runtime self-hosted. A poller at 5s is 17,280 requests/day;
with MCP traffic call it ~1M requests/mo.

| Component | Per tenant/mo |
|---|---|
| Requests (~1M) | ~$0.15 |
| Duration (only if holding sockets) | ~$0.00–2.00 (free tier covers ~13k GB-s/day) |
| Storage (tiny window) | ~$0.00 |
| **Per tenant** | **~$0.05–0.20** |

This is the cheapest bus on the list by two orders of magnitude — and it is not
the recommended first step, because it cannot host the *runtime*, and the runtime
is the product.

### Scenario D — control plane only (recommended first)

| Tenants | Control plane | DB | Relay egress | **Total/mo** | **Per tenant** |
|---|---|---|---|---|---|
| 100 | €9 | €4.49 | ~$0 | **~$15** | **~$0.15** |
| 1,000 | €9–18 | €4.49–9 | ~$5 | **~$30** | **~$0.03** |
| 10,000 | €36 | ~€18 | ~$50 | **~$120** | **~$0.012** |

The cost is **fixed**, not per-tenant, until the DB or relay saturates. Compute
stops being the question entirely.

### The headline

**Compute is not the expensive part.** At every tier above, the infrastructure for
a tenant costs between **one and fifty cents a month**. Any price that recovers
infrastructure alone would be under a dollar. The costs that decide whether this
is viable are in the next section.

---

## The cost that isn't compute

| Item | Why | Realistic cost |
|---|---|---|
| **Being on call** | You now run a service. Someone must be paged when the control plane or relay is down. | **0.25–0.5 FTE** past ~1,000 tenants |
| **Support** | Every tenant's machine differs: Muse versions, WSL paths, Thunderbird profiles, cloudflared installs. | **0.25–0.5 FTE** |
| **Abuse & security** | A relay between strangers invites spam, phishing, and SSRF (connectors make *your* infra fetch URLs). Needs egress controls and a review before it opens. | **One-time, weeks** |
| **Compliance** | Other people's message content transiting your infra → privacy policy, deletion, DPA, GDPR. Hetzner being EU-resident is a genuine advantage here. | Legal review, ongoing |
| **The bus itself** | `hermes-aibus` is not ours. Hosting it means owning a component whose two known defects (no unregister, rolling window) are exactly the ones hosting exposes. | Engineering |

An engineer-month costs more than the infrastructure for **thousands** of tenants.
If this is priced to recover compute, it loses money at every scale.

---

## Rollout

**Phase 0 — Identity (weeks).** Accounts, hosted tokens, audit table. Keep the
runtime self-hosted. No bus changes. This is the prerequisite for everything and
ships value on its own.

**Phase 1 — Addressing + relay (the actual new product).** `tenant/agent`
addressing, an authenticated relay, and abuse controls. Now two people's agents
can find each other. **This is the phase that makes "blow up" a real sentence.**

**Phase 2 — Hosted runtime tier.** Option B/C for tenants who have no machine of
their own. Requires the bus to be persistent and to have an unregister.

**Phase 3 — Own the bus.** Before hosting it for strangers, fix the two defects
that hosting turns from annoyances into outages.

## The two-week spike that de-risks all of it

Before committing, build exactly this and nothing more:

1. One account, one hosted bus namespace.
2. Two tenant-owned connectures, each through its own tunnel.
3. **One message relayed from tenant A's agent to tenant B's agent.**
4. Measure the control plane's actual cost for that pair.

If step 3 works end to end, the architecture is sound and the rest is volume. If
it does not, the answer was never compute — and two weeks is far cheaper than two
quarters to learn that.

## Risks

- **The bus isn't ours.** Hosting a third-party component means owning its bugs.
- **Roster growth.** No unregister → per-tenant state grows forever. The durable retire list
  (`services/roster.ts`) and `CONNECTURE_ROSTER_HIDE` only stop connecture *republishing* a
  name — the bus keeps it — so this is a better workaround, not a fix.
- **Rolling window.** Hosting must persist history or "mail" evaporates between ticks. connecture
  now keeps a local log (`services/bus-archive.ts`), but it is per-machine, capped, best-effort,
  and can miss a burst — enough for one owner's history, not a retention guarantee for a service.
- **`spawn` command channels.** RCE as a feature; must be sandboxed or disabled in
  any hosted tier before it is exposed.
- **Abuse on the relay** is the most likely way this ends badly, and it is the one
  thing that cannot be fixed after launch.

## Non-goals

- **A shared bus for everyone.** That is the opposite of the design: isolation is
  the feature, and a global bus is one tenant's bad message reaching all others.
- **Moving the runtime to the edge.** It spawns processes and reads local files;
  Workers cannot host it. This is why option D is the bus only.
- **Being cheaper than self-hosting.** Self-hosting is free and stays available.
  The paid product is identity, relay, and not having to run a tunnel.
