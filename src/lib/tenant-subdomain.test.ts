import { afterEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { legacyHostTenantMap, legacyHostTenantRedirect } from "./tenant-subdomain";

/**
 * The rule these encode: a district that used to own a hostname keeps every
 * bookmark it handed out. app.boarddrive.com was chsd901's whole deployment
 * and was path-slug routed itself, so its links look like
 * app.boarddrive.com/chsd901/... — those need a new host, not a second slug.
 * The mapped slug is added only where the path names no district of its own —
 * unslugged routes like /dashboard that an old bookmark could still carry. The
 * bare root is the exception that isn't about bookmarks at all: typing the old
 * host was how people signed in, so it lands on /{slug}/login
 * (docs/client-migration.md, Cutover step 5).
 */

const ENV_KEYS = ["LEGACY_HOST_TENANTS", "TENANT_SUBDOMAIN_ROOT", "AUTH_URL"] as const;
const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

function req(url: string, host?: string) {
  const parsed = new URL(url);
  return new NextRequest(url, {
    headers: { host: host ?? parsed.host },
  });
}

describe("legacyHostTenantMap", () => {
  it("parses host=slug pairs", () => {
    process.env.LEGACY_HOST_TENANTS = "app.boarddrive.com=chsd901, agenda.old.org=oldschool";
    expect([...legacyHostTenantMap()]).toEqual([
      ["app.boarddrive.com", "chsd901"],
      ["agenda.old.org", "oldschool"],
    ]);
  });

  it("drops malformed entries instead of throwing", () => {
    process.env.LEGACY_HOST_TENANTS = "no-equals,=chsd901,app.boarddrive.com=,x.com=Not A Slug,ok.com=fine";
    expect([...legacyHostTenantMap()]).toEqual([["ok.com", "fine"]]);
  });

  it("refuses a reserved first segment as the target slug", () => {
    process.env.LEGACY_HOST_TENANTS = "app.boarddrive.com=login";
    expect(legacyHostTenantMap().size).toBe(0);
  });

  it("is empty when unset", () => {
    delete process.env.LEGACY_HOST_TENANTS;
    expect(legacyHostTenantMap().size).toBe(0);
  });
});

describe("legacyHostTenantRedirect", () => {
  function configure() {
    process.env.LEGACY_HOST_TENANTS = "app.boarddrive.com=chsd901";
    process.env.TENANT_SUBDOMAIN_ROOT = "boarddrive.com";
    process.env.AUTH_URL = "https://boarddrive.com";
  }

  it("sends the bare old host to the district's login door", () => {
    configure();
    const res = legacyHostTenantRedirect(req("https://app.boarddrive.com/"));
    expect(res?.status).toBe(308);
    expect(res?.headers.get("location")).toBe("https://boarddrive.com/chsd901/login");
  });

  it("moves the host on an already-slugged link, keeping path and query", () => {
    configure();
    const res = legacyHostTenantRedirect(
      req("https://app.boarddrive.com/chsd901/meetings/abc123?print=1")
    );
    expect(res?.headers.get("location")).toBe(
      "https://boarddrive.com/chsd901/meetings/abc123?print=1"
    );
  });

  it("never doubles the slug", () => {
    configure();
    for (const path of ["/chsd901", "/chsd901/archive", "/chsd901/admin/users?tab=invites"]) {
      const location = legacyHostTenantRedirect(
        req(`https://app.boarddrive.com${path}`)
      )?.headers.get("location");
      expect(location).toBe(`https://boarddrive.com${path}`);
      expect(location).not.toContain("/chsd901/chsd901");
    }
  });

  it("adds the slug to unslugged app routes — every one is a reserved segment", () => {
    configure();
    for (const path of ["/dashboard", "/login", "/archive", "/admin/users", "/meetings/abc"]) {
      expect(
        legacyHostTenantRedirect(req(`https://app.boarddrive.com${path}`))?.headers.get("location")
      ).toBe(`https://boarddrive.com/chsd901${path}`);
    }
  });

  it("leaves a path naming a different district alone", () => {
    configure();
    expect(
      legacyHostTenantRedirect(req("https://app.boarddrive.com/lhs/archive"))?.headers.get(
        "location"
      )
    ).toBe("https://boarddrive.com/lhs/archive");
  });

  it("keeps a query string on the root hop to login", () => {
    configure();
    expect(
      legacyHostTenantRedirect(req("https://app.boarddrive.com/?error=AccessDenied"))?.headers.get(
        "location"
      )
    ).toBe("https://boarddrive.com/chsd901/login?error=AccessDenied");
  });

  it("leaves /api/auth alone so an OAuth redirect proxy keeps working", () => {
    configure();
    expect(
      legacyHostTenantRedirect(req("https://app.boarddrive.com/api/auth/callback/google?code=x"))
    ).toBeNull();
  });

  it("ignores hosts that are not in the map", () => {
    configure();
    expect(legacyHostTenantRedirect(req("https://boarddrive.com/chsd901"))).toBeNull();
    expect(legacyHostTenantRedirect(req("https://lhs.boarddrive.com/archive"))).toBeNull();
  });

  it("prefers x-forwarded-host over a container-internal Host header", () => {
    configure();
    const request = new NextRequest("https://internal.local/dashboard", {
      headers: { host: "internal.local", "x-forwarded-host": "app.boarddrive.com" },
    });

    expect(legacyHostTenantRedirect(request)?.headers.get("location")).toBe(
      "https://boarddrive.com/chsd901/dashboard"
    );
  });

  it("falls back to AUTH_URL's origin when there is no vanity root", () => {
    process.env.LEGACY_HOST_TENANTS = "app.boarddrive.com=chsd901";
    delete process.env.TENANT_SUBDOMAIN_ROOT;
    process.env.AUTH_URL = "https://agendas.example.org/";
    expect(
      legacyHostTenantRedirect(req("https://app.boarddrive.com/dashboard"))?.headers.get("location")
    ).toBe("https://agendas.example.org/chsd901/dashboard");
  });

  it("never redirects a host to itself", () => {
    process.env.LEGACY_HOST_TENANTS = "app.boarddrive.com=chsd901";
    delete process.env.TENANT_SUBDOMAIN_ROOT;
    process.env.AUTH_URL = "https://app.boarddrive.com";
    expect(legacyHostTenantRedirect(req("https://app.boarddrive.com/dashboard"))).toBeNull();
  });

  it("does nothing when the map is unset", () => {
    delete process.env.LEGACY_HOST_TENANTS;
    expect(legacyHostTenantRedirect(req("https://app.boarddrive.com/"))).toBeNull();
  });
});
