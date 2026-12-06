import { NextRequest, NextResponse } from "next/server";
import { start } from "workflow/api";
import { getTenantDb, type TenantDatabase } from "@/lib/db/tenant-db";
import { meetings, jobs } from "@/lib/db/schema";
import { eq, and, desc } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";
import { boardAudioWindowOpen } from "@/lib/permissions";
import { getTenantId } from "@/lib/tenant";
import { requireFeature } from "@/lib/features-server";
import { podcastScriptWorkflow } from "@/ee";
import { aiActorFor, type AiActor } from "@/lib/ai-privacy";
import {
  PODCAST_SPEAKERS,
  parsePodcastScript,
  type PodcastLine,
  type PodcastScript,
  type PodcastSpeaker,
} from "@/lib/podcast-types";
import type { Role } from "@/lib/types";
import { requireAiQuota } from "@/lib/ai-quota";

/** Roles that may generate and edit the script. */
const EDITOR_ROLES: Role[] = ["PLATFORM_ADMIN", "SUPERUSER", "ADMIN"];
/** Roles that may read a published meeting's script. */
const READER_ROLES: Role[] = [...EDITOR_ROLES, "BOARD_PRESIDENT", "BOARD_MEMBER"];

const MAX_LINES = 400;
const MAX_LINE_CHARS = 5000;

type AuthorizeOk = {
  meeting: { id: string; status: string; podcastScript: string | null; date: string; podcastAudioVisibleToBoard: boolean };
  db: TenantDatabase;
  actor: AiActor;
};
type AuthorizeErr = { error: NextResponse };

/**
 * Shared gate: role → capability → tenant-scoped meeting lookup.
 * `mode: "edit"` restricts to EDITOR_ROLES; `"read"` also allows board members,
 * on the same terms as the audio itself (GET …/podcast-audio): the meeting is
 * published, an admin has shared the podcast with the board
 * (`podcastAudioVisibleToBoard`), and the board's week-long window is open.
 * The script is the audio's full text, so a looser rule here would let a board
 * member read an episode the admin has not released to them.
 *
 * The plan check, the master AI switch, and the per-district podcast toggle
 * are all folded into `requireFeature` — see src/lib/features.ts.
 */
async function authorize(
  meetingId: string,
  mode: "read" | "edit"
): Promise<AuthorizeOk | AuthorizeErr> {
  const roles = mode === "edit" ? EDITOR_ROLES : READER_ROLES;
  const auth = await requireRole(...roles);
  if ("response" in auth) return { error: auth.response };

  const gate = await requireFeature("aiPodcastEnabled");
  if (gate) return { error: gate };

  const db = await getTenantDb();
  const meeting = await db.query.meetings.findFirst({
    where: eq(meetings.id, meetingId),
    columns: { id: true, status: true, podcastScript: true, date: true, podcastAudioVisibleToBoard: true },
  });
  if (!meeting) {
    return { error: NextResponse.json({ error: "Meeting not found" }, { status: 404 }) };
  }

  // Board members only see the script once the agenda is public.
  const isEditor = EDITOR_ROLES.includes(auth.user.role);
  if (
    !isEditor &&
    (meeting.status !== "PUBLISHED" ||
      !meeting.podcastAudioVisibleToBoard ||
      !boardAudioWindowOpen(meeting.date))
  ) {
    return { error: NextResponse.json({ error: "Meeting not found" }, { status: 404 }) };
  }

  return { meeting, db, actor: aiActorFor(auth.user) };
}

// GET /api/meetings/[id]/podcast-script — fetch the saved script, plus the
// latest generation job's status so the client can resume polling after a
// closed tab or a page reload.
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const result = await authorize(id, "read");
  if ("error" in result) return result.error;

  const job = await result.db.query.jobs.findFirst({
    where: and(eq(jobs.meetingId, id), eq(jobs.type, "PODCAST"), eq(jobs.step, "script")),
    orderBy: [desc(jobs.createdAt)],
    columns: { id: true, status: true, errorMessage: true },
  });

  return NextResponse.json({
    meetingId: id,
    script: parsePodcastScript(result.meeting.podcastScript),
    job: job ? { id: job.id, status: job.status, errorMessage: job.errorMessage } : null,
  });
}

// POST /api/meetings/[id]/podcast-script — kick off (or restart) script
// generation as a durable background workflow. Runs independently of this
// request/response — it keeps going even if the browser tab is closed.
// Returns 202 immediately; the client polls GET for progress.
export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const result = await authorize(id, "edit");
  if ("error" in result) return result.error;

  // Only this handler generates — GET reads the saved script and PUT saves an
  // edited one, so the charge lives here rather than in the shared authorize().
  const quota = await requireAiQuota();
  if (quota) return quota;

  const tenantId = await getTenantId();
  if (!tenantId) {
    return NextResponse.json({ error: "Tenant context missing" }, { status: 400 });
  }

  const [job] = await result.db
    .insert(jobs)
    .values({
      meetingId: id,
      type: "PODCAST",
      step: "script",
      status: "PENDING",
      payload: JSON.stringify({}),
    })
    .returning({ id: jobs.id });

  try {
    await start(podcastScriptWorkflow, [
      { meetingId: id, tenantId, jobId: job.id, actor: result.actor },
    ]);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[/api/meetings/[id]/podcast-script] failed to start workflow:", message);
    await result.db
      .update(jobs)
      .set({ status: "FAILED", completedAt: new Date(), errorMessage: message })
      .where(eq(jobs.id, job.id));
    return NextResponse.json(
      { error: "Could not start script generation. Please try again." },
      { status: 502 }
    );
  }

  return NextResponse.json({ meetingId: id, jobId: job.id, status: "PENDING" }, { status: 202 });
}

/** Validate the edited line array coming back from the review page. */
function parseLines(value: unknown): PodcastLine[] | string {
  if (!Array.isArray(value)) return "lines must be an array";
  if (value.length === 0) return "lines cannot be empty";
  if (value.length > MAX_LINES) return `lines cannot exceed ${MAX_LINES} entries`;

  const lines: PodcastLine[] = [];
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null) return "each line must be an object";
    const line = entry as Record<string, unknown>;
    if (!PODCAST_SPEAKERS.includes(line.speaker as PodcastSpeaker)) {
      return `speaker must be one of ${PODCAST_SPEAKERS.join(", ")}`;
    }
    if (typeof line.text !== "string") return "text must be a string";
    const text = line.text.trim();
    if (text.length === 0) return "text cannot be empty";
    if (text.length > MAX_LINE_CHARS) return `text cannot exceed ${MAX_LINE_CHARS} characters`;
    lines.push({ speaker: line.speaker as PodcastSpeaker, text });
  }
  return lines;
}

// PUT /api/meetings/[id]/podcast-script — save the reviewed/edited script
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const result = await authorize(id, "edit");
  if ("error" in result) return result.error;

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = parseLines(body.lines);
  if (typeof parsed === "string") {
    return NextResponse.json({ error: parsed }, { status: 400 });
  }

  const existing = parsePodcastScript(result.meeting.podcastScript);
  const script: PodcastScript = {
    version: 1,
    lines: parsed,
    generatedAt: existing?.generatedAt || new Date().toISOString(),
    editedAt: new Date().toISOString(),
  };

  await result.db
    .update(meetings)
    .set({ podcastScript: JSON.stringify(script), updatedAt: new Date() })
    .where(eq(meetings.id, id));

  return NextResponse.json({ meetingId: id, script });
}
