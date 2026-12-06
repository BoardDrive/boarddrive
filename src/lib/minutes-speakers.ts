/**
 * Meeting speakers — who the secretary can name in the minutes, and which
 * words in a draft usually stand in for one of them.
 *
 * The AI Minute Maker deliberately never names an individual ("a member
 * asked", "staff responded" — see the narrative prompt in src/ee/ai/prompts.ts
 * for why: diarization mis-attributes, and a wrong name is a factual error in a
 * document the board adopts). So naming the speaker is the secretary's job,
 * and this is what makes it quick: the editor underlines the placeholder
 * phrases below, and a bubble menu offers this list to replace them with.
 *
 * Client-safe: no server imports. Two tenant settings back it, both written
 * through `PUT /api/settings` and validated by `validateTenantSettingValue`:
 *
 *   minutesSpeakers            JSON — label overrides and hides for the people
 *                              pulled in automatically, plus extra speakers
 *                              who have no account (a CFO, a board attorney)
 *   minutesPlaceholderPhrases  JSON array of phrases; unset = the seed list
 */

export const MINUTES_SPEAKERS_SETTING_KEY = "minutesSpeakers";
export const MINUTES_PLACEHOLDER_PHRASES_SETTING_KEY = "minutesPlaceholderPhrases";

/**
 * The seed list. Matched case-insensitively on word boundaries, longest
 * first, so "a member of the public" wins over "a member" and "board members"
 * over "members". It is a nudge, not a rule — "staff" also underlines "staff
 * development", and that costs a glance.
 */
export const DEFAULT_PLACEHOLDER_PHRASES: readonly string[] = [
  "a board member",
  "another board member",
  "a member",
  "another member",
  "one member",
  "several members",
  "members",
  "board members",
  "a trustee",
  "staff",
  "a staff member",
  "staff members",
  "administration",
  "an administrator",
  "the presenter",
  "a presenter",
  "a speaker",
  "a resident",
  "a community member",
  "a member of the public",
  "a parent",
  "a student",
];

/** Roles pulled onto the list automatically. */
export const BOARD_SPEAKER_ROLES = ["BOARD_PRESIDENT", "BOARD_MEMBER"] as const;
export const ADMIN_SPEAKER_ROLES = ["SUPERUSER", "ADMIN"] as const;

export const MAX_PHRASES = 100;
export const MAX_PHRASE_LENGTH = 60;
const MAX_EXTRA_SPEAKERS = 100;
export const MAX_LABEL_LENGTH = 120;

export type SpeakerGroup = "board" | "admin" | "other";

export const SPEAKER_GENDERS = ["male", "female", "nonbinary"] as const;
export type SpeakerGender = (typeof SPEAKER_GENDERS)[number];

/** The honorific a gender puts in front of a last name. */
const HONORIFICS: Record<SpeakerGender, string> = { male: "Mr.", female: "Ms.", nonbinary: "Mx." };

/** One entry in the picker. `label` is what gets written into the minutes. */
export interface MinutesSpeaker {
  id: string;
  group: SpeakerGroup;
  /** The account name, or the label itself for an extra speaker. */
  name: string;
  label: string;
  /** Null when there is no name to take one from. */
  lastName: string | null;
  /** Null when the district has not set one — never guessed from the name. */
  gender: SpeakerGender | null;
}

/** A user row pulled in automatically, before the district's overrides. */
export interface SpeakerPerson {
  id: string;
  name: string;
  role: string | null;
}

export interface MinutesSpeakersConfig {
  /** userId → how that person appears in minutes ("Superintendent Ruiz"). */
  labels: Record<string, string>;
  /** userIds kept off the picker (the IT director who never speaks). */
  hidden: string[];
  /** People with no account. */
  extra: { id: string; label: string }[];
  /** userId or extra id → gender, for the "Mr. Lee" / "Ms. Lee" option. */
  genders: Record<string, SpeakerGender>;
}

const EMPTY_SPEAKERS_CONFIG: MinutesSpeakersConfig = { labels: {}, hidden: [], extra: [], genders: {} };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The stored config, or null when it is not one. */
function readConfig(raw: unknown): MinutesSpeakersConfig | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const labels = o.labels ?? {};
  const hidden = o.hidden ?? [];
  const extra = o.extra ?? [];
  const genders = o.genders ?? {};
  if (!labels || typeof labels !== "object" || Array.isArray(labels)) return null;
  if (!genders || typeof genders !== "object" || Array.isArray(genders)) return null;
  for (const [id, g] of Object.entries(genders)) {
    if (!UUID_RE.test(id) || !(SPEAKER_GENDERS as readonly unknown[]).includes(g)) return null;
  }
  if (!Array.isArray(hidden) || !Array.isArray(extra)) return null;
  for (const [id, label] of Object.entries(labels)) {
    if (!UUID_RE.test(id) || typeof label !== "string" || label.length > MAX_LABEL_LENGTH) return null;
  }
  if (!hidden.every((id) => typeof id === "string" && UUID_RE.test(id))) return null;
  if (extra.length > MAX_EXTRA_SPEAKERS) return null;
  for (const e of extra) {
    if (!e || typeof e !== "object") return null;
    const { id, label } = e as Record<string, unknown>;
    if (typeof id !== "string" || !UUID_RE.test(id)) return null;
    if (typeof label !== "string" || !label.trim() || label.length > MAX_LABEL_LENGTH) return null;
  }
  return {
    labels: labels as Record<string, string>,
    hidden: hidden as string[],
    extra: (extra as { id: string; label: string }[]).map(({ id, label }) => ({ id, label })),
    genders: genders as Record<string, SpeakerGender>,
  };
}

function readPhrases(raw: unknown): string[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_PHRASES) return null;
  for (const p of raw) {
    if (typeof p !== "string" || !p.trim() || p.length > MAX_PHRASE_LENGTH) return null;
  }
  return raw as string[];
}

function parseJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

/** Validation for `PUT /api/settings`. Empty resets to the default. */
export function validateSpeakersSetting(key: string, value: string): string | null {
  if (value === "") return null;
  if (key === MINUTES_SPEAKERS_SETTING_KEY && !readConfig(parseJson(value))) {
    return `${MINUTES_SPEAKERS_SETTING_KEY} must be a valid speaker list`;
  }
  if (key === MINUTES_PLACEHOLDER_PHRASES_SETTING_KEY && !readPhrases(parseJson(value))) {
    return `${MINUTES_PLACEHOLDER_PHRASES_SETTING_KEY} must be a list of up to ${MAX_PHRASES} phrases, each at most ${MAX_PHRASE_LENGTH} characters`;
  }
  return null;
}

/** The stored config; a missing or unreadable row reads as empty. */
export function parseSpeakersConfig(value: string | null | undefined): MinutesSpeakersConfig {
  if (!value) return EMPTY_SPEAKERS_CONFIG;
  return readConfig(parseJson(value)) ?? EMPTY_SPEAKERS_CONFIG;
}

/** The stored phrases; a missing or unreadable row reads as the seed list. */
export function parsePlaceholderPhrases(value: string | null | undefined): string[] {
  if (!value) return [...DEFAULT_PLACEHOLDER_PHRASES];
  return readPhrases(parseJson(value)) ?? [...DEFAULT_PLACEHOLDER_PHRASES];
}

function groupForRole(role: string | null): SpeakerGroup | null {
  if ((BOARD_SPEAKER_ROLES as readonly (string | null)[]).includes(role)) return "board";
  if ((ADMIN_SPEAKER_ROLES as readonly (string | null)[]).includes(role)) return "admin";
  return null;
}

const GROUP_ORDER: Record<SpeakerGroup, number> = { board: 0, admin: 1, other: 2 };

/** The picker list: people by group then label, hidden ones dropped. */
export function resolveSpeakers(people: SpeakerPerson[], config: MinutesSpeakersConfig): MinutesSpeaker[] {
  const hidden = new Set(config.hidden);
  const out: MinutesSpeaker[] = [];
  for (const p of people) {
    const group = groupForRole(p.role);
    if (!group || hidden.has(p.id)) continue;
    const label = config.labels[p.id]?.trim() || p.name;
    out.push({ id: p.id, group, name: p.name, label, lastName: lastNameOf(p.name), gender: config.genders[p.id] ?? null });
  }
  for (const e of config.extra) {
    const label = e.label.trim();
    out.push({ id: e.id, group: "other", name: label, label, lastName: lastNameOf(label), gender: config.genders[e.id] ?? null });
  }
  return out.sort(
    (a, b) => GROUP_ORDER[a.group] - GROUP_ORDER[b.group] || a.label.localeCompare(b.label)
  );
}

// Generational and degree suffixes that come after a surname, not as one.
const NAME_SUFFIXES = new Set(["jr", "sr", "ii", "iii", "iv", "v", "phd", "edd", "md", "esq"]);
// Lower-case particles that belong to the surname: "Van Buren", "de la Cruz".
const SURNAME_PARTICLES = new Set(["van", "von", "de", "del", "della", "der", "den", "da", "di", "du", "la", "le", "st", "st."]);

/**
 * The surname from a full name: "Dr. Mary Van Buren, Board Attorney" →
 * "Van Buren", "Pat Lee Jr." → "Lee". Everything after a comma is a title,
 * not part of the name. Null when there is nothing to take.
 */
export function lastNameOf(fullName: string): string | null {
  const beforeComma = fullName.split(",")[0];
  const tokens = beforeComma.trim().split(/\s+/).filter(Boolean);
  while (tokens.length > 1 && NAME_SUFFIXES.has(tokens[tokens.length - 1].toLowerCase().replace(/\./g, ""))) {
    tokens.pop();
  }
  if (!tokens.length) return null;
  let start = tokens.length - 1;
  while (start > 1 && SURNAME_PARTICLES.has(tokens[start - 1].toLowerCase())) start--;
  const last = tokens.slice(start).join(" ").replace(/[.,;:]+$/, "");
  return last || null;
}

/**
 * What the picker offers for one person, in order: how they appear in minutes,
 * last name only, and honorific + last name when a gender is set. Duplicates
 * are dropped, so a label that is already just the surname offers one fewer.
 */
export function speakerNameOptions(speaker: MinutesSpeaker): string[] {
  const options = [speaker.label];
  if (speaker.lastName) {
    options.push(speaker.lastName);
    if (speaker.gender) options.push(`${HONORIFICS[speaker.gender]} ${speaker.lastName}`);
  }
  return [...new Set(options)];
}

/**
 * The picker's pronoun row. Not tied to a person — a pronoun replaces a
 * phrase that already refers back to someone named earlier. `capitalize` is
 * for replacing text that starts a sentence ("A member asked" → "She asked").
 */
export function pronounOptions(capitalize: boolean): string[] {
  const pronouns = ["she", "he", "they"];
  return capitalize ? pronouns.map((p) => p[0].toUpperCase() + p.slice(1)) : pronouns;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * One regex for the whole phrase list, or null when there is nothing to match.
 * Longest phrase first so alternation prefers the fuller match; runs of
 * whitespace in a phrase match any whitespace in the text.
 */
export function buildPhraseRegex(phrases: readonly string[]): RegExp | null {
  const cleaned = [...new Set(phrases.map((p) => p.trim().toLowerCase()).filter(Boolean))];
  if (!cleaned.length) return null;
  cleaned.sort((a, b) => b.length - a.length);
  const body = cleaned.map((p) => escapeRegExp(p).replace(/\s+/g, "\\s+")).join("|");
  // Letter/digit lookarounds rather than \b: \b is ASCII-only and would let
  // "members" match inside "membersé", and it fails on a phrase ending in
  // punctuation.
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${body})(?![\\p{L}\\p{N}])`, "giu");
}

/** [start, end) offsets of every phrase in `text`. */
export function findPhraseMatches(text: string, regex: RegExp | null): [number, number][] {
  if (!regex) return [];
  const out: [number, number][] = [];
  regex.lastIndex = 0;
  for (const m of text.matchAll(regex)) {
    if (m.index === undefined || !m[0]) continue;
    out.push([m.index, m.index + m[0].length]);
  }
  return out;
}
