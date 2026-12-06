import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import PostalMime from "postal-mime";
import { buildDelivery, MAX_ATTACHMENT_BYTES, type Envelope } from "./payload.ts";

const fixture = (name: string) =>
  readFileSync(new URL(`../fixtures/${name}`, import.meta.url), "utf8");

const ENVELOPE: Envelope = {
  from: "supt@lincolnhs.example",
  to: "agenda+lhs.0123456789abcdef0123456789abcdef@in.boarddrive.example",
};

/** A raw message with the given files attached, each a run of `fill` bytes. */
function mimeWith(files: { name: string; size: number }[], text = "Add this to Consent."): string {
  const parts = files.map(({ name, size }) => {
    const b64 = Buffer.alloc(size, 0x41).toString("base64").replace(/(.{76})/g, "$1\r\n");
    return (
      `--b\r\nContent-Type: application/pdf; name="${name}"\r\n` +
      `Content-Disposition: attachment; filename="${name}"\r\n` +
      `Content-Transfer-Encoding: base64\r\n\r\n${b64}\r\n`
    );
  });
  return (
    "From: a@b.c\r\nMessage-ID: <1@b.c>\r\nSubject: s\r\nMIME-Version: 1.0\r\n" +
    'Content-Type: multipart/mixed; boundary="b"\r\n\r\n' +
    `--b\r\nContent-Type: text/plain\r\n\r\n${text}\r\n` +
    parts.join("") +
    "--b--\r\n"
  );
}

const decodedBytes = (b64: string) => Buffer.from(b64, "base64").length;

describe("attachments", () => {
  it("sends the bytes of a file, base64, with its true size", async () => {
    const parsed = await PostalMime.parse(mimeWith([{ name: "a.pdf", size: 1000 }]));
    const [file] = buildDelivery(ENVELOPE, parsed, "x").data.attachments;
    assert.equal(file.filename, "a.pdf");
    assert.equal(file.size, 1000);
    assert.equal(decodedBytes(file.content ?? ""), 1000);
  });

  it("lists a file that does not fit the budget with its size but not its bytes", async () => {
    const parsed = await PostalMime.parse(
      mimeWith([
        { name: "first.pdf", size: 2_000_000 },
        { name: "second.pdf", size: 2_000_000 },
      ])
    );
    const [first, second] = buildDelivery(ENVELOPE, parsed, "x").data.attachments;
    assert.ok(first.content, "the first file fits");
    assert.equal(second.content, undefined);
    assert.equal(second.size, 2_000_000, "its true size is still reported, so the app can say why");
  });

  it("does not let a huge file crowd out a small one behind it", async () => {
    const parsed = await PostalMime.parse(
      mimeWith([
        { name: "huge.pdf", size: MAX_ATTACHMENT_BYTES + 1 },
        { name: "small.pdf", size: 100 },
      ])
    );
    const [huge, small] = buildDelivery(ENVELOPE, parsed, "x").data.attachments;
    assert.equal(huge.content, undefined);
    assert.equal(decodedBytes(small.content ?? ""), 100);
  });

  it("never sends more than the budget in total", async () => {
    const parsed = await PostalMime.parse(
      mimeWith(Array.from({ length: 6 }, (_, i) => ({ name: `f${i}.pdf`, size: 700_000 })))
    );
    const sent = buildDelivery(ENVELOPE, parsed, "x").data.attachments;
    const total = sent.reduce((n, a) => n + decodedBytes(a.content ?? ""), 0);
    assert.ok(total <= MAX_ATTACHMENT_BYTES, `sent ${total}`);
    assert.equal(sent.filter((a) => a.content).length, 4);
  });

  it("keeps the whole delivery under the request-body limit at the worst case", async () => {
    // Vercel refuses a body over 4.5 MB. A full attachment budget, the longest
    // body and the longest subject the Worker allows, in 4-byte characters.
    const parsed = await PostalMime.parse(
      mimeWith(
        [
          { name: "a.pdf", size: 1_000_000 },
          { name: "b.pdf", size: 1_000_000 },
          { name: "c.pdf", size: 1_000_000 },
        ],
        "\u{1F600}".repeat(60_000)
      )
    );
    parsed.subject = "\u{1F600}".repeat(2_000);
    const bytes = Buffer.byteLength(JSON.stringify(buildDelivery(ENVELOPE, parsed, "x")));
    assert.ok(bytes < 4_500_000, `${bytes} bytes`);
  });

  it("caps the subject", async () => {
    const parsed = await PostalMime.parse("From: a@b.c\r\nMessage-ID: <1@b.c>\r\nSubject: " + "x".repeat(2000) + "\r\n\r\nhi\r\n");
    assert.equal(buildDelivery(ENVELOPE, parsed, "x").data.subject.length, 500);
  });
});

describe("buildDelivery", () => {
  it("matches the checked-in delivery the app's tests also read", async () => {
    const parsed = await PostalMime.parse(fixture("superintendent.eml"));
    const delivery = buildDelivery(ENVELOPE, parsed, "cf-unused");
    assert.deepEqual(delivery, JSON.parse(fixture("delivery.json")));
  });

  it("puts the envelope recipient first, ahead of To and Cc", async () => {
    const parsed = await PostalMime.parse(fixture("superintendent.eml"));
    const { to } = buildDelivery(
      { ...ENVELOPE, to: "agenda+other.aaaaaaaaaaaaaaaa@in.boarddrive.example" },
      parsed,
      "cf-unused"
    ).data;
    assert.equal(to[0], "agenda+other.aaaaaaaaaaaaaaaa@in.boarddrive.example");
    assert.ok(to.includes("clerk@lincolnhs.example"));
  });

  it("does not list a signature logo as an attachment", async () => {
    const parsed = await PostalMime.parse(fixture("superintendent.eml"));
    assert.equal(parsed.attachments.length, 2, "the fixture really has two parts");
    assert.deepEqual(
      buildDelivery(ENVELOPE, parsed, "x").data.attachments.map((a) => a.filename),
      ["Q3-budget.pdf"]
    );
  });

  it("marks a bounce by its null envelope sender", async () => {
    const parsed = await PostalMime.parse(fixture("superintendent.eml"));
    const { headers } = buildDelivery({ ...ENVELOPE, from: "" }, parsed, "x").data;
    assert.deepEqual(
      headers.filter((h) => h.name === "return-path"),
      [{ name: "return-path", value: "<>" }]
    );
  });

  it("falls back to a supplied id when the message has none, and to the envelope sender when From is missing", async () => {
    const parsed = await PostalMime.parse("Subject: hi\r\nTo: a@b.c\r\n\r\nbody\r\n");
    const { data } = buildDelivery(ENVELOPE, parsed, "cf-generated");
    assert.equal(data.message_id, "cf-generated");
    assert.equal(data.from, "supt@lincolnhs.example");
  });

  it("sends html only when there is no plain-text part", async () => {
    const parsed = await PostalMime.parse(
      'From: a@b.c\r\nMessage-ID: <1@b.c>\r\nContent-Type: text/html\r\n\r\n<p>Add <b>this</b></p>\r\n'
    );
    const { data } = buildDelivery(ENVELOPE, parsed, "x");
    assert.equal(data.text, "");
    assert.match(data.html ?? "", /Add <b>this<\/b>/);
  });

  it("forwards only the headers the app reads", async () => {
    const parsed = await PostalMime.parse(
      "From: a@b.c\r\nMessage-ID: <1@b.c>\r\nAuto-Submitted: auto-replied\r\nReceived: by x\r\nX-Secret: no\r\n\r\nhi\r\n"
    );
    const names = buildDelivery(ENVELOPE, parsed, "x").data.headers.map((h) => h.name);
    assert.deepEqual(names.sort(), ["auto-submitted", "return-path"]);
  });
});
