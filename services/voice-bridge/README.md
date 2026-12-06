# Voice bridge

Carries phone-briefing audio between a Twilio Media Stream and an AI Gateway
realtime session. Design: [`docs/phone-briefings.md`](../../docs/phone-briefings.md).

It is a separate long-running service because a call is a WebSocket held open
for up to 20 minutes, which Vercel functions are not built for. It holds **no
Gateway key and no district data**: for each call the app mints a two-minute,
single-use Gateway credential and serves the session config, and every agenda
lookup goes back through the app.

```
Twilio ──(μ-law audio, WebSocket /twilio)──▶ bridge ──(realtime events)──▶ AI Gateway
                                               │
                                               └─(HTTPS, bridge secret + call token)─▶ app /api/webhooks/voice/{session,tools}
```

## Environment

| Variable | Required | Meaning |
|---|---|---|
| `APP_URL` | yes | Public origin of the BoardDrive app, e.g. `https://app.boarddrive.com` |
| `APP_URLS` | no | Comma-separated extra app origins this bridge may serve, e.g. `https://boarddrive.com`. `APP_URL` is always allowed. Each deployment names itself in the call's stream parameters and the bridge fetches that call's session from it; an origin not listed here is ignored (the default `APP_URL` is used), so the shared secret is never sent to an arbitrary host. All served deployments must have the same **Voice bridge secret** |
| `VOICE_BRIDGE_SECRET` | yes | Same value as the app's **Voice bridge secret** platform setting |
| `PORT` | no | Default `8080` |
| `MAX_CONCURRENT_CALLS` | no | Default `10`. Keep at or below the Vercel team's concurrent realtime-session limit — every district shares it |
| `GATEWAY_AUDIO` | no | `pcmu` (default): pass Twilio's 8 kHz μ-law straight through. `pcm16`: convert to 24 kHz PCM16 if the model rejects μ-law |

## Endpoints

- `GET /health` — liveness.
- `GET /capacity` — `{ available, active, max }`, bearer-authenticated. The app
  calls this before dialing, so nobody is phoned into a full bridge.
- `WS /twilio` — Twilio Media Streams. Twilio cannot authenticate a stream; the
  call token in its `start` message is the capability, and the app honours it
  for one session only.

## Run

```bash
npm ci
APP_URL=http://localhost:3000 VOICE_BRIDGE_SECRET=dev npm run dev
npm run typecheck && npm test
```

Deploy anywhere that runs a container with a public HTTPS/WSS address
(Railway, Fly, Render): `docker build -t voice-bridge .`. Set the app's
**Voice bridge URL** platform setting to its `https://` origin.

`@ai-sdk/gateway` is pinned to an exact version on purpose — Gateway realtime
is in beta and its protocol may change.

## Hold sound

A phone line that goes quiet for a few seconds sounds like a dropped call, so
the bridge fills the gaps itself (`src/hold-sound.ts`, written straight to the
Twilio stream — nothing reaches the model):

- **Opening line.** `assets/greeting.ulaw`, a recorded "Hello, one moment
  please", plays the moment the stream starts, while the session is fetched and
  the model connects. It plays before the bridge knows what the call is for, so
  it must stay generic. When it played, the bridge appends a note to the session
  instructions so the agent does not say hello a second time — the session's
  `greetingNote` when the app sends one (feature-request calls), otherwise the
  briefing note in `src/call.ts`.
  Optional: no file means no line and no note. Record it once with
  `npm run record:greeting` (needs the Gateway key, the app's AI voice name and
  ffmpeg — see `scripts/record-greeting.ts`) and commit it.
- **Pulse.** A soft two-note blip every 1.2 s whenever the agent is busy and
  nobody is talking: starting up, a lookup in flight, or a reply being composed
  after the caller finished. Never while the caller talks, never over the
  agent's speech (it waits for the audio it has sent to finish playing), and
  not while the ball is with the caller. A short beat (500 ms) between turns
  stays silent so ordinary pauses don't blip. It gives up after 30 s.

On a speakerphone the pulse can leak into the caller's mic. It is quiet
(about -16 dBFS) and the caller's speech cuts it, but if you ever see
barge-ins with no one speaking, that is the first place to look.

## What it logs

Stream SID, lifecycle events and error codes. Never audio, transcripts, or
tool arguments.
