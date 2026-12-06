import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  sendEmail: vi.fn(),
  getEmailConfig: vi.fn(),
}));
vi.mock("@/lib/email/send", () => ({ sendEmail: m.sendEmail, getEmailConfig: m.getEmailConfig }));

import { buildFeatureRequestEmails, sendFeatureRequestEmails, type FeatureRequest } from "./notify";

const request: FeatureRequest = {
  title: "Bulk <import> of minutes",
  problem: "Typing old minutes by hand",
  workaround: "",
  desiredOutcome: "Upload a folder & have them filed",
  whoIsAffected: "Board secretary",
  frequency: "Monthly",
  urgency: "high",
  deadline: "",
  quotes: ["it takes me a whole <day>"],
};
const submitter = {
  name: "Pat Lee",
  email: "pat@district.org",
  role: "SUPERUSER",
  districtName: "Lincoln USD",
  districtSlug: "lincoln",
  date: new Date("2026-10-14T15:00:00Z"),
};

describe("buildFeatureRequestEmails", () => {
  it("escapes what the model wrote and points each reply-to at the other side", () => {
    const { operator, submitter: copy } = buildFeatureRequestEmails(request, submitter, "ops@boarddrive.com");
    expect(operator.to).toBe("ops@boarddrive.com");
    expect(operator.replyTo).toBe("pat@district.org");
    expect(operator.subject).toBe("Feature request: Bulk <import> of minutes — Lincoln USD");
    expect(operator.html).toContain("Bulk &lt;import&gt; of minutes");
    expect(operator.html).toContain("folder &amp; have");
    expect(operator.html).toContain("whole &lt;day&gt;");
    expect(operator.html).not.toContain("<import>");
    // Empty fields are left out rather than shown blank.
    expect(operator.html).not.toContain("How they handle it today");

    expect(copy?.to).toBe("pat@district.org");
    expect(copy?.replyTo).toBe("ops@boarddrive.com");
    expect(copy?.subject).toBe("Your feature request: Bulk <import> of minutes");
  });

  it("keeps line breaks out of the subject", () => {
    const { operator } = buildFeatureRequestEmails(
      { ...request, title: "One\r\nBcc: x@y.z" },
      submitter,
      "ops@boarddrive.com"
    );
    expect(operator.subject).not.toMatch(/[\r\n]/);
  });

  it("sends no copy when the requester has no email address", () => {
    const { operator, submitter: copy } = buildFeatureRequestEmails(
      request,
      { ...submitter, email: null },
      "ops@boarddrive.com"
    );
    expect(copy).toBeNull();
    expect(operator.replyTo).toBeUndefined();
  });
});

describe("sendFeatureRequestEmails", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.PLATFORM_ADMIN_EMAIL = "ops@boarddrive.com";
    m.getEmailConfig.mockResolvedValue({ provider: "resend" });
  });

  it("sends two separate messages", async () => {
    m.sendEmail.mockResolvedValue(undefined);
    await expect(sendFeatureRequestEmails(request, submitter)).resolves.toEqual({
      operatorSent: true,
      submitterSent: true,
    });
    expect(m.sendEmail).toHaveBeenCalledTimes(2);
    expect(m.sendEmail.mock.calls.map((c) => c[0].to)).toEqual(["ops@boarddrive.com", "pat@district.org"]);
  });

  it("a failed copy still counts as sent", async () => {
    m.sendEmail.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("bounce"));
    await expect(sendFeatureRequestEmails(request, submitter)).resolves.toEqual({
      operatorSent: true,
      submitterSent: false,
    });
  });

  it("a failed operator email fails, and sends no copy", async () => {
    m.sendEmail.mockRejectedValueOnce(new Error("down"));
    await expect(sendFeatureRequestEmails(request, submitter)).resolves.toEqual({
      operatorSent: false,
      submitterSent: false,
    });
    expect(m.sendEmail).toHaveBeenCalledTimes(1);
  });

  it("fails without PLATFORM_ADMIN_EMAIL", async () => {
    delete process.env.PLATFORM_ADMIN_EMAIL;
    await expect(sendFeatureRequestEmails(request, submitter)).resolves.toEqual({
      operatorSent: false,
      submitterSent: false,
    });
    expect(m.sendEmail).not.toHaveBeenCalled();
  });
});
