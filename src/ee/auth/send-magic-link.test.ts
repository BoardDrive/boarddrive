import { describe, expect, it, vi, beforeEach } from "vitest";

/**
 * What the admin sign-in email contains, and — the part that matters — when a
 * verification token is written at all.
 *
 * `includeLink: false` must not mint one. A token nobody was sent is still a
 * live credential sitting in verification_tokens for 24 hours: anyone who can
 * read the table, or guess, holds a sign-in for that address. So "leave the
 * link out of the email" and "create no token" have to be the same decision,
 * which is why this asserts on the INSERT rather than on the rendered body.
 */

const insertValues = vi.fn();
const insert = vi.fn(() => ({ values: insertValues }));
vi.mock("@/lib/db/tenant-db", () => ({
  getTenantDb: async () => ({ insert }),
}));

vi.mock("@/lib/settings", () => ({
  getTenantSetting: async () => null,
}));

interface SentEmail {
  to: string;
  subject: string;
  text: string;
  html: string;
}
const emailsSend = vi.fn(async (_payload: SentEmail) => {});
vi.mock("@/lib/email/send", () => ({
  getEmailConfig: async () => ({ provider: "resend", from: "board@example.edu", apiKey: "re_test" }),
  sendEmail: emailsSend,
}));

const { generateAdminMagicLink, sendAdminMagicLink } = await import("./send-magic-link");

const BASE = {
  email: "Member@example.edu",
  userName: "Mo Member",
  districtName: "Westfield CUSD",
  tenantSlug: "westfield",
};

beforeEach(() => {
  vi.clearAllMocks();
  process.env.AUTH_SECRET = "test-secret";
  process.env.AUTH_URL = "https://boards.example.edu";
});

/** The single email handed to sendEmail. */
function lastSend(): SentEmail {
  expect(emailsSend).toHaveBeenCalledTimes(1);
  return emailsSend.mock.calls[0][0];
}

describe("includeLink: false mints no token", () => {
  it("writes nothing to verification_tokens", async () => {
    await sendAdminMagicLink({ ...BASE, includeLink: false });
    expect(insert).not.toHaveBeenCalled();
    expect(insertValues).not.toHaveBeenCalled();
  });

  it("still mints one on the default path", async () => {
    await sendAdminMagicLink(BASE);
    expect(insertValues).toHaveBeenCalledTimes(1);
    const row = insertValues.mock.calls[0][0] as { identifier: string; token: string; expires: Date };
    expect(row.identifier).toBe("member@example.edu");
    // What is stored is the HASH, never the token that was mailed.
    expect(lastSend().text).not.toContain(row.token);
  });

  it("points the button at the district login page instead", async () => {
    await sendAdminMagicLink({ ...BASE, includeLink: false });
    const sent = lastSend();
    expect(sent.html).toContain("https://boards.example.edu/westfield/login");
    expect(sent.html).toContain("Go to sign-in");
    expect(sent.text).toContain("You can sign in to Westfield CUSD any time:");
    // No link means no expiry and no copy/paste fallback to describe.
    expect(sent.text).not.toContain("expires in 24 hours");
    expect(sent.html).not.toContain("Or copy and paste this URL");
    expect(sent.html).not.toContain("/api/auth/callback/resend");
  });

  it("falls back to the bare login path when no slug is resolvable", async () => {
    await sendAdminMagicLink({ ...BASE, tenantSlug: null, includeLink: false });
    expect(lastSend().html).toContain('href="https://boards.example.edu/login"');
  });

  it("hands the copy path the public sign-in URL and no link", async () => {
    const generated = await generateAdminMagicLink({ ...BASE, includeLink: false });
    expect(generated.link).toBeNull();
    expect(generated.signInUrl).toBe("https://boards.example.edu/westfield/login");
    expect(insert).not.toHaveBeenCalled();
  });
});

describe("mangleToken", () => {
  it("stores the real token and emails a different one", async () => {
    await sendAdminMagicLink({ ...BASE, mangleToken: true, subject: "[TEST] Sign-in link" });
    const row = insertValues.mock.calls[0][0] as { token: string };
    const sent = lastSend();
    const url = sent.text.match(/https:\/\/\S+/)?.[0];
    expect(url).toBeTruthy();
    const mailed = new URL(url!).searchParams.get("token");
    expect(mailed).toMatch(/^[a-f0-9]{64}$/);
    expect(mailed!.endsWith("0")).toBe(true);
    expect(url).toContain("/westfield/auth/link");
    const { createHash } = await import("node:crypto");
    const mailedHash = createHash("sha256").update(`${mailed}${process.env.AUTH_SECRET}`).digest("hex");
    expect(mailedHash).not.toBe(row.token);
    expect(sent.text).not.toContain(row.token);
  });

  it("mangles the callback URL the same way when there is no district slug", async () => {
    await sendAdminMagicLink({ ...BASE, tenantSlug: null, mangleToken: true });
    const url = lastSend().text.match(/https:\/\/\S+/)?.[0] ?? "";
    expect(url).toContain("/api/auth/callback/resend");
    expect(new URL(url).searchParams.get("token")).toMatch(/0$/);
  });
});

describe("subject", () => {
  it("uses the link default when none is supplied", async () => {
    await sendAdminMagicLink(BASE);
    expect(lastSend().subject).toBe("Your sign-in link for Westfield CUSD");
  });

  it("uses the no-link default when the link is left out", async () => {
    await sendAdminMagicLink({ ...BASE, includeLink: false });
    expect(lastSend().subject).toBe("A message from Westfield CUSD");
  });

  it("replaces the default outright — the district name is not prepended", async () => {
    await sendAdminMagicLink({ ...BASE, subject: "Tuesday's packet is posted" });
    expect(lastSend().subject).toBe("Tuesday's packet is posted");
  });

  it("never sends a blank subject", async () => {
    await sendAdminMagicLink({ ...BASE, subject: "   " });
    expect(lastSend().subject).toBe("Your sign-in link for Westfield CUSD");
  });
});

describe("message", () => {
  it("renders nothing at all when omitted", async () => {
    await sendAdminMagicLink(BASE);
    const sent = lastSend();
    expect(sent.html).not.toContain("white-space:pre-line");
    // Byte-for-byte the email this sent before the option existed: greeting,
    // then straight into the lead paragraph.
    expect(sent.text.startsWith("Hi Mo Member,\n\nAn administrator has sent you")).toBe(true);
  });

  it("sits between the greeting and the lead paragraph", async () => {
    await sendAdminMagicLink({ ...BASE, message: "Packet is posted." });
    const sent = lastSend();
    const greeting = sent.html.indexOf("Hi Mo Member,");
    const note = sent.html.indexOf("Packet is posted.");
    const lead = sent.html.indexOf("An administrator has sent you");
    expect(greeting).toBeLessThan(note);
    expect(note).toBeLessThan(lead);
    expect(sent.text).toContain("Hi Mo Member,\n\nPacket is posted.\n\nAn administrator");
  });

  it("escapes HTML in the body and leaves the text part raw", async () => {
    await sendAdminMagicLink({ ...BASE, message: '<script>alert("x")</script> & more' });
    const sent = lastSend();
    expect(sent.html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; more");
    expect(sent.html).not.toContain("<script>");
    expect(sent.text).toContain('<script>alert("x")</script> & more');
  });

  it("preserves line breaks as markup, escaping before converting", async () => {
    await sendAdminMagicLink({ ...BASE, message: "One <b>\nTwo" });
    const sent = lastSend();
    expect(sent.html).toContain("One &lt;b&gt;<br/>Two");
    expect(sent.text).toContain("One <b>\nTwo");
  });
});
