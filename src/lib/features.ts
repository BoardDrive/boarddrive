/**
 * Capability registry — the single source of truth for "may this tenant use X".
 *
 * Every plan-gated capability is one entry here. The entry says what the
 * tenant's toggle means when unset (`default`), the lowest plan that may use
 * it (`minPlan`), and what a plan below that floor is pinned to
 * (`lockedValue`). Nothing else in the codebase should compare a plan against
 * a feature — routes ask `requireFeature()`, the admin UI asks
 * `resolveFeatureStates()`, and the settings write path asks
 * `isFeatureWritable()`.
 *
 * Two rules make this safe to rely on:
 *
 *   1. Every field is written out explicitly, even when it matches the obvious
 *      default. Polarity bugs in this file are plan-wide, and a mix of
 *      default-on and default-off entries is exactly the kind of asymmetry a
 *      defaulted field would hide.
 *   2. The resolver fails closed — unknown key, no tenant context, or a
 *      throwing settings read all resolve to "not enabled".
 *
 * A feature's name IS its settings key, so there is no second namespace to
 * keep in sync. The exception is an entry with `districtToggle: false`: it is
 * still a gated capability (plan floor, master AI switch) but has no setting
 * of its own, so its name is only a name.
 *
 * This module is client-safe: no database, no `next/server`, no server-only
 * imports. The resolver lives in `features-server.ts`.
 */
import type { Plan } from "@/lib/types";
import { releasedMeetingPhrase } from "@/lib/released-meeting";

/**
 * The floors a capability can sit on — one per thing a district can buy.
 *
 * The product is a base plan plus two independent add-ons (see
 * docs/addon-pricing.md), so the floors are not a ladder:
 *
 *   - `CORE`   — the base plan. Every plan clears it, FREE included.
 *   - `PORTAL` — the Public Portal add-on.
 *   - `PRO`    — the Pro add-on. **PRO buys AI**: every model-calling
 *                capability sits here (see the `minPlan` invariant below).
 *
 * A district can hold Pro without the Portal (CORE_PRO), which is why PORTAL
 * and PRO are separate sets rather than steps.
 */
export type MinPlan = "CORE" | "PORTAL" | "PRO";

/**
 * Which plans clear each floor.
 *
 * The four CORE_* bundles are the add-on model, and what billing sells.
 * LITE / DEFAULT / PRO are the retired ladder, still cleared here as their
 * bundle equivalents — LITE as CORE, DEFAULT as CORE_PORTAL (it had a public
 * archive), PRO as CORE_PORTAL_PRO — so a district not yet moved, or one whose
 * old subscription still grants its tier, keeps exactly what it had. They
 * leave this table once no district holds them (scripts/remap-legacy-plans.ts
 * moves the unsubscribed ones).
 *
 * ENTERPRISE is deliberately absent: it is retired, it has no label or badge
 * colour, and neither tenant route will create or update a district onto it.
 * Confirmed against the control DB: no tenant row holds it. A row that somehow
 * did would fall to CORE below, keeping every base capability and unlocking no
 * add-on, which is the safe direction.
 *
 * The values stay in the pg enum regardless — Postgres cannot drop an enum
 * value in place, and the type swap is not worth running on a shared control
 * DB. Retiring a plan is an edit to this table, never a migration.
 *
 * Still written out rather than computed: an unknown plan must fall to the
 * least-privileged answer (see `planClears`), and an explicit table makes that
 * impossible to get wrong by adding an enum value.
 */
const PLANS_CLEARING: Record<MinPlan, ReadonlySet<string>> = {
  CORE: new Set([
    "FREE",
    "CORE",
    "CORE_PORTAL",
    "CORE_PRO",
    "CORE_PORTAL_PRO",
    "LITE",
    "DEFAULT",
    "PRO",
  ]),
  PORTAL: new Set(["CORE_PORTAL", "CORE_PORTAL_PRO", "DEFAULT", "PRO"]),
  PRO: new Set(["CORE_PRO", "CORE_PORTAL_PRO", "PRO"]),
};

const KNOWN_PLANS: ReadonlySet<string> = new Set<Plan>([
  "FREE",
  "CORE",
  "CORE_PORTAL",
  "CORE_PRO",
  "CORE_PORTAL_PRO",
  "LITE",
  "DEFAULT",
  "PRO",
]);

/**
 * Whether a tenant's plan reaches a capability's floor.
 *
 * An absent or unrecognised plan reads as CORE: every base capability, no
 * add-on. A single-tenant deploy with no plan header keeps the whole base
 * product, and a value this build has never heard of (the control DB is shared
 * across deploys, so a branch's migration can add one first) cannot unlock
 * anything paid for.
 */
export function planClears(plan: string | null | undefined, minPlan: MinPlan): boolean {
  const effective = plan && KNOWN_PLANS.has(plan) ? plan : "CORE";
  return PLANS_CLEARING[minPlan].has(effective);
}

/**
 * What a below-floor plan is told when it reaches a capability its plan does
 * not carry. On FREE, a trial tool (`freeOnReleasedMeeting`) says why it works
 * on one meeting and not this one. Otherwise an entry's own `lockedMessage`,
 * else a line saying the paid plan carries it, so the refusal
 * reads as an offer rather than a dead end.
 */
export function planLockedMessage(
  spec: Pick<FeatureSpec, "label" | "minPlan" | "freeOnReleasedMeeting" | "lockedMessage">,
  plan: string | null | undefined,
  /** FREE only: the meeting that already holds the district's release. */
  released?: { title: string; date: string } | null,
): string {
  // One paid plan carries everything (docs/addon-pricing.md §0), so the way
  // out is always the same plan, whichever floor this capability sits on.
  if (plan === "FREE" && spec.freeOnReleasedMeeting) {
    return (
      `${spec.label} is part of the paid plan. ` +
      (released
        ? `Your Free plan includes it on one meeting, and your district's is ${releasedMeetingPhrase(released)}. `
        : "Your Free plan includes it on the one meeting your district releases (moves to review or publishes). ") +
      "This isn't that meeting. Upgrade your plan to use it on every meeting."
    );
  }
  return spec.lockedMessage ?? `${spec.label} is part of the paid plan. Upgrade your plan to use it.`;
}

export interface FeatureSpec {
  /** Human label, used in 403 bodies and the admin UI. */
  label: string;
  /** Value when the tenant has no row for this key. */
  default: boolean;
  /**
   * The floor this capability sits on: the base plan or the add-on it needs.
   *
   * One invariant governs this field: **`minPlan: "PRO"` if and only if
   * `requiresAi: true`** — with deliberate exceptions, `helpAssistantEnabled`
   * and the upload-time file AI pair (`aiFileDescriptionEnabled`,
   * `aiFileRenameEnabled`), each documented at its entry. A capability that does not call a model belongs on
   * CORE (or PORTAL, if it is part of the public portal). `features.test.ts` asserts both halves, so a new Pro-floored entry
   * that spends no provider budget will fail the suite rather than quietly
   * become an upsell.
   */
  minPlan: MinPlan;
  /** What a plan below `minPlan` resolves to. */
  lockedValue: boolean;
  /** The district's master AI switch (`aiEnabled`) must also be on. */
  requiresAi: boolean;
  /**
   * Whether the district gets its own on/off switch for this capability.
   *
   * `false` means the capability is always `default` (which must be `true`)
   * wherever its plan floor and, for `requiresAi`, the master AI switch allow
   * it. The resolver ignores any stored row, the key is not writable, and the
   * admin UI draws no switch. Used for small AI helpers that belong with AI as
   * a whole rather than warranting a decision of their own.
   */
  districtToggle: boolean;
  /**
   * A beta: the platform admin decides, per district, whether it exists there
   * at all (`tenants.betaFeatures` in the control DB, set on /platform/tenants).
   *
   * The grant sits ABOVE the district toggle rather than replacing it. Without
   * a grant the capability is off and invisible whatever the district stored;
   * with one, the district's own switch (and plan floor, and master AI switch)
   * decide as for any other entry. Every current beta sends district content
   * to a model, so a grant makes the beta available, it does not opt the
   * district in on their behalf.
   *
   * Graduating a beta is flipping this to `false`: every district's own toggle
   * then governs. Districts that were never granted it keep `default`.
   */
  beta: boolean;
  /**
   * Another capability this one is only useful with, or null. Resolved as an
   * AND: this one is visible/enabled only where that one is, so turning the
   * other off (or revoking its beta grant) turns this off too, everywhere it
   * is checked. One level only — the named capability must itself have
   * `requires: null`, which features.test.ts asserts.
   */
  requires: string | null;
  /**
   * Body of the 403 when the DISTRICT TURNED THE CAPABILITY OFF. Falls back to
   * a generic message.
   *
   * Not the plan-lock message — see `lockedMessage`. The two refusals read
   * differently on purpose: a district that switched a tool off is not being
   * sold anything, and answering them with upgrade copy made the minutes
   * editor look paywalled when it was not.
   */
  denied?: string;
  /**
   * FREE's trial: on the Free plan this capability clears its PRO floor for
   * the district's one released meeting (`freeReleasedMeetingId`, see
   * plan-limits.ts) and no other. Only takes effect where the route names the
   * meeting (`requireFeature(name, { meetingId })`); everywhere else FREE stays
   * locked. Only on PRO-floored entries, which features.test.ts asserts. The
   * trial is Minute Maker and the two Quality Reviews — docs/addon-pricing.md §5.
   */
  freeOnReleasedMeeting?: boolean;
  /**
   * Body of the 403 when the tenant's plan is below `minPlan`. Falls back to a
   * generic "requires a higher plan".
   *
   * Only worth setting when the generic line is too vague to act on — naming
   * the actual tier ("requires a Pro plan") is the usual reason.
   */
  lockedMessage?: string;
}

/**
 * The registry. Ordered by surface, not alphabetically, so a reviewer reading
 * a diff sees related capabilities together.
 */
export const FEATURES = {
  /* ── AI: generation ──────────────────────────────────────────────── */
  // Beta, and granted with the podcast below in practice: the podcast script
  // and the board summary are built from these summaries.
  aiItemSummaryEnabled: {
    label: "AI item summaries (beta)",
    default: false,
    minPlan: "PRO",
    lockedValue: false,
    requiresAi: true,
    districtToggle: true,
    beta: true,
    requires: null,
    denied: "AI item summaries are turned off for this district.",
  },
  // The upload-time half of attachment AI: read the file, write a short
  // description, and rename it. Split from the summary below because they are
  // different products. This is the **second exception to `minPlan: "PRO"` ⟺
  // `requiresAi: true`**, and unlike the help assistant it DOES send district
  // content (the head of the document, redacted) to the model. It sits on
  // CORE anyway — every plan, Free included — as a product decision: a
  // clean filename and a one-line description are what make an agenda
  // attachment list readable, and a board on any tier should get them.
  //
  // What keeps that acceptable is everything around the call, none of which is
  // plan-dependent: the consent mode (`attachmentAiConsentMode`, always by
  // default, ask or never on request), closed-session content never auto-sent, PII redaction that fails
  // closed, a `disclosureLog` row per send, the master AI switch, and the
  // per-district daily allowance in `requireAiQuota()`. On by default, so an
  // unset toggle means on; a Pro district that had turned
  // `aiAttachmentSummaryEnabled` off has that opt-out copied onto this key by
  // scripts/backfill-file-description.ts, which must run before this ships.
  //
  // Description and renaming are two switches over ONE model call: the call
  // returns both, and each switch decides whether its half is applied. A
  // district may keep one without the other; with both off the document is
  // not sent at upload at all (the summary below, if on, still reads it).
  aiFileDescriptionEnabled: {
    label: "File short descriptions",
    default: true,
    minPlan: "CORE",
    lockedValue: false,
    requiresAi: true,
    districtToggle: true,
    beta: false,
    requires: null,
    denied: "File short descriptions are turned off for this district.",
  },
  // The renaming half of the call above — same disclosure, same plan, same
  // exception. Unset = on, but a district that had switched
  // `aiFileDescriptionEnabled` off before the split has that opt-out copied
  // onto this key by tenant migration 0044, so splitting them did not start
  // sending anyone's files.
  aiFileRenameEnabled: {
    label: "File renaming",
    default: true,
    minPlan: "CORE",
    lockedValue: false,
    requiresAi: true,
    districtToggle: true,
    beta: false,
    requires: null,
    denied: "File renaming is turned off for this district.",
  },
  // Checks each uploaded attachment for a confidential record about an
  // identifiable person (a discipline report, a remediation plan) before a
  // public agenda goes out — src/lib/attachments/sensitivity.ts, measured by
  // scripts/sensitivity-eval/. A beta while that eval decides between a
  // general model and a decision model. Its own call over the full redacted
  // text, so its own switch: it is a second send of the document, not part of
  // the description call. Pro like every other model call; putting a privacy
  // safeguard on every plan is the decision to make when it graduates.
  //
  // Default ON, unlike the other betas: the platform grant on
  // /platform/tenants is the switch. Granting it turns it on for the district
  // (the district has no Settings switch for it yet), and revoking turns it
  // off. It sends no content the district has not already consented to send
  // for file descriptions — the same consent gates it — and what it adds is a
  // stop before publishing, not a new AI feature for them to opt into.
  attachmentPrivacyCheckEnabled: {
    label: "Attachment privacy check (beta)",
    default: true,
    minPlan: "PRO",
    lockedValue: false,
    requiresAi: true,
    districtToggle: true,
    beta: true,
    requires: null,
    denied: "The attachment privacy check is turned off for this district.",
  },
  // The background summary of an attachment's full text — the material the
  // board summary, podcast and phone briefing read. Stays Pro: it is the larger
  // spend and it feeds the Pro tools. Description and renaming above no longer
  // depend on it.
  aiAttachmentSummaryEnabled: {
    label: "File long summaries",
    default: false,
    minPlan: "PRO",
    lockedValue: false,
    requiresAi: true,
    districtToggle: true,
    beta: false,
    requires: null,
    denied: "File long summaries are turned off for this district.",
  },
  aiMeetingFeedbackEnabled: {
    label: "AI Quality Review",
    default: false,
    minPlan: "PRO",
    freeOnReleasedMeeting: true,
    lockedValue: false,
    requiresAi: true,
    districtToggle: true,
    beta: false,
    requires: null,
    denied: "AI Quality Review is turned off for this district.",
  },
  // The minutes editor's counterpart to the agenda's quality review. Its own
  // key rather than a second use of the one above: the two read different
  // corpora and a district that wants its agendas checked has not thereby
  // asked for every draft set of minutes to be shipped to the provider a
  // second time after the Minute Maker already ran.
  aiMinutesReviewEnabled: {
    label: "AI Quality Minutes Review",
    default: false,
    minPlan: "PRO",
    freeOnReleasedMeeting: true,
    lockedValue: false,
    requiresAi: true,
    districtToggle: true,
    beta: false,
    requires: null,
    denied: "AI Quality Minutes Review is turned off for this district.",
  },
  // Targeted item reviews (agendaItemReviews.kind: legal, contract, teaching &
  // learning, board questions) — one switch for all four. They send the same
  // item content to the same provider, so separate switches bought a district
  // no extra control over what leaves.
  aiTargetedReviewEnabled: {
    label: "AI targeted reviews (beta)",
    default: false,
    minPlan: "PRO",
    lockedValue: false,
    requiresAi: true,
    districtToggle: true,
    beta: true,
    requires: null,
    denied: "AI targeted reviews are turned off for this district.",
  },
  // Email-to-agenda. Pro because it is an AI feature, and `requiresAi` because
  // a district that switched AI off has switched this off with it — there is no
  // non-AI path here, the model IS how a sentence becomes item fields.
  agendaEmailEnabled: {
    label: "Email to Agenda",
    default: false,
    minPlan: "PRO",
    lockedValue: false,
    requiresAi: true,
    districtToggle: true,
    beta: false,
    requires: null,
    denied: "Email to Agenda is turned off for this district.",
  },
  aiPodcastEnabled: {
    label: "Podcast Briefing (beta)",
    default: false,
    minPlan: "PRO",
    lockedValue: false,
    requiresAi: true,
    districtToggle: true,
    beta: true,
    requires: null,
    denied: "Podcast Briefing is disabled. Enable it in Admin → AI Prompts.",
  },
  // "Call me about this meeting": an AI voice agent phones a board member and
  // answers questions about a published agenda. Its own switch, not a second
  // use of the podcast's: this one sends a caller's live voice to a speech
  // model, which is a different disclosure than a script built from the
  // agenda. See src/ee/voice.
  aiPhoneBriefingEnabled: {
    label: "AI phone briefings (beta)",
    default: false,
    minPlan: "PRO",
    lockedValue: false,
    requiresAi: true,
    districtToggle: true,
    beta: true,
    requires: null,
    denied: "AI phone briefings are turned off for this district.",
  },
  // "Ask this document": a chat beside an open attachment that answers from
  // that one file's pages (src/ee/documents/ask-document.ts). Its own switch,
  // not a second use of the attachment summary's: the summary is written once
  // in the background, while this sends pages again for every question a
  // person types. `aiDocumentChatEmails` narrows it per person
  // (feature-allowlist.ts), enforced by the route as well as the UI.
  aiDocumentChatEnabled: {
    label: "Ask this document (beta)",
    default: false,
    minPlan: "PRO",
    lockedValue: false,
    requiresAi: true,
    districtToggle: true,
    beta: true,
    requires: null,
    denied: "Ask this document is turned off for this district.",
  },
  // No switch of its own: a small writing helper on the item editor that goes
  // wherever AI goes. Off only with the master AI switch or below Pro.
  aiReviewWritingEnabled: {
    label: "AI writing review",
    default: true,
    minPlan: "PRO",
    lockedValue: false,
    requiresAi: true,
    districtToggle: false,
    beta: false,
    requires: null,
    denied: "AI is turned off for this district.",
  },
  // Generating a consent-agenda motion. No switch of its own, like the writing
  // review above.
  aiConsentActionEnabled: {
    label: "AI consent action",
    default: true,
    minPlan: "PRO",
    lockedValue: false,
    requiresAi: true,
    districtToggle: false,
    beta: false,
    requires: null,
    denied: "AI is turned off for this district.",
  },
  // **The one exception to `minPlan: "PRO"` ⟺ `requiresAi: true`.** It calls a
  // model and still sits on CORE, deliberately: a district that can ask the
  // help panel a question in its own words asks its vendor fewer, so the call
  // pays for itself in support time. Cost is bounded four ways before it
  // reaches a provider — requireAiQuota() (per-district daily ceiling),
  // HELP_QUESTIONS_PER_DAY (per user), the proxy's per-IP limiter, and a prompt
  // that is a static corpus slice plus one 500-char question. It never sees
  // meeting data, so putting it on an unpaid tier exposes nothing.
  //
  // `requiresAi` stays true: the district's master AI switch still governs it,
  // and a district that has turned AI off should not get a box that can only
  // fail.
  helpAssistantEnabled: {
    label: "AI help assistant",
    default: true,
    minPlan: "CORE",
    lockedValue: false,
    requiresAi: true,
    districtToggle: true,
    beta: false,
    requires: null,
    denied: "The AI help assistant is turned off for this district.",
  },

  /* ── Minutes ─────────────────────────────────────────────────────── */
  showGenerateNarrative: {
    label: "AI Minute Maker",
    default: true,
    minPlan: "PRO",
    freeOnReleasedMeeting: true,
    lockedValue: false,
    requiresAi: true,
    districtToggle: true,
    beta: false,
    requires: null,
    lockedMessage: "The AI Minute Maker requires the paid plan.",
  },
  // The optional date check on an approved-minutes upload: read the meeting
  // date off the first page and warn when it names a different meeting than
  // the one the file is being filed under. No switch of its own — it costs
  // one lite model call per upload, and only when the uploader ticks the box,
  // so the uploader is already the one deciding.
  aiMinutesDateCheckEnabled: {
    label: "AI minutes date check",
    default: true,
    minPlan: "PRO",
    lockedValue: false,
    requiresAi: true,
    districtToggle: false,
    beta: false,
    requires: null,
    denied: "AI is turned off for this district.",
  },
  showMoveToReview: {
    label: "Move to review",
    default: true,
    minPlan: "CORE",
    lockedValue: false,
    requiresAi: false,
    districtToggle: true,
    beta: false,
    requires: null,
  },

  /* ── Documents ───────────────────────────────────────────────────── */
  // The policy Library: upload board policy manuals, then ask questions
  // answered from their text. `requiresAi: true` because answering a question
  // is a provider call — a district that has turned AI off should not see a
  // search box that can only fail. Off until a district opts in: indexing a
  // manual spends embedding budget, so it should never start by surprise.
  libraryEnabled: {
    label: "Policy Library",
    default: false,
    minPlan: "PRO",
    lockedValue: false,
    requiresAi: true,
    districtToggle: true,
    beta: false,
    requires: null,
    denied: "The policy Library is turned off for this district.",
  },
  showMotionTracking: {
    label: "Motion tracking sheet",
    default: true,
    minPlan: "CORE",
    lockedValue: false,
    requiresAi: false,
    districtToggle: true,
    beta: false,
    requires: null,
    denied: "The motion tracking sheet is turned off for this district.",
  },
  // The summary page and PDF lay out the item summaries, so they exist only
  // where the Summary Maker does — granted, switched on, and on the plan.
  // Settings draws this as an option under the Summary Maker for that reason.
  showSummary: {
    label: "Meeting summary PDF",
    default: true,
    minPlan: "PRO",
    lockedValue: false,
    requiresAi: true,
    districtToggle: true,
    beta: false,
    requires: "aiItemSummaryEnabled",
    lockedMessage: "The meeting summary requires the paid plan.",
  },

  /* ── Editor & integrations ───────────────────────────────────────── */
  // Every plan: attaching a file to an agenda item is table stakes.
  driveUploadsEnabled: {
    label: "File uploads",
    default: true,
    minPlan: "CORE",
    lockedValue: false,
    requiresAi: false,
    districtToggle: true,
    beta: false,
    requires: null,
    denied: "File uploads are turned off for this district.",
  },
  // Segmented AI minutes — the AI Minute Maker generating one SECTION at
  // a time from its own slice of the recording, instead of one call over the
  // whole transcript. An alignment step places each agenda section in the
  // transcript first (src/ee/minutes/segmentation.ts), and the sections then
  // generate independently, so a failure costs one section rather than the run
  // and the results arrive as they land rather than as an email at the end.
  //
  // Off by default, and it is a true kill switch: with it off the single-pass
  // pipeline runs unchanged, down to the same prompts and the same email. It
  // is also the fallback WHILE on — a transcript with no timestamps, or an
  // alignment the validator refuses, runs the single-pass path for that job
  // rather than proceeding on a boundary nobody can vouch for.
  //
  // PRO + requiresAi to match `showGenerateNarrative`, the capability that
  // already gates generating minutes from audio at all. This does not widen
  // that gate; it changes how the work behind it is done.
  minutesSegmentedEnabled: {
    label: "Segmented AI minutes",
    default: false,
    minPlan: "PRO",
    lockedValue: false,
    requiresAi: true,
    districtToggle: true,
    beta: false,
    requires: null,
    denied: "Segmented AI minutes are turned off for this district.",
  },
  // Play the meeting's YouTube VIDEO in the minutes editor's player — for a
  // Minute Maker run made from a YouTube link, and for a recording added
  // without AI (meeting_recordings). Off, a YouTube Minute Maker run is read
  // aloud instead (shelf-player.tsx). It was a per-district beta while
  // livestream caption timing was worked out (the "Fix timing" sync);
  // graduated for every district.
  //
  // No model is involved (it embeds YouTube's own player), so CORE. On by
  // default; the district may switch it off.
  minutesYoutubePlaybackEnabled: {
    label: "YouTube video playback in the minutes editor",
    default: true,
    minPlan: "CORE",
    lockedValue: false,
    requiresAi: false,
    districtToggle: true,
    beta: false,
    requires: null,
    denied: "YouTube video playback isn't turned on for this district.",
  },
  // Beta: the "Do It For Me" command panel — a docked chat box that turns a
  // typed sentence into one of a fixed set of agenda commands. Off by default
  // and normally narrowed further to named testers by `commandBarEmails`.
  //
  // PRO because interpreting the sentence is a model call, which keeps the
  // registry's `minPlan: "PRO"` <-> `requiresAi: true` invariant intact. The
  // capability gates the *interpreter*, not the writes: every command it can
  // propose is executed behind the same role, freeze and plan checks the
  // equivalent button already runs, so a district turning this off loses the
  // shortcut and nothing else.
  commandBarEnabled: {
    label: "Do It For Me command panel (beta)",
    default: false,
    minPlan: "PRO",
    lockedValue: false,
    requiresAi: true,
    districtToggle: true,
    beta: true,
    requires: null,
    denied: "The command panel is turned off for this district.",
  },
  // Stays on PRO, and carries `requiresAi: true` to say why. Editing the
  // prompts is not itself a model call — it saves text — but the prompts exist
  // only to be sent to a model, so a district without AI has nothing here to
  // edit. Marking it honestly keeps the invariant universal (one exception,
  // not two) and gets the right behaviour for free: turning the master AI
  // switch off now hides the prompt library too, instead of leaving a page
  // whose every prompt feeds a disabled feature. No switch of its own: the
  // master AI switch is the only thing that should hide it.
  promptEditingEnabled: {
    label: "AI prompt library",
    default: true,
    minPlan: "PRO",
    lockedValue: false,
    requiresAi: true,
    districtToggle: false,
    beta: false,
    requires: null,
    denied: "AI is turned off for this district.",
    lockedMessage: "Editing AI prompts requires the paid plan.",
  },
  magicLinkInvitesEnabled: {
    label: "Magic-link email logins",
    default: true,
    minPlan: "CORE",
    lockedValue: false,
    requiresAi: false,
    districtToggle: true,
    beta: false,
    requires: null,
    denied: "Magic-link email logins are turned off for this district.",
  },
  // Off by default: this is what puts a "request a sign-in link" button on
  // the public login page, so a district has to opt in to an endpoint that
  // emails a link to whatever address a visitor types. Deliberately separate
  // from magicLinkInvitesEnabled (which only gates an admin choosing to send
  // one) — a district can allow admin-sent links without opening self-service.
  selfServiceMagicLinkEnabled: {
    label: "Sign-In",
    default: false,
    minPlan: "CORE",
    lockedValue: false,
    requiresAi: false,
    districtToggle: true,
    beta: false,
    requires: null,
    denied: "Self-service sign-in links are turned off for this district.",
  },

  // Not here: the public archive. It is a three-way choice (hidden / agenda
  // PDFs only / full portal), not an on/off capability, and its plan rule is a
  // cap rather than a floor — so it is a plain tenant setting,
  // `publicArchiveMode`, resolved by getPublicArchiveMode() in db/queries.ts.
  // See src/lib/public-archive.ts. Its predecessor `hideFromPublic` was an
  // entry here until the three-way mode replaced it.
} as const satisfies Record<string, FeatureSpec>;

export type FeatureName = keyof typeof FEATURES;

export function isFeatureName(name: string): name is FeatureName {
  return Object.prototype.hasOwnProperty.call(FEATURES, name);
}

export function getFeatureSpec(name: FeatureName): FeatureSpec {
  return FEATURES[name];
}

/** Every registry key, for iteration by the admin UI and the config endpoint. */
export const FEATURE_NAMES = Object.keys(FEATURES) as FeatureName[];

/** The capabilities a platform admin grants per district. See `FeatureSpec.beta`. */
export const BETA_FEATURE_NAMES = FEATURE_NAMES.filter((name) => FEATURES[name].beta);

export function isBetaFeatureName(name: string): name is FeatureName {
  return isFeatureName(name) && FEATURES[name].beta;
}

/**
 * Has this district been granted `name`? Always true for a non-beta.
 *
 * `granted` is the raw `tenants.betaFeatures` value. Anything that is not an
 * array of strings — a null from a tenant row this build could not read, a
 * malformed jsonb — grants nothing.
 */
export function betaGranted(name: FeatureName, granted: unknown): boolean {
  if (!FEATURES[name].beta) return true;
  return Array.isArray(granted) && granted.includes(name);
}

/**
 * May a tenant on `plan` write this settings key?
 *
 * Keys outside the registry are unaffected (districtName, brand colors, …) —
 * this only answers the plan question. The tenant-writable allowlist in
 * `settings.ts` still governs which keys are writable at all.
 *
 * An unknown plan reads as CORE (see `planClears`), so it keeps every base
 * capability and no add-on one. The control DB is shared across deploys, so
 * `tenants.plan` can hold a value this build has never heard of — a branch's
 * migration adds the enum value before the code that understands it ships. That
 * value must not silently unlock a paid capability; the same reasoning governs
 * `locked` in features-server.ts.
 *
 * If a third add-on ever lands, `PLANS_CLEARING` above is the one place to
 * teach it — `proEnabled()` in config.ts already delegates here.
 */
export function isFeatureWritable(key: string, plan: string | null | undefined): boolean {
  if (!isFeatureName(key)) return true;
  // Nothing to write: a capability without a district switch has no setting.
  if (!FEATURES[key].districtToggle) return false;
  return planMaySwitch(key, plan);
}

/**
 * May a district on `plan` switch this capability on or off? Its plan clears
 * the floor — or it is FREE and the capability is one of FREE's trial tools
 * (`freeOnReleasedMeeting`), which FREE may turn on for its released meeting.
 * Without the second half a Free district could neither enable the trial nor
 * opt out of it: the settings route would drop the write and the toggle would
 * draw locked. Whether the tool then RUNS on a given meeting is still the
 * resolver's question (`requireFeature(key, { meetingId })`).
 */
export function planMaySwitch(key: FeatureName, plan: string | null | undefined): boolean {
  const spec: FeatureSpec = FEATURES[key];
  return planClears(plan, spec.minPlan) || (plan === "FREE" && spec.freeOnReleasedMeeting === true);
}
