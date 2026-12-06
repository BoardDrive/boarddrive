# BoardDrive

Board meeting agendas, minutes and board packets for school districts. Build
and publish agendas, attach documents, keep minutes, and give board members
and the public one clear place to see what is on the table.

This repository is the version of BoardDrive a district runs for itself, on
its own Vercel and Neon accounts. You don't need to know how to program to
install it.

**[Install it for your district →](docs/install-on-vercel.md)** (about 20 minutes; email can be added later)

## What it does

- **Agendas.** Drag-and-drop sections and items, consent agendas, reusable
  templates, and rich text.
- **Publishing.** A public agenda page and PDF. Publishing locks the parts that
  make up public notice, while supporting documents stay editable.
- **Closed session.** Private sections, items and attachments. Board members
  see them; the public never does.
- **Attachments.** Upload files, or link them from Google Drive. Filenames that
  name a person are scrubbed before they are stored.
- **Minutes.** Write them in the app, or upload a finished document. Includes
  roll call and vote tracking.
- **Board packet.** One PDF with the agenda and every attachment.
- **People and roles.** Superuser, administrator, staff, board president, board
  member and reader. Sign in with a password, an emailed link or Google.
- **Your district's look.** Logo and colors.

**Optional AI tools,** for districts that turn them on: drafting minutes from a
recording, summaries for the board, attachment descriptions, agenda review, a
policy library you can ask questions of, and an audio briefing. Every call goes
through the Vercel AI Gateway with zero data retention, and personal
information is redacted first. Most tools leave closed-session content out; a
few superuser-only review tools can include it. Nothing runs until you add an
AI Gateway key (`AI_GATEWAY_API_KEY`); then choose which tools are on in
Settings (some, such as file descriptions, start on).

## Where your data lives

Everything is in your own accounts:

- the database and uploaded files are in one Neon project;
- the site runs on your Vercel team;
- email goes out through your own Resend account or Google Workspace.

No district data is sent to us. A Neon restore rolls back the database and the
files together.

## Updating

Your copy updates itself with an **Update BoardDrive** GitHub action, which
you add once after installing: the Deploy button cannot copy workflow files.
Sign in as a superuser and use **Turn on automatic updates** on the dashboard
(it opens GitHub with the file filled in; you click Commit), or copy
[`.github/workflows/update-boarddrive.yml`](.github/workflows/update-boarddrive.yml)
into the same path in your repository (**Add file → Create new file**).

It then runs every Monday, or open **Actions → Update BoardDrive → Run
workflow** to update now. It replaces your copy's files with the latest release
and pushes one commit; Vercel redeploys, and database changes apply during that
build. Superusers see a notice on the dashboard when a newer release is out.

## For developers

Next.js (App Router), React, TypeScript, Drizzle ORM on PostgreSQL (Neon),
Auth.js, Tailwind and shadcn/ui. Each district has its own database.

```bash
npm install
npm run test     # vitest
npm run lint
npx tsc --noEmit
```

A local database needs Postgres with **pgvector**. The `pgvector/pgvector:pg17`
image works; stock `postgres:17` does not. Copy `.env.example` to `.env.local`
and fill in its required values, then:

```bash
npm run db:migrate:control
npm run db:seed        # creates a district called "board"
npm run dev            # http://localhost:3000/board
```

See [CONTRIBUTING.md](CONTRIBUTING.md) before sending a pull request.

## Security

Please report vulnerabilities privately. See [SECURITY.md](SECURITY.md).

## License

BoardDrive is released under the [Functional Source License, Version 1.1,
ALv2 Future License](LICENSE.md) (FSL-1.1-ALv2).

- **Districts may run it.** You may use, change and host BoardDrive for your
  own district, or set it up for a district as a contractor.
- **Selling it is not permitted.** Offering BoardDrive, or a substitute for it,
  to others as a commercial product or service is a "Competing Use" and is not
  licensed.
- **Each release becomes Apache 2.0 two years after it is published.**

"BoardDrive" is a trademark of Efficient Schools Group LLC. A modified copy
must not be offered under that name.

Copyright Efficient Schools Group LLC.
