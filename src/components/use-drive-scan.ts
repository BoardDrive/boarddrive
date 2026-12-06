"use client";

/**
 * Watching Drive for the share an admin is off making right now.
 *
 * The counterpart to `useDrivePicker`, and a replacement for it where it can
 * run: instead of asking the admin to point at a folder through Google's
 * widget — which needs a Google sign-in they may not have, and hands back a
 * `drive.file` grant that then has to be laundered into a service-account
 * permission — this polls what the district's OWN service account can already
 * see, and waits for their share to show up.
 *
 * Polling rather than a one-shot read because the admin is in another tab for
 * the length of this: they read an address here, go add it to their Shared
 * Drive, and come back. The screen has to have noticed in the meantime.
 *
 * It keeps polling after the first hit. A district that shares the wrong drive
 * and then the right one must see the second one appear, and a scan is two
 * cheap list calls against an account that can only see what it was given.
 *
 * `supported: false` means the scan is refused for this district because it is
 * still on the shared platform account (see the route — scanning there would
 * report every district's drives). The host falls back to the Picker on that,
 * which is why this reports it rather than treating it as an error.
 */

import { useCallback, useEffect, useState } from "react";

export interface DriveScanCandidate {
  id: string;
  name: string;
  kind: "drive" | "folder";
  /** False when another district already claimed this Shared Drive. */
  available: boolean;
}

interface DriveScanState {
  /** Null until the first answer; false when this district has no own account. */
  supported: boolean | null;
  candidates: DriveScanCandidate[];
  /** At least one scan has come back, so "nothing yet" is a real answer. */
  scanned: boolean;
  error: string | null;
  refresh: () => void;
}

const POLL_MS = 4000;

export function useDriveScan({
  prefix,
  active,
}: {
  prefix: string;
  /** Poll while true — the host passes false once a folder is chosen. */
  active: boolean;
}): DriveScanState {
  const [supported, setSupported] = useState<boolean | null>(null);
  const [candidates, setCandidates] = useState<DriveScanCandidate[]>([]);
  const [scanned, setScanned] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  const refresh = useCallback(() => setTick((n) => n + 1), []);

  useEffect(() => {
    if (!active) return;
    // Per effect RUN, not a ref shared across them. A ref is the same object
    // for every run, so the cleanup of the run being replaced — on `refresh()`,
    // or a `prefix`/`active` change — set the flag that the NEW run's requests
    // also read. In the other direction, a request still in flight from the
    // replaced run passed the liveness check again the moment the new run
    // reset the ref to true, and could land after the fresh scan and overwrite
    // the candidate list with what it found a poll ago. A local closed over by
    // this run alone is false for that request forever.
    let alive = true;

    const scan = async () => {
      try {
        const res = await fetch(`${prefix}/api/admin/drive/setup/scan`);
        const body = await res.json().catch(() => ({}));
        if (!alive) return;

        if (res.ok) {
          setSupported(true);
          setCandidates(Array.isArray(body.candidates) ? body.candidates : []);
          setError(null);
          setScanned(true);
          return;
        }

        // Not an error to show: this district is on the shared platform
        // account and the host has a Picker to fall back to.
        if (body.code === "no-dedicated-account") {
          setSupported(false);
          setScanned(true);
          return;
        }

        setSupported(true);
        setError(body.error || `Couldn't check Google Drive (HTTP ${res.status}).`);
        setScanned(true);
      } catch {
        if (!alive) return;
        // Deliberately not surfaced: this polls every few seconds while an
        // admin is in another tab, and one dropped request is not news. A
        // persistent failure still shows as "nothing found yet", which is the
        // same thing they would do about it either way — check the share.
        setScanned(true);
      }
    };

    void scan();
    const id = setInterval(scan, POLL_MS);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [active, prefix, tick]);

  return { supported, candidates, scanned, error, refresh };
}
