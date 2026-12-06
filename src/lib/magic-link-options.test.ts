import { describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import {
  MAGIC_LINK_ROSTER_ROLES,
  MAX_MAGIC_LINK_MESSAGE,
  MAX_MAGIC_LINK_SUBJECT,
  parseMagicLinkOptions,
  selectMagicLinkRecipients,
} from "./magic-link-options";

/**
 * The options an administrator can attach to a sign-in email, and who a group
 * send actually reaches.
 *
 * Two properties are worth pinning:
 *
 *  - blank/omitted subject and message come back as null, never as "", because
 *    an empty string handed to the mailer would send a BLANK subject line
 *    rather than falling back to the template;
 *  - the submitted `userIds` only ever REMOVE from the server's own role
 *    query. A checkbox is not authorization: an id the client made up has to
 *    fall out of the intersection, silently, without telling the caller
 *    whether it existed.
 */

describe("parseMagicLinkOptions", () => {
  it("defaults to today's behaviour when nothing is supplied", () => {
    const result = parseMagicLinkOptions({});
    expect(result).toEqual({ ok: true, options: { subject: null, message: null, includeLink: true } });
  });

  it("treats a missing body as an empty one", () => {
    expect(parseMagicLinkOptions(undefined)).toEqual({
      ok: true,
      options: { subject: null, message: null, includeLink: true },
    });
    expect(parseMagicLinkOptions(null).ok).toBe(true);
  });

  it("falls back to the template for a blank or whitespace subject/message", () => {
    const result = parseMagicLinkOptions({ subject: "   ", message: "\n\t " });
    expect(result).toEqual({ ok: true, options: { subject: null, message: null, includeLink: true } });
  });

  it("keeps a supplied subject and message, trimmed", () => {
    const result = parseMagicLinkOptions({ subject: "  Board packet  ", message: "  Line one\nLine two  " });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.options.subject).toBe("Board packet");
    // Interior newlines survive — only the ends are trimmed.
    expect(result.options.message).toBe("Line one\nLine two");
  });

  it("rejects a subject over the limit and accepts one exactly at it", () => {
    const tooLong = parseMagicLinkOptions({ subject: "s".repeat(MAX_MAGIC_LINK_SUBJECT + 1) });
    expect(tooLong.ok).toBe(false);
    if (tooLong.ok) return;
    expect(tooLong.error).toContain(String(MAX_MAGIC_LINK_SUBJECT));

    expect(parseMagicLinkOptions({ subject: "s".repeat(MAX_MAGIC_LINK_SUBJECT) }).ok).toBe(true);
  });

  it("rejects a message over the limit and accepts one exactly at it", () => {
    const tooLong = parseMagicLinkOptions({ message: "m".repeat(MAX_MAGIC_LINK_MESSAGE + 1) });
    expect(tooLong.ok).toBe(false);
    if (tooLong.ok) return;
    expect(tooLong.error).toContain(String(MAX_MAGIC_LINK_MESSAGE));

    expect(parseMagicLinkOptions({ message: "m".repeat(MAX_MAGIC_LINK_MESSAGE) }).ok).toBe(true);
  });

  it("rejects non-text subject/message and a non-boolean includeLink", () => {
    expect(parseMagicLinkOptions({ subject: 42 }).ok).toBe(false);
    expect(parseMagicLinkOptions({ message: { text: "hi" } }).ok).toBe(false);
    expect(parseMagicLinkOptions({ includeLink: "false" }).ok).toBe(false);
  });

  it("carries includeLink through, defaulting to true", () => {
    const off = parseMagicLinkOptions({ includeLink: false });
    expect(off.ok && off.options.includeLink).toBe(false);
    const on = parseMagicLinkOptions({ includeLink: true });
    expect(on.ok && on.options.includeLink).toBe(true);
  });
});

const ELIGIBLE = [
  { userId: "u-president", email: "pres@example.edu", name: "Pat" },
  { userId: "u-member", email: "mem@example.edu", name: "Mo" },
  { userId: "u-super", email: "su@example.edu", name: "Sam" },
];

describe("selectMagicLinkRecipients", () => {
  it("sends to everyone eligible when no list is submitted", () => {
    expect(selectMagicLinkRecipients(ELIGIBLE, undefined)).toEqual({ ok: true, recipients: ELIGIBLE });
    expect(selectMagicLinkRecipients(ELIGIBLE, null)).toEqual({ ok: true, recipients: ELIGIBLE });
  });

  it("narrows to the submitted ids", () => {
    const result = selectMagicLinkRecipients(ELIGIBLE, ["u-member", "u-super"]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.recipients.map((r) => r.userId)).toEqual(["u-member", "u-super"]);
  });

  it("drops ids that are not in the server's own eligible query, silently", () => {
    // The whole point: a STAFF id, a deleted id, or another district's id can
    // be posted, and none of them become a recipient — and none of them produce
    // an error that would confirm whether they exist.
    const result = selectMagicLinkRecipients(ELIGIBLE, [
      "u-member",
      "u-staff-not-eligible",
      "00000000-0000-4000-8000-000000000000",
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.recipients.map((r) => r.userId)).toEqual(["u-member"]);
  });

  it("refuses a selection that is empty after the intersection", () => {
    expect(selectMagicLinkRecipients(ELIGIBLE, [])).toEqual({
      ok: false,
      error: "Select at least one member",
    });
    expect(selectMagicLinkRecipients(ELIGIBLE, ["nobody"])).toEqual({
      ok: false,
      error: "Select at least one member",
    });
  });

  it("refuses a userIds that is not a list of strings", () => {
    expect(selectMagicLinkRecipients(ELIGIBLE, "u-member").ok).toBe(false);
    expect(selectMagicLinkRecipients(ELIGIBLE, [1, 2]).ok).toBe(false);
  });

  it("never invents a recipient the eligible query did not return", () => {
    const requested = ["u-member", "u-ghost"];
    const result = selectMagicLinkRecipients(ELIGIBLE, requested);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    for (const recipient of result.recipients) {
      expect(ELIGIBLE).toContain(recipient);
    }
  });
});

/**
 * Both routes must turn an option failure into a 400 rather than mailing
 * something with an over-long subject. Asserted at the source level — what
 * needs guarding is that the call is PRESENT in each path, the same reasoning
 * as drive-connect-gate.test.ts.
 */
const MAGIC_LINK_ROUTES = [
  "src/app/api/admin/users/[userId]/magic-link/route.ts",
  "src/app/api/admin/users/bulk-magic-link/route.ts",
];

describe("both magic-link routes validate the options", () => {
  it.each(MAGIC_LINK_ROUTES)("%s answers 400 on a bad option", (file) => {
    const source = readFileSync(join(process.cwd(), file), "utf8");
    expect(source).toContain("parseMagicLinkOptions");
    const parse = source.indexOf("parseMagicLinkOptions(body)");
    const refusal = source.indexOf("{ error: parsed.error }, { status: 400 }");
    expect(parse).toBeGreaterThan(-1);
    expect(refusal).toBeGreaterThan(parse);
  });

  it("intersects the client's ids server-side on the group send", () => {
    const source = readFileSync(join(process.cwd(), MAGIC_LINK_ROUTES[1]), "utf8");
    // The eligible role query must be the first argument — the client list can
    // only narrow it.
    expect(source).toContain("selectMagicLinkRecipients(eligible,");
    expect(source).toContain("inArray(users.role, [...MAGIC_LINK_ROSTER_ROLES])");
    expect(source).toContain("ne(users.id, PLATFORM_ADMIN_USER_ID)");
  });

  it("keeps the roster to the three board-facing roles", () => {
    // The route above queries this list, and both roster surfaces (Settings →
    // Users, Login Help in the agenda view) filter by it. Asserted here rather
    // than as route source text so one definition covers all three, and so a
    // fourth role cannot be added to the group send without a test saying so.
    expect([...MAGIC_LINK_ROSTER_ROLES].sort()).toEqual([
      "BOARD_MEMBER",
      "BOARD_PRESIDENT",
      "SUPERUSER",
    ]);
  });

  it("emails prefer AUTH_URL; copied/QR links use the admin's host", () => {
    const single = readFileSync(join(process.cwd(), MAGIC_LINK_ROUTES[0]), "utf8");
    const bulk = readFileSync(join(process.cwd(), MAGIC_LINK_ROUTES[1]), "utf8");
    expect(single).toContain('magicLinkOrigin(request, action === "generate" ? "display" : "email")');
    expect(bulk).toContain('magicLinkOrigin(request, "email")');
  });
});
