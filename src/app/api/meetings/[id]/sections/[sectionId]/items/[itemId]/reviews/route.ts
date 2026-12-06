import { findMeeting } from "@/lib/api-helpers";
import { NextRequest, NextResponse } from "next/server";
import { start } from "workflow/api";
import { getTenantDb } from "@/lib/db/tenant-db";
import { agendaItems, sections, agendaItemReviews, jobs } from "@/lib/db/schema";
import { eq, and, desc } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";
import { AI_REVIEW_ROLES, canOverrideAiConsent } from "@/lib/permissions";
import { recordDisclosure } from "@/lib/disclosure-log";
import { recordAiSend } from "@/lib/ai-privacy";
import { requireFeature } from "@/lib/features-server";
import {
  legalReviewWorkflow,
  contractReviewWorkflow,
  learningReviewWorkflow,
  boardQuestionsReviewWorkflow,
} from "@/ee";
import { getTenantId } from "@/lib/tenant";
import { requireAiQuota } from "@/lib/ai-quota";
import { policyDocuments } from "@/lib/db/schema";

// Targeted, item-level AI reviews (agendaItemReviews.kind) — additional lenses
// beyond the general Private note. Board-only: there is no public target and
// no public audience for any kind.
//
// Generation runs as a durable workflow (see `workflow` below), not inline in
// this request: the model calls can run long enough that a closed browser
// tab must not lose the result. POST kicks the workflow off and returns 202
// immediately; GET returns whatever is stored plus the latest job's status,
// so a reloaded page resumes polling instead of showing a blank tab.
//
// `requiresRole` names a Library document the kind cannot run without (see
// the check in POST). A kind that merely grounds *better* with a document
// leaves it unset and handles the absence in its prompt.
const REVIEW_KINDS = {
  legal: {
    dbKind: "LEGAL" as const,
    label: "Legal review",
    workflow: legalReviewWorkflow,
    requiresRole: null,
  },
  learning: {
    dbKind: "LEARNING" as const,
    label: "Teaching & Learning review",
    workflow: learningReviewWorkflow,
    requiresRole: null,
  },
  contract: {
    dbKind: "CONTRACT" as const,
    label: "Teacher Contract review",
    workflow: contractReviewWorkflow,
    requiresRole: {
      role: "TEACHER_CONTRACT" as const,
      missing:
        "No teacher contract is marked in the Policy Library yet. Assign that role to a document from Settings → Library before generating this review.",
    },
  },
  questions: {
    dbKind: "QUESTIONS" as const,
    label: "Board Questions review",
    workflow: boardQuestionsReviewWorkflow,
    // Nothing to ground on but the item itself — the questions it raises
    // against the ones it answers — so there is no Library document this
    // kind could require.
    requiresRole: null,
  },
} as const;

type ReviewKindParam = keyof typeof REVIEW_KINDS;

function isReviewKindParam(v: unknown): v is ReviewKindParam {
  return typeof v === "string" && v in REVIEW_KINDS;
}

// GET /api/meetings/[id]/sections/[sectionId]/items/[itemId]/reviews
// Returns every targeted review already generated for this item, plus the
// latest job status per kind, for the tabbed panel to render on load and to
// resume polling if a generation was still in flight.
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string; sectionId: string; itemId: string }> }
) {
  // Superusers only, same as the trigger: a stored review can quote closed-session
  // material and private-attachment analysis, so reading it is held to the same
  // audience as generating it.
  const result = await requireRole(...AI_REVIEW_ROLES);
  if ("response" in result) return result.response;

  const gate = await requireFeature("aiTargetedReviewEnabled");
  if (gate) return gate;

  const db = await getTenantDb();

  const { id: meetingId, sectionId, itemId } = await params;

  // The path names a meeting and section; the item has to actually be in them,
  // or this route answers for any item id it is handed.
  const scoped = await db
    .select({ id: agendaItems.id })
    .from(agendaItems)
    .innerJoin(sections, eq(agendaItems.sectionId, sections.id))
    .where(
      and(eq(agendaItems.id, itemId), eq(sections.id, sectionId), eq(sections.meetingId, meetingId))
    )
    .limit(1);
  if (scoped.length === 0) {
    return NextResponse.json({ error: "Item not found" }, { status: 404 });
  }

  const [rows, jobRows] = await Promise.all([
    db.query.agendaItemReviews.findMany({
      where: eq(agendaItemReviews.agendaItemId, itemId),
    }),
    db.query.jobs.findMany({
      where: and(eq(jobs.agendaItemId, itemId), eq(jobs.type, "AGENDA_ITEM_REVIEW")),
      orderBy: [desc(jobs.createdAt)],
      columns: { id: true, step: true, status: true, errorMessage: true, createdAt: true },
    }),
  ]);

  // Latest job per kind (step) — jobRows is already newest-first.
  //
  // `createdAt` goes out with it so the client can tell a slow job from a dead
  // one. Nothing in this app ever times a job out, so without an age the client
  // polls PENDING forever and renders a spinner indistinguishable from work in
  // progress — which is exactly how a stalled workflow presented as "still
  // generating" for hours.
  const latestJobByKind = new Map<
    string,
    { id: string; status: string; errorMessage: string | null; createdAt: string | null }
  >();
  for (const j of jobRows) {
    if (j.step && !latestJobByKind.has(j.step)) {
      latestJobByKind.set(j.step, {
        id: j.id,
        status: j.status,
        errorMessage: j.errorMessage,
        createdAt: j.createdAt ? j.createdAt.toISOString() : null,
      });
    }
  }

  return NextResponse.json({
    reviews: rows.map((r) => ({ kind: r.kind, content: r.content, generatedAt: r.generatedAt })),
    jobs: Object.fromEntries(latestJobByKind),
  });
}

// POST /api/meetings/[id]/sections/[sectionId]/items/[itemId]/reviews
// Body: { kind: "legal" | "learning" | "contract" | "questions" }.
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; sectionId: string; itemId: string }> }
) {
  const result = await requireRole(...AI_REVIEW_ROLES);
  if ("response" in result) return result.response;
  const db = await getTenantDb();

  const reqBody = await request.json().catch(() => ({}));
  const kind = reqBody?.kind;
  if (!isReviewKindParam(kind)) {
    return NextResponse.json({ error: "Invalid or missing kind" }, { status: 400 });
  }
  const review = REVIEW_KINDS[kind];

  // One capability for every kind: they send the same item to the same
  // provider, so a district decides on targeted reviews as a whole.
  const gate = await requireFeature("aiTargetedReviewEnabled");
  if (gate) return gate;

  // A review whose entire job is comparing the item against one named
  // document has nothing to say without it — reject before spending AI quota
  // on models that would only report its absence. Only kinds that declare
  // `requiresRole` are gated this way: Learning grounds on a learning-goals
  // document when there is one, but most of what it looks for (unsupported
  // claims, missing scope, no success measure) is checkable from the item
  // alone, so it runs either way and says so honestly.
  if (review.requiresRole) {
    const [grounding] = await db
      .select({ id: policyDocuments.id })
      .from(policyDocuments)
      .where(eq(policyDocuments.role, review.requiresRole.role))
      .limit(1);
    if (!grounding) {
      return NextResponse.json({ error: review.requiresRole.missing }, { status: 400 });
    }
  }

  // Charge this district's daily AI allowance after the auth and capability
  // gates, so a rejected request never consumes budget.
  const quota = await requireAiQuota();
  if (quota) return quota;

  const tenantId = await getTenantId();
  if (!tenantId) {
    return NextResponse.json({ error: "Tenant context missing" }, { status: 400 });
  }

  const { id: meetingId, sectionId, itemId } = await params;

  const meetingResult = await findMeeting(db, meetingId, { id: true });
  if ("response" in meetingResult) return meetingResult.response;

  const section = await db.query.sections.findFirst({
    where: and(eq(sections.id, sectionId), eq(sections.meetingId, meetingId)),
    columns: { id: true, isPrivate: true },
  });
  if (!section) {
    return NextResponse.json({ error: "Section not found" }, { status: 404 });
  }

  const item = await db.query.agendaItems.findFirst({
    where: and(eq(agendaItems.id, itemId), eq(agendaItems.sectionId, sectionId)),
    columns: { id: true, isPrivate: true },
  });
  if (!item) {
    return NextResponse.json({ error: "Item not found" }, { status: 404 });
  }

  // Same closed-session gate as generate-summary: this item's content is
  // about to leave for the AI vendor unredacted. This has to happen here,
  // synchronously, because it depends on the REQUESTING user's authority —
  // the durable workflow started below has no user context to check it
  // against, only the tenant.
  const isClosedSession = section.isPrivate || item.isPrivate;
  let disclosureRowId: string | null = null;
  if (isClosedSession) {
    if (!canOverrideAiConsent(result.user)) {
      return NextResponse.json(
        {
          error:
            "AI processing of closed-session agenda items requires an administrator override.",
        },
        { status: 403 }
      );
    }
    disclosureRowId = await recordDisclosure({
      meetingId,
      agendaItemId: itemId,
      event: "consent_override",
      aiConsent: true,
      actorUserId: result.user.id,
      actorLabel: result.user.email ?? result.user.name ?? result.user.id,
      overrideByUserId: result.user.id,
      wasPrivate: true,
      detail: `AI ${review.label} generated on closed-session content`,
    });
  } else {
    disclosureRowId = await recordAiSend({
      meetingId,
      agendaItemId: itemId,
      actorUserId: result.user.id,
      actorLabel: result.user.email ?? result.user.name ?? result.user.id,
      detail: `AI ${review.label} generated from agenda content`,
    });
  }

  const [job] = await db
    .insert(jobs)
    .values({
      meetingId,
      agendaItemId: itemId,
      type: "AGENDA_ITEM_REVIEW",
      step: kind,
      status: "PENDING",
      payload: JSON.stringify({ kind }),
    })
    .returning({ id: jobs.id });

  try {
    await start(review.workflow, [{ agendaItemId: itemId, tenantId, jobId: job.id, disclosureRowId }]);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[/api/.../reviews] failed to start workflow:", message);
    await db
      .update(jobs)
      .set({ status: "FAILED", completedAt: new Date(), errorMessage: message })
      .where(eq(jobs.id, job.id));
    return NextResponse.json(
      { error: "Could not start review generation. Please try again." },
      { status: 502 }
    );
  }

  return NextResponse.json({ jobId: job.id, status: "PENDING" }, { status: 202 });
}
