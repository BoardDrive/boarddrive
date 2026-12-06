import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

/**
 * The provider switch and the Cloudflare wire format.
 *
 * Two things matter most here: an unknown or half-configured provider must
 * resolve to "not configured" rather than quietly falling back to the other
 * vendor, and the Cloudflare body must carry what the API expects — a
 * structured `from`, `reply_to`, base64 attachments — because a wrong shape
 * there is a sign-in link that never arrives.
 */

vi.mock("@/lib/settings", () => ({ getPlatformSettings: async () => ({}) }));

const resendSend = vi.fn(async (_payload: Record<string, unknown>) => ({ error: null as unknown }));
vi.mock("resend", () => ({
  Resend: class {
    emails = { send: resendSend };
  },
}));

const { resolveEmailConfig, sendEmail, recipientFailureMessage } = await import("./send");
const { buildCloudflarePayload, parseMailbox, estimateMessageBytes, CLOUDFLARE_MAX_MESSAGE_BYTES } =
  await import("./cloudflare");

const CF = {
  emailProvider: "cloudflare",
  emailFrom: "BoardDrive <noreply@mail.boarddrive.com>",
  cloudflareAccountId: "acct123",
  cloudflareEmailApiToken: "cf_token",
};

describe("resolveEmailConfig", () => {
  it("defaults to Resend while emailProvider is blank", () => {
    expect(resolveEmailConfig({ emailFrom: "a@b.org", resendApiKey: "re_x" })).toEqual({
      provider: "resend",
      from: "a@b.org",
      apiKey: "re_x",
    });
  });

  it("selects Cloudflare when asked, case-insensitively", () => {
    expect(resolveEmailConfig({ ...CF, emailProvider: " Cloudflare " })).toMatchObject({
      provider: "cloudflare",
      accountId: "acct123",
      apiToken: "cf_token",
    });
  });

  it("does not fall back to Resend when Cloudflare is selected but incomplete", () => {
    expect(
      resolveEmailConfig({ ...CF, cloudflareEmailApiToken: "", resendApiKey: "re_x" })
    ).toBeNull();
  });

  it("treats an unknown provider as unconfigured", () => {
    expect(resolveEmailConfig({ ...CF, emailProvider: "sendgrid", resendApiKey: "re_x" })).toBeNull();
  });

  it("requires a sender", () => {
    expect(resolveEmailConfig({ ...CF, emailFrom: " " })).toBeNull();
  });
});

describe("parseMailbox", () => {
  it("splits a display name off", () => {
    expect(parseMailbox("BoardDrive <noreply@x.org>")).toEqual({ address: "noreply@x.org", name: "BoardDrive" });
    expect(parseMailbox('"Board, Drive" <noreply@x.org>')).toEqual({ address: "noreply@x.org", name: "Board, Drive" });
  });

  it("passes a bare address through", () => {
    expect(parseMailbox(" noreply@x.org ")).toEqual({ address: "noreply@x.org" });
    expect(parseMailbox("<noreply@x.org>")).toEqual({ address: "noreply@x.org" });
  });
});

describe("buildCloudflarePayload", () => {
  it("maps fields to the REST shape and base64-encodes attachments", () => {
    const body = buildCloudflarePayload(CF.emailFrom, {
      to: ["a@x.org", "b@x.org"],
      subject: "Minutes",
      text: "hello",
      replyTo: "clerk@x.org",
      attachments: [{ filename: "Notes.docx", content: Buffer.from("docx-bytes") }],
    });
    expect(body).toEqual({
      from: { address: "noreply@mail.boarddrive.com", name: "BoardDrive" },
      to: ["a@x.org", "b@x.org"],
      subject: "Minutes",
      text: "hello",
      reply_to: "clerk@x.org",
      attachments: [
        {
          filename: "Notes.docx",
          content: Buffer.from("docx-bytes").toString("base64"),
          type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          disposition: "attachment",
        },
      ],
    });
  });

  it("omits what the caller did not set", () => {
    const body = buildCloudflarePayload("a@b.org", { to: "c@d.org", subject: "s", html: "<p>x</p>" });
    expect(Object.keys(body).sort()).toEqual(["from", "html", "subject", "to"]);
  });

  it("carries custom headers, and omits an empty set", () => {
    const withHeaders = buildCloudflarePayload("a@b.org", {
      to: "c@d.org",
      subject: "s",
      text: "x",
      headers: { "Auto-Submitted": "auto-replied" },
    });
    expect(withHeaders.headers).toEqual({ "Auto-Submitted": "auto-replied" });

    const empty = buildCloudflarePayload("a@b.org", { to: "c@d.org", subject: "s", text: "x", headers: {} });
    expect("headers" in empty).toBe(false);
  });
});

describe("estimateMessageBytes", () => {
  it("counts attachments at their base64 size", () => {
    const bytes = estimateMessageBytes({
      to: "a@b.org",
      subject: "",
      attachments: [{ filename: "f.txt", content: Buffer.alloc(300) }],
    });
    expect(bytes).toBe(400);
  });
});

describe("sendEmail via Cloudflare", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  const config = resolveEmailConfig(CF);

  it("posts to the account's send endpoint with the token", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ success: true, errors: [], result: {} })));
    await sendEmail({ to: "a@x.org", subject: "Hi", text: "t" }, config);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.cloudflare.com/client/v4/accounts/acct123/email/sending/send");
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe("Bearer cf_token");
    expect(JSON.parse(init.body).to).toBe("a@x.org");
  });

  it("throws with Cloudflare's error message", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ success: false, errors: [{ code: 10001, message: "sender not verified" }] }), {
        status: 400,
      })
    );
    await expect(sendEmail({ to: "a@x.org", subject: "Hi", text: "t" }, config)).rejects.toThrow(
      "Cloudflare Email error: sender not verified (10001)"
    );
  });

  it("says why when Cloudflare refuses a suppressed recipient", async () => {
    // BOARDDRIVE-APP-F: a press-list address on Cloudflare's suppression list
    // came back to the sender as a bare "Could not send", so they retried.
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          success: false,
          errors: [{ code: 10205, message: "email.sending.error.email.recipient_suppressed" }],
        }),
        { status: 400 }
      )
    );
    const err = await sendEmail({ to: "a@x.org", subject: "Hi", text: "t" }, config).catch((e) => e);
    // The log line is unchanged.
    expect(err.message).toBe(
      "Cloudflare Email error: email.sending.error.email.recipient_suppressed (10205)"
    );
    expect(recipientFailureMessage(err)).toMatch(/bounced or was reported as spam/);
    expect(recipientFailureMessage(err)).toMatch(/won't reach it/);
  });

  it("keeps the generic reason for any other refusal", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ success: false, errors: [{ code: 10001, message: "sender not verified" }] }), {
        status: 400,
      })
    );
    const err = await sendEmail({ to: "a@x.org", subject: "Hi", text: "t" }, config).catch((e) => e);
    expect(recipientFailureMessage(err)).toBe("Could not send");
    expect(recipientFailureMessage(new Error("network down"))).toBe("Could not send");
  });

  it("treats a 200 without success:true as a failure", async () => {
    fetchMock.mockResolvedValue(new Response("not json"));
    await expect(sendEmail({ to: "a@x.org", subject: "Hi", text: "t" }, config)).rejects.toThrow(
      "Cloudflare Email error: HTTP 200"
    );
  });

  it("refuses an oversized message before calling the API", async () => {
    const big = Buffer.alloc(CLOUDFLARE_MAX_MESSAGE_BYTES);
    await expect(
      sendEmail(
        { to: "a@x.org", subject: "Hi", text: "t", attachments: [{ filename: "t.txt", content: big }] },
        config
      )
    ).rejects.toThrow(/too large/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("sendEmail via Resend", () => {
  beforeEach(() => resendSend.mockClear());
  const config = resolveEmailConfig({ emailFrom: "a@b.org", resendApiKey: "re_x" });

  it("passes the message through and surfaces an error result", async () => {
    await sendEmail({ to: "c@d.org", subject: "s", html: "<p>x</p>", replyTo: "r@d.org" }, config);
    expect(resendSend).toHaveBeenCalledWith({
      from: "a@b.org",
      to: "c@d.org",
      subject: "s",
      html: "<p>x</p>",
      replyTo: "r@d.org",
    });

    resendSend.mockResolvedValueOnce({ error: { message: "domain not verified" } });
    await expect(sendEmail({ to: "c@d.org", subject: "s", text: "x" }, config)).rejects.toThrow(
      "Resend error: domain not verified"
    );
  });

  it("passes custom headers through", async () => {
    await sendEmail(
      { to: "c@d.org", subject: "s", text: "x", headers: { "Auto-Submitted": "auto-replied" } },
      config
    );
    expect(resendSend).toHaveBeenCalledWith({
      from: "a@b.org",
      to: "c@d.org",
      subject: "s",
      text: "x",
      headers: { "Auto-Submitted": "auto-replied" },
    });
  });

  it("throws when email is not configured at all", async () => {
    await expect(sendEmail({ to: "c@d.org", subject: "s", text: "x" }, null)).rejects.toThrow(/not configured/);
  });
});
