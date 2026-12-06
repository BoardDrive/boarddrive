"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Trash2 } from "lucide-react";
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
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

interface Recipient {
  id: string;
  email: string;
  name: string | null;
}

interface Preview {
  status: "DRAFT" | "REVIEW" | "PUBLISHED" | "ARCHIVED";
  /** Why a send can't happen right now, or null. */
  blocked: string | null;
  emailConfigured: boolean;
  /** "Friday, October 9, 2026 at 7:00 PM CDT", or null when already public. */
  opensAt: string | null;
  recipients: Recipient[];
}

const LABEL = "mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground";

/**
 * Tell the district's press list (newspapers) when the published agenda opens
 * to the public. The email is a link and a date and time, nothing more — see
 * src/lib/email/public-notice.ts. The list lives in the district's own
 * database and is edited here, where it is used.
 */
export default function NotifyPublicDialog({
  open,
  onOpenChange,
  meetingId,
  prefix,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  meetingId: string;
  prefix: string;
}) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [message, setMessage] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [newName, setNewName] = useState("");
  const [listBusy, setListBusy] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    sent: string[];
    failed: { email: string; error?: string }[];
  } | null>(null);
  const firstLoad = useRef(true);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      const r = await fetch(`${prefix}/api/meetings/${meetingId}/notify-public`, {
        cache: "no-store",
        signal,
      });
      const body = await r.json().catch(() => null);
      if (!r.ok) throw new Error(body?.error ?? "Could not load the press list");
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
    setListError(null);
    setMessage("");
    setNewEmail("");
    setNewName("");
    const controller = new AbortController();
    load(controller.signal).catch((err: Error) => {
      if (!controller.signal.aborted) setLoadError(err.message);
    });
    return () => controller.abort();
  }, [open, load]);

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const addRecipient = async () => {
    if (!newEmail.trim()) return;
    setListBusy(true);
    setListError(null);
    try {
      const res = await fetch(`${prefix}/api/public-notice-recipients`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: newEmail.trim(), name: newName.trim() || null }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error ?? "Could not add that address");
      const added = body.recipient as Recipient;
      setPreview((p) => (p ? { ...p, recipients: [...p.recipients, added] } : p));
      // A newly added address is meant for this send.
      setSelected((prev) => new Set(prev).add(added.id));
      setNewEmail("");
      setNewName("");
    } catch (err) {
      setListError(err instanceof Error ? err.message : "Could not add that address");
    } finally {
      setListBusy(false);
    }
  };

  const removeRecipient = async (id: string) => {
    setListBusy(true);
    setListError(null);
    try {
      const res = await fetch(`${prefix}/api/public-notice-recipients/${id}`, { method: "DELETE" });
      const body = await res.json().catch(() => null);
      // Already gone is the outcome the sender wanted.
      if (!res.ok && res.status !== 404) throw new Error(body?.error ?? "Could not remove that address");
      setPreview((p) => (p ? { ...p, recipients: p.recipients.filter((r) => r.id !== id) } : p));
      setSelected((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    } catch (err) {
      setListError(err instanceof Error ? err.message : "Could not remove that address");
    } finally {
      setListBusy(false);
    }
  };

  const send = async () => {
    setSending(true);
    setSendError(null);
    try {
      const res = await fetch(`${prefix}/api/meetings/${meetingId}/notify-public`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recipientIds: [...selected], message: message.trim() || null }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok && !body?.sent) throw new Error(body?.error ?? "Could not send the email");
      setResult({ sent: body.sent ?? [], failed: body.failed ?? [] });
    } catch (err) {
      setSendError(err instanceof Error ? err.message : "Could not send the email");
      load().catch(() => {});
    } finally {
      setSending(false);
    }
  };

  const recipients = preview?.recipients ?? [];
  const allSelected = recipients.length > 0 && selected.size === recipients.length;
  const blocked = preview && (preview.blocked !== null || !preview.emailConfigured);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* This repo's DialogContent carries no padding of its own. */}
      <DialogContent className="max-h-[90vh] max-w-[calc(100%-2rem)] overflow-y-auto p-6 flex flex-col gap-4 md:max-w-xl">
        <DialogHeader>
          <DialogTitle>Notify the public</DialogTitle>
          <DialogDescription>
            Emails your press list a link to the public agenda and the date and time it opens to
            the public. Nothing is attached and no sign-in is needed.
          </DialogDescription>
        </DialogHeader>

        {loadError && <p className="text-sm text-destructive">{loadError}</p>}
        {!preview && !loadError && <p className="text-sm text-muted-foreground">Loading…</p>}

        {preview && result && (
          <div className="space-y-2 text-sm">
            {result.sent.length > 0 && (
              <p>
                Sent to {result.sent.length} address{result.sent.length === 1 ? "" : "es"}.
              </p>
            )}
            {result.failed.length > 0 && (
              <div className="text-destructive">
                <p>
                  Could not send to {result.failed.length} address
                  {result.failed.length === 1 ? "" : "es"}:
                </p>
                <ul className="mt-1 list-disc space-y-1 pl-5">
                  {result.failed.map((f) => (
                    <li key={f.email}>
                      <span className="font-medium">{f.email}</span>
                      {f.error && f.error !== "Could not send" ? <>: {f.error}</> : null}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <DialogFooter>
              <Button onClick={() => onOpenChange(false)}>Done</Button>
            </DialogFooter>
          </div>
        )}

        {preview && !result && (
          <div className="space-y-4">
            {preview.blocked && <p className="text-sm text-destructive">{preview.blocked}</p>}
            {!preview.blocked && !preview.emailConfigured && (
              <p className="text-sm text-destructive">
                Email isn&apos;t configured for this site. Ask your platform administrator.
              </p>
            )}

            {!preview.blocked && (
              <p className="rounded-md bg-muted/60 px-3 py-2 text-sm">
                {preview.opensAt ? (
                  <>
                    The email will say the agenda opens to the public{" "}
                    <span className="font-medium">{preview.opensAt}</span>.
                  </>
                ) : (
                  <>The agenda is open to the public now, and the email will say so.</>
                )}
              </p>
            )}

            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <p className={cn(LABEL, "mb-0")}>Send to</p>
                {recipients.length > 1 && (
                  <button
                    type="button"
                    className="text-xs text-primary hover:underline"
                    onClick={() =>
                      setSelected(allSelected ? new Set() : new Set(recipients.map((r) => r.id)))
                    }
                  >
                    {allSelected ? "Select none" : "Select all"}
                  </button>
                )}
              </div>
              {recipients.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  No addresses yet. Add the newspapers below. The list is saved for every
                  meeting.
                </p>
              ) : (
                <ul className="max-h-48 space-y-0.5 overflow-y-auto rounded-md border border-border p-1">
                  {recipients.map((r) => (
                    <li key={r.id} className="flex items-center gap-1">
                      <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded px-2 py-1.5 text-sm hover:bg-muted">
                        <input
                          type="checkbox"
                          checked={selected.has(r.id)}
                          onChange={() => toggle(r.id)}
                          className="size-4 shrink-0"
                        />
                        <span className="min-w-0 flex-1 truncate">{r.name || r.email}</span>
                        {r.name && (
                          <span className="shrink-0 truncate text-xs text-muted-foreground">
                            {r.email}
                          </span>
                        )}
                      </label>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-8 shrink-0"
                        disabled={listBusy}
                        onClick={() => removeRecipient(r.id)}
                        aria-label={`Remove ${r.email} from the list`}
                      >
                        <Trash2 className="size-4" />
                      </Button>
                    </li>
                  ))}
                </ul>
              )}

              <form
                className="mt-2 flex flex-wrap gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  void addRecipient();
                }}
              >
                <Input
                  type="email"
                  value={newEmail}
                  onChange={(e) => setNewEmail(e.target.value)}
                  placeholder="newsroom@example.com"
                  aria-label="Email address to add"
                  maxLength={320}
                  className="min-w-0 flex-[2_1_12rem]"
                />
                <Input
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="Name (optional)"
                  aria-label="Name for the new address"
                  maxLength={200}
                  className="min-w-0 flex-[1_1_8rem]"
                />
                <Button type="submit" variant="outline" disabled={listBusy || !newEmail.trim()}>
                  Add
                </Button>
              </form>
              {listError && <p className="mt-1 text-xs text-destructive">{listError}</p>}
            </div>

            <div>
              <label htmlFor="notify-public-message" className={cn(LABEL, "block")}>
                Note (optional)
              </label>
              <Textarea
                id="notify-public-message"
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                maxLength={2000}
                rows={3}
                placeholder="Added above the link"
              />
            </div>

            {sendError && <p className="text-sm text-destructive">{sendError}</p>}

            <DialogFooter>
              <Button variant="outline" onClick={() => onOpenChange(false)} disabled={sending}>
                Cancel
              </Button>
              <Button onClick={send} disabled={sending || selected.size === 0 || Boolean(blocked)}>
                {sending
                  ? "Sending…"
                  : `Send to ${selected.size} address${selected.size === 1 ? "" : "es"}`}
              </Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
