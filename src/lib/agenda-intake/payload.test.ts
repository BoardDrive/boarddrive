import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { displayName, findIntakeRecipient, normalizeAddress } from "./address";
import { classifyAttachment } from "./attachment-rules";
import {
  failsSenderAuthentication,
  isAutomatedMessage,
  normalizeInboundEmail,
  trimQuotedReply,
} from "./payload";

const DELIVERY = {
  type: "email.received",
  data: {
    email_id: "e_123",
    from: "Dan Rivera <dan@lincolnhs.example>",
    to: ["agenda+lhs.7f3a9c2b1d4e5f60@in.boarddrive.com"],
    subject: "agenda",
    text: "Add student achievement data to Discussion",
    headers: [{ name: "Message-ID", value: "<abc@lincolnhs.example>" }],
  },
};

describe("normalizeInboundEmail", () => {
  it("pulls out what intake needs", () => {
    const email = normalizeInboundEmail(DELIVERY);
    expect(email).toMatchObject({
      messageId: "e_123",
      from: "Dan Rivera <dan@lincolnhs.example>",
      subject: "agenda",
      body: "Add student achievement data to Discussion",
      attachments: [],
    });
    expect(email?.to).toContain("agenda+lhs.7f3a9c2b1d4e5f60@in.boarddrive.com");
  });

  it("accepts the alternative field spellings a provider may use", () => {
    const email = normalizeInboundEmail({
      type: "inbound.email",
      data: {
        messageId: "e_456",
        sender: "dan@lincolnhs.example",
        recipient: "agenda+lhs.7f3a9c2b1d4e5f60@in.boarddrive.com",
        text_body: "Add the transportation contract to consent",
        headers: { "Auto-Submitted": "no" },
      },
    });
    expect(email?.messageId).toBe("e_456");
    expect(email?.body).toBe("Add the transportation contract to consent");
    expect(email?.headers["auto-submitted"]).toBe("no");
  });

  it("falls back to the HTML part when there is no plain text", () => {
    const email = normalizeInboundEmail({
      ...DELIVERY,
      data: { ...DELIVERY.data, text: "", html: "<p>Add the audit report to New Business</p>" },
    });
    expect(email?.body).toBe("Add the audit report to New Business");
  });

  it("reads an attachment's bytes when they were sent, and only its size when not", () => {
    const email = normalizeInboundEmail({
      ...DELIVERY,
      data: {
        ...DELIVERY.data,
        attachments: [
          { filename: "memo.pdf", size: 5, content: Buffer.from("hello").toString("base64") },
          { file_name: "Q3 Budget.xlsx", size: 2_048_000 },
        ],
      },
    });
    expect(email?.attachments).toEqual([
      { filename: "memo.pdf", size: 5, content: Buffer.from("hello") },
      { filename: "Q3 Budget.xlsx", size: 2_048_000, content: null },
    ]);
  });

  it("takes the size from the bytes, not from what the delivery claims", () => {
    // What would be stored is the bytes; a claim that disagrees with them is
    // not something to size a decision on.
    const email = normalizeInboundEmail({
      ...DELIVERY,
      data: {
        ...DELIVERY.data,
        attachments: [{ filename: "a.pdf", size: 1, content: Buffer.from("hello").toString("base64") }],
      },
    });
    expect(email?.attachments[0].size).toBe(5);
  });

  it("treats an empty string as an empty file, not as missing bytes", () => {
    // The two are reported differently: an empty file is invalid, a file whose
    // bytes did not fit is too large.
    const email = normalizeInboundEmail({
      ...DELIVERY,
      data: { ...DELIVERY.data, attachments: [{ filename: "a.pdf", content: "" }] },
    });
    expect(email?.attachments[0].content).toEqual(Buffer.alloc(0));
  });

  it("still lists an attachment the sender's client gave no name for", () => {
    // The reviewer needs to know something was attached. A nameless file
    // dropping silently out of the list defeats the whole point of the line.
    const email = normalizeInboundEmail({
      ...DELIVERY,
      data: { ...DELIVERY.data, attachments: [{ size: 1024 }] },
    });
    expect(email?.attachments).toEqual([{ filename: "(unnamed file)", size: 1024, content: null }]);
  });

  it("stops reading a list that is not an email's", () => {
    const email = normalizeInboundEmail({
      ...DELIVERY,
      data: {
        ...DELIVERY.data,
        attachments: Array.from({ length: 500 }, (_, i) => ({ filename: `f${i}.pdf` })),
      },
    });
    expect(email?.attachments).toHaveLength(50);
  });

  it("ignores an event that is not a received email", () => {
    expect(normalizeInboundEmail({ type: "email.delivered", data: DELIVERY.data })).toBeNull();
  });

  it("returns null when a required fact is missing", () => {
    expect(normalizeInboundEmail(null)).toBeNull();
    expect(normalizeInboundEmail({ data: { from: "a@b.com", to: ["c@d.com"] } })).toBeNull();
    expect(normalizeInboundEmail({ data: { email_id: "e_1", from: "a@b.com" } })).toBeNull();
  });
});

describe("trimQuotedReply", () => {
  it("keeps the note and drops the thread under it", () => {
    const body = [
      "Add student achievement data to Discussion",
      "",
      "On Tue, Aug 25, 2026 at 4:02 PM Someone <s@x.org> wrote:",
      "> here is a long thread nobody needs",
      "> with several lines",
    ].join("\n");
    expect(trimQuotedReply(body)).toBe("Add student achievement data to Discussion");
  });

  it("drops a mobile signature", () => {
    expect(trimQuotedReply("Add the audit report\n\nSent from my iPhone")).toBe(
      "Add the audit report"
    );
  });

  it("caps a runaway body", () => {
    expect(trimQuotedReply("x".repeat(10_000)).length).toBe(4000);
  });
});

describe("isAutomatedMessage", () => {
  it("catches the machines that would otherwise loop with our own replies", () => {
    expect(isAutomatedMessage({ "auto-submitted": "auto-replied" }, "a@b.com", "Re: agenda")).toBe(
      true
    );
    expect(isAutomatedMessage({ precedence: "bulk" }, "a@b.com", "News")).toBe(true);
    expect(isAutomatedMessage({ "return-path": "<>" }, "a@b.com", "Delivery failure")).toBe(true);
    expect(isAutomatedMessage({}, "MAILER-DAEMON@mx.google.com", "Undeliverable")).toBe(true);
    expect(isAutomatedMessage({}, "a@b.com", "Automatic reply: out of office")).toBe(true);
    expect(isAutomatedMessage({ "list-id": "<staff.lincolnhs.example>" }, "a@b.com", "Newsletter")).toBe(
      true
    );
  });

  it("lets a person's email through", () => {
    expect(
      isAutomatedMessage({ "auto-submitted": "no" }, "dan@lincolnhs.example", "Add this to the agenda")
    ).toBe(false);
    expect(isAutomatedMessage({}, "dan@lincolnhs.example", "agenda")).toBe(false);
  });
});

describe("failsSenderAuthentication", () => {
  it("rejects an explicit failure", () => {
    expect(failsSenderAuthentication({ "authentication-results": "mx.x; dkim=fail; spf=pass" })).toBe(
      true
    );
    expect(failsSenderAuthentication({ "authentication-results": "mx.x; dmarc=fail" })).toBe(true);
  });

  it("accepts a pass, and an absent header", () => {
    expect(
      failsSenderAuthentication({ "authentication-results": "mx.x; dkim=pass; spf=pass" })
    ).toBe(false);
    // Deliberate: plenty of legitimate internal mail carries no results header,
    // and treating its absence as a failure would make the feature never work
    // for districts whose relay does not stamp one.
    expect(failsSenderAuthentication({})).toBe(false);
  });
});

/**
 * The contract with the Email Worker (`services/email-intake`).
 *
 * `delivery.json` is what that Worker's own tests assert it produces from a real
 * MIME message, so this is the far half of the same check: if the Worker's
 * output changes shape, its test fails; if it changes in a way this side no
 * longer understands, this one does. Run through the route's real helpers, not
 * just the normalizer, because the route is what turns these fields into a
 * district and a sender.
 */
describe("the email Worker's delivery", () => {
  const delivery = JSON.parse(
    readFileSync(
      path.resolve(import.meta.dirname, "../../../services/email-intake/fixtures/delivery.json"),
      "utf8"
    )
  );
  const email = normalizeInboundEmail(delivery);

  it("normalizes, and keeps the message id as the idempotency key", () => {
    expect(email).not.toBeNull();
    expect(email?.messageId).toBe("<CAF+abc123@mail.gmail.com>");
  });

  it("resolves to a district from the envelope recipient", () => {
    const recipient = findIntakeRecipient(email?.to ?? []);
    expect(recipient?.parsed).toEqual({
      slug: "lhs",
      token: "0123456789abcdef0123456789abcdef",
    });
  });

  it("identifies the sender, and the name survives a comma", () => {
    expect(normalizeAddress(email?.from)).toBe("supt@lincolnhs.example");
    expect(displayName(email?.from)).toBe("Rivera, Dan");
  });

  it("trims the quoted reply and names only the real attachment", () => {
    expect(email?.body).toBe(
      "Add student achievement data to Discussion. Dr. Smith will present.\n\nThanks,\nDan"
    );
    expect(email?.attachments).toEqual([
      { filename: "Q3-budget.pdf", size: 9, content: Buffer.from("%PDF-1.4\n") },
    ]);
  });

  it("carries a file the app would accept, byte for byte", () => {
    // Ties the Worker's output to the app's rules: the sample PDF must survive
    // the type, signature and size checks, or the two have drifted.
    const [file] = email?.attachments ?? [];
    expect(file && classifyAttachment(file)).toEqual({ ok: true, mimeType: "application/pdf" });
  });

  it("is not mistaken for a machine-sent or unauthenticated message", () => {
    expect(email && isAutomatedMessage(email.headers, email.from, email.subject)).toBe(false);
    expect(email && failsSenderAuthentication(email.headers)).toBe(false);
  });

  it("is recognised as a bounce when the envelope sender was null", () => {
    const bounce = normalizeInboundEmail({
      ...delivery,
      data: {
        ...delivery.data,
        headers: [{ name: "return-path", value: "<>" }],
      },
    });
    expect(bounce && isAutomatedMessage(bounce.headers, bounce.from, bounce.subject)).toBe(true);
  });
});
