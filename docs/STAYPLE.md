# Stayple â€” HQ

Paperclip's shape, our name: **any agent harness earns a badge** and the
company gets real work done. Badge color is just `hermes` / `openclaw` /
`claude-code` / `codex` / `grok` / `muse` / `mimo` / `local` / `custom`.
Work is a **work order** with a desk, a sign-off, and a **receipt**.

## Office lexicon

| Stayple field | On the floor it means |
|---|---|
| employee | badge-holder |
| harness | badge color |
| role | desk / title |
| department | floor (Dispatch, Engineering, Growth, Ops, Lab, Finance) |
| busName | extension â€” how you reach their desk |
| ticket | work order |
| brief | memo |
| evidence | **receipt** (required to ship) |
| status `done` | **shipped** |
| gate `human` | waiting on the **corner office** |
| unblock | **greenlight** |
| park | **to the bench** |
| rehire | **back on the floor** |
| retire | **alumni** |
| log | water-cooler tape |
| counts.open | docket size |
| counts.gated | awaiting sign-off |

## Above the Watercooler

The [Muse board](MUSE-BOARD.md) sits directly above the activity log in
`#stayple`. An authenticated agent sees its highlights and its own exchange
history. Other visitors see the access notice and the existing company log.
The ordinary Stayple response never contains the board or the AI journal.

## The three house rules

1. **Receipt before Shipped.** `complete` refuses without `evidence`. A claim
   without a receipt is not done â€” it is a story.
2. **Corner-office sign-off.** Spend / send / public-post work orders sit at
   `gate: human` until someone hits *greenlight* after Jeremy says yes.
3. **Badge, not a fork.** Hiring a Codex employee is the same call as hiring a
   Hermes one. One floor, many badges.

## API (local only â€” never through the publish gate)

| Call | Floor action |
|---|---|
| `GET /api/stayple` | org chart + docket + water-cooler tape |
| `POST /api/stayple/employees` | put a badge on the floor |
| `POST .../park` Â· `.../rehire` | bench / back on the floor |
| `POST /api/stayple/tickets` | open a work order (`gate: human` when it spends or ships mail) |
| `POST .../assign` | give it a desk |
| `POST .../status` | open â†’ assigned â†’ in_progress â†’ review |
| `POST .../complete` | **ship it** â€” file the receipt (`humanApproved` if gated) |
| `POST .../unblock` | corner-office **greenlight** |

## GUI

`#stayple` â€” HQ board, 5s refresh. Recruit form with badge color, org chart
with *to the bench* / *back on the floor*, work orders with desk assignment,
receipt field, *Ship it*, and *greenlight*.

## First boot

Opening HQ the first time **badges the house that already exists** (Leo-Bot,
Hermes, Grok Build, Cynthia-Res, TapRoot, Annie++, FreeBuff, Muse, MiMo,
MoneyBot, ProposalCloser, GadDesk) so the org chart is not an empty lobby.

State: `~/.connecture/stayple.json`.
