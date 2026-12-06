import { afterEach, describe, expect, it } from "vitest";
import { isLoopbackHost, magicLinkOrigin } from "./magic-link-origin";

const ORIGINAL_AUTH_URL = process.env.AUTH_URL;

afterEach(() => {
  if (ORIGINAL_AUTH_URL === undefined) delete process.env.AUTH_URL;
  else process.env.AUTH_URL = ORIGINAL_AUTH_URL;
});

function req(host: string, url = "http://localhost:3000/dev/api/admin/users/x/magic-link") {
  return new Request(url, { headers: { host } });
}

describe("magicLinkOrigin", () => {
  it("emails still prefer AUTH_URL so a forged Host cannot redirect a victim", () => {
    process.env.AUTH_URL = "https://boards.example.edu";
    expect(magicLinkOrigin(req("localhost:3000"), "email")).toBe("https://boards.example.edu");
  });

  it("copy/QR use the admin's actual host so the token is redeemed where it was minted", () => {
    process.env.AUTH_URL = "https://boards.example.edu";
    expect(magicLinkOrigin(req("localhost:3000"), "display")).toBe("http://localhost:3000");
  });

  it("copy/QR honour x-forwarded-host so a tunnel or preview is the scanned URL", () => {
    process.env.AUTH_URL = "https://boards.example.edu";
    const r = new Request("http://127.0.0.1:3000/x", {
      headers: {
        "x-forwarded-host": "preview.boarddrive.com",
        "x-forwarded-proto": "https",
      },
    });
    expect(magicLinkOrigin(r, "display")).toBe("https://preview.boarddrive.com");
  });
});

describe("isLoopbackHost", () => {
  it("treats localhost with a port as loopback", () => {
    expect(isLoopbackHost("localhost:3000")).toBe(true);
    expect(isLoopbackHost("127.0.0.1:3000")).toBe(true);
    expect(isLoopbackHost("boards.example.edu")).toBe(false);
  });
});
