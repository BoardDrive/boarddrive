import type { HelpTopic } from "@/lib/help/types";

const EDITORS = ["PLATFORM_ADMIN", "SUPERUSER", "ADMIN", "STAFF"] as const;
const ADMINS = ["PLATFORM_ADMIN", "SUPERUSER", "ADMIN"] as const;
const SUPERUSERS = ["PLATFORM_ADMIN", "SUPERUSER"] as const;

/**
 * AI tools — audit area E. All Pro, all individually toggleable per district.
 *
 * These topics are deliberately candid about limits. An admin who trusts an AI
 * summary too far in a board meeting is a worse outcome than one who never
 * turns the feature on.
 */
export const AI_TOOL_TOPICS: HelpTopic[] = [
  {
    id: "ai-overview",
    title: "What the AI features do — and don't",
    keywords: ["ai", "artificial intelligence", "what does ai do", "accurate", "trust", "safe"],
    phrasings: [
      "is it safe to use the AI in here",
      "what happens to our documents when AI runs",
      "can I trust what the AI writes",
      "our board asked about artificial intelligence",
    ],
    roles: [...EDITORS],
    body: `On the paid plan, AI can label and summarise attachments, write item summaries for the board, review an agenda for problems, draft minutes from a recording, and produce an audio briefing.

The features that read your meetings — attachment sending, item summaries, Quality Review, targeted reviews and the podcast — are off until a Superuser turns them on, each as a separate switch under Settings → AI Tools → Artificial Intelligence. A few small helpers start on: the Help Assistant, Review Writing, consent-agenda motions, Generate Narrative and the minutes date check. Nothing that reads your meetings runs until someone enables it.

Two things to hold onto. Everything AI produces is a **draft for a human to check** — it is never a board record on its own. And every AI feature sends the relevant agenda content to an AI provider to do its work, so what you put in the agenda is what gets sent.

If either matters to your district's policy, review the settings before enabling.`,
  },
  {
    id: "ai-item-summaries",
    title: "AI Board Summaries",
    guide: "ai-summary-maker",
    keywords: ["board summary", "item summary", "summary maker", "prep", "brief the board"],
    phrasings: [
      "boil a forty page report down for the board",
      "write a paragraph explaining each item",
      "the board cannot see the summaries I generated",
      "generate summaries for a whole meeting at once",
    ],
    roles: [...ADMINS],
    requiresPro: true,
    requiresTool: "aiItemSummaryEnabled",
    // Summary Maker's row in Tools. (The viewer's "meeting-ai-summary" anchor
    // is the Private note, not a board summary.)
    href: "/meetings/:meetingId/edit",
    tour: { tourId: "edit-meeting", target: "edit-tools-summary-maker", openTrigger: "edit-tools" },
    body: `Generates a short plain-language summary of each agenda item from its description and attachments, so a board member can grasp a 40-page report in a paragraph.

**Summary Maker** (Tools → Board Tools) generates and edits summaries for a whole meeting in one pass. Items are sorted into **Recommended** (an attachment, or a Private note or description of more than 20 words) and **Not recommended**, and each group has its own Generate button. Every summary is editable — rewrite anything that lands wrong. Selecting an item that already has a summary replaces it, after you confirm. The summary PDF rebuilds itself when a run finishes.

Summaries are **not visible to the board until you say so.** There's a switch beside Summary Maker in Tools → Board Tools that controls it per meeting. That's deliberate: it gives you a chance to read them first.

Review before switching them on. A summary that misreads a contract is worse than no summary, because the board will trust it.`,
  },
  {
    id: "ai-quality-review",
    title: "AI Quality Review",
    guide: "ai-quality-review",
    keywords: ["quality review", "check agenda", "review", "problems", "findings", "audit agenda"],
    phrasings: [
      "check the agenda for mistakes before I publish",
      "find items missing a motion",
      "did I forget to attach something",
      "run a last check over the meeting",
    ],
    roles: [...SUPERUSERS],
    requiresPro: true,
    requiresTool: "aiMeetingFeedbackEnabled",
    href: "/meetings/:meetingId/edit",
    body: `Reads the whole agenda before you publish and reports what looks wrong — items missing a motion, unclear wording, duplicated content, attachments referenced but not attached, consent-agenda problems, and spelling.

Open it from the **AI Review** tab on the left edge of any agenda item page. Findings are grouped **Critical**, **Warning**, and **Suggestion** in a panel you can leave open while you fix things. **Ignore** a finding to dismiss it for good — it stays out of the way on every later run. **Fixed** is for when you've already fixed it yourself: it moves out of the way too, but if a later run reports the exact same thing again, that means the fix didn't take and it comes back. Spelling findings also get a **Fix this** button that applies the suggested correction for you.

Run it as a last check before publishing rather than while you're still building — it's most useful on a finished agenda.

Only Superusers can run it or read its findings. It reads the **whole** agenda, including closed-session sections and items and their Private notes, because it can't judge an agenda it can't see. Each run is recorded in the disclosure log with who ran it and whether closed-session content was included.

It flags candidates, not verdicts. It will sometimes call out deliberate district conventions, and it will miss things a careful reader catches. It doesn't replace your own review; it catches what you've stopped seeing.`,
  },
  {
    id: "ai-minutes-review",
    title: "AI Minutes Review",
    keywords: [
      "minutes review",
      "check minutes",
      "draft minutes",
      "vote wrong",
      "accuracy",
      "compare minutes",
    ],
    phrasings: [
      "check my draft minutes against the recording",
      "did I write the vote down wrong",
      "make sure the minutes match what happened",
      "check the minutes before the board approves them",
    ],
    roles: [...SUPERUSERS],
    requiresPro: true,
    requiresTool: "aiMinutesReviewEnabled",
    href: "/meetings/:meetingId/minutes-review",
    body: `Checks the minutes you are drafting against the **AI Minutes** for the same meeting, and reports where the two disagree about what happened. It also checks spelling and grammar.

Open it with :icon:clipboard-check: **AI Review** in the minutes editor's top row, or from the **AI Review** tab on the left rail. It works without AI Minutes too: with none for the meeting it runs the **Writing** check alone, and says the facts were not checked. Generate AI Minutes and re-run it to include them.

Two checks run side by side, and they stay in separate buckets on purpose — a wrong vote tally is a falsified record, a typo is a typo, and ranking them together makes the first list less worth reading.

**Facts** — grouped **Critical**, **Warning** and **Check**. A vote tally or an individual vote that does not match, a motion whose terms differ, the wrong person recorded as moving or seconding, a recorded time that puts events out of order, and board actions the AI record has that your draft does not. Each finding shows both sides — what your draft says and what the AI record says — so you can judge it rather than take its word.

**Writing** — its own bucket. Spelling and grammar in your notes, nothing else. It reports errors, never preferences: no style notes, no "consider rephrasing", no opinion on how the minutes read. That is yours. It is also never shown your motion text, your votes or your members' names, so it cannot suggest a change to the record itself — and the district roster is handed to it as the correct spelling of every name, so it will not try to "fix" a board member.

The AI record is treated as the more likely account because it was made from the meeting itself — but it is a summary and it can be wrong too. You are the one who decides which is right.`,
  },
  {
    id: "ai-podcast",
    title: "Podcast Briefing",
    guide: "podcast-maker",
    keywords: ["podcast", "podcast briefing", "audio", "listen", "briefing", "commute", "two hosts"],
    phrasings: [
      "board members want to listen in the car",
      "turn the meeting into audio",
      "make a recording that explains the agenda",
      "the audio is not showing for the board",
    ],
    roles: [...ADMINS],
    requiresPro: true,
    requiresTool: "aiPodcastEnabled",
    href: "/meetings/:meetingId/podcast",
    tour: { tourId: "podcast", target: "podcast-generate-script" },
    body: `Turns the agenda into a conversational audio briefing — two synthetic hosts discussing what's on the meeting — for board members who'd rather listen on the drive than read.

Two steps: click :icon:mic: **Generate script**, review and edit it, then generate the audio. The script is worth reading before you produce audio, because fixing a sentence is far easier than regenerating a recording.

Like summaries, the audio is **not released to the board until you switch it on** beside Podcast Maker in Tools → Board Tools. The switch stays disabled until audio exists.

It draws on each open-session item's description, recommended action, board summary and Private note, and on its attachments' summaries (private attachments too, where the uploader allowed AI). Closed-session sections and items are left out. Names and other personal details are redacted before anything is sent.

It's a supplement to the packet, not a substitute. It covers the shape of the meeting, not the detail of the documents, and no board member should vote on the strength of having listened to it.`,
  },
  {
    id: "ai-phone-briefing",
    title: "Phone Briefing",
    guide: "ai-agent-review-call",
    keywords: ["call me", "phone briefing", "phone", "phone call", "voice", "briefing call", "ask questions", "review call"],
    phrasings: [
      "a board member wants to ask questions about the agenda by phone",
      "have the agenda read to me",
      "turn off the call me button",
      "who can ask for a call",
    ],
    roles: ["PLATFORM_ADMIN", "SUPERUSER", "ADMIN", "BOARD_PRESIDENT", "BOARD_MEMBER"],
    requiresPro: true,
    requiresTool: "aiPhoneBriefingEnabled",
    body: `On the dashboard, **Phone Briefing** on a meeting has an AI assistant phone the number you type and answer questions about the agenda — including board summaries, Private notes and attachment summaries. Closed-session items are not included and the call is not recorded. Use your own number: board-only material is read to whoever answers. Calls last up to 20 minutes.

Board members, superusers and admins can receive a call; Staff can't.

Two switches control it. **Per meeting:** the **Phone Briefing** switch in Tools → Board Tools (and under **Share with the board** in the Publish dialog) shows or hides Phone Briefing for that meeting's board members. **For the district:** Settings → AI Tools → **Phone Briefing (Beta)** turns the feature on, and **Who sees Phone Briefing** limits it to everyone eligible or only people you choose.`,
  },
  {
    id: "ai-minute-maker",
    title: "AI Minute Maker",
    guide: "ai-minute-maker",
    keywords: ["minute maker", "generate minutes", "narrative", "from recording", "transcript"],
    phrasings: [
      "write minutes from a recording of the meeting",
      "we have a youtube video of the board meeting",
      "draft the minutes for me",
      "turn audio into a written record",
    ],
    // SUPERUSER-only, not the general ADMINS set: this now lives on the
    // minutes editor (minutes-review), which an ADMIN can't reach because it
    // also edits official motions and votes.
    roles: [...SUPERUSERS],
    requiresPro: true,
    requiresTool: "showGenerateNarrative",
    href: "/meetings/:meetingId/minutes-review",
    tour: { tourId: "generate-narrative", target: "narrative-generate" },
    body: `Drafts meeting minutes from a recording or transcript — an uploaded audio file or a YouTube recording of the meeting.

Use the :icon:sparkles: **Generate** control to start a draft. Three levels of detail: **Brief** (decisions and motions only), **Summary** (adds discussion), and **Legal** (the fullest record).

A YouTube recording is read from the video's own captions. When you paste a URL the app checks for captions before it starts anything, so a video that has none is caught in the dialog rather than an hour later — YouTube usually publishes captions a few hours after a livestream ends, so a recording posted today may simply not have them yet. If you don't want to wait, download the recording from YouTube Studio and upload it on the Audio tab instead — it is transcribed directly, which is faster than waiting for captions to appear.

What comes out is a **draft**. Attendance, motions, movers, seconders, and vote counts all need checking against what actually happened — audio transcription mishears names constantly, and names are exactly what minutes must get right.

Approved minutes are a legal record in most states. The workflow the app expects is: generate a draft, edit it (Tools → Minutes Tools → Draft Minutes), have the board approve it, then upload the approved version. The generated draft is the first step, never the last.`,
  },
  {
    id: "ai-prompts",
    title: "Changing how the AI writes",
    keywords: ["prompts", "tone", "customise ai", "instructions", "wording", "style"],
    phrasings: [
      "the summaries are too formal for our district",
      "make the AI use our motion wording",
      "change the tone of what the AI produces",
      "the AI output got worse after I edited something",
    ],
    roles: [...SUPERUSERS],
    requiresPro: true,
    href: "/admin/prompts",
    tour: { tourId: "prompts", target: "prompts-editor" },
    body: `Settings → AI Prompts lets you edit the instructions behind each AI feature for your district — file labels and summaries, writing and quality reviews, minutes review, and the podcast script. The AI Minute Maker's own drafting prompts aren't edited here.

Use it to match local convention: your board's motion phrasing, the level of formality your minutes use, terminology your district prefers. Small, specific additions work far better than rewriting a prompt wholesale.

Each prompt you've customized has a **Reset to Default** button, and each card saves with its own **Save**; changes take effect within 5 minutes. If output gets worse after an edit, reset rather than trying to repair it.

Changes take effect on the next generation, not retroactively — existing summaries and minutes are unaffected until regenerated.

This is a Superuser page and it changes output across the whole district, so treat an edit as a district decision rather than a personal preference.`,
  },
  {
    id: "ai-turn-off",
    title: "Turning AI features on or off",
    keywords: [
      "disable ai",
      "turn off",
      "enable",
      "opt out",
      "no ai",
      "privacy",
      "ai settings",
      "provider",
      "model",
      "who controls",
    ],
    phrasings: [
      "our policy does not allow AI",
      "switch off everything artificial intelligence",
      "stop documents being sent to an AI provider",
      "enable a feature that is not showing up",
      "where do I enter our own AI key",
      "which AI company is behind this",
    ],
    roles: [...SUPERUSERS],
    href: "/admin/settings/ai-tools",
    tour: { tourId: "ai-tools", target: "settings-ai" },
    body: `Settings → AI Tools → **Artificial Intelligence**. The main AI features each have their own switch: attachment sending, item summaries, Quality Review, targeted reviews, Podcast Maker, and Help Assistant. Minute Maker and AI Minutes Review live under Settings → Minutes Tools. A few small helpers — Review Writing, consent-agenda motions, the minutes date check and the prompt library — have no switch of their own and follow the district's main AI switch.

New districts start with the features that read your meetings off. The Help Assistant, Review Writing, consent-agenda motions, Generate Narrative and the minutes date check start on. Nothing that reads your meetings runs until you opt in.

Turning a feature off hides its controls and stops new generation. Content already generated stays where it is — existing summaries remain on their items until removed.

The AI provider, credentials, and model selection are managed centrally by BoardDrive rather than per district, so you won't find those fields — that's by design, not a missing permission. What you control is which features run (here) and how the AI writes for your district (Settings → AI Prompts). Between them that covers every practical question.

If your district's policy is that student-identifying material must not leave your systems, the relevant question isn't only which features are on, but what your staff attach. Every AI feature works from agenda content, so the boundary is set by what goes into the agenda in the first place.`,
  },
];
