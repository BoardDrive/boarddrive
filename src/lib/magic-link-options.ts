/**
 * Options an administrator may attach to an admin-initiated sign-in email.
 *
 * Both entry points — `/api/admin/users/[userId]/magic-link` (one person) and
 * `/api/admin/users/bulk-magic-link` (the board) — accept the same three, so
 * the parsing lives here rather than being hand-rolled twice and drifting:
 *
 *  - `subject`  replaces the template default outright (never prepended to it)
 *  - `message`  plain text rendered above the button; not persisted anywhere
 *  - `includeLink` false means NO verification token is minted at all — an
 *    unsent token is a live credential, so "don't show the link" and "don't
 *    create one" have to be the same decision.
 *
 * Blank/whitespace/omitted subject and message fall back to the template, so a
 * caller that sends neither gets exactly the email this app sent before these
 * options existed.
 */

import type { Role } from "@/lib/types";

/**
 * Who an admin-initiated sign-in email may be addressed to.
 *
 * The bulk route intersects its own role query with whatever ids the client
 * sends, so this is a convenience for the surfaces that draw the roster —
 * Settings → Users, and Login Help in the agenda view — not the boundary.
 * It lives here so a third surface cannot invent a fourth list.
 */
export const MAGIC_LINK_ROSTER_ROLES: readonly Role[] = [
  "SUPERUSER",
  "BOARD_PRESIDENT",
  "BOARD_MEMBER",
];

export const MAX_MAGIC_LINK_SUBJECT = 150;
export const MAX_MAGIC_LINK_MESSAGE = 1000;

export interface MagicLinkOptions {
  /** null when the caller wants the template default. Never a blank string. */
  subject: string | null;
  /** null when there is nothing to render. Never a blank string. */
  message: string | null;
  includeLink: boolean;
}

export type MagicLinkOptionsResult =
  | { ok: true; options: MagicLinkOptions }
  | { ok: false; error: string };

function readOptionalString(
  value: unknown,
  label: string,
  max: number
): { ok: true; value: string | null } | { ok: false; error: string } {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (typeof value !== "string") return { ok: false, error: `${label} must be text` };
  if (value.length > max) {
    return { ok: false, error: `${label} must be ${max} characters or fewer` };
  }
  const trimmed = value.trim();
  return { ok: true, value: trimmed.length > 0 ? trimmed : null };
}

/** Validate the option fields of a magic-link request body. */
export function parseMagicLinkOptions(body: unknown): MagicLinkOptionsResult {
  const raw = (body ?? {}) as Record<string, unknown>;

  const subject = readOptionalString(raw.subject, "Subject", MAX_MAGIC_LINK_SUBJECT);
  if (!subject.ok) return { ok: false, error: subject.error };

  const message = readOptionalString(raw.message, "Message", MAX_MAGIC_LINK_MESSAGE);
  if (!message.ok) return { ok: false, error: message.error };

  const includeLinkRaw = raw.includeLink;
  if (includeLinkRaw !== undefined && includeLinkRaw !== null && typeof includeLinkRaw !== "boolean") {
    return { ok: false, error: "includeLink must be true or false" };
  }

  return {
    ok: true,
    options: {
      subject: subject.value,
      message: message.value,
      // Absent means today's behaviour: mint and send a link.
      includeLink: includeLinkRaw === undefined || includeLinkRaw === null ? true : includeLinkRaw,
    },
  };
}

export type MagicLinkRecipientResult<T> =
  | { ok: true; recipients: T[] }
  | { ok: false; error: string };

/**
 * Narrow the district's own eligible-member query by the ids the client
 * checked.
 *
 * The direction matters: `eligible` is what the server's role query returned,
 * and the submitted ids only ever REMOVE from it. A checkbox is not
 * authorization, so an id that isn't in `eligible` is silently dropped rather
 * than errored — the caller learns nothing about who exists from the response.
 * Omitting the list keeps the original behaviour (everyone eligible).
 */
export function selectMagicLinkRecipients<T extends { userId: string }>(
  eligible: T[],
  requested: unknown
): MagicLinkRecipientResult<T> {
  if (requested === undefined || requested === null) return { ok: true, recipients: eligible };
  if (!Array.isArray(requested) || requested.some((id) => typeof id !== "string")) {
    return { ok: false, error: "userIds must be an array of user ids" };
  }
  const wanted = new Set(requested as string[]);
  const recipients = eligible.filter((row) => wanted.has(row.userId));
  if (recipients.length === 0) return { ok: false, error: "Select at least one member" };
  return { ok: true, recipients };
}
