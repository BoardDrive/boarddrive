import { describe, expect, it } from "vitest";
import {
  buildIntakeAddress,
  displayName,
  extractAddresses,
  findIntakeRecipient,
  normalizeAddress,
  parseIntakeAddress,
} from "./address";

const TOKEN = "7f3a9c2b1d4e5f60";

describe("parseIntakeAddress", () => {
  it("reads slug and token, with or without the agenda+ prefix", () => {
    expect(parseIntakeAddress(`agenda+lhs.${TOKEN}@in.boarddrive.com`)).toEqual({
      slug: "lhs",
      token: TOKEN,
    });
    expect(parseIntakeAddress(`lhs.${TOKEN}@in.boarddrive.com`)).toEqual({
      slug: "lhs",
      token: TOKEN,
    });
  });

  it("round-trips what buildIntakeAddress produces", () => {
    const address = buildIntakeAddress("river-valley-303", TOKEN, "in.boarddrive.com");
    expect(parseIntakeAddress(address)).toEqual({ slug: "river-valley-303", token: TOKEN });
  });

  it("unwraps a display name and ignores casing", () => {
    expect(parseIntakeAddress(`"Agenda Inbox" <AGENDA+LHS.${TOKEN}@In.BoardDrive.com>`)).toEqual({
      slug: "lhs",
      token: TOKEN,
    });
  });

  it("refuses an address with no tenant part", () => {
    // The address a stranger guesses. Nothing about it identifies a district,
    // so there is nothing for it to reach.
    expect(parseIntakeAddress("agenda@in.boarddrive.com")).toBeNull();
    expect(parseIntakeAddress("lhs@in.boarddrive.com")).toBeNull();
  });

  it("refuses a malformed slug or token", () => {
    expect(parseIntakeAddress("lhs.short@in.boarddrive.com")).toBeNull();
    expect(parseIntakeAddress(`lhs..${TOKEN}@in.boarddrive.com`)).toBeNull();
    expect(parseIntakeAddress(`.${TOKEN}@in.boarddrive.com`)).toBeNull();
    expect(parseIntakeAddress(`lhs.${TOKEN}zz!@in.boarddrive.com`)).toBeNull();
    expect(parseIntakeAddress("")).toBeNull();
    expect(parseIntakeAddress("not-an-address")).toBeNull();
  });
});

describe("normalizeAddress", () => {
  it("strips display names and lowercases", () => {
    expect(normalizeAddress("Dan Rivera <Dan@LINCOLNHS.example>")).toBe("dan@lincolnhs.example");
    expect(normalizeAddress("  dan@lincolnhs.example ")).toBe("dan@lincolnhs.example");
    expect(normalizeAddress(null)).toBe("");
  });
});

describe("findIntakeRecipient", () => {
  it("finds the intake address among other recipients", () => {
    const found = findIntakeRecipient([
      "Board Secretary <secretary@lincolnhs.example>, someone@else.org",
      `agenda+lhs.${TOKEN}@in.boarddrive.com`,
    ]);
    expect(found?.parsed.slug).toBe("lhs");
  });

  it("returns null when the message was only cc'd to people", () => {
    expect(findIntakeRecipient(["a@b.com", "c@d.com"])).toBeNull();
  });

  it("survives a quoted display name containing a comma", () => {
    // The naive comma split makes junk fragments out of `"Rivera, Dan"`.
    // What matters is that the real intake address still comes through.
    const found = findIntakeRecipient([
      `"Rivera, Dan" <dan@lincolnhs.example>, agenda+lhs.${TOKEN}@in.boarddrive.com`,
    ]);
    expect(found?.parsed).toEqual({ slug: "lhs", token: TOKEN });
  });
});

describe("extractAddresses", () => {
  it("handles both a header string and an array", () => {
    expect(extractAddresses("a@b.com, C@D.com")).toEqual(["a@b.com", "c@d.com"]);
    expect(extractAddresses(["A@b.com"])).toEqual(["a@b.com"]);
    expect(extractAddresses(null)).toEqual([]);
  });
});

describe("displayName", () => {
  it("reads the name in front of the address", () => {
    expect(displayName("Dan Rivera <dan@lincolnhs.example>")).toBe("Dan Rivera");
    expect(displayName('"Rivera, Dan" <dan@lincolnhs.example>')).toBe("Rivera, Dan");
  });

  it("returns null when there is nothing but an address", () => {
    expect(displayName("dan@lincolnhs.example")).toBeNull();
    expect(displayName("<dan@lincolnhs.example>")).toBeNull();
    expect(displayName(null)).toBeNull();
  });
});
