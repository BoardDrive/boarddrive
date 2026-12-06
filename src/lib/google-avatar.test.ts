import { describe, it, expect } from "vitest";
import { googleAvatarUrl } from "./google-avatar";

describe("googleAvatarUrl", () => {
  it("prefers the live OIDC picture claim over the stored column", () => {
    // The regression this guards: on every sign-in after the first, Auth.js
    // passes the DATABASE row as `user`, so trusting user.image would keep
    // re-writing the stale value and a changed Google photo never landed.
    expect(
      googleAvatarUrl(
        { picture: "https://lh3.googleusercontent.com/new" },
        { image: "https://lh3.googleusercontent.com/old" }
      )
    ).toBe("https://lh3.googleusercontent.com/new");
  });

  it("falls back to the stored image when the token carries no picture", () => {
    expect(googleAvatarUrl({}, { image: "https://lh3.googleusercontent.com/old" })).toBe(
      "https://lh3.googleusercontent.com/old"
    );
    expect(googleAvatarUrl(undefined, { image: "https://lh3.googleusercontent.com/old" })).toBe(
      "https://lh3.googleusercontent.com/old"
    );
  });

  it("returns null when neither side has a usable URL", () => {
    expect(googleAvatarUrl(undefined, undefined)).toBeNull();
    expect(googleAvatarUrl({ picture: null }, { image: null })).toBeNull();
  });

  it("drops anything that is not an https URL", () => {
    // These end up in an <img src>; a javascript:/data: value must never
    // reach the column, from either side.
    expect(googleAvatarUrl({ picture: "javascript:alert(1)" }, { image: null })).toBeNull();
    expect(googleAvatarUrl({ picture: "http://example.com/a.png" }, { image: null })).toBeNull();
    expect(googleAvatarUrl({ picture: 42 }, { image: "data:image/png;base64,AAA" })).toBeNull();
  });
});
