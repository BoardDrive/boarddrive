"use client";

import { useEffect, useState } from "react";
import { Check, Copy, Loader2, Plug } from "lucide-react";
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

interface Connection {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
}

function formatDate(iso: string | null): string {
  if (!iso) return "not yet";
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

/**
 * "Connect AI assistant" — the server URL to paste into a chat assistant's
 * custom connector settings, and this person's connections with a Remove
 * button each. Connecting itself happens in the assistant: it sends the
 * person to BoardDrive's sign-in and consent screen (src/lib/mcp/oauth.ts).
 */
export default function McpConnectorDialog({
  prefix,
  onClose,
}: {
  prefix: string;
  onClose: () => void;
}) {
  const url = `${prefix}/api/mcp-tokens`;
  const [loaded, setLoaded] = useState(false);
  const [serverUrl, setServerUrl] = useState<string | null>(null);
  const [connections, setConnections] = useState<Connection[]>([]);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(url, { cache: "no-store" })
      .then(async (r) => {
        const json = (await r.json().catch(() => ({}))) as {
          serverUrl?: string;
          connections?: Connection[];
          error?: string;
        };
        if (cancelled) return;
        if (!r.ok) {
          setError(json.error ?? "Could not load your connections.");
          return;
        }
        setServerUrl(json.serverUrl ?? null);
        setConnections(json.connections ?? []);
      })
      .catch(() => !cancelled && setError("Network error. Please try again."))
      .finally(() => !cancelled && setLoaded(true));
    return () => {
      cancelled = true;
    };
  }, [url]);

  async function remove(id: string) {
    setError(null);
    try {
      const res = await fetch(`${url}/${id}`, { method: "DELETE" });
      if (!res.ok && res.status !== 404) {
        setError("Could not remove the connection.");
        return;
      }
      setConnections((prev) => prev.filter((c) => c.id !== id));
    } catch {
      setError("Network error. Please try again.");
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      {/* This repo's DialogContent carries no padding of its own. */}
      <DialogContent className="max-w-lg p-6 flex flex-col gap-4 max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Plug className="size-5" strokeWidth={1.75} aria-hidden />
            Connect an AI assistant
          </DialogTitle>
          <DialogDescription>
            Lets a chat assistant such as Claude, ChatGPT or Grok read the public parts of the
            agendas you can open here, including drafts and agendas in review if you can see them.
            Closed session, private items and attachments, and board-only notes and summaries are
            never shared. Published agendas are shared as the public sees them; in drafts and
            agendas in review, names of people other than board members and staff are removed. If
            phone briefings are on for you, you can also ask the assistant to have BoardDrive call
            the number saved on your account. What the assistant keeps is governed by your account
            with that service, not by BoardDrive.
          </DialogDescription>
        </DialogHeader>

        {!loaded ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
            <Loader2 className="size-4 animate-spin" aria-hidden />
            Loading…
          </div>
        ) : serverUrl ? (
          <>
            <div className="space-y-1">
              <Label htmlFor="mcp-server-url">Server URL</Label>
              <div className="flex gap-2">
                <Input
                  id="mcp-server-url"
                  readOnly
                  value={serverUrl}
                  className="font-mono text-sm"
                  onFocus={(e) => e.target.select()}
                />
                <Button
                  type="button"
                  variant="outline"
                  aria-label="Copy server URL"
                  onClick={() => {
                    void navigator.clipboard?.writeText(serverUrl).then(() => {
                      setCopied(true);
                      setTimeout(() => setCopied(false), 2_000);
                    });
                  }}
                >
                  {copied ? <Check className="size-4" aria-hidden /> : <Copy className="size-4" aria-hidden />}
                </Button>
              </div>
              <p className="text-sm text-muted-foreground">
                In your assistant, add a custom connector with this URL. It will send you to
                BoardDrive to sign in and approve the connection — there is nothing else to copy.
              </p>
            </div>

            <div className="space-y-2">
              <p className="text-sm font-medium">Your connections</p>
              {connections.length === 0 ? (
                <p className="text-sm text-muted-foreground">None yet.</p>
              ) : (
                <ul className="space-y-2">
                  {connections.map((c) => (
                    <li key={c.id} className="flex items-center justify-between gap-2 text-sm">
                      <span className="min-w-0 truncate">
                        {c.name}
                        <span className="text-muted-foreground">
                          {" "}
                          · connected {formatDate(c.createdAt)} · last used {formatDate(c.lastUsedAt)}
                        </span>
                      </span>
                      <Button variant="outline" size="sm" onClick={() => remove(c.id)}>
                        Remove
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </>
        ) : null}

        {error && (
          <p className="text-sm" role="alert" style={{ color: "var(--danger)" }}>
            {error}
          </p>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
