# Production checklist

Connecture is one instance per person. It binds **127.0.0.1 only**. Do not put
it on a public interface without the token gate in front of `/api/mcp` and `/bus`
(see docs/INSTALL.md).

## Ship gate

```bash
npm run ship    # typecheck + full tests + production build
```

Expected: typecheck clean, server 556 tests, client 95 tests, `client/dist/` built.

## Run for real

```bash
cp .env.example .env    # edit as needed
npm run build
npm start               # or: npm run start:prod
```

Health: `GET http://127.0.0.1:8765/api/health` → `{ ok, service, version, store }`

## What is already production-safe

| Control | Where |
|---|---|
| Bind 127.0.0.1 only | `server/src/index.ts` app.listen |
| CORS limited to this host + Vite dev | `server/src/index.ts` |
| Hashed tokens (sha256), named, scoped, revocable | `server/src/services/tokens.ts` |
| Process start/stop never published | `routes/system.ts` (local only; gate cannot reach) |
| Inbox / delivery / tokens never published | gate allowlist is `/api/mcp` + `/bus` only |
| Mail send needs exact confirmation phrase | `services/mailer.ts` |
| Batch size hard cap | `services/mailer.ts` |
| Secrets never committed | `.gitignore` (`.env`, `.env.*`) |
| State outside the repo | `~/.connecture/` |

## What you still do at deploy

1. Mint a named token in the Tokens tab (do not reuse `legacy`).
2. If publishing: run the tunnel gate, then rotate tokens after any share.
3. Keep Thunderbird closed while writing mailing lists (open-profile guard).
4. Re-export MSP schema after a Muse auto-update (`schema/manifest.json` fingerprint).

## Scale ceiling

This is not multi-tenant. See docs/MULTI-TENANCY.md before offering it to anyone else.
