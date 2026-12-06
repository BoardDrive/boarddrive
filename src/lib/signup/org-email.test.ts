import { describe, it, expect, vi, beforeEach } from "vitest";

const resolveMx = vi.hoisted(() => vi.fn());
vi.mock("dns/promises", () => ({ resolveMx }));

const { classifyOrgEmail, refusalMessage } = await import("./org-email");

function mx(...hosts: string[]) {
  resolveMx.mockResolvedValue(hosts.map((exchange, i) => ({ exchange, priority: i + 1 })));
}

describe("classifyOrgEmail", () => {
  beforeEach(() => {
    resolveMx.mockReset();
  });

  describe("signal 1: Google's hosted-domain claim", () => {
    it("admits a Workspace account without touching DNS", async () => {
      const verdict = await classifyOrgEmail("d901.org", "d901.org");
      expect(verdict).toEqual({ allowed: true, signal: "workspace" });
      expect(resolveMx).not.toHaveBeenCalled();
    });

    it("refuses a consumer domain even if an hd somehow appears", async () => {
      // Google never does this, but the consumer check runs first on purpose:
      // one claimed gmail.com would lock out every other district.
      const verdict = await classifyOrgEmail("gmail.com", "gmail.com");
      expect(verdict).toEqual({ allowed: false, reason: "personal-domain" });
    });
  });

  describe("signal 2: MX records", () => {
    it("admits Microsoft 365", async () => {
      mx("d901-org.mail.protection.outlook.com");
      expect(await classifyOrgEmail("d901.org", null)).toEqual({
        allowed: true,
        signal: "business-mx",
      });
    });

    it("admits a district behind a mail security gateway", async () => {
      mx("mx1-us1.ppe-hosted.com", "mx2-us1.ppe-hosted.com");
      expect(await classifyOrgEmail("d901.org", null)).toMatchObject({ allowed: true });
    });

    it("admits a district running its own mail server", async () => {
      mx("mail.d901.org", "mail2.d901.org");
      expect(await classifyOrgEmail("d901.org", null)).toEqual({
        allowed: true,
        signal: "self-hosted",
      });
    });

    it("admits a Workspace domain whose account carried no hd", async () => {
      // Same company as consumer Gmail, different service — matching on
      // "google" rather than the exact host would refuse every Workspace
      // district here.
      mx("aspmx.l.google.com", "alt1.aspmx.l.google.com");
      expect(await classifyOrgEmail("d901.org", null)).toMatchObject({ allowed: true });
    });

    it("refuses a vanity domain pointed at consumer Gmail", async () => {
      mx("gmail-smtp-in.l.google.com");
      expect(await classifyOrgEmail("myschoolstuff.com", null)).toEqual({
        allowed: false,
        reason: "consumer-mx",
      });
    });

    it("refuses a domain that receives no mail", async () => {
      resolveMx.mockRejectedValue(Object.assign(new Error("nope"), { code: "ENOTFOUND" }));
      expect(await classifyOrgEmail("parked-domain.com", null)).toEqual({
        allowed: false,
        reason: "no-mx",
      });
    });

    it("refuses mail hosted somewhere it cannot vouch for", async () => {
      mx("mx.some-unknown-host.example");
      expect(await classifyOrgEmail("d901.org", null)).toEqual({
        allowed: false,
        reason: "unrecognised",
      });
    });
  });

  describe("failure modes", () => {
    it("fails closed when DNS does not answer", async () => {
      // A wrong yes costs a Neon project and a permanently claimed domain; a
      // wrong no costs one click.
      resolveMx.mockRejectedValue(Object.assign(new Error("timeout"), { code: "ESERVFAIL" }));
      expect(await classifyOrgEmail("d901.org", null)).toEqual({
        allowed: false,
        reason: "dns-unavailable",
      });
    });

    it("marks only the DNS failure as worth retrying", async () => {
      // The wizard offers a Try again button off this distinction.
      expect(refusalMessage("dns-unavailable")).toMatch(/try again/i);
      expect(refusalMessage("personal-domain")).toMatch(/organization/i);
    });

    it("has a message for every refusal reason", async () => {
      for (const reason of [
        "personal-domain",
        "consumer-mx",
        "no-mx",
        "dns-unavailable",
        "unrecognised",
      ] as const) {
        expect(refusalMessage(reason).length).toBeGreaterThan(0);
      }
    });
  });
});
