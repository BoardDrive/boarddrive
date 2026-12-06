"use client";

/**
 * The Drive folder setup run: share the folder with the service account, save
 * it, then prove the service account can actually write to it — the same
 * things the old flow required a manually shared folder, a Save click, and a
 * separate Test upload click for.
 *
 * One entry shape: a folder that already exists, whether chosen in the Picker,
 * pasted by id, or re-tested from the currently-configured root. That folder
 * becomes the root — nothing here ever creates one.
 *
 * It used to. A pick was read as "where to put a new folder", so choosing a
 * folder named Agendas produced Agendas/Agendas. The option to create one
 * inside the pick survived one round as a radio button and was then dropped
 * too: whatever an admin points at is the answer, and offering to bury it a
 * level deeper was a question with no good reason to ask it.
 *
 * The share step is best-effort with ONE exception, below.
 *
 * `drive.file` scope (granted at sign-in) can grant permissions on a folder
 * the app itself created or the admin opened through the Picker, but refuses
 * on one that already has children it was never granted access to
 * individually — so on a populated folder it reliably 403s. That used to be
 * harmless: the setup steps asked for a manual Content Manager grant on the
 * whole Shared Drive BEFORE the folder was picked, so the service account
 * already reached every folder and this step was a redundant convenience.
 *
 * The steps now ask for a new, empty Agendas folder and nothing else, which
 * makes this grant the ONLY thing giving the service account access on the
 * happy path. Folder-level access is enough — every write goes to
 * `parents: [rootFolderId]` or below — but a populated folder no longer has a
 * manual grant standing behind it, so continuing past that 403 would fail two
 * steps later and blame the wrong thing. Hence the exception: the route
 * classifies it (isPopulatedFolderError) and answers `code: "not-empty"`, and
 * the run stops there and asks for a different folder.
 *
 * Every other share failure stays best-effort and undiagnosed here: the save
 * step's own check is the real authority on whether the service account can
 * see the folder.
 *
 * The save and test requests read their own machine-readable `code` off the
 * response (see DriveErrorCode in /api/settings and the `fail()` helper in
 * /api/admin/settings/test/[type]) rather than pattern-matching the message
 * text, so "the fix is to share this folder" gets its own richer treatment
 * (the address, a copy button, a link to the folder) instead of just being a
 * sentence the admin has to parse out.
 *
 * Extracted from DriveFolderSetupModal so the run can be rendered either as a
 * dialog of its own (a pick made from the settings page) or inline inside the
 * Connect Google Drive modal, which already IS a dialog and must not stack a
 * second one on top of itself.
 */

import { useEffect, useRef, useState } from "react";

export type SetupPhase = "sharing" | "saving" | "testing" | "done";
type ErrorKind = "needs-share" | "not-empty" | "other";

export interface SetupErrorState {
  message: string;
  kind: ErrorKind;
}

export interface SetupResult {
  message: string;
  link?: string;
}

export type SetupTarget = {
  folderId: string;
  folderName: string | null;
  /**
   * This folder is already the district's configured root — re-check it, do
   * not connect it again.
   *
   * Test connection used to run the whole thing, and the share step made that
   * impossible to pass: `drive.file` refuses to grant permissions on a folder
   * that has children it was never granted individually, so the very test file
   * the first run wrote made every later run fail with "That folder already
   * has files in it. Please create a new, empty folder." — advice that is
   * exactly wrong for a folder already working.
   *
   * A re-check needs no grant (access exists, which is the thing being tested)
   * and no save (the value is unchanged). It is the write test, alone.
   */
  recheck?: boolean;
  /**
   * Skip the grant step — access is expected to exist already. Still saves and
   * tests.
   *
   * Set by the share-and-scan flow, where the admin added our address to their
   * Shared Drive themselves. The share step is not merely redundant there, it
   * would fail: `POST /api/drive/share-folder` grants using the ADMIN's
   * `drive.file` token, which has no per-file grant on a folder they never
   * opened in the Picker. Running it anyway sets `shareOk: false` and, on a
   * populated folder, reports `not-empty` — a rule that stops applying once
   * the service account reaches the folder directly.
   *
   * The two values are NOT interchangeable, and the difference is evidence:
   *
   *   "scanned"  — a scan returned this folder through the very credential the
   *                save is about to check for it. Access is a fact, so a "not
   *                visible" answer seconds later is a grant still settling and
   *                is worth waiting out (see `shareSettleDelay`).
   *   "assumed"  — an id pasted by hand while share-and-scan was the route. We
   *                skip the grant because that route's grant is not ours to
   *                make, but nothing has confirmed the folder is reachable —
   *                the field only appears when a scan came back EMPTY. Waiting
   *                out a needs-share here would sit an admin through 18s of
   *                retries before telling them the truth they needed at once.
   *
   * Distinct from `recheck`, which skips the save as well because the value is
   * unchanged. Here the folder is new to the district and must still be
   * written — through `PUT /api/settings`, so the drive-claim guard stays on
   * the path.
   */
  preShared?: "scanned" | "assumed";
};

export interface DriveFolderSetupState {
  phase: SetupPhase;
  /** null while the share attempt is in flight; true/false once it resolves. */
  shareOk: boolean | null;
  error: SetupErrorState | null;
  result: SetupResult | null;
  shareEmail: string | null;
  emailCopied: boolean;
  copyEmail: () => void;
  retry: () => void;
  /** Heading for whichever surface is hosting the run. */
  title: string;
}

const NEEDS_SHARE_CODES = new Set(["needs-share"]);

/**
 * How long to wait out a "we can't see that folder" answer that arrives
 * moments after we successfully granted access to it.
 *
 * The grant can be to a Google Group rather than to the service account
 * directly (see workspace-groups.ts — a district whose Workspace refuses to
 * share with a `*.iam.gserviceaccount.com` address shares with
 * `{slug}@share.boarddrive.com` instead). A Drive ACL granted to a group has
 * to resolve through membership, and on a group created minutes earlier that
 * resolution can lag the grant.
 *
 * The failure it produces is indistinguishable from the real thing: Drive
 * answers 404 for a file you cannot see, `probeLocation` reports `not-visible`,
 * and `PUT /api/settings` says needs-share. Retrying that blind would be wrong
 * — it is also exactly what a district that never shared anything gets, and
 * making them wait through three delays before being told what to do would be
 * a worse flow than the one this fixes.
 */
const SHARE_SETTLE_DELAYS_MS = [4000, 6000, 8000];

/**
 * Whether to wait and re-save rather than report needs-share, and for how long.
 *
 * `shareGranted` is the entire safety of this: it means THIS run just granted
 * access to THIS folder and got an ok back, so "not visible" is a race with
 * our own write. Without a grant behind it, a needs-share answer is the honest
 * one and the admin gets the address and the instruction immediately.
 *
 * Returns null when there is nothing to wait for.
 */
export function shareSettleDelay(
  attempt: number,
  shareGranted: boolean,
  code: unknown
): number | null {
  if (!shareGranted) return null;
  if (typeof code !== "string" || !NEEDS_SHARE_CODES.has(code)) return null;
  return SHARE_SETTLE_DELAYS_MS[attempt] ?? null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function useDriveFolderSetup({
  active,
  target,
  prefix,
  onSaved,
}: {
  /** Run while true. Both hosts mount this before a folder is chosen. */
  active: boolean;
  target: SetupTarget | null;
  prefix: string;
  /** Fired once the PUT actually persists — independent of whether the write-access test that follows succeeds, since the folder IS saved at that point regardless. */
  onSaved: (folderId: string, name: string | null) => void;
}): DriveFolderSetupState {
  const [phase, setPhase] = useState<SetupPhase>("sharing");
  const [shareOk, setShareOk] = useState<boolean | null>(null);
  const [error, setError] = useState<SetupErrorState | null>(null);
  const [result, setResult] = useState<SetupResult | null>(null);
  const [shareEmail, setShareEmail] = useState<string | null>(null);
  const [emailCopied, setEmailCopied] = useState(false);
  const [attempt, setAttempt] = useState(0);

  // Effect deps intentionally exclude onSaved: it's a prop the caller passes
  // fresh every render, and this ref lets the flow call the latest one
  // without that identity churn re-triggering the whole run.
  const onSavedRef = useRef(onSaved);
  useEffect(() => {
    onSavedRef.current = onSaved;
  }, [onSaved]);

  useEffect(() => {
    if (!active || !target) return;
    let cancelled = false;

    (async () => {
      const workingFolderId = target.folderId;
      if (cancelled || !workingFolderId) return;

      setShareOk(null);
      setError(null);
      setResult(null);

      // Whether access to THIS folder is known to exist — the precondition for
      // waiting out a needs-share below. Kept as a local because the state
      // setter has not flushed by the time the save step reads it.
      //
      // Starts true only for a SCANNED folder: the scan just saw it through
      // the very credential the save is about to check for it, which is the
      // same positive evidence a successful grant gives, and the same reason a
      // "not visible" answer moments later is a race with a grant still
      // settling rather than the truth. A pasted id carries no such evidence —
      // see SetupTarget.preShared for why conflating the two cost an admin 18
      // seconds of retries before an answer they needed immediately.
      let shareGranted = target.preShared === "scanned";

      // A re-check skips straight to the write test: nothing to grant, nothing
      // to save. See SetupTarget.recheck for why running the full thing on an
      // already-connected folder could only ever fail. A preShared target skips
      // the grant only — it still has to be saved.
      if (!target.recheck && !target.preShared) {
        setPhase("sharing");
        try {
          const res = await fetch(`${prefix}/api/drive/share-folder`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ folderId: workingFolderId }),
          });
          // "not-empty" is the one share failure that stops the run. The folder
          // is the problem, so saving it and testing an upload would only fail
          // later with advice that does not apply. Everything else stays
          // best-effort — see the module comment.
          if (!res.ok) {
            const body = await res.json().catch(() => ({}));
            if (cancelled) return;
            if (body.code === "not-empty") {
              setError({ message: body.error, kind: "not-empty" });
              return;
            }
          }
          shareGranted = res.ok;
          if (!cancelled) setShareOk(res.ok);
        } catch {
          if (!cancelled) setShareOk(false);
        }
        if (cancelled) return;
      } else if (target.preShared) {
        // Done for a scanned folder — the district granted that access
        // themselves and the scan proved it, so calling it "skipped" would
        // under-report the one thing most certainly true here. Skipped for an
        // assumed one, which is exactly what it is: a grant nobody has
        // confirmed, on a folder we were handed by hand.
        setShareOk(target.preShared === "scanned");
      }

      if (!target.recheck) {
        setPhase("saving");
        try {
          for (let attempt = 0; ; attempt++) {
            const res = await fetch(`${prefix}/api/settings`, {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ driveRootFolderId: workingFolderId }),
            });
            const body = await res.json().catch(() => ({}));
            if (cancelled) return;
            if (res.ok) break;

            // Leaves the step spinning rather than reporting: as far as the
            // admin is concerned this IS still saving, and it usually is.
            const delay = shareSettleDelay(attempt, shareGranted, body.code);
            if (delay !== null) {
              await sleep(delay);
              if (cancelled) return;
              continue;
            }

            setError({
              message: body.error || `HTTP ${res.status}`,
              kind: NEEDS_SHARE_CODES.has(body.code) ? "needs-share" : "other",
            });
            return;
          }
        } catch {
          if (!cancelled) {
            setError({
              message: "Network error while saving. Check your connection and try again.",
              kind: "other",
            });
          }
          return;
        }
        if (cancelled) return;

        onSavedRef.current(workingFolderId, target.folderName);
      }

      setPhase("testing");
      try {
        const res = await fetch(`${prefix}/api/admin/settings/test/drive-upload`);
        const body = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok || !body.ok) {
          setError({
            message: body.error || body.message || `HTTP ${res.status}`,
            kind: NEEDS_SHARE_CODES.has(body.code) ? "needs-share" : "other",
          });
          return;
        }
        setResult({ message: body.message, link: body.link });
        setPhase("done");
      } catch {
        if (!cancelled) {
          setError({ message: "Network error while testing the upload. Try again.", kind: "other" });
        }
      }
    })();

    return () => {
      cancelled = true;
    };
    // Retries go through `attempt` (Try Again).
  }, [active, target, prefix, attempt]);

  // Only fetch the share address once we actually need to show it.
  //
  // A GET, never the POST that mints: by the time a run can fail this way the
  // account question is already settled, and re-minting mid-failure would put
  // a second address in front of an admin already holding the first.
  useEffect(() => {
    if (error?.kind !== "needs-share" || shareEmail) return;
    let alive = true;
    fetch(`${prefix}/api/admin/drive/setup/account`)
      .then((r) => (r.ok ? r.json() : null))
      .then((body) => {
        if (alive && body?.email) setShareEmail(body.email);
      })
      .catch(() => {
        // Non-fatal — the error text still explains what to do, just without
        // the copy-paste convenience.
      });
    return () => {
      alive = false;
    };
  }, [error?.kind, shareEmail, prefix]);

  const copyEmail = () => {
    if (!shareEmail) return;
    navigator.clipboard.writeText(shareEmail).then(() => {
      setEmailCopied(true);
      setTimeout(() => setEmailCopied(false), 2000);
    });
  };

  const title = error
    ? "We hit a snag"
    : phase === "done"
      ? "You're all set"
      : target?.recheck
        ? "Checking your Drive folder"
        : "Setting up your Drive folder";

  return {
    phase,
    shareOk,
    error,
    result,
    shareEmail,
    emailCopied,
    copyEmail,
    retry: () => setAttempt((n) => n + 1),
    title,
  };
}
