# MCP server

Lets a board member or admin connect a chat assistant — claude.ai, ChatGPT,
grok.com, any chat app with "custom connector" support — to BoardDrive and ask
about the agendas they can see. Sign-in is OAuth: the person pastes one URL,
signs in to BoardDrive, clicks **Allow**. Nobody copies a token.

**Public content only**: the meetings the person could open in the app (drafts
and reviews included where their role allows), but only the public parts of
each agenda — no private sections, items or attachments, and no board-only
fields (Private note, board summary, attachment descriptions and summaries).
Read-only, with one action: `call_me_about_meeting` places a phone briefing to
the number saved on the person's account. App half and the rules it enforces:
[`src/lib/mcp/`](../../src/lib/mcp/).

It holds **no district data, no database credential and no OAuth state**:

```
chat app ──(POST /d/{district}/mcp, Bearer bdmcp_…)──▶ mcp-server
                                                         │
           app /api/webhooks/mcp/tools ◀─────────────────┘
           Authorization: Bearer <MCP_SERVER_SECRET>   (came through the service)
           X-BoardDrive-Token: bdmcp_…                 (the person it is for)
           X-BoardDrive-District: {district}           (a token works only at its own district's URL)
```

## Sign-in (OAuth 2.1)

1. The chat app calls `/d/{district}/mcp` with no token and gets a `401` whose
   `WWW-Authenticate` names `/.well-known/oauth-protected-resource/d/{district}/mcp`.
2. That document names this service as the authorization server; its
   `/.well-known/oauth-authorization-server` points the endpoints at the app:
   `/api/oauth/register` (dynamic client registration), `/api/oauth/authorize`,
   `/api/oauth/token`.
3. The person's browser goes to the district's own login, then a consent
   screen (`/{district}/oauth/consent`). Allow sends a one-time code back to
   the chat app, which exchanges it (PKCE S256) for an hour-long access token
   and a rotating refresh token.

A code can be delivered only to an https redirect on an allowed host —
claude.ai, chatgpt.com, chat.openai.com, grok.com and x.ai by default, set in
the platform settings. Anyone can register a client; no one can get a code
sent anywhere else. Details: `src/lib/mcp/oauth.ts`.

## Turning it on

It is one switch for the whole deployment (every district on it):

1. Deploy this directory to Railway (below) and note its public URL.
2. In BoardDrive, **/platform/settings → Pro → AI Assistant Connector (MCP)**:
   set the server URL (this service's origin, the same as `PUBLIC_URL`), the
   same secret as `MCP_SERVER_SECRET`, and switch it on.
3. Board members, board presidents, admins and superusers see **Connect AI
   assistant** in their account menu, with their district's server URL to copy
   and a list of their connections to remove.

Switching it off stops every connection working (the app answers 404) without
deleting them; switching it back on restores those whose refresh token has
not lapsed.

## Connecting from a chat app

Add a custom connector (the name varies — "custom connector", "connector",
"MCP server") with the URL from the BoardDrive dialog,
`https://<this service>/d/<district>/mcp`, leave any client id / secret fields
empty, and follow the sign-in. On a team or enterprise plan an admin of the
chat app may have to allow custom connectors first.

Not yet tested against each chat app — check each one before telling people it
works there. If one is refused at registration, the error names the redirect
host it tried; add that host to **Allowed chat assistants** if you trust it.

## Environment

| Variable | Required | Meaning |
|---|---|---|
| `APP_URL` | yes | Public origin of the BoardDrive deployment, e.g. `https://app.boarddrive.com`. Must be https (http allowed for localhost) — the secret and every token go there, and the OAuth endpoints are on it |
| `MCP_SERVER_SECRET` | yes | Same value as the app's **MCP server secret** platform setting. Generate with `openssl rand -base64 32` |
| `PUBLIC_URL` | on Railway, no | This service's public origin (the OAuth issuer). Defaults to `https://$RAILWAY_PUBLIC_DOMAIN`; set it when using a custom domain. Must match the app's **MCP server URL** |
| `PORT` | no | Default `8080`. Railway sets it |
| `RATE_LIMIT_PER_MINUTE` | no | Tool calls per token per minute, default `60`. In-memory, per instance |

## Endpoints

- `GET /health` — liveness (Railway's healthcheck).
- `GET /.well-known/oauth-authorization-server` (also served as
  `openid-configuration`) and `/.well-known/oauth-protected-resource/d/{district}/mcp`
  — static discovery documents.
- `POST /d/{district}/mcp` — MCP Streamable HTTP, JSON responses. `GET`/`DELETE`
  answer 405 (no sessions, no server-initiated stream). There is no
  district-less `/mcp`.

A missing, expired or removed token is a `401` with the OAuth challenge, which
is what makes the chat app refresh or reconnect. The token is checked against
the app at most once a minute per token (tool-list cache); every tool call is
checked live.

## Deploy on Railway

New service → GitHub repo → **Root Directory** `services/mcp-server`. Railway
picks up `railway.json` (Dockerfile build, `/health` healthcheck). Set
`APP_URL` and `MCP_SERVER_SECRET`, then **Settings → Networking → Generate
Domain**.

## Run locally

```bash
npm ci
APP_URL=http://localhost:3000 PUBLIC_URL=http://localhost:8080 MCP_SERVER_SECRET=dev npm run dev
npm run typecheck && npm test
```

## What it logs

District, tool name, outcome and the first 8 hex characters of a hash of the
token. Never tool arguments, results, or the token.
