import { readFileSync } from "fs";
import { join } from "path";
import { describe, expect, it } from "vitest";
import { magicLinkQrDataUrl } from "./magic-link-qr";

const USERS_PAGE = "src/app/(app)/admin/users/page.tsx";
const QR_HELPER = "src/lib/magic-link-qr.ts";

describe("magic-link QR encoding", () => {
  it("returns a local SVG data URL, not a third-party image", async () => {
    const url = "https://boards.example.edu/dev/auth/link?token=abc&email=pat%40example.edu";
    const dataUrl = await magicLinkQrDataUrl(url);
    expect(dataUrl.startsWith("data:image/svg+xml")).toBe(true);
    expect(dataUrl).not.toMatch(/^https?:\/\//);
  });
});

describe("the login modal offers a QR without shipping the token off-box", () => {
  it("the users page calls the local encoder after generate", () => {
    const source = readFileSync(join(process.cwd(), USERS_PAGE), "utf8");
    expect(source).toContain("Show QR Code");
    expect(source).toContain("magicLinkQrDataUrl");
    expect(source).toContain('action: "generate"');
    expect(source).not.toMatch(/api\.qrserver|chart\.googleapis|qrcode\.show/i);
  });

  it("the encoder uses the local qrcode package", () => {
    const source = readFileSync(join(process.cwd(), QR_HELPER), "utf8");
    expect(source).toContain('import("qrcode")');
    expect(source).not.toMatch(/api\.qrserver|chart\.googleapis|qrcode\.show/i);
  });
});
