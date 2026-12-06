"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Check, Loader2, Minus } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

type Action = "agenda" | "summary" | "podcast" | "call";
type PodcastRun = "queued" | "script" | "audio" | null;

interface Preview {
  status: "DRAFT" | "REVIEW" | "PUBLISHED" | "ARCHIVED";
  /** REVIEW or PUBLISHED — a draft has no board audience. */
  notifiable: boolean;
  /** Board members left out because the review preview setting hides it. */
  excludedCount: number;
  emailConfigured: boolean;
  links: { action: Action; available: boolean; reason?: string }[];
  recipients: { id: string; name: string; email: string; role: string; actions: Action[] }[];
  prep: {
    summaries: {
      /** AI item summaries and the summary PDF are on for this district. */
      enabled: boolean;
      running: boolean;
      recommended: number;
      recommendedDone: number;
      withSummary: number;
      shared: boolean;
      lastRunFailed: boolean;
      canGenerate: boolean;
    };
    podcast: { running: PodcastRun; shared: boolean };
  };
}

type AgendaChoice = "public" | "board-open" | "board-full";

const AGENDA_OPTIONS: { value: AgendaChoice; label: string; hint: string }[] = [
  {
    value: "public",
    label: "Public agenda",
    hint: "The posted agenda, as the public sees it. Safe to forward.",
  },
  {
    value: "board-open",
    label: "Board agenda, public content only",
    hint: "Board detail, with anything marked private taken out: closed session, Private notes, private attachments.",
  },
  {
    value: "board-full",
    label: "Board agenda, full",
    hint: "Everything the board sees in the app, including closed session and Private notes. Anyone it's forwarded to sees all of it.",
  },
];

const LINK_LABELS: Record<Action, string> = {
  agenda: "Print the board agenda",
  summary: "Print the AI summary",
  podcast: "Listen to the Podcast Briefing",
  call: "Request a Phone Briefing",
};

const PODCAST_RUN_LABELS: Record<Exclude<PodcastRun, null>, string> = {
  queued: "Podcast: waiting for the summaries to finish",
  script: "Podcast: writing the script…",
  audio: "Podcast: generating the audio…",
};

/** How often the preview re-polls while a summary or podcast run is working. */
const POLL_MS = 5000;

const LABEL = "mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground";

/**
 * Email the board that an agenda in review or published is ready: a sign-in
 * link, then one link per thing they can open (see
 * src/lib/email/board-notice.ts).
 *
 * The AI summary and podcast are prepared in the background (publishing, or
 * "Generate missing summaries" here), and neither can be linked or attached
 * while that run is working. The dialog polls while it is, shows progress, and
 * ticks each one on its own when it becomes ready — unless the sender already
 * chose. Sending shares whatever it includes with the board in the app.
 */
export default function NotifyBoardDialog({
  open,
  onOpenChange,
  meetingId,
  prefix,
  onShared,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  meetingId: string;
  prefix: string;
  /** The send switched the summary and/or podcast on for the board, so the
   *  editor's Board Access switches can follow without a reload. */
  onShared?: (shared: { summary: boolean; podcast: boolean }) => void;
}) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [message, setMessage] = useState("");
  // null = the sender hasn't touched it: follow availability, so a summary
  // that finishes while the dialog is open gets ticked by itself.
  const [includeSummary, setIncludeSummary] = useState<boolean | null>(null);
  const [includePodcast, setIncludePodcast] = useState<boolean | null>(null);
  const [includeCall, setIncludeCall] = useState<boolean | null>(null);
  const [attachAgenda, setAttachAgenda] = useState(true);
  const [attachSummary, setAttachSummary] = useState<boolean | null>(null);
  const [agenda, setAgenda] = useState<AgendaChoice>("public");
  const [generating, setGenerating] = useState(false);
  const [generateError, setGenerateError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<{ sent: string[]; failed: { email: string }[] } | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const firstLoad = useRef(true);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      const r = await fetch(`${prefix}/api/meetings/${meetingId}/notify-board`, {
        cache: "no-store",
        signal,
      });
      const body = await r.json().catch(() => null);
      if (!r.ok) throw new Error(body?.error ?? "Could not load the board list");
      const next = body as Preview;
      setPreview(next);
      if (firstLoad.current) {
        firstLoad.current = false;
        setSelected(new Set(next.recipients.map((x) => x.id)));
      }
    },
    [prefix, meetingId]
  );

  // Fresh state and a fresh preview on every open.
  useEffect(() => {
    if (!open) return;
    firstLoad.current = true;
    setPreview(null);
    setLoadError(null);
    setResult(null);
    setSendError(null);
    setGenerateError(null);
    setMessage("");
    setIncludeSummary(null);
    setIncludePodcast(null);
    setIncludeCall(null);
    setAttachAgenda(true);
    setAttachSummary(null);
    setAgenda("public");
    const controller = new AbortController();
    load(controller.signal).catch((err: Error) => {
      if (!controller.signal.aborted) setLoadError(err.message);
    });
    return () => controller.abort();
  }, [open, load]);

  // Review is a plain heads-up — sign-in and agenda links, nothing attached.
  // The AI material is publish-time, so none of it is shown or sent here.
  const isReview = preview?.status === "REVIEW";

  // Poll while anything is being prepared. Errors are ignored: the last good
  // preview stays up, and the send re-checks everything on the server anyway.
  const working =
    !isReview && Boolean(preview?.prep.summaries.running || preview?.prep.podcast.running);
  useEffect(() => {
    if (!open || !working || result) return;
    const controller = new AbortController();
    const timer = window.setInterval(() => {
      load(controller.signal).catch(() => {});
    }, POLL_MS);
    return () => {
      window.clearInterval(timer);
      controller.abort();
    };
  }, [open, working, result, load]);

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const link = (a: Action) => preview?.links.find((l) => l.action === a);
  const summaryReady = Boolean(link("summary")?.available);
  const podcastReady = Boolean(link("podcast")?.available);
  // Review may attach the board agenda; the summary is publish-only.
  const documents: ("agenda" | "summary")[] = [
    ...(attachAgenda ? (["agenda"] as const) : []),
    ...(!isReview && summaryReady && (attachSummary ?? true) ? (["summary"] as const) : []),
  ];
  // A document that is attached is not also linked (the email drops that link).
  const linkSummary =
    summaryReady && !documents.includes("summary") && (includeSummary ?? true);
  const linkPodcast = podcastReady && (includePodcast ?? true);
  const linkCall = Boolean(link("call")?.available) && (includeCall ?? true);
  const sharesSummary = (linkSummary || documents.includes("summary")) && !preview?.prep.summaries.shared;
  const sharesPodcast = linkPodcast && !preview?.prep.podcast.shared;

  const generate = async () => {
    setGenerating(true);
    setGenerateError(null);
    try {
      const res = await fetch(`${prefix}/api/meetings/${meetingId}/prepare-summaries`, {
        method: "POST",
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error ?? "Could not start generating summaries");
      await load();
    } catch (err) {
      setGenerateError(err instanceof Error ? err.message : "Could not start generating summaries");
    } finally {
      setGenerating(false);
    }
  };

  // Sending emails the board. `sending` only disables the button after the next
  // render, so a fast double-click could send the same notice twice; the ref
  // refuses the second call in the same tick.
  const sendInFlight = useRef(false);

  const send = async () => {
    if (sendInFlight.current) return;
    sendInFlight.current = true;
    setSending(true);
    setSendError(null);
    try {
      const res = await fetch(`${prefix}/api/meetings/${meetingId}/notify-board`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userIds: [...selected],
          message: message.trim() || null,
          include: { summary: linkSummary, podcast: linkPodcast, call: linkCall },
          agenda,
          attach: documents.length > 0 ? { documents } : null,
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok && !body?.sent) throw new Error(body?.error ?? "Could not send the email");
      setResult({ sent: body.sent ?? [], failed: body.failed ?? [] });
      if (body?.shared && (body.shared.summary || body.shared.podcast)) onShared?.(body.shared);
    } catch (err) {
      setSendError(err instanceof Error ? err.message : "Could not send the email");
      // Whatever blocked it (a run started, the audio went missing) is in the
      // preview now.
      load().catch(() => {});
    } finally {
      sendInFlight.current = false;
      setSending(false);
    }
  };

  const allSelected = preview ? selected.size === preview.recipients.length : false;
  const callForSome =
    link("call")?.available && preview?.recipients.some((r) => !r.actions.includes("call"));
  const blocked = preview && (!preview.notifiable || !preview.emailConfigured);
  const s = preview?.prep.summaries;

  /** The agenda link opens whichever agenda was chosen above. */
  const linkLabel = (action: Action) =>
    action === "agenda" && agenda === "public" ? "Print the public agenda" : LINK_LABELS[action];

  /** A document that rides on the email as a PDF, so the email doesn't link it. */
  const attachedRow = (action: Action) => (
    <li key={action} className="flex items-start gap-2 px-2 py-1 text-muted-foreground">
      <Minus className="mt-0.5 size-4 shrink-0" />
      <span>
        {linkLabel(action)}
        <span className="text-xs"> — attached as a PDF instead</span>
      </span>
    </li>
  );

  /** A link row: fixed (always sent), a checkbox, or greyed with its reason. */
  const linkRow = (
    action: Action,
    opts?: { checked: boolean; onChange: (v: boolean) => void }
  ) => {
    const l = link(action);
    if (!l) return null;
    if (!l.available) {
      return (
        <li key={action} className="flex items-start gap-2 px-2 py-1 text-muted-foreground">
          <Minus className="mt-0.5 size-4 shrink-0" />
          <span>
            {linkLabel(action)}
            {l.reason && <span className="text-xs"> — {l.reason}</span>}
          </span>
        </li>
      );
    }
    if (!opts) {
      return (
        <li key={action} className="flex items-center gap-2 px-2 py-1">
          <Check className="size-4 shrink-0 text-primary" />
          {linkLabel(action)}
        </li>
      );
    }
    return (
      <li key={action}>
        <label className="flex cursor-pointer items-center gap-2 rounded px-2 py-1 hover:bg-muted">
          <input
            type="checkbox"
            checked={opts.checked}
            onChange={(e) => opts.onChange(e.target.checked)}
            className="size-4 shrink-0"
          />
          {linkLabel(action)}
        </label>
      </li>
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* This repo's DialogContent carries no padding of its own. */}
      <DialogContent className="max-h-[90vh] max-w-[calc(100%-2rem)] overflow-y-auto p-6 flex flex-col gap-4 md:max-w-4xl">
        <DialogHeader>
          <DialogTitle>Notify the board</DialogTitle>
          <DialogDescription>
            {isReview
              ? "Emails board members a sign-in link and the draft agenda, noting it may still change before it is published. The AI summary and podcast are sent once the agenda is published."
              : "Emails each board member that this agenda has been published, with a sign-in link and the links you choose below."}
          </DialogDescription>
        </DialogHeader>

        {loadError && <p className="text-sm text-destructive">{loadError}</p>}
        {!preview && !loadError && <p className="text-sm text-muted-foreground">Loading…</p>}

        {preview && result && (
          <div className="space-y-2 text-sm">
            {result.sent.length > 0 && (
              <p>
                Sent to {result.sent.length} board member{result.sent.length === 1 ? "" : "s"}.
              </p>
            )}
            {result.failed.length > 0 && (
              <p className="text-destructive">
                Could not send to {result.failed.map((f) => f.email).join(", ")}.
              </p>
            )}
            <DialogFooter>
              <Button onClick={() => onOpenChange(false)}>Done</Button>
            </DialogFooter>
          </div>
        )}

        {preview && s && !result && (
          <div className="space-y-4">
            {!preview.notifiable && (
              <p className="text-sm text-destructive">
                Move the meeting to Review or publish it first. Board members can&apos;t open a
                draft.
              </p>
            )}
            {preview.notifiable && !preview.emailConfigured && (
              <p className="text-sm text-destructive">
                Email isn&apos;t configured for this site. Ask your platform administrator.
              </p>
            )}

            {/* Two columns so the dialog grows wide rather than tall: what
                goes out on the left, where and how it is linked on the right. */}
            <div className="grid gap-x-8 gap-y-4 md:grid-cols-2">
              <div className="min-w-0 space-y-4">
                <fieldset>
                  <legend className={LABEL}>Agenda</legend>
                  <div className="space-y-0.5">
                    {AGENDA_OPTIONS.map((o) => (
                      <label
                        key={o.value}
                        className="flex cursor-pointer items-start gap-3 rounded px-2 py-1.5 text-sm hover:bg-muted"
                      >
                        <input
                          type="radio"
                          name="notify-board-agenda"
                          value={o.value}
                          checked={agenda === o.value}
                          onChange={() => setAgenda(o.value)}
                          className="mt-0.5 size-4 shrink-0"
                        />
                        <span>
                          <span className="font-medium">{o.label}</span>
                          <span className="block text-xs text-muted-foreground">{o.hint}</span>
                        </span>
                      </label>
                    ))}
                  </div>
                </fieldset>

                <fieldset>
                  <legend className={LABEL}>{isReview ? "Attach PDF" : "Attach PDFs"}</legend>
                  <div className="space-y-0.5">
                    <label className="flex cursor-pointer items-center gap-3 rounded px-2 py-1.5 text-sm hover:bg-muted">
                      <input
                        type="checkbox"
                        checked={attachAgenda}
                        onChange={(e) => setAttachAgenda(e.target.checked)}
                        className="size-4 shrink-0"
                      />
                      <span className="font-medium">
                        {agenda === "public" ? "Public agenda" : "Board agenda"}
                      </span>
                    </label>
                    {!isReview && (
                      <label
                        className={cn(
                          "flex items-start gap-3 rounded px-2 py-1.5 text-sm",
                          summaryReady ? "cursor-pointer hover:bg-muted" : "cursor-not-allowed text-muted-foreground"
                        )}
                      >
                        <input
                          type="checkbox"
                          checked={documents.includes("summary")}
                          disabled={!summaryReady}
                          onChange={(e) => setAttachSummary(e.target.checked)}
                          className="mt-0.5 size-4 shrink-0"
                        />
                        <span>
                          <span className="font-medium">AI summary</span>
                          {summaryReady ? (
                            /* summaryVersionFor() on the server: closed session
                               only beside the full board agenda. */
                            <span className="block text-xs text-muted-foreground">
                              {agenda === "board-full" ? "Includes closed session" : "Open session only"}
                            </span>
                          ) : (
                            link("summary")?.reason && (
                              <span className="text-xs"> — {link("summary")!.reason}</span>
                            )
                          )}
                        </span>
                      </label>
                    )}
                  </div>
                </fieldset>

                <div>
                  <label htmlFor="notify-board-message" className={cn(LABEL, "block")}>
                    Note (optional)
                  </label>
                  <Textarea
                    id="notify-board-message"
                    value={message}
                    onChange={(e) => setMessage(e.target.value)}
                    maxLength={2000}
                    rows={3}
                    placeholder="Added above the links"
                  />
                </div>
              </div>

              <div className="min-w-0 space-y-4">
                <div>
                  <p className={LABEL}>Links in the email</p>
                  <ul className="space-y-0.5 text-sm">
                    <li className="flex items-center gap-2 px-2 py-1">
                      <Check className="size-4 shrink-0 text-primary" />
                      Sign in
                    </li>
                    {documents.includes("agenda") ? attachedRow("agenda") : linkRow("agenda")}
                    {!isReview && (
                      <>
                        {documents.includes("summary")
                          ? attachedRow("summary")
                          : linkRow("summary", { checked: linkSummary, onChange: setIncludeSummary })}
                        {linkRow("podcast", { checked: linkPodcast, onChange: setIncludePodcast })}
                        {linkRow("call", { checked: linkCall, onChange: setIncludeCall })}
                      </>
                    )}
                  </ul>
                  {callForSome && (
                    <p className="mt-1 px-2 text-xs text-muted-foreground">
                      The review-call link goes only to the members allowed phone briefings in
                      Settings.
                    </p>
                  )}

                  {/* Where the AI material stands. Shown whenever summaries are on,
                      so a gap is visible before anything is sent. */}
                  {s.enabled && !isReview && (
                    <div className="mt-2 space-y-1.5 rounded-md bg-muted/60 px-3 py-2 text-xs">
                      {s.running ? (
                        <p className="flex items-center gap-2 font-medium text-foreground">
                          <Loader2 className="size-3.5 shrink-0 animate-spin" />
                          Generating summaries… {s.recommendedDone} of {s.recommended} items
                        </p>
                      ) : s.recommended === 0 ? (
                        <p className="text-muted-foreground">
                          No open-session item has an attachment to summarize.
                          {s.withSummary > 0 &&
                            ` ${s.withSummary} item${s.withSummary === 1 ? " has" : "s have"} a summary.`}
                        </p>
                      ) : (
                        <p className="text-foreground">
                          {s.recommendedDone} of {s.recommended} recommended items have a summary.
                          {s.lastRunFailed && " The last run stopped before finishing."}
                        </p>
                      )}
                      {preview.prep.podcast.running && (
                        <p className="flex items-center gap-2 text-muted-foreground">
                          <Loader2 className="size-3.5 shrink-0 animate-spin" />
                          {PODCAST_RUN_LABELS[preview.prep.podcast.running]}
                        </p>
                      )}
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        {s.canGenerate && (
                          <Button loading={generating} size="sm" variant="outline" onClick={generate} >
                            {generating ? "Starting…" : "Generate missing summaries"}
                          </Button>
                        )}
                        <Link
                          href={`${prefix}/meetings/${meetingId}/summary-maker`}
                          className="text-primary hover:underline"
                        >
                          Review in Summary Maker
                        </Link>
                      </div>
                      {generateError && <p className="text-destructive">{generateError}</p>}
                    </div>
                  )}
                </div>

                <div>
                  <div className="mb-1.5 flex items-center justify-between">
                    <p className={cn(LABEL, "mb-0")}>Send to</p>
                    {preview.recipients.length > 1 && (
                      <button
                        type="button"
                        className="text-xs text-primary hover:underline"
                        onClick={() =>
                          setSelected(
                            allSelected ? new Set() : new Set(preview.recipients.map((r) => r.id))
                          )
                        }
                      >
                        {allSelected ? "Select none" : "Select all"}
                      </button>
                    )}
                  </div>
                  {isReview && preview.excludedCount > 0 && (
                    <p className="mb-1.5 text-xs text-muted-foreground">
                      {preview.excludedCount} board member{preview.excludedCount === 1 ? "" : "s"}{" "}
                      {preview.excludedCount === 1 ? "isn't" : "aren't"} listed: the &ldquo;Who sees a
                      meeting in Review&rdquo; setting (Settings &rarr; Meeting Tools) doesn&apos;t
                      include them.
                    </p>
                  )}
                  {preview.recipients.length === 0 ? (
                    <p className="text-sm text-muted-foreground">
                      {isReview && preview.excludedCount > 0
                        ? "No board members can see this agenda until it is published."
                        : "No board members have accounts in this district yet."}
                    </p>
                  ) : (
                    <ul className="max-h-56 space-y-0.5 overflow-y-auto rounded-md border border-border p-1">
                      {preview.recipients.map((r) => (
                        <li key={r.id}>
                          <label className="flex cursor-pointer items-center gap-3 rounded px-2 py-1.5 text-sm hover:bg-muted">
                            <input
                              type="checkbox"
                              checked={selected.has(r.id)}
                              onChange={() => toggle(r.id)}
                              className="size-4 shrink-0"
                            />
                            <span className="min-w-0 flex-1 truncate">
                              {r.name || r.email}
                              {(r.role === "BOARD_PRESIDENT" || r.role === "SUPERUSER") && (
                                <span className="ml-1.5 text-[0.625rem] font-semibold uppercase tracking-wide text-muted-foreground">
                                  {r.role === "SUPERUSER" ? "Superuser" : "President"}
                                </span>
                              )}
                            </span>
                            <span className="shrink-0 truncate text-xs text-muted-foreground">
                              {r.email}
                            </span>
                          </label>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </div>

            {(sharesSummary || sharesPodcast) && (
              <p className="text-xs text-muted-foreground">
                Sending also shares the{" "}
                {sharesSummary && sharesPodcast
                  ? "AI summary and podcast"
                  : sharesSummary
                    ? "AI summary"
                    : "podcast"}{" "}
                with the board in the app (Board Access in the Tools menu).
              </p>
            )}

            {sendError && <p className="text-sm text-destructive">{sendError}</p>}

            <DialogFooter>
              <Button variant="outline" onClick={() => onOpenChange(false)} disabled={sending}>
                Cancel
              </Button>
              <Button onClick={send} loading={sending} disabled={selected.size === 0 || Boolean(blocked)}>
                {sending
                  ? "Sending…"
                  : `Send to ${selected.size} board member${selected.size === 1 ? "" : "s"}`}
              </Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
