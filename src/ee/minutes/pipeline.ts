/**
 * In-house minutes generation pipeline.
 *
 * Sequence:
 *   1. resolve-transcript  — Supadata for YouTube, ai.transcribe() for audio,
 *                            passthrough for uploaded transcript text.
 *   1b. archive transcript — the verbatim transcript is written to
 *                            `meeting_transcripts` (+ hosted text body) so it
 *                            outlives the email. Side effect, not a step: it
 *                            never fails the run and takes no budget of its
 *                            own (see `transcriptArchive` below).
 *   2. generate-minutes    — LLM via the existing src/ee/ai router.
 *   3. generate-brief      — LLM generates a public-facing Board Brief.
 *   4. build-docx          — Render notes JSON and brief text to .docx files.
 *   5. send-email          — Resend email with three attachments:
 *                            notes DOCX, brief DOCX, raw transcript TXT.
 *
 * The pipeline runs synchronously inside one Fluid Compute invocation. Every
 * step writes its current state to the `jobs` table so failures are visible
 * without scraping logs. On terminal failure we mark the job FAILED and send
 * the requester a "minutes generation failed" email so they can retry.
 *
 * Everything here is on a clock. The invocation has a hard `maxDuration`, and
 * being killed at that wall is the worst outcome available: the catch block
 * below never runs, the job stays PROCESSING forever, and the requester — who
 * only ever hears from this pipeline by email — hears nothing at all. So the
 * pipeline holds a budget shorter than the platform's and hands each step a
 * slice of it, keeping enough in reserve to mark the job FAILED and send the
 * failure email. Steps that are optional (the board brief) are skipped rather
 * than allowed to push the run past the wall.
 *
 * Triggered after the HTTP response is sent via Next.js's after(). Callers
 * must pass tenantId so settings/prompts resolve correctly even outside a
 * tenant-scoped HTTP request — after() runs past the request, and a batch
 * caller iterating over tenants has no request context at all.
 */
import { parseTimedTranscript } from "@/ee/minutes/transcript-parse";
import { getTenantDb, type TenantDatabase } from "@/lib/db/tenant-db";
import {
  jobs,
  users,
  type JobStep,
  type JobStatus,
} from "@/lib/db/schema";
import { and, eq, inArray, lt, notLike } from "drizzle-orm";
import {
  ABANDONED_MINUTES_JOB_MESSAGE,
  MINUTES_JOB_ABANDONED_AFTER_MS,
} from "@/lib/minutes-job-staleness";
import {
  generateMeetingMinutes,
  generateBoardBrief,
  type SummarySection,
  type MinutesDetailLevel,
} from "@/ee/ai";
import { AiTimeoutError, Deadline, formatSeconds, withTimeout } from "@/ee/ai/deadline";
import { fetchYoutubeTranscript, transcribeAudio } from "@/ee/transcripts";
import { runWithAiUsageContext } from "@/lib/ai-usage-context";
import type { TranscriptResult } from "@/ee/ai/minutes-shared";
import { downloadFileStream } from "@/lib/google/drive";
import { credentialForTenant } from "@/lib/google/drive-credential";
import { tenantStore } from "@/lib/storage/tenant-store";
import { assertKeyForTenant } from "@/lib/storage/paths";
import { buildMinutesDocx, buildBriefDocx } from "./docx";
import { sendMinutesEmail, sendMinutesFailureEmail } from "./email";
import { audioRefForInput, loadStoredTranscript, persistMeetingTranscript } from "./transcript-store";
import type { MinutesOutput } from "@/ee/ai/minutes-shared";

// ── Time budgets ─────────────────────────────────────────────────────
//
// Keep FUNCTION_BUDGET_MS in sync with `maxDuration` in
// src/app/api/meetings/[id]/generate-minutes/route.ts.

const FUNCTION_BUDGET_MS = 800_000;

/** Held back so a blown budget still leaves room to mark the job FAILED and email the requester. */
const SHUTDOWN_RESERVE_MS = 45_000;

/** Held back for DOCX rendering and the delivery email. */
const DELIVERY_RESERVE_MS = 60_000;

/** Transcription of a long meeting is slow but not unbounded. */
const TRANSCRIPT_MAX_MS = 420_000;

/** Let an async transcript poll loop time out just before the wrapper around it does. */
const POLL_GIVEUP_MARGIN_MS = 10_000;

/** Below this there is no point starting the LLM — it will not finish. */
const MINUTES_MIN_BUDGET_MS = 120_000;

/** The brief is one short page; it never needs more than this. */
const BRIEF_MAX_MS = 120_000;

/** Skip the brief rather than start one that cannot finish. */
const BRIEF_MIN_BUDGET_MS = 30_000;

/**
 * The longest the run waits at the end for the transcript archive to land.
 *
 * It is collected rather than abandoned so an invocation does not end with the
 * write in flight, but it is a side effect: a storage call that has wedged
 * must not hold the function open toward the wall the whole budget exists to
 * stay clear of.
 */
const ARCHIVE_COLLECT_MS = 15_000;

/**
 * Wait for the transcript archive without letting it change the outcome.
 *
 * Runs after the job's status and the email are already written, so whatever
 * happens here the requester has their result.
 */
async function collectTranscriptArchive(
  archive: Promise<void> | null,
  jobId: string
): Promise<void> {
  if (!archive) return;
  try {
    await withTimeout(archive, ARCHIVE_COLLECT_MS, "Transcript archive");
  } catch (err) {
    console.warn(
      `[minutes-pipeline] Transcript archive for job ${jobId} did not finish in time:`,
      err
    );
  }
}

/**
 * Mark jobs that outlived their invocation as FAILED.
 *
 * Before this file had a budget, a killed invocation left its job row in
 * PROCESSING permanently: the UI and anyone reading the table saw work that
 * was never going to finish. The budget below should prevent that, but a
 * process can still die for reasons it cannot catch (OOM, deploy mid-run), so
 * the next run sweeps up after the last one. Failures here are logged and
 * ignored — reaping is housekeeping, not part of the job.
 */
async function failStaleJobs(db: TenantDatabase): Promise<void> {
  try {
    // Same rule readers apply (src/lib/minutes-job-staleness.ts). Segmented
    // runs are durable, not bound to one invocation, and are left alone.
    const cutoff = new Date(Date.now() - MINUTES_JOB_ABANDONED_AFTER_MS);
    const reaped = await db
      .update(jobs)
      .set({
        status: "FAILED",
        completedAt: new Date(),
        errorMessage: ABANDONED_MINUTES_JOB_MESSAGE,
      })
      .where(
        and(
          eq(jobs.type, "AUTO_MINUTES"),
          inArray(jobs.status, ["PENDING", "PROCESSING"]),
          lt(jobs.createdAt, cutoff),
          notLike(jobs.payload, '%"runner":"segmented"%')
        )
      )
      .returning({ id: jobs.id });
    if (reaped.length) {
      console.warn(
        `[minutes-pipeline] Marked ${reaped.length} abandoned job(s) FAILED: ` +
          reaped.map((r) => r.id).join(", ")
      );
    }
  } catch (err) {
    console.warn("[minutes-pipeline] Stale job sweep failed:", err);
  }
}

// Strip transcript timestamps + collapse whitespace + trim trailing punctuation.
// Preserves case so DOCX/brief readers see the title cased as the LLM wrote it.
// Applied only to the copy persisted in `jobs.result` so the matcher in
// AiNotesReviewModal can bind AI items to agenda items without false misses.
function normalizeAiTitle(raw: string): string {
  let s = raw;
  // Repeatedly strip trailing [hh:mm:ss] / [mm:ss] markers (some outputs append more than one).
  while (true) {
    const next = s.replace(/\s*\[\d{1,2}:\d{2}(?::\d{2})?\]\s*$/, "");
    if (next === s) break;
    s = next;
  }
  s = s.replace(/\s+/g, " ").trim();
  s = s.replace(/[.:–—]+$/, "").trim();
  return s;
}

function normalizeMinutesOutputForPersistence(m: MinutesOutput): MinutesOutput {
  return {
    ...m,
    agendaItems: m.agendaItems.map((item) => ({
      ...item,
      title: normalizeAiTitle(item.title),
    })),
  };
}

export type MinuteInput =
  | { kind: "youtube"; url: string }
  /** Audio already in Google Drive — server downloads via service account. */
  | { kind: "audio-drive"; driveFileId: string; mimeType?: string }
  /** Audio in the district's hosted bucket, under the key /audio-upload-session
   *  minted for this meeting (checked by /generate-minutes before dispatch). */
  | { kind: "audio-hosted"; storageKey: string; mimeType?: string }
  | { kind: "transcript"; text: string }
  /**
   * A transcript an earlier run already stored for this meeting — the re-run
   * source. Resolves from the database, costs no transcription, and writes no
   * new `meeting_transcripts` row: the row it points at is already the record.
   */
  | { kind: "stored"; meetingId: string; transcriptId: string };
// An "audio-url" variant used to sit alongside these: an arbitrary caller-
// supplied http(s) URL handed straight to the STT provider. It had no UI and
// no way to prove the URL wasn't an internal address, so it was a
// server-side-request-forgery hole with no product behind it. The Drive
// and hosted paths above are the supported routes — each verifies the file
// belongs to this meeting before reading a byte.

export interface RunMinutesPipelineArgs {
  jobId: string;
  /** The meeting the transcript and minutes belong to — the row the stored
   *  transcript is filed under. */
  meetingId: string;
  /** Tenant whose settings/prompts should be used. Required: this runs outside
   *  a tenant-scoped request context, so an unset tenantId would silently
   *  resolve against the default tenant's settings. */
  tenantId: string;
  recipients: string[];
  meeting: {
    title: string;
    date: string;
    type: string;
    sections: SummarySection[];
  };
  districtName: string;
  detailLevel: MinutesDetailLevel;
  input: MinuteInput;
  /**
   * A transcript already resolved and stored for this job — the segmented
   * workflow's fallback. When set, `input` is not re-resolved and the
   * archive write is skipped (the row already exists; a second insert would
   * hit the unique on `job_id`).
   *
   * Passed with its segments intact, NOT flattened into a `transcript` input:
   * the minutes prompt stamps motions and votes from the segment timestamps
   * and reads speaker labels from them, so a flattened text body produces
   * minutes with neither.
   */
  resolvedTranscript?: TranscriptResult;
}

async function setJobStep(db: TenantDatabase, jobId: string, step: JobStep): Promise<void> {
  await db.update(jobs).set({ step }).where(eq(jobs.id, jobId));
}

async function setJobStatus(
  db: TenantDatabase,
  jobId: string,
  status: JobStatus,
  extras: { errorMessage?: string; result?: string } = {}
): Promise<void> {
  const update: Record<string, unknown> = { status };
  if (status === "PROCESSING") update.startedAt = new Date();
  if (status === "COMPLETED" || status === "FAILED") update.completedAt = new Date();
  if (extras.errorMessage) update.errorMessage = extras.errorMessage;
  if (extras.result) update.result = extras.result;
  await db.update(jobs).set(update).where(eq(jobs.id, jobId));
}

/**
 * Exported for the segmented workflow, which resolves the transcript in its
 * own durable step so a failed section retries without re-transcribing. Kept
 * here rather than moved so the single-pass path it was written for keeps one
 * definition of what each input kind means.
 */
export async function resolveTranscript(
  input: MinuteInput,
  tenantId: string,
  budgetMs: number
): Promise<TranscriptResult> {
  if (input.kind === "youtube") {
    // Captions only. Nothing here asks Supadata to transcribe a captionless
    // video: that is billed per minute of video and skips the retention
    // guarantee the Deepgram path asserts, and the audio upload the dialog
    // now points at is both cheaper and already private. The budget is still
    // threaded through for the async path in case that changes.
    return fetchYoutubeTranscript(input.url, {
      timeBudgetMs: Math.max(30_000, budgetMs - POLL_GIVEUP_MARGIN_MS),
    });
  }
  if (input.kind === "audio-drive") {
    // Streamed, never buffered: Drive's response body is piped straight into
    // the transcription request. Downloading the whole recording first ran
    // the instance out of memory on long meetings, killing it before the job
    // could be marked FAILED.
    const cred = await credentialForTenant(tenantId);
    const { stream, contentLength, contentType } = await downloadFileStream(cred, input.driveFileId);
    const sizeBytes = contentLength ? Number(contentLength) : undefined;
    return transcribeAudio({
      audio: stream,
      mimeType: input.mimeType ?? contentType ?? undefined,
      sizeBytes: Number.isFinite(sizeBytes) ? sizeBytes : undefined,
    });
  }
  if (input.kind === "audio-hosted") {
    // Re-asserted here, not only in the route: this runs as a durable step
    // that takes its input from a payload, and the tenant prefix is what keeps
    // it in this district's bucket.
    // Streamed for the same reason as the Drive branch above.
    assertKeyForTenant(input.storageKey, tenantId);
    const { stream, size, contentType } = await (await tenantStore(tenantId)).getStream(input.storageKey);
    return transcribeAudio({
      audio: stream,
      mimeType: input.mimeType ?? contentType ?? undefined,
      sizeBytes: size ?? undefined,
    });
  }
  // A caption or timestamped export keeps its timing, which is what lets the
  // segmented run align the agenda. A file with none stays raw text, as before.
  if (input.kind === "transcript") return parseTimedTranscript(input.text) ?? { text: input.text };
  if (input.kind === "stored") return loadStoredTranscript(tenantId, input.meetingId, input.transcriptId);
  throw new Error("Unknown input kind");
}

/** The spelling dictionary for a tenant, for callers outside this pipeline
 *  (the segmented workflow) that have a tenantId but no handle. */
export async function customDictionaryForTenant(tenantId: string): Promise<string[]> {
  return buildCustomDictionary(await getTenantDb(tenantId));
}

async function buildCustomDictionary(db: TenantDatabase): Promise<string[]> {
  try {
    // Database-per-tenant: every users row in this tenant DB is a member.
    const rows = await db.select({ name: users.name, role: users.role }).from(users);
    const formatRole = (role: string) =>
      role.split("_").map((w) => w.charAt(0) + w.slice(1).toLowerCase()).join(" ");
    return rows.map((r) => `${r.name} (${formatRole(r.role ?? "STAFF")})`);
  } catch (err) {
    console.warn("[minutes-pipeline] Failed to build custom dictionary:", err);
    return [];
  }
}

export async function runMinutesPipeline(args: RunMinutesPipelineArgs): Promise<void> {
  // Minutes generation is the single largest line item in the AI bill, and this
  // runs detached from the request that started it (the route returns before
  // the pipeline finishes), so the ambient header lookup would find nothing.
  // Attribute it explicitly, exactly as `tenantId` is already threaded here for
  // the DB handle and prompt resolution.
  return runWithAiUsageContext({ tenantId: args.tenantId, trigger: "workflow" }, () =>
    runMinutesPipelineInner(args)
  );
}

async function runMinutesPipelineInner(args: RunMinutesPipelineArgs): Promise<void> {
  const { jobId, tenantId, meetingId, recipients, meeting, districtName, detailLevel, input, resolvedTranscript } =
    args;

  console.log(
    `[minutes-pipeline] Starting job ${jobId} for "${meeting.title}" ` +
      `(${input.kind}, detail=${detailLevel}, recipients=${recipients.length}, tenant=${tenantId})`
  );

  // Resolve the tenant's database explicitly — this runs past the request, so
  // there is no tenant-scoped request context to read from.
  const db = await getTenantDb(tenantId);
  const deadline = new Deadline(FUNCTION_BUDGET_MS - SHUTDOWN_RESERVE_MS);

  await failStaleJobs(db);

  /**
   * The transcript archive write, started as soon as there is a transcript and
   * collected at the end of the run.
   *
   * Deliberately not awaited inline: the write is a side effect, and the LLM
   * step that follows it is the one thing on this clock that cannot be made
   * shorter. Started here and awaited after delivery, the upload overlaps a
   * call the pipeline is already blocked on, so it costs the budget nothing it
   * was going to spend on generation. The rejection handler is attached at
   * creation — an unhandled rejection from a promise nobody is awaiting yet
   * would take the process down, which is exactly the outcome a missing
   * archive copy must not cause.
   */
  let transcriptArchive: Promise<void> | null = null;

  try {
    await setJobStatus(db, jobId, "PROCESSING");

    // Step 1: transcript + custom dictionary (parallel)
    await setJobStep(db, jobId, "resolve-transcript");
    // Leave room for the LLM and delivery — a transcript fetch that eats the
    // whole budget should fail here, where the message is accurate, rather
    // than starve a generation that then fails for an unrelated-looking reason.
    const transcriptBudgetMs = deadline.budgetFor(
      TRANSCRIPT_MAX_MS,
      MINUTES_MIN_BUDGET_MS + DELIVERY_RESERVE_MS
    );
    const [transcript, customDictionary] = await Promise.all([
      resolvedTranscript ??
        withTimeout(
          resolveTranscript(input, tenantId, transcriptBudgetMs),
          transcriptBudgetMs,
          "Transcript resolution"
        ),
      buildCustomDictionary(db),
    ]);
    if (!transcript.text.trim()) throw new Error("Transcript was empty");
    console.log(
      `[minutes-pipeline] Transcript resolved in ${formatSeconds(deadline.elapsedMs())}: ` +
        `${transcript.text.length.toLocaleString()} chars, ` +
        `${transcript.segments?.length ?? 0} segments, dictionary: ${customDictionary.length} entries`
    );

    // Archive the transcript before the LLM sees it. Non-fatal by design: the
    // minutes are the deliverable, and a district that gets its minutes but no
    // stored copy of the recording's text is strictly better off than one
    // whose run failed over an upload. See the note on `transcriptArchive`
    // above for why this is not awaited here.
    transcriptArchive = resolvedTranscript || input.kind === "stored" ? null : persistMeetingTranscript({
      tenantId,
      meetingId,
      jobId,
      source: input.kind,
      transcript,
      audio: audioRefForInput(input),
    })
      .then((stored) => {
        console.log(
          `[minutes-pipeline] Stored transcript ${stored.id} for job ${jobId}: ` +
            `${stored.segmentCount} segment(s), ${stored.textChars.toLocaleString()} chars, ` +
            `body=${stored.storageKey ? "hosted" : "not stored"}`
        );
      })
      .catch((err) => {
        console.error(
          `[minutes-pipeline] Failed to store transcript for job ${jobId} — continuing:`,
          err
        );
      });

    // Step 2: AI notes. This is the long pole and gets everything that is
    // left, minus what DOCX rendering and the email still need. The brief is
    // deliberately not reserved for — it is optional and skipped when tight.
    await setJobStep(db, jobId, "generate-minutes");
    const minutesBudgetMs = deadline.budgetFor(Number.MAX_SAFE_INTEGER, DELIVERY_RESERVE_MS);
    if (minutesBudgetMs < MINUTES_MIN_BUDGET_MS) {
      throw new AiTimeoutError(
        `Only ${formatSeconds(minutesBudgetMs)} of the processing budget remained after ` +
          `preparing the transcript — not enough to generate minutes. ` +
          `Try again, or use a shorter recording.`
      );
    }
    const minutesResult = await generateMeetingMinutes(
      {
        meetingTitle: meeting.title,
        date: meeting.date,
        type: meeting.type,
        sections: meeting.sections,
        transcript,
        customDictionary,
        detailLevel,
        tenantId,
      },
      { timeBudgetMs: minutesBudgetMs }
    );
    if (!minutesResult) throw new Error("LLM returned no minutes content");
    const { output: minutesOutput, model: minutesModel } = minutesResult;

    // Step 3: brief. Optional by design — a missing brief costs the reader one
    // page, while a failed run costs them the minutes, so any problem here is
    // logged and stepped over rather than thrown.
    const briefBudgetMs = deadline.budgetFor(BRIEF_MAX_MS, DELIVERY_RESERVE_MS);
    let briefText: string | null = null;
    if (briefBudgetMs < BRIEF_MIN_BUDGET_MS) {
      console.warn(
        `[minutes-pipeline] Skipping board brief — only ${formatSeconds(deadline.remainingMs())} left ` +
          `of the processing budget`
      );
    } else {
      try {
        briefText = await generateBoardBrief(minutesOutput, meeting.title, meeting.date, tenantId, {
          timeBudgetMs: briefBudgetMs,
        });
      } catch (briefErr) {
        console.error("[minutes-pipeline] Board brief generation failed — continuing without it:", briefErr);
      }
      if (!briefText) console.warn("[minutes-pipeline] Board brief generation returned null — skipping brief");
    }

    // Step 4: DOCX files
    await setJobStep(db, jobId, "build-docx");
    const [notesDocx, briefDocx] = await Promise.all([
      buildMinutesDocx({ minutes: minutesOutput, meetingTitle: meeting.title, meetingDate: meeting.date, districtName }),
      briefText
        ? buildBriefDocx({ briefText, meetingTitle: meeting.title, meetingDate: meeting.date, districtName })
        : buildBriefDocx({
            briefText: "Board Brief could not be generated for this meeting.",
            meetingTitle: meeting.title,
            meetingDate: meeting.date,
            districtName,
          }),
    ]);

    // Step 5: BANK THE MINUTES, then email.
    //
    // This order is the whole point. The minutes are the deliverable; the
    // email is delivery. Saving after sending meant a delivery failure
    // discarded the generation that produced them — a run would spend several
    // minutes and the district's AI budget, generate the minutes and the
    // brief, and then report FAILED with `result` null because Resend was
    // unreachable or its key had been rotated. Nothing was recoverable: the
    // output only ever existed in memory. Observed exactly that way.
    await setJobStep(db, jobId, "save-result");
    await setJobStatus(db, jobId, "COMPLETED", {
      result: JSON.stringify({
        minutesOutput: normalizeMinutesOutputForPersistence(minutesOutput),
        model: minutesModel,
      }),
    });

    await setJobStep(db, jobId, "send-email");
    try {
      await sendMinutesEmail({
        to: recipients,
        meetingTitle: meeting.title,
        meetingDate: meeting.date,
        districtName,
        notesDocx,
        briefDocx,
        transcriptText: transcript.text,
      });
    } catch (emailErr) {
      // Non-fatal, and the job stays COMPLETED: the minutes exist and are
      // readable in the editor, so reporting a failed run would be a lie that
      // also hides them (the AI-notes route only reads COMPLETED jobs). The
      // delivery failure is recorded on the row instead, where ops can see it.
      const detail = emailErr instanceof Error ? emailErr.message : String(emailErr);
      console.error(
        `[minutes-pipeline] Job ${jobId}: minutes saved but email delivery failed:`,
        emailErr
      );
      await db
        .update(jobs)
        .set({ errorMessage: `Minutes generated, but delivery failed: ${detail}` })
        .where(eq(jobs.id, jobId));
    }
    // Collected after the job is COMPLETED and the email is out: by now it has
    // almost certainly settled behind the LLM call, and nothing the requester
    // gets is waiting on it.
    await collectTranscriptArchive(transcriptArchive, jobId);

    console.log(
      `[minutes-pipeline] Job ${jobId} completed in ${formatSeconds(deadline.elapsedMs())} ` +
        `(${formatSeconds(deadline.remainingMs())} of budget unused)`
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(
      `[minutes-pipeline] Job ${jobId} failed after ${formatSeconds(deadline.elapsedMs())}` +
        `${err instanceof AiTimeoutError ? " (out of time)" : ""}:`,
      err
    );
    await setJobStatus(db, jobId, "FAILED", { errorMessage: message });

    try {
      await sendMinutesFailureEmail({
        to: recipients,
        meetingTitle: meeting.title,
        meetingDate: meeting.date,
        districtName,
        reason: message,
      });
    } catch (notifyErr) {
      console.error(`[minutes-pipeline] Failed to send failure email for job ${jobId}:`, notifyErr);
    }

    // Last, behind the FAILED status and the failure email — a run that died
    // in generation may still have archived its transcript, and ending the
    // invocation with that write in flight would lose it.
    await collectTranscriptArchive(transcriptArchive, jobId);
  }
}
