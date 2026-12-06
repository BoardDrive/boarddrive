# Email intake Worker

The receiving end of **Email to Agenda**. Design and the reasons behind it:
[`docs/agenda-email-intake.md`](../../docs/agenda-email-intake.md).

Cloudflare Email Routing has no HTTP webhook — mail can be forwarded, dropped, or
handed to a Worker — so this Worker is what turns a message sent to
`agenda+<district>.<token>@<receiving domain>` into a signed POST to the app's
`/api/inbound/email`. It makes no decisions about districts, senders or
sections; the app does.

```
sender ──▶ Cloudflare Email Routing ──▶ this Worker ──(HTTPS, signed)──▶ app /api/inbound/email
                                            │
                                            └─ rejects (bounces to the sender) if the app is unreachable or refuses the signature
```

## Environment

| Name | Kind | Meaning |
|---|---|---|
| `INTAKE_URL` | var (`wrangler.toml`) | The app's endpoint, e.g. `https://app.boarddrive.com/api/inbound/email` |
| `WEBHOOK_SECRET` | secret | Same value as the app's **Worker signing secret** platform setting (`whsec_` + base64) |

## Deploy

```bash
cd services/email-intake
npm ci
# 1. set INTAKE_URL in wrangler.toml
# 2. generate a secret, and put the SAME value in /platform/settings → Email to Agenda (inbound)
echo "whsec_$(openssl rand -base64 32)"
npx wrangler secret put WEBHOOK_SECRET
npx wrangler deploy
```

Then, in the Cloudflare dashboard (Compute → Email Service → Email Routing) for the
receiving domain:

1. **Settings → Subaddressing: on.** Required. District addresses use `+`, and
   only with this on does `agenda+…@` reach an `agenda@` rule.
2. **Routing Rules → Create rule**: pattern `agenda`, action *Send to a Worker*,
   Worker `boarddrive-email-intake`.

## Develop

```bash
npm test            # tsx --test: payload, signing, and the handler
npm run typecheck
npx wrangler tail   # watch a live delivery
```

`fixtures/delivery.json` is the wire contract. The Worker's tests assert it
produces exactly that from `fixtures/superintendent.eml`, and the app's
`src/lib/agenda-intake/payload.test.ts` reads the same file. After a deliberate
change to `src/payload.ts`, refresh it with
`npx tsx src/generate-fixture.ts > fixtures/delivery.json` and read the diff.

`sign.test.ts` and `index.test.ts` import the app's own verifier
(`src/lib/agenda-intake/signature.ts`), which is why this package's tests need the
whole repository checked out.

## Limits

- Messages over **10 MB** are rejected at the Worker (Cloudflare itself allows 25),
  which holds the message and its parsed copy in memory.
- **Attachments: 3 MB of files per email.** The bytes go in the same JSON POST as
  the note, and Vercel refuses a request body over 4.5 MB (base64 adds a third).
  A file that does not fit is still listed with its name and size, so the app can
  say it was too large. What the app then accepts (types, count, board-only) is
  its rule, in `src/lib/agenda-intake/attachment-rules.ts`; `MAX_ATTACHMENT_BYTES`
  in `src/payload.ts` and `MAX_EMAIL_ATTACHMENT_BYTES` there are the same number.
- A Worker on the Free plan may exceed its CPU limit on large or complex messages
  (`EXCEEDED_CPU` in Workers logs); Workers Paid avoids it.
