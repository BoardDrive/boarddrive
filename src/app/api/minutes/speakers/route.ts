import { NextResponse } from "next/server";
import { inArray } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";
import { getTenantDb } from "@/lib/db/tenant-db";
import { settings } from "@/lib/db/schema";
import { getMinutesSpeakerPeople } from "@/lib/board-roster";
import {
  MINUTES_PLACEHOLDER_PHRASES_SETTING_KEY,
  MINUTES_SPEAKERS_SETTING_KEY,
  parsePlaceholderPhrases,
  parseSpeakersConfig,
  resolveSpeakers,
} from "@/lib/minutes-speakers";

// GET /api/minutes/speakers — the minutes editor's "Replace with name" list and
// the phrases it underlines, plus the raw pieces Settings → Meeting edits
// (`people` pulled in from the roster, the district's `config` over them, and
// whether the phrase list is still the seed).
//
// Read straight from the settings table rather than the 60s settings cache:
// the Settings card saves and immediately re-reads, and a cached read on
// another instance would show the edit as lost.
export async function GET() {
  const result = await requireRole("SUPERUSER", "ADMIN", "PLATFORM_ADMIN");
  if ("response" in result) return result.response;

  try {
    const db = await getTenantDb();
    const [people, rows] = await Promise.all([
      getMinutesSpeakerPeople(db),
      db
        .select({ key: settings.key, value: settings.value })
        .from(settings)
        .where(inArray(settings.key, [MINUTES_SPEAKERS_SETTING_KEY, MINUTES_PLACEHOLDER_PHRASES_SETTING_KEY])),
    ]);
    const stored = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    const config = parseSpeakersConfig(stored[MINUTES_SPEAKERS_SETTING_KEY]);
    const phrasesRaw = stored[MINUTES_PLACEHOLDER_PHRASES_SETTING_KEY];
    return NextResponse.json({
      speakers: resolveSpeakers(people, config),
      phrases: parsePlaceholderPhrases(phrasesRaw),
      phrasesAreDefault: !phrasesRaw,
      people: people.sort((a, b) => a.name.localeCompare(b.name)),
      config,
    });
  } catch (err) {
    console.error("[/api/minutes/speakers] failed:", err);
    return NextResponse.json({ error: "Could not load the speaker list" }, { status: 500 });
  }
}
