"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2, PhoneCall, PhoneOff } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/** How the call is going, in words for the person waiting on it. */
const STATUS_TEXT: Record<string, string> = {
  queued: "Placing your call…",
  initiated: "Placing your call…",
  ringing: "Your phone should be ringing now.",
  "in-progress": "You're connected. You can close this window, or hang up here.",
  answered: "You're connected. You can close this window, or hang up here.",
  completed: "The call has ended.",
  voicemail: "We reached voicemail, so we left a short message. You can request another call.",
  "no-answer": "No one answered. You can request another call.",
  busy: "The line was busy. You can request another call.",
  failed: "The call could not be completed. Please try again.",
  canceled: "The call was canceled.",
};

/** Statuses the dialog stops polling at. */
const FINAL = new Set(["completed", "voicemail", "no-answer", "busy", "failed", "canceled"]);

/**
 * A call left unfinished longer than this is not picked back up on reopening:
 * its callbacks were lost, and it is over whatever the row says. Matches the
 * call route's 25-minute window for a connected call.
 */
const RESUME_WINDOW_MS = 25 * 60 * 1000;

/**
 * "Call me about this meeting" — asks for a number, places the phone briefing
 * (POST /api/meetings/[id]/phone-briefing), then polls the same route's GET
 * for the call's progress. See src/ee/voice.
 */
export default function PhoneBriefingDialog({
  prefix,
  meetingId,
  initialPhone,
  onClose,
}: {
  prefix: string;
  meetingId: string;
  /** Number on file, when the caller already has it. `undefined` = not known, fetch it. */
  initialPhone?: string | null;
  onClose: () => void;
}) {
  return (
    <PhoneCallDialog
      url={`${prefix}/api/meetings/${meetingId}/phone-briefing`}
      initialPhone={initialPhone}
      onClose={onClose}
      title="Phone Briefing"
      description="An AI assistant will call you and answer questions about this agenda, including board summaries, Private notes, and attachment summaries (private attachments too). Closed-session items are not included, and the call is not recorded. Use your own number: board-only material is read to whoever answers."
      durationNote="Calls last up to 20 minutes."
    />
  );
}

/**
 * The shared dialog behind every "call me" entry point: a number, the call,
 * its progress, and a hang-up button. `url` answers GET (number on file and
 * latest call), POST { phone } and DELETE, the way the phone-briefing route does.
 */
export function PhoneCallDialog({
  url,
  initialPhone,
  onClose,
  title,
  description,
  durationNote,
}: {
  url: string;
  initialPhone?: string | null;
  onClose: () => void;
  title: string;
  description: string;
  durationNote: string;
}) {
  const [phone, setPhone] = useState(initialPhone ?? "");
  const [loaded, setLoaded] = useState(initialPhone !== undefined);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [callId, setCallId] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [hangingUp, setHangingUp] = useState(false);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(url)
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (
          json: {
            phone?: string | null;
            call?: { id: string; status: string; createdAt: string } | null;
          } | null
        ) => {
          if (cancelled) return;
          // Never overwrite what the person has already typed.
          if (json?.phone) setPhone((current) => current || json.phone!);
          // Reopened while a call is still live: show it, so it can be hung up.
          const call = json?.call;
          if (
            call &&
            !FINAL.has(call.status) &&
            Date.now() - new Date(call.createdAt).getTime() < RESUME_WINDOW_MS
          ) {
            setCallId(call.id);
            setStatus(call.status);
          }
        }
      )
      .catch(() => {})
      .finally(() => !cancelled && setLoaded(true));
    return () => {
      cancelled = true;
    };
  }, [url]);

  useEffect(() => {
    if (!callId) return;
    const poll = async () => {
      try {
        const res = await fetch(url);
        if (!res.ok) return;
        const json = (await res.json()) as { call?: { id: string; status: string } | null };
        if (json.call?.id !== callId) return;
        setStatus(json.call.status);
        if (FINAL.has(json.call.status) && pollRef.current) {
          clearInterval(pollRef.current);
          pollRef.current = null;
        }
      } catch {
        // Transient; the next tick tries again.
      }
    };
    pollRef.current = setInterval(poll, 3_000);
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
      pollRef.current = null;
    };
  }, [callId, url]);

  // Placing a call dials a real phone and is billed. `submitting` only dims the
  // button after the next render, so a fast double-click could ring twice; the
  // ref refuses the second request in the same tick.
  const callInFlight = useRef(false);
  const hangUpInFlight = useRef(false);

  async function placeCall() {
    if (callInFlight.current) return;
    callInFlight.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        error?: string;
        call?: { id: string; status: string };
      };
      if (!res.ok || !json.call) {
        setError(json.error ?? "Could not place the call. Please try again.");
        return;
      }
      setCallId(json.call.id);
      setStatus(json.call.status);
    } catch {
      setError("Network error. Please try again.");
    } finally {
      callInFlight.current = false;
      setSubmitting(false);
    }
  }

  async function hangUp() {
    if (hangUpInFlight.current) return;
    hangUpInFlight.current = true;
    setHangingUp(true);
    setError(null);
    try {
      const res = await fetch(url, { method: "DELETE" });
      const json = (await res.json().catch(() => ({}))) as {
        error?: string;
        call?: { id: string; status: string };
      };
      if (!res.ok) {
        setError(json.error ?? "Could not hang up. Please hang up your phone.");
        return;
      }
      if (json.call) setStatus(json.call.status);
    } catch {
      setError("Network error. Please hang up your phone.");
    } finally {
      hangUpInFlight.current = false;
      setHangingUp(false);
    }
  }

  const finished = status !== null && FINAL.has(status);
  const inProgress = callId !== null && !finished;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      {/* This repo's DialogContent carries no padding of its own. */}
      <DialogContent className="max-w-md p-6 flex flex-col gap-4">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <PhoneCall className="size-5" strokeWidth={1.75} aria-hidden />
            {title}
          </DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>

        {callId === null || finished ? (
          <div className="space-y-2">
            <Label htmlFor="phone-briefing-number">Phone number</Label>
            {loaded ? (
              <Input
                id="phone-briefing-number"
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                placeholder="(630) 555-1234"
                value={phone}
                disabled={submitting}
                onChange={(e) => setPhone(e.target.value)}
              />
            ) : (
              // Same height as the Input, so nothing jumps when the number lands.
              <div
                className="flex h-9 items-center gap-2 text-sm text-muted-foreground"
                role="status"
                aria-live="polite"
              >
                <Loader2 className="size-4 animate-spin" aria-hidden />
                Loading your number…
              </div>
            )}
            <p className="text-sm text-muted-foreground">
              {durationNote} By requesting a call you agree to receive it at this number.
            </p>
          </div>
        ) : null}

        {status && (
          <p className="text-base" role="status" aria-live="polite">
            {STATUS_TEXT[status] ?? "Working on your call…"}
          </p>
        )}
        {error && (
          <p className="text-sm" role="alert" style={{ color: "var(--danger)" }}>
            {error}
          </p>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
          {inProgress && (
            <Button variant="destructive" onClick={hangUp} loading={hangingUp}>
              {!hangingUp && <PhoneOff className="size-4" strokeWidth={1.75} aria-hidden />}
              {hangingUp ? "Hanging up…" : "Hang up"}
            </Button>
          )}
          {!inProgress && (
            <Button onClick={placeCall} loading={submitting} disabled={!loaded || phone.trim() === ""}>
              {submitting ? "Calling…" : finished ? "Call me again" : "Call me"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
