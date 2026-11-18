# mcp-guarded-tools

How to let an AI act through MCP tools without letting it act carelessly.

A small, dependency-free reference of the design I use for MCP servers that sit in front of real business data (CRM, dispatch, messaging). Node 20+, `node:test`, 12 tests.

```bash
npm test
```

## The six rules

1. **Read-first.** Read tools work by default. Write tools are behind a kill switch that starts **off**.
2. **The tenant comes from the token, never from arguments.** Whatever tenant the model puts in a tool call is dropped. Identity is the authenticated principal.
3. **Every write is two steps.** Call 1 previews the real, server-resolved effect and mints a short-lived token. Call 2 echoes the token. Nothing runs without a matching token.
4. **Tokens are bound and single-use.** Bound to tool + target + a hash of the resolved payload + tenant, 120 s TTL, and each token carries a nonce claimed by one atomic insert. Replays and concurrent replays lose.
5. **Everything is audited**, including refusals: who, which tool, outcome.
6. **Unconfigured means refused.** No secret, no principal, unknown tool: the answer is no.

## What the confirm token is, and is not

It is an **intent-integrity gate**: it stops replays and payload drift, and it makes the model show you the real effect before acting. It is **not** a human-in-the-loop gate. The client that echoes the token may be the model itself. If an action needs a human decision (money, irreversible external effects), add an approval step outside the token (see `whatsapp-safe-send`, where a person approves the draft).

## Details worth stealing

- **Length-prefixed, type-tagged payload hash.** Joining parts with a delimiter lets a value containing the delimiter forge a boundary, so a token minted for one payload confirms another. Each part is encoded as `<type>:<byteLength>:<bytes>`. `1` and `"1"`, `null` and `undefined` hash differently. Tests cover it.
- **Hash the resolved payload, not the client's echo.** Re-derive targets from server state before hashing.
- **Why a nonce.** Without it the token is deterministic, and two legitimate identical previews in the same second would collide and the second real action would be false-rejected.
- **Pure-database writes** consume the token inside the same transaction as the effect (exactly once; rollback un-consumes). **Irreversible external effects** (a phone call, a sent message) consume in a short transaction that commits *before* the effect: at-most-once, the safe side for something no rollback can undo.

## Files

- `src/confirm.mjs` token minting, verification, single-use claim, payload hash
- `src/server.mjs` the guarded registry: principal, tiers, kill switch, audit
- `sql/confirm_tokens.sql` the claim table for PostgreSQL
- `test/guarded.test.mjs` the behavior above, as tests

License: All rights reserved. Published to read and evaluate; see LICENSE.
