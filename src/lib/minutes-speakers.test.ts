import { describe, expect, it } from "vitest";
import {
  DEFAULT_PLACEHOLDER_PHRASES,
  MINUTES_PLACEHOLDER_PHRASES_SETTING_KEY,
  MINUTES_SPEAKERS_SETTING_KEY,
  buildPhraseRegex,
  findPhraseMatches,
  lastNameOf,
  pronounOptions,
  parsePlaceholderPhrases,
  parseSpeakersConfig,
  resolveSpeakers,
  speakerNameOptions,
  validateSpeakersSetting,
} from "./minutes-speakers";
import { TENANT_WRITABLE_SETTING_KEYS, validateTenantSettingValue } from "./settings";

const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";
const U3 = "33333333-3333-4333-8333-333333333333";
const X1 = "44444444-4444-4444-8444-444444444444";

function matched(text: string, phrases: readonly string[] = DEFAULT_PLACEHOLDER_PHRASES) {
  return findPhraseMatches(text, buildPhraseRegex(phrases)).map(([s, e]) => text.slice(s, e));
}

describe("placeholder phrase matching", () => {
  it("finds the AI's generic attributions, case-insensitively", () => {
    expect(matched("A member asked about bus routes. Staff responded that two were cut.")).toEqual([
      "A member",
      "Staff",
    ]);
  });

  it("prefers the longest phrase", () => {
    expect(matched("A member of the public spoke, then board members agreed.")).toEqual([
      "A member of the public",
      "board members",
    ]);
  });

  it("does not match inside a longer word", () => {
    expect(matched("Membership grew; the staffing plan and remembers.")).toEqual([]);
  });

  it("tolerates any run of whitespace inside a phrase", () => {
    expect(matched("a  board\nmember asked")).toEqual(["a  board\nmember"]);
  });

  it("treats phrase text literally", () => {
    expect(matched("see (a) member and a.b", ["(a) member", "a.b"])).toEqual(["(a) member", "a.b"]);
    expect(matched("axb", ["a.b"])).toEqual([]);
  });

  it("matches nothing with no phrases", () => {
    expect(buildPhraseRegex([])).toBeNull();
    expect(buildPhraseRegex(["  "])).toBeNull();
    expect(findPhraseMatches("a member", null)).toEqual([]);
  });

  it("is reusable across calls (global regex state is reset)", () => {
    const re = buildPhraseRegex(["staff"]);
    expect(findPhraseMatches("staff", re)).toEqual([[0, 5]]);
    expect(findPhraseMatches("staff", re)).toEqual([[0, 5]]);
  });
});

describe("resolveSpeakers", () => {
  const people = [
    { id: U1, name: "Dana Ruiz", role: "SUPERUSER" },
    { id: U2, name: "Pat Lee", role: "BOARD_MEMBER" },
    { id: U3, name: "Sam Ortiz", role: "BOARD_PRESIDENT" },
  ];

  it("groups board before administrators before extras, and applies labels", () => {
    const out = resolveSpeakers(people, {
      labels: { [U1]: "Superintendent Ruiz" },
      hidden: [],
      extra: [{ id: X1, label: "Attorney Kim" }],
      genders: {},
    });
    expect(out.map((s) => [s.group, s.label])).toEqual([
      ["board", "Pat Lee"],
      ["board", "Sam Ortiz"],
      ["admin", "Superintendent Ruiz"],
      ["other", "Attorney Kim"],
    ]);
  });

  it("drops hidden people and anyone outside the speaker roles", () => {
    const out = resolveSpeakers([...people, { id: X1, name: "Staff Person", role: "STAFF" }], {
      labels: {},
      hidden: [U2],
      extra: [],
      genders: {},
    });
    expect(out.map((s) => s.name)).toEqual(["Sam Ortiz", "Dana Ruiz"]);
  });
});

describe("name options", () => {
  it("takes the surname from a full name", () => {
    expect(lastNameOf("Pat Lee")).toBe("Lee");
    expect(lastNameOf("Pat Lee Jr.")).toBe("Lee");
    expect(lastNameOf("Dr. Mary Van Buren, Board Attorney")).toBe("Van Buren");
    expect(lastNameOf("Rosa de la Cruz")).toBe("de la Cruz");
    expect(lastNameOf("Cher")).toBe("Cher");
    expect(lastNameOf("  ")).toBeNull();
  });

  it("offers the label, last name, and honorific + last name when a gender is set", () => {
    const [lee, ruiz, kim] = resolveSpeakers(
      [
        { id: U1, name: "Pat Lee", role: "BOARD_MEMBER" },
        { id: U2, name: "Dana Ruiz", role: "SUPERUSER" },
      ],
      {
        labels: { [U1]: "Member Lee", [U2]: "Superintendent Ruiz" },
        hidden: [],
        extra: [{ id: X1, label: "Attorney Kim" }],
        genders: { [U1]: "male", [U2]: "female" },
      }
    );
    expect(speakerNameOptions(lee)).toEqual(["Member Lee", "Lee", "Mr. Lee"]);
    expect(speakerNameOptions(ruiz)).toEqual(["Superintendent Ruiz", "Ruiz", "Ms. Ruiz"]);
    // No gender set: no honorific, never a guess.
    expect(speakerNameOptions(kim)).toEqual(["Attorney Kim", "Kim"]);

    const [alex] = resolveSpeakers([{ id: U3, name: "Alex Park", role: "ADMIN" }], {
      labels: {},
      hidden: [],
      extra: [],
      genders: { [U3]: "nonbinary" },
    });
    expect(speakerNameOptions(alex)).toEqual(["Alex Park", "Park", "Mx. Park"]);
  });

  it("offers she / he / they, capitalized at the start of a sentence", () => {
    expect(pronounOptions(false)).toEqual(["she", "he", "they"]);
    expect(pronounOptions(true)).toEqual(["She", "He", "They"]);
  });

  it("drops a duplicate when the label is already the last name", () => {
    const [s] = resolveSpeakers([{ id: U1, name: "Pat Lee", role: "ADMIN" }], {
      labels: { [U1]: "Lee" },
      hidden: [],
      extra: [],
      genders: {},
    });
    expect(speakerNameOptions(s)).toEqual(["Lee"]);
  });
});

describe("stored settings", () => {
  it("reads missing or broken values as the defaults", () => {
    expect(parsePlaceholderPhrases(null)).toEqual([...DEFAULT_PLACEHOLDER_PHRASES]);
    expect(parsePlaceholderPhrases("not json")).toEqual([...DEFAULT_PLACEHOLDER_PHRASES]);
    expect(parsePlaceholderPhrases('["a member"]')).toEqual(["a member"]);
    expect(parsePlaceholderPhrases("[]")).toEqual([]);
    const empty = { labels: {}, hidden: [], extra: [], genders: {} };
    expect(parseSpeakersConfig(null)).toEqual(empty);
    expect(parseSpeakersConfig('{"labels":{"x":"y"}}')).toEqual(empty);
    // Stored before genders existed: still reads, with none set.
    expect(parseSpeakersConfig(JSON.stringify({ labels: {}, hidden: [U1], extra: [] }))).toEqual({ ...empty, hidden: [U1] });
  });

  it("validates both keys", () => {
    const ok = JSON.stringify({ labels: { [U1]: "Dr. Ruiz" }, hidden: [U2], extra: [{ id: X1, label: "Kim" }] });
    expect(validateSpeakersSetting(MINUTES_SPEAKERS_SETTING_KEY, ok)).toBeNull();
    expect(validateSpeakersSetting(MINUTES_SPEAKERS_SETTING_KEY, "")).toBeNull();
    expect(validateSpeakersSetting(MINUTES_SPEAKERS_SETTING_KEY, JSON.stringify({ genders: { [U1]: "female" } }))).toBeNull();
    expect(validateSpeakersSetting(MINUTES_SPEAKERS_SETTING_KEY, JSON.stringify({ genders: { [U1]: "other" } }))).not.toBeNull();
    expect(validateSpeakersSetting(MINUTES_SPEAKERS_SETTING_KEY, JSON.stringify({ genders: { nope: "male" } }))).not.toBeNull();
    expect(validateSpeakersSetting(MINUTES_SPEAKERS_SETTING_KEY, "[]")).not.toBeNull();
    expect(
      validateSpeakersSetting(MINUTES_SPEAKERS_SETTING_KEY, JSON.stringify({ extra: [{ id: "nope", label: "Kim" }] }))
    ).not.toBeNull();
    expect(
      validateSpeakersSetting(MINUTES_SPEAKERS_SETTING_KEY, JSON.stringify({ extra: [{ id: X1, label: " " }] }))
    ).not.toBeNull();

    expect(validateSpeakersSetting(MINUTES_PLACEHOLDER_PHRASES_SETTING_KEY, '["a member"]')).toBeNull();
    expect(validateSpeakersSetting(MINUTES_PLACEHOLDER_PHRASES_SETTING_KEY, '[""]')).not.toBeNull();
    expect(validateSpeakersSetting(MINUTES_PLACEHOLDER_PHRASES_SETTING_KEY, '"a member"')).not.toBeNull();
    expect(
      validateSpeakersSetting(MINUTES_PLACEHOLDER_PHRASES_SETTING_KEY, JSON.stringify(["x".repeat(61)]))
    ).not.toBeNull();
  });

  it("is writable through PUT /api/settings, with its validation wired in", () => {
    expect(TENANT_WRITABLE_SETTING_KEYS.has(MINUTES_SPEAKERS_SETTING_KEY)).toBe(true);
    expect(TENANT_WRITABLE_SETTING_KEYS.has(MINUTES_PLACEHOLDER_PHRASES_SETTING_KEY)).toBe(true);
    expect(validateTenantSettingValue(MINUTES_PLACEHOLDER_PHRASES_SETTING_KEY, "oops")).not.toBeNull();
  });
});
