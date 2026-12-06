"use client";

/**
 * Settings → Minutes Tools → Speakers.
 *
 * Who the Draft Minutes "Replace with name" bubble offers, and which phrases
 * it underlines as likely stand-ins for a speaker. The board and the
 * district's administrators (ADMIN, SUPERUSER) are pulled in from Users
 * automatically; this card sets how each appears in the minutes, hides the
 * ones who never speak, and adds people with no account.
 *
 * Saves its own two keys through PUT /api/settings, separately from the rest
 * of the page — the page's batch never carries them, so neither save can
 * overwrite the other.
 */
import { useEffect, useMemo, useState } from "react";
import { Plus, RotateCcw, X } from "lucide-react";
import { useRole } from "@/lib/role-context";
import { useSaveGuard } from "@/lib/use-save-guard";
import { announceSettingsChange } from "@/lib/settings-broadcast";
import { FadeIn } from "@/components/fade-in";
import {
  BOARD_SPEAKER_ROLES,
  DEFAULT_PLACEHOLDER_PHRASES,
  MAX_LABEL_LENGTH,
  MAX_PHRASE_LENGTH,
  MAX_PHRASES,
  MINUTES_PLACEHOLDER_PHRASES_SETTING_KEY,
  MINUTES_SPEAKERS_SETTING_KEY,
  SPEAKER_GENDERS,
  type MinutesSpeakersConfig,
  type SpeakerGender,
  type SpeakerPerson,
} from "@/lib/minutes-speakers";

type SaveStatus = "" | "saving" | "saved" | "error";

const INPUT_STYLE: React.CSSProperties = {
  border: "1px solid var(--border)",
  background: "var(--surface)",
  color: "var(--text)",
  fontSize: "0.9375rem",
};

const GENDER_LABELS: Record<SpeakerGender, string> = {
  male: "Male (Mr.)",
  female: "Female (Ms.)",
  nonbinary: "Nonbinary (Mx.)",
};

function isBoard(role: string | null) {
  return (BOARD_SPEAKER_ROLES as readonly (string | null)[]).includes(role);
}

export default function MeetingSpeakersCard() {
  const { tenantSlug } = useRole();
  const prefix = tenantSlug ? `/${tenantSlug}` : "";

  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [people, setPeople] = useState<SpeakerPerson[]>([]);
  const [labels, setLabels] = useState<Record<string, string>>({});
  const [hidden, setHidden] = useState<string[]>([]);
  const [extra, setExtra] = useState<{ id: string; label: string }[]>([]);
  const [genders, setGenders] = useState<Record<string, SpeakerGender>>({});
  // null = the district has not edited the list, so it follows the seed.
  const [phrases, setPhrases] = useState<string[] | null>(null);
  const [newSpeaker, setNewSpeaker] = useState("");
  const [newPhrase, setNewPhrase] = useState("");
  const [status, setStatus] = useState<SaveStatus>("");
  // Tells the settings modal whether a save is running or failed, so closing it
  // does not discard an edit that never saved.
  const guard = useSaveGuard();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(`${prefix}/api/minutes/speakers`, { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : Promise.reject(res.status)))
      .then(
        (data: {
          people: SpeakerPerson[];
          config: MinutesSpeakersConfig;
          phrases: string[];
          phrasesAreDefault: boolean;
        }) => {
          if (cancelled) return;
          setPeople(data.people);
          setLabels(data.config.labels);
          setHidden(data.config.hidden);
          setExtra(data.config.extra);
          setGenders(data.config.genders);
          setPhrases(data.phrasesAreDefault ? null : data.phrases);
          setLoaded(true);
        }
      )
      .catch(() => {
        if (!cancelled) setLoadError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [prefix]);

  const shownPhrases = phrases ?? DEFAULT_PLACEHOLDER_PHRASES;
  const board = useMemo(() => people.filter((p) => isBoard(p.role)), [people]);
  const admins = useMemo(() => people.filter((p) => !isBoard(p.role)), [people]);

  async function save(next: {
    labels?: Record<string, string>;
    hidden?: string[];
    extra?: { id: string; label: string }[];
    genders?: Record<string, SpeakerGender>;
    phrases?: string[] | null;
  }) {
    const nextExtra = next.extra ?? extra;
    // Only genders for people still on the list: a removed extra speaker
    // takes theirs with them.
    const known = new Set([...people.map((p) => p.id), ...nextExtra.map((e) => e.id)]);
    const cfgLabels = next.labels ?? labels;
    const config: MinutesSpeakersConfig = {
      // Only overrides worth keeping: a blank or unchanged label is the name.
      labels: Object.fromEntries(
        Object.entries(cfgLabels)
          .map(([id, l]) => [id, l.trim()] as const)
          .filter(([id, l]) => l && l !== people.find((p) => p.id === id)?.name)
      ),
      hidden: next.hidden ?? hidden,
      extra: nextExtra,
      genders: Object.fromEntries(Object.entries(next.genders ?? genders).filter(([id]) => known.has(id))),
    };
    const nextPhrases = next.phrases !== undefined ? next.phrases : phrases;
    setStatus("saving");
    setError(null);
    guard.saving();
    try {
      const res = await fetch(`${prefix}/api/settings`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          [MINUTES_SPEAKERS_SETTING_KEY]: JSON.stringify(config),
          [MINUTES_PLACEHOLDER_PHRASES_SETTING_KEY]: nextPhrases === null ? "" : JSON.stringify(nextPhrases),
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || "Could not save");
      }
      announceSettingsChange([MINUTES_SPEAKERS_SETTING_KEY, MINUTES_PLACEHOLDER_PHRASES_SETTING_KEY]);
      setStatus("saved");
      guard.saved();
    } catch (err) {
      setStatus("error");
      const message = err instanceof Error ? err.message : "Could not save";
      setError(message);
      guard.failed(message);
    }
  }

  function toggleHidden(id: string) {
    const next = hidden.includes(id) ? hidden.filter((h) => h !== id) : [...hidden, id];
    setHidden(next);
    void save({ hidden: next });
  }

  function addSpeaker() {
    const label = newSpeaker.trim().slice(0, MAX_LABEL_LENGTH);
    if (!label) return;
    const next = [...extra, { id: crypto.randomUUID(), label }];
    setExtra(next);
    setNewSpeaker("");
    void save({ extra: next });
  }

  function removeSpeaker(id: string) {
    const next = extra.filter((e) => e.id !== id);
    setExtra(next);
    void save({ extra: next });
  }

  function addPhrase() {
    const phrase = newPhrase.trim().replace(/\s+/g, " ").slice(0, MAX_PHRASE_LENGTH);
    if (!phrase) return;
    setNewPhrase("");
    if (shownPhrases.some((p) => p.toLowerCase() === phrase.toLowerCase())) return;
    const next = [...shownPhrases, phrase].slice(0, MAX_PHRASES);
    setPhrases(next);
    void save({ phrases: next });
  }

  function removePhrase(phrase: string) {
    const next = shownPhrases.filter((p) => p !== phrase);
    setPhrases(next);
    void save({ phrases: next });
  }

  function resetPhrases() {
    setPhrases(null);
    void save({ phrases: null });
  }

  function setGender(id: string, value: string) {
    const next = { ...genders };
    if ((SPEAKER_GENDERS as readonly string[]).includes(value)) next[id] = value as SpeakerGender;
    else delete next[id];
    setGenders(next);
    void save({ genders: next });
  }

  // Sets the honorific option in Draft Minutes' picker ("Mr. Lee"). Left
  // unset, the picker offers the name and last name only — it never guesses.
  const genderSelect = (id: string, who: string, disabled = false) => (
    <select
      value={genders[id] ?? ""}
      disabled={disabled}
      onChange={(e) => setGender(id, e.target.value)}
      aria-label={`Gender for ${who}`}
      className="shrink-0 rounded-lg px-2 py-2 md:w-40"
      style={{ ...INPUT_STYLE, opacity: disabled ? 0.6 : 1 }}
    >
      <option value="">Gender…</option>
      {SPEAKER_GENDERS.map((g) => (
        <option key={g} value={g}>
          {GENDER_LABELS[g]}
        </option>
      ))}
    </select>
  );

  const personRow = (p: SpeakerPerson) => {
    const off = hidden.includes(p.id);
    return (
      <div key={p.id} className="flex flex-col gap-1.5 py-2 md:flex-row md:items-center md:gap-3">
        <label
          className="flex min-w-0 items-center gap-2 md:w-56 md:shrink-0"
          style={{ color: off ? "var(--text-light)" : "var(--text)", fontSize: "0.9375rem" }}
        >
          <input type="checkbox" checked={!off} onChange={() => toggleHidden(p.id)} />
          <span className="truncate" style={{ textDecoration: off ? "line-through" : undefined }}>
            {p.name}
          </span>
        </label>
        <input
          type="text"
          value={labels[p.id] ?? ""}
          disabled={off}
          maxLength={MAX_LABEL_LENGTH}
          placeholder={p.name}
          aria-label={`How ${p.name} appears in minutes`}
          onChange={(e) => setLabels((l) => ({ ...l, [p.id]: e.target.value }))}
          onBlur={() => void save({})}
          className="w-full min-w-0 rounded-lg px-3 py-2"
          style={{ ...INPUT_STYLE, opacity: off ? 0.6 : 1 }}
        />
        {genderSelect(p.id, p.name, off)}
      </div>
    );
  };

  const groupHeading = (text: string) => (
    <div
      className="mt-4 font-semibold uppercase tracking-wider"
      style={{ fontSize: "0.75rem", color: "var(--text-light)" }}
    >
      {text}
    </div>
  );

  return (
    <div id="meeting-speakers" data-setting="minutesSpeakers" className="scroll-mt-4">
      <FadeIn
        delay={0.06}
        className="mb-6 rounded-xl p-6"
        style={{ background: "var(--card)", border: "1px solid var(--border-light)", boxShadow: "var(--shadow-sm)" }}
      >
        <div className="mb-2 flex items-center justify-between gap-3">
          <h2
            className="flex items-center gap-2 font-semibold uppercase tracking-widest"
            style={{ fontSize: "0.9375rem", color: "var(--text-light)" }}
          >
            Speakers
          </h2>
          <span aria-live="polite" style={{ fontSize: "0.8125rem", color: status === "error" ? "var(--danger)" : "var(--text-light)" }}>
            {status === "saving" ? "Saving…" : status === "saved" ? "Saved" : status === "error" ? error : ""}
          </span>
        </div>
        <p className="mb-2" style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>
          Who you can pick from when replacing a placeholder in Draft Minutes.
        </p>

        {loadError ? (
          <p style={{ fontSize: "0.875rem", color: "var(--danger)" }}>Could not load the speaker list.</p>
        ) : !loaded ? (
          <p style={{ fontSize: "0.875rem", color: "var(--text-muted)" }}>Loading…</p>
        ) : (
          <>
            {groupHeading("Board")}
            {board.length ? (
              board.map(personRow)
            ) : (
              <p className="py-2" style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>
                No board members in Users yet.
              </p>
            )}

            {groupHeading("Administrators")}
            {admins.length ? (
              admins.map(personRow)
            ) : (
              <p className="py-2" style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>
                No administrators in Users yet.
              </p>
            )}

            {groupHeading("Other speakers")}
            <p className="mb-1" style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>
              People who speak at meetings but don&apos;t sign in: a business manager, the board attorney, a student
              representative.
            </p>
            {extra.map((e) => (
              <div key={e.id} className="flex items-center gap-2 py-1.5">
                <input
                  type="text"
                  value={e.label}
                  maxLength={MAX_LABEL_LENGTH}
                  aria-label="Speaker as they appear in minutes"
                  onChange={(ev) =>
                    setExtra((list) => list.map((x) => (x.id === e.id ? { ...x, label: ev.target.value } : x)))
                  }
                  onBlur={() => {
                    if (!e.label.trim()) removeSpeaker(e.id);
                    else void save({});
                  }}
                  className="w-full min-w-0 rounded-lg px-3 py-2"
                  style={INPUT_STYLE}
                />
                {genderSelect(e.id, e.label)}
                <button
                  type="button"
                  onClick={() => removeSpeaker(e.id)}
                  aria-label={`Remove ${e.label}`}
                  className="shrink-0 rounded-md p-2 transition-colors hover:bg-black/5"
                  style={{ color: "var(--text-muted)" }}
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            ))}
            <form
              className="flex items-center gap-2 py-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                addSpeaker();
              }}
            >
              <input
                type="text"
                value={newSpeaker}
                maxLength={MAX_LABEL_LENGTH}
                onChange={(e) => setNewSpeaker(e.target.value)}
                placeholder="e.g., Business Manager Chen"
                className="w-full min-w-0 rounded-lg px-3 py-2"
                style={INPUT_STYLE}
              />
              <button
                type="submit"
                disabled={!newSpeaker.trim()}
                className="flex shrink-0 items-center gap-1 rounded-lg px-3 py-2 font-medium transition-opacity disabled:opacity-50"
                style={{ background: "var(--primary-700)", color: "white", fontSize: "0.875rem" }}
              >
                <Plus className="h-4 w-4" /> Add
              </button>
            </form>

            <div className="mt-5 pt-4" style={{ borderTop: "1px solid var(--border-light)" }}>
              <div className="mb-1 flex items-center justify-between gap-3">
                <span className="font-medium" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
                  Phrases to underline
                </span>
                {phrases !== null && (
                  <button
                    type="button"
                    onClick={resetPhrases}
                    className="flex items-center gap-1 transition-colors hover:underline"
                    style={{ fontSize: "0.875rem", color: "var(--text-light)" }}
                  >
                    <RotateCcw className="h-3.5 w-3.5" /> Reset to defaults
                  </button>
                )}
              </div>
              <p className="mb-2" style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>
                Draft Minutes puts a dashed underline under these words as a reminder to check who was speaking. Not case
                sensitive. The underline is never saved or printed.
              </p>
              <div className="flex flex-wrap gap-1.5">
                {shownPhrases.map((p) => (
                  <span
                    key={p}
                    className="flex items-center gap-1 rounded-full py-1 pl-3 pr-1.5"
                    style={{ background: "var(--surface)", border: "1px solid var(--border)", fontSize: "0.8125rem", color: "var(--text)" }}
                  >
                    {p}
                    <button
                      type="button"
                      onClick={() => removePhrase(p)}
                      aria-label={`Remove "${p}"`}
                      className="rounded-full p-0.5 transition-colors hover:bg-black/10"
                      style={{ color: "var(--text-muted)" }}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
              <form
                className="mt-2 flex items-center gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  addPhrase();
                }}
              >
                <input
                  type="text"
                  value={newPhrase}
                  maxLength={MAX_PHRASE_LENGTH}
                  onChange={(e) => setNewPhrase(e.target.value)}
                  placeholder="Add a phrase, e.g., the board attorney"
                  className="w-full min-w-0 rounded-lg px-3 py-2"
                  style={INPUT_STYLE}
                />
                <button
                  type="submit"
                  disabled={!newPhrase.trim() || shownPhrases.length >= MAX_PHRASES}
                  className="flex shrink-0 items-center gap-1 rounded-lg px-3 py-2 font-medium transition-opacity disabled:opacity-50"
                  style={{ background: "var(--primary-700)", color: "white", fontSize: "0.875rem" }}
                >
                  <Plus className="h-4 w-4" /> Add
                </button>
              </form>
            </div>
          </>
        )}
      </FadeIn>
    </div>
  );
}
