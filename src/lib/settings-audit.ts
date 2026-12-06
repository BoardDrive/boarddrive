/**
 * The pure half of the settings audit: which submitted values are real
 * changes, and what may be kept of them. No database, no session — the writer
 * is `settings-audit-server.ts`.
 *
 * Why this exists: `settings.updated_at` is stamped on every key the Settings
 * page submits, changed or not, so it cannot say when a value changed. Only a
 * row per actual change can.
 */
import { MINUTES_HEADER_IMAGE_SETTING_KEY } from "@/lib/minutes/header-image";

/** What wrote the change. Stored as text, so a new writer is a new literal, not a migration. */
export type SettingsAuditSource = "settings_page" | "billing_upgrade" | "self_host_setup";

/**
 * Keys whose values are never kept: inline images. A data URL is hundreds of
 * kilobytes of noise in an audit table, and the fact that the logo changed
 * (and who changed it) is the whole of what anyone wants from the row.
 */
const AUDIT_WITHHELD_KEYS: ReadonlySet<string> = new Set([
  "brandLogo",
  MINUTES_HEADER_IMAGE_SETTING_KEY,
]);

/**
 * Longest value kept verbatim. Settings are booleans, enums, short names and
 * address lists; anything longer is withheld rather than truncated, because a
 * silently clipped value reads as the real one.
 */
export const AUDIT_VALUE_MAX_CHARS = 2000;

export interface SettingsActor {
  /** The real person. For an impersonated session this is the impersonator. */
  userId: string | null;
  label: string | null;
  /** Who they were acting as, when impersonating. */
  actingAsLabel: string | null;
}

/** A writer that is not a person: a webhook, a migration step. */
export function systemActor(label: string): SettingsActor {
  return { userId: null, label, actingAsLabel: null };
}

interface SettingsAuditRow {
  key: string;
  oldValue: string | null;
  newValue: string | null;
  redacted: boolean;
  actorUserId: string | null;
  actorLabel: string | null;
  actingAsLabel: string | null;
  source: SettingsAuditSource;
}

interface SettingChange {
  key: string;
  /** Null: the key had no row before. */
  oldValue: string | null;
  newValue: string;
}

/**
 * The submitted entries that differ from what is stored.
 *
 * A key with no stored row is a change even when the new value equals the
 * default: the district's stored state did change, and "this key was first
 * written at 14:32" is exactly the fact that explains a materialized default.
 * A later key in `submitted` wins over an earlier one, matching the single
 * upsert that follows.
 */
export function diffSettings(
  stored: ReadonlyMap<string, string>,
  submitted: ReadonlyArray<readonly [string, string]>,
): SettingChange[] {
  const latest = new Map<string, string>();
  for (const [key, value] of submitted) latest.set(key, value);

  const changes: SettingChange[] = [];
  for (const [key, newValue] of latest) {
    const oldValue = stored.has(key) ? (stored.get(key) as string) : null;
    if (oldValue === newValue) continue;
    changes.push({ key, oldValue, newValue });
  }
  return changes;
}

function shouldWithhold(change: SettingChange): boolean {
  if (AUDIT_WITHHELD_KEYS.has(change.key)) return true;
  return (
    change.newValue.length > AUDIT_VALUE_MAX_CHARS ||
    (change.oldValue?.length ?? 0) > AUDIT_VALUE_MAX_CHARS
  );
}

export function buildAuditRows(
  changes: readonly SettingChange[],
  actor: SettingsActor,
  source: SettingsAuditSource,
): SettingsAuditRow[] {
  return changes.map((change) => {
    const withheld = shouldWithhold(change);
    return {
      key: change.key,
      oldValue: withheld ? null : change.oldValue,
      newValue: withheld ? null : change.newValue,
      redacted: withheld,
      actorUserId: actor.userId,
      actorLabel: actor.label,
      actingAsLabel: actor.actingAsLabel,
      source,
    };
  });
}
