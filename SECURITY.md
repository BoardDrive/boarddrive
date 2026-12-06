# Security policy

BoardDrive holds school board agendas, closed-session material and the names of
staff and students, so we take reports seriously and answer them quickly.

## Reporting a vulnerability

**Please do not open a public issue.** Use GitHub's private reporting instead:
on this repository, open **Security → Report a vulnerability**. Only the
maintainers can read it.

Include what you found, how to reproduce it, and what an attacker could reach
(another district's data, closed-session content, an account, the server).
A proof of concept is welcome; please test only against an installation you
run yourself, never a district's live site.

What to expect:

- an acknowledgement within 3 business days;
- an assessment, and a fix timeline for anything confirmed, within 10 business
  days;
- credit in the release notes once a fix ships, if you would like it.

## Supported versions

Fixes go into the latest release only. If you run your own copy, keep it
current: merge new releases into your repository (GitHub **Sync fork**) and
Vercel redeploys it.

## Scope

In scope: this repository's code, including the services under `services/`.

Out of scope: the security of a district's own Vercel, Neon, Google or email
accounts, and findings that need an administrator's password or a compromised
device.
