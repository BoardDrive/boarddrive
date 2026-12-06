"use client";

/**
 * Picks which drawing of the minutes editor renders (List or Cards), and owns
 * the data both of them write through.
 *
 * The choice is remembered in localStorage (`minutes-editor-view.ts`), which
 * the server cannot read — so this is where the page becomes a client
 * component. The cost is that the chrome arrives with the first paint after
 * hydration rather than in the server's HTML; the editor already shows
 * "Loading minutes…" while its rows come back, so what a reader sees is a
 * header-matched first-line skeleton a beat earlier, not a form editor swapped
 * out from under them.
 *
 * `useMinutesData` is hoisted here on purpose. It is what makes the toggle a
 * toggle: the rows stay loaded across a switch, nothing is re-fetched, and —
 * because the hook does not unmount — an edit still inside its autosave
 * debounce goes up on schedule instead of being dropped by the change of
 * layout.
 *
 * `useMinutesReview` is hoisted for the same reason and a sharper one: an AI
 * review takes minutes to run, and a secretary who flips List / Cards while
 * one is streaming would otherwise lose the run along with the layout.
 *
 * Google Doc export state arrives from the server (`initialGoogleDoc`) so the
 * client does not wait on that round trip before mounting an editor. Once a
 * meeting's minutes have been exported, the editor edits nothing — it shows the
 * Doc read-only.
 *
 * Finalized minutes (`initialFinalized`, the district's alternative to Google)
 * replace every layout outright: there is one document then, and one editor
 * for it, so the List / Cards choice has nothing left to choose.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { usePathname, useRouter } from "next/navigation";
import { signalRoutePageReady } from "@/lib/route-skeleton";
import { DelayedLoader } from "@/components/delayed-loader";
import { EditorLoader } from "@/components/editor-loader";
import { useRole } from "@/lib/role-context";
import type { TourStep } from "@/components/guided-tour";
import {
  readStoredMinutesEditorView,
  resolveMinutesEditorView,
  type MinutesEditorView,
} from "@/lib/minutes-editor-view";
import { useMinutesData } from "./use-minutes-data";
import { useMinutesReview } from "./use-minutes-review";
import type { MinutesGoogleDocExport } from "@/lib/minutes/google-doc-export";
import type { MinutesGoogleDocTargets } from "@/lib/minutes/google-doc-target";
import type { MinutesMeeting } from "@/lib/db/queries";
import type { MinutesFinalizedDoc, MinutesLetterhead } from "@/lib/minutes/finalized-doc";
import type { MinutesHeaderDisplay } from "@/lib/minutes/header-image";
import type { MinutesFinishIn } from "@/lib/minutes/finish-in";
import { MINUTES_PLACEHOLDER_PHRASES_SETTING_KEY, MINUTES_SPEAKERS_SETTING_KEY } from "@/lib/minutes-speakers";
import { useSettingsChanged } from "@/lib/settings-broadcast";
import { useProEnabledFor } from "@/lib/public-config";

/* The editor does not server-render — the layout is not known until
   localStorage has been read. Like the agenda and item editors, the top
   progress bar covers the wait (see signalRoutePageReady below), and the
   logo appears only if the wait outlasts DelayedLoader's delay. */
const loadFormsEditor = () => import("./minutes-review-client");
const MinutesReviewClient = dynamic(loadFormsEditor, {
  ssr: false,
  loading: () => (
    <DelayedLoader coldBoot>
      <EditorLoader label="the minutes" />
    </DelayedLoader>
  ),
});
const MinutesFinalizedEditor = dynamic(() => import("./minutes-finalized"), {
  ssr: false,
  loading: () => (
    <DelayedLoader coldBoot>
      <EditorLoader label="the minutes" />
    </DelayedLoader>
  ),
});
/* Dormant until a "start-tour" event, so it has no business in the chunk that
 * paints the page. framer-motion is why it is heavy. */
const GuidedTour = dynamic(() => import("@/components/guided-tour"), { ssr: false });

/**
 * The layout each tour step is shown in. The tour lives here, above the
 * editor, because it walks Cards → List and the editor would unmount it on
 * the way. Moving between layouts for a step is NOT the user
 * choosing one: `storeMinutesEditorView` is only ever called by the toggle's
 * own click, so the saved layout is untouched, and the layout the tour found
 * is put back when it ends.
 */
const TOUR_STEP_VIEW: Record<string, MinutesEditorView> = {
  "minutes-editor-toggle": "cards",
  "minutes-card-notes": "cards",
  "minutes-tab-ai": "cards",
  "minutes-drawer-ai": "cards",
  "minutes-ai-actions": "cards",
  "minutes-skip": "cards",
  "minutes-card-next": "cards",
  "minutes-view-forms": "forms",
  "minutes-tab-agenda": "forms",
  "minutes-tab-review": "forms",
  "narrative-generate": "forms",
  "minutes-stepper": "forms",
  "minutes-step3": "forms",
};

export default function MinutesEditorSwitch({
  meeting,
  prefix,
  aiMinutesReviewEnabled,
  viewOverride,
  initialGoogleDoc,
  initialGoogleDocDestination,
  finishIn,
  initialFinalized,
  letterhead,
  header,
}: {
  meeting: MinutesMeeting;
  prefix: string;
  /** District capability for the AI Review drawer (`aiMinutesReviewEnabled`). */
  aiMinutesReviewEnabled: boolean;
  /** `?view=` / the legacy `?classic=1`, for this visit only. */
  viewOverride: string | null;
  /** Resolved on the server — no client wait before mount. */
  initialGoogleDoc: MinutesGoogleDocExport | null;
  initialGoogleDocDestination: MinutesGoogleDocTargets;
  /** Settings › Minutes Tools: which finish the editors offer. */
  finishIn: MinutesFinishIn;
  initialFinalized: MinutesFinalizedDoc | null;
  /** The finalized document's header. Null only if the meeting could not be read. */
  letterhead: MinutesLetterhead | null;
  /** The district's minutes header image and layout, as the exports use them. */
  header: MinutesHeaderDisplay;
}) {
  const { timeZone } = useRole();
  // Minute Maker is in FREE's trial on the released meeting.
  const isProEnabled = useProEnabledFor(meeting.id);
  const data = useMinutesData({ meeting, prefix, timeZone });
  const review = useMinutesReview({
    meetingId: meeting.id,
    prefix,
    enabled: aiMinutesReviewEnabled,
  });

  const [googleDoc, setGoogleDoc] = useState<MinutesGoogleDocExport | null>(initialGoogleDoc);
  const [destination] = useState<MinutesGoogleDocTargets>(initialGoogleDocDestination);
  const [finalized, setFinalized] = useState<MinutesFinalizedDoc | null>(initialFinalized);
  /** What both drawings put where "Open in Google" would go — see finish-in.ts. */
  const finish = { finishIn, onFinalized: setFinalized };

  // Every district setting this page draws from is read by the server page and
  // arrives as a prop, so a save in Customize Minutes (or Settings, in any tab)
  // re-renders the page from the server rather than asking for a reload. The
  // speaker list is the exception: its provider refetches on its own.
  const router = useRouter();
  useSettingsChanged(
    (key) =>
      (key.startsWith("minutes") &&
        key !== MINUTES_SPEAKERS_SETTING_KEY &&
        key !== MINUTES_PLACEHOLDER_PHRASES_SETTING_KEY) ||
      key === "showGenerateNarrative" ||
      key === "aiMinutesReviewEnabled" ||
      key === "aiEnabled",
    () => router.refresh(),
  );

  // Null until the stored choice has been read. The read happens in an effect
  // rather than in a state initializer because the server render cannot do it:
  // seeding state from localStorage would make the first client render
  // disagree with the HTML it is hydrating.
  const [view, setView] = useState<MinutesEditorView | null>(null);
  useEffect(() => {
    const resolved = resolveMinutesEditorView({
      override: viewOverride,
      stored: readStoredMinutesEditorView(),
    });
    // Start the editor's chunk now so it overlaps the bootstrap fetch.
    void loadFormsEditor().catch(() => {});
    setView(resolved);
  }, [viewOverride]);

  const { aiNotes, aiErrorCode, aiGenerationView, loading: dataLoading } = data;
  const reviewAvailable = aiMinutesReviewEnabled;
  const minuteMakerAvailable = isProEnabled && aiErrorCode !== "feature-off";
  const canGenerate =
    !aiNotes &&
    minuteMakerAvailable &&
    aiGenerationView.state !== "generating" &&
    aiGenerationView.state !== "regenerating";
  const exported = googleDoc !== null;

  const tourSteps = useMemo<TourStep[]>(() => {
    // The tour moves between layouts itself (TOUR_STEP_VIEW), so a step's
    // target may not be on screen when the tour reaches it — `alwaysShow`.
    const withLayout = (step: TourStep): TourStep => ({ ...step, alwaysShow: true });
    const skipStep: TourStep = {
      target: "minutes-skip",
      title: "Skip an item",
      description:
        "Leave an item out of the minutes, like a routine item nothing happened on. Its title turns pink and it's left out of the exports. Nothing you typed is deleted, and the same button brings it back.",
      placement: "left",
    };
    const steps: TourStep[] = [];
    steps.push(
      withLayout({
        target: "minutes-editor-toggle",
        title: "Two layouts, one set of minutes",
        description:
          "Cards and List are two ways to work on the same minutes. What you type in one is there in the other. This tour visits both. It won't change the layout you've chosen, and you'll be back in it when the tour ends.",
        placement: "bottom",
      }),
      withLayout({
        target: "minutes-card-notes",
        title: "Your Minutes",
        description:
          "Cards show one agenda item at a time. Type the item's notes here and, where there's a motion, who moved and seconded it and each member's vote. It all saves as you type.",
        placement: "left",
      }),
    );
    // The Minute Maker steps only for a district that can use it: shown to a
    // district with the tool switched off or off its plan, "you haven't
    // generated any yet" points at something they can't do.
    if (aiNotes || minuteMakerAvailable) {
      steps.push(
        withLayout({
          target: "minutes-tab-ai",
          title: "AI Generated Minutes",
          description: aiNotes
            ? "The Generated Minutes tab pulls out the Minute Maker's draft for the same item: its text written three ways (Brief, Summary and Full discussion), plus the motion and vote it heard."
            : "The Generated Minutes tab pulls out the Minute Maker's draft for the same item. You haven't generated any yet, so this is an example. It disappears when the tour moves on.",
          placement: "right",
          alwaysShow: true,
        }),
        withLayout({
          target: "minutes-ai-actions",
          title: "Copy, Replace, Add",
          description: `Under each piece of AI text: Copy puts it on your clipboard, Replace swaps it in for what you've typed in Your Minutes, and Add puts it after what's there. Nothing changes until you press one.${aiNotes ? "" : " (These example buttons do nothing.)"}`,
          placement: "bottom",
          alwaysShow: true,
        }),
      );
    }
    steps.push(
      withLayout(skipStep),
      withLayout({
        target: "minutes-card-next",
        title: "Next card",
        description:
          "Move through the agenda one entry at a time with the arrows, or the left and right arrow keys (hold Alt while you're typing).",
        placement: "left",
      }),
      withLayout({
        target: "minutes-view-forms",
        title: "List: every item on one page",
        description:
          "The same minutes as one long page, with a tile for each section and item holding its notes, motion and votes. Handy for scanning the whole meeting or working down the agenda in order.",
        placement: "bottom",
      }),
    );
    steps.push({
      target: "minutes-tab-agenda",
      title: "Agenda outline",
      description:
        "Pull out the agenda to see every section and item at a glance and jump to any of them. It's there in every layout.",
      placement: "right",
      alwaysShow: true,
    });
    if (reviewAvailable) {
      steps.push({
        target: "minutes-tab-review",
        title: "Quality Review",
        description:
          aiNotes
            ? "Checks your draft against the AI Minute Maker's record and flags anything that doesn't match, like a vote, a motion or a name. A separate pass checks spelling and grammar. Findings are suggestions, and you decide what to change."
            : "Checks your draft for spelling and grammar. Generate AI Minutes and it also checks your votes, motions and names against the Minute Maker's record. Findings are suggestions, and you decide what to change.",
        placement: "right",
        alwaysShow: true,
      });
    }
    if (canGenerate) {
      steps.push({
        target: "narrative-generate",
        title: "Generate AI Minutes",
        description:
          "Drafts minutes from a recording or transcript: motions, votes, attendance and timestamped key points, with a summary of each item. It's a draft, so check names, motions and vote counts before treating it as the record.",
        placement: "bottom",
        alwaysShow: true,
      });
    }
    steps.push({
      target: "minutes-stepper",
      title: "Three steps to finished minutes",
      description:
        "Step 1: Capture Minutes takes you back to the agenda in Minutes Mode to take notes during the meeting. Step 2: Draft Minutes is this page, where you correct and complete them. Step 3 finishes them.",
      placement: "bottom",
    });
    steps.push(
      finishIn === "app"
        ? {
            target: "minutes-step3",
            title: "Step 3: Export Minutes",
            description:
              "Turns the draft into one document under the agenda's header, which you then edit right here. After that the fields are read-only. Until anyone edits the document, Return to draft undoes it. You're asked to confirm first.",
            placement: "bottom",
          }
        : {
            target: "minutes-step3",
            title: "Step 3: Export to Google",
            description:
              "Copies the minutes into a Google Doc and moves editing there; this page then shows the Doc. To edit here again, choose Disconnect from Google Docs. You're asked to confirm first.",
            placement: "bottom",
          },
    );
    return steps;
  }, [aiNotes, minuteMakerAvailable, reviewAvailable, canGenerate, finishIn]);

  // The layout the tour found, held while it moves around. Null when no tour
  // is running.
  const tourReturnRef = useRef<MinutesEditorView | null>(null);
  const viewRef = useRef(view);
  useEffect(() => {
    viewRef.current = view;
  }, [view]);
  const [tourTarget, setTourTarget] = useState<string | null>(null);

  const onTourStep = useCallback(
    (target: string | null) => {
      setTourTarget(target);
      if (target === null) {
        if (tourReturnRef.current) setView(tourReturnRef.current);
        tourReturnRef.current = null;
        return;
      }
      if (tourReturnRef.current === null) {
        tourReturnRef.current = viewRef.current;
        void loadFormsEditor().catch(() => {});
      }
      const want = TOUR_STEP_VIEW[target];
      if (want) setView(want);
    },
    [],
  );

  // A layout picked with the toggle mid-tour is the user's own choice (the
  // toggle has already stored it), so that is what the tour hands back.
  const switchView = useCallback((next: MinutesEditorView) => {
    if (tourReturnRef.current) tourReturnRef.current = next;
    setView(next);
  }, []);

  const tourCards = tourTarget !== null && TOUR_STEP_VIEW[tourTarget] === "cards";

  // The page is not drawn until the layout is chosen and the rows are in — the
  // same contract as MeetingEditLoader / ItemEditLoader. Then release the top
  // progress bar, which waits for this page (progressWaitsForContent).
  const pathname = usePathname();
  const ready = view !== null && !dataLoading;
  useEffect(() => {
    if (ready) signalRoutePageReady(pathname);
  }, [ready, pathname]);

  // A browser that still holds the retired "paper" choice falls through to List
  // in `resolveMinutesEditorView`.
  if (!ready) {
    return (
      <DelayedLoader coldBoot>
        <EditorLoader label="the minutes" />
      </DelayedLoader>
    );
  }

  if (finalized && letterhead) {
    return (
      <MinutesFinalizedEditor
        meeting={meeting}
        prefix={prefix}
        data={data}
        review={aiMinutesReviewEnabled ? review : null}
        doc={finalized}
        letterhead={letterhead}
        header={header}
        googleDestination={destination}
        onReturnedToDraft={() => setFinalized(null)}
      />
    );
  }

  const editor = (
    <MinutesReviewClient
      layout={view === "cards" ? "cards" : "forms"}
      meeting={meeting}
      prefix={prefix}
      data={data}
      review={aiMinutesReviewEnabled ? review : null}
      onSwitchView={switchView}
      googleDoc={googleDoc}
      googleDocDestination={destination}
      onExported={setGoogleDoc}
      finish={finish}
      tourCards={tourCards}
      tourTarget={tourTarget}
    />
  );

  return (
    <>
      {editor}
      {!dataLoading && !exported && (
        <GuidedTour
          tourId="minutes-review"
          steps={tourSteps}
          eventName="start-tour"
          onStepChange={onTourStep}
        />
      )}
    </>
  );
}
