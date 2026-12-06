"use client";

/**
 * "Connect Google Drive" — the whole setup, start to finish, in one dialog.
 *
 * The instructions used to sit on the settings page above a folder picker, and
 * the work only began when a folder came back from the Picker. That ordering
 * put every slow step in front of an admin who was already waiting: minting
 * this district's service account, and then waiting out the propagation of its
 * brand-new key, both landed AFTER the pick — the one moment the admin has
 * nothing to do but watch a spinner.
 *
 * So opening this modal starts the work. While the admin is off in Google Drive
 * making a Shared Drive and an Agendas folder — minutes, realistically — the
 * account is minted and its key is waited out, and by the time they come back
 * and pick a folder the only thing left is the share, the save and the write
 * test. Re-opening is cheap: `ensureTenantServiceAccount` returns the existing
 * account without minting a second one.
 *
 * It also puts the district's OWN address in front of them at step one, which
 * is the address they need if they'd rather grant access by hand — and the
 * address nothing could name before the account existed.
 *
 * The one cost of starting early is quota: a district that opens this modal
 * and walks away has spent one of the 100 service accounts a GCP project
 * allows. That is bounded by the plan gate on the route (only Pro districts
 * can connect a Drive; everyone else is refused before anything is minted),
 * which leaves it to districts on the one plan that bought the feature they
 * have just gone looking for.
 *
 * The setup run renders INLINE here rather than in DriveFolderSetupModal: this
 * is already a dialog, and stacking a second one over it to show three steps
 * would be two dimmed overlays deep for no gain. Both surfaces share the run
 * itself (useDriveFolderSetup) and its display (DriveFolderSetupSteps).
 *
 * The run starts the instant a folder is chosen. What is SHOWN then depends on
 * which route produced it, because the two leave very different amounts of work
 * to do.
 *
 * A Picker folder still runs share → save → write-test: three round trips, more
 * than a flash and less than anything worth watching, which is exactly the gap
 * the explainer video was built for. It plays there, and `videoEnded` gates the
 * SWITCH to the checklist, never the work — a run still going when the video
 * ends simply shows live, with no special case.
 *
 * A share-and-scan folder does not get it. `preShared` skips the grant (the
 * district made it themselves) and the folder was prepared before the run
 * started, so all that is left is one PUT and one write test. A video measured
 * in tens of seconds, unskippable by design, would make a four-second
 * connection feel like its own length. Nor can it move earlier on that route:
 * the long wait there is while the admin is in Drive granting access, and
 * nobody is looking at this tab during it.
 *
 * `useStagedReveal` (feeding `displaySetup`, used everywhere `setup` would
 * otherwise be) covers both. With the video it stops a run that finished during
 * playback from flashing every row at once; without it, it stops a run short
 * enough to resolve two rows between paints from dumping them. It never shows
 * more rows resolved than `setup` really has.
 */

import { useCallback, useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { Loader2 } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import GoogleDriveIcon from "@/components/google-drive-icon";
import DriveFolderSetupSteps from "@/components/drive-folder-setup-steps";
import { useDriveFolderSetup, type SetupTarget } from "@/components/use-drive-folder-setup";
import { useStagedReveal } from "@/components/use-staged-reveal";
import { useDrivePicker } from "@/components/use-drive-picker";
import { useDriveScan, type DriveScanCandidate } from "@/components/use-drive-scan";
import { useRole } from "@/lib/role-context";
import { extractDriveFolderId } from "@/lib/google/drive-folder-id";

/**
 * The explainer video is a whole video player — mux-player, hls.js and
 * media-chrome, about a megabyte of JavaScript. Imported statically it rode
 * into the settings page's own chunk, so every admin who opened Settings
 * downloaded a video player whether or not they ever touched Google Drive; it
 * was three quarters of that page's JavaScript. Loaded on demand instead, and
 * warmed when the Picker OPENS rather than when this modal does — by then the
 * route is settled, so a district that ends up on share-and-scan (which never
 * plays it) does not pay for it, and an admin browsing folders in the Picker
 * gives it plenty of time to arrive.
 */
const DriveConnectVideo = dynamic(
  () =>
    import("@/components/drive-connect-video").catch(() => ({
      // Splitting the player out added a way for it to be missing that a static
      // import did not have: a chunk that fails to arrive. The component's own
      // contract for "cannot show the video" is to reveal the checklist rather
      // than block setup (see its header), and a failed download is the same
      // answer to the same question — so honour it here rather than let a
      // network blip throw and take the Drive connect flow down with it.
      default: VideoUnavailable,
    })),
  { ssr: false, loading: () => <div className="w-full" style={{ aspectRatio: "16 / 9" }} /> }
);

function VideoUnavailable({ onEnded }: { onEnded: () => void }) {
  useEffect(() => {
    console.error("[drive-connect-modal] explainer video failed to load; revealing the checklist early");
    onEnded();
  }, [onEnded]);
  return null;
}

interface Props {
  open: boolean;
  tenantSlug: string | null;
  onClose: () => void;
  /** Fired once the folder is actually persisted. */
  onSaved: (folderId: string) => void;
}

export default function DriveConnectModal({ open, tenantSlug, onClose, onSaved }: Props) {
  const prefix = tenantSlug ? `/${tenantSlug}` : "";
  const { user } = useRole();

  // The Shared drives list is the same URL for every Google user — there is no
  // per-district one, and the drive they are about to make does not exist yet
  // to link to. What differs is WHICH account it opens as: a bare link lands in
  // the browser's default Google session, which for an admin signed into a
  // personal account and a district one is a coin flip, and the drive they
  // create in the wrong account is invisible to the Picker later.
  //
  // `authuser` takes the address they signed in here with. When that account is
  // already in the browser Google switches to it; when it is not — a magic-link
  // admin whose email is not a Google account at all — Google asks which
  // account to use, which is a question with a right answer rather than a
  // silently wrong drive.
  const sharedDrivesUrl = user?.email
    ? `https://drive.google.com/drive/shared-drives?authuser=${encodeURIComponent(user.email)}`
    : "https://drive.google.com/drive/shared-drives";

  const [target, setTarget] = useState<SetupTarget | null>(null);
  /**
   * Has the explainer video for THIS folder finished (or failed, or errored
   * out)? Reset on every new `target.folderId`, so choosing a different folder
   * after an error plays it again — a genuinely new attempt gets the same
   * context a first attempt did — while "Try again" on the SAME folder does
   * not, since that never changes `target.folderId`.
   *
   * Only consulted when the video is actually showing (see `showVideo`). The
   * real setup work is already running either way; this gates what is on
   * screen, never what runs.
   */
  const [videoEnded, setVideoEnded] = useState(false);
  // Reset during render rather than in an effect — the React-recommended way
  // to adjust state when a prop changes without the extra commit-then-effect
  // render an Effect would add here.
  const [videoFolderId, setVideoFolderId] = useState(target?.folderId ?? null);
  if ((target?.folderId ?? null) !== videoFolderId) {
    setVideoFolderId(target?.folderId ?? null);
    setVideoEnded(false);
  }
  /**
   * The Picker is up, so this dialog drops its focus trap.
   *
   * The Picker renders its own full-screen overlay OUTSIDE this dialog's DOM —
   * Google appends it straight to <body>. To Radix that overlay is an
   * interaction outside the content: with the dialog fully modal, a click into
   * the Picker got yanked straight back by the focus trap (nothing there ever
   * registered a click), and `pointer-events: none` on <body> — which Radix
   * only lifts once its Content actually finishes unmounting, i.e. after the
   * exit animation completes — made the Picker unclickable in the meantime
   * too, with clicks/scroll falling through to whatever was underneath it.
   * Previously this component tried to sidestep that by hiding the whole
   * dialog (`open={open && !pickerOpen}`), which depended on that same
   * animation-driven unmount to actually clear the trap and the body
   * pointer-events — same hazard, just moved one step earlier.
   *
   * `modal={false}` fixes both at once, synchronously, with no unmount or
   * animation involved: it drops the focus trap and the body pointer-events
   * lock for as long as the Picker is up, same fix as DrivePickerUpload's
   * `onPickerOpenChange` host pattern. The
   * dialog stays mounted and visible underneath — `onInteractOutside` /
   * `onEscapeKeyDown` below suppress the dismiss-on-outside-interaction that
   * `modal={false}` leaves armed, since the Picker is still "outside" as far
   * as Radix's dismissable layer is concerned.
   */
  const [pickerOpen, setPickerOpen] = useState(false);
  const [manualDraft, setManualDraft] = useState("");
  const [pickerError, setPickerError] = useState<string | null>(null);
  /**
   * Leave the Picker for share-and-scan.
   *
   * Set when the Picker cannot serve this admin — its token fetch failed, so
   * they signed in by magic link or password and have no Google session for
   * it to run in — or when they choose the other route themselves. Reset per
   * open, so one transient failure does not pin a district to the long way
   * round for the rest of the session.
   */
  const [preferScan, setPreferScan] = useState(false);
  /** This district's Drive share address — the thing the admin pastes into Drive. */
  const [shareAddress, setShareAddress] = useState<string | null>(null);
  /**
   * Does this district have its own service account? Null until the mint call
   * on open resolves.
   *
   * The scan cannot run before this is known, and the reason is a race rather
   * than an optimisation. Minting is what the POST on open does, it is not
   * quick (that route carries `maxDuration = 60` and waits out key
   * propagation), and until it lands `setupCredentialForTenant` still answers
   * with the platform credential — so a scan fired in the meantime gets the
   * `no-dedicated-account` refusal that is meant for districts which will
   * never have one, latches `supported: false`, and drops the admin into the
   * Picker for the rest of the session. Not a narrow window either: it is the
   * entire first connect, which is exactly when every district passes through.
   *
   * The Picker flow used to mint a second time on its way through
   * POST /api/drive/share-folder, which covered a failed or skipped call here.
   * `preShared` skips that route, so this is now the only thing that mints.
   */
  const [accountDedicated, setAccountDedicated] = useState<boolean | null>(null);
  const [addressCopied, setAddressCopied] = useState(false);
  /** The candidate whose folder is being prepared, so its row alone shows the wait. */
  const [preparingId, setPreparingId] = useState<string | null>(null);
  const [prepareError, setPrepareError] = useState<string | null>(null);

  const handlePickerError = useCallback((message: string) => {
    setPickerError(message);
    // The Picker could not run. On this route that is nearly always a missing
    // Google session — a magic-link or password superuser, whom it cannot
    // serve at all — so move them to the one that needs no Google session,
    // rather than to the paste-an-id field this used to reveal.
    setPreferScan(true);
  }, []);
  const picker = useDrivePicker({
    prefix,
    onPicked: useCallback((picked: SetupTarget) => {
      setPickerError(null);
      setPickerOpen(false);
      setTarget(picked);
    }, []),
    onError: handlePickerError,
    onShown: useCallback(() => setPickerOpen(true), []),
    onDismissed: useCallback(() => setPickerOpen(false), []),
  });

  /**
   * Can the Picker serve this district at all? (Keys configured — not whether
   * this particular admin has a Google session, which is only discoverable by
   * trying. See `preferScan`.)
   */
  const canPick = picker.configured !== false;

  // Only polls once share-and-scan is actually the route in use — there is no
  // reason to ask what has been shared with us while the admin is looking at
  // a Picker button. Also held until the account is known to exist (see
  // `accountDedicated`), and stopped the moment a folder is chosen.
  const scan = useDriveScan({
    prefix,
    active: open && !target && accountDedicated === true && (preferScan || !canPick),
  });

  /**
   * Could share-and-scan serve them, if it came to that?
   *
   * `accountDedicated === false` means this district is still on the shared
   * platform account, where the scan is refused outright: that account is a
   * member of every district's Shared Drive, so its answer would span the
   * fleet. An unknown reads as yes — the scan has not been asked yet.
   */
  const scanUsable = accountDedicated !== false && scan.supported !== false;

  /**
   * Which route the admin is on.
   *
   * **The Picker is primary**, and that is a reversal. Share-and-scan is the
   * more capable mechanism — it needs no Google session, it grants access
   * directly instead of laundering a `drive.file` token, and it kills the
   * new-empty-folder rule — but capability is not the same as feel. The
   * Picker is ONE action: click, recognise Google's own folder browser, pick.
   * Share-and-scan is a procedure: read three steps, copy a machine-shaped
   * address, find Manage members in Drive, choose a role, dismiss a warning,
   * come back, wait. For the admins the Picker can serve, that trade is not
   * worth making, and no amount of copy collapses a procedure into an action.
   *
   * So this is a fallback chain, not a fork: the Picker first, share-and-scan
   * where the Picker genuinely cannot go (no keys, or an admin with no Google
   * session), and the paste-an-id field only when neither can. That last one
   * used to be the FIRST fallback, which was the real problem — the route
   * least able to help anybody was the one everything fell back to.
   */
  const useScanFlow = scanUsable && (preferScan || !canPick);

  const copyAddress = () => {
    if (!shareAddress) return;
    navigator.clipboard.writeText(shareAddress).then(() => {
      setAddressCopied(true);
      setTimeout(() => setAddressCopied(false), 2000);
    });
  };

  /**
   * Turn a scanned drive into the folder setup will save.
   *
   * The server re-scans and decides the kind itself — a Shared Drive gets an
   * Agendas folder made inside it, a directly-shared folder is used as-is —
   * so this deliberately sends the id alone and takes the folder back.
   */
  const chooseCandidate = async (candidate: DriveScanCandidate) => {
    setPrepareError(null);
    setPreparingId(candidate.id);
    try {
      const res = await fetch(`${prefix}/api/admin/drive/setup/prepare-folder`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: candidate.id }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || !body.folderId) {
        setPrepareError(body.error || `Couldn't set up that folder (HTTP ${res.status}).`);
        // The share may have been withdrawn while they were deciding, so put
        // a fresh list in front of them rather than leaving a stale row.
        scan.refresh();
        return;
      }
      setTarget({
        folderId: body.folderId,
        folderName: body.folderName ?? null,
        // Access came from the district's own share, not from a grant this
        // flow made, and the scan is what proved it — see SetupTarget.preShared.
        preShared: "scanned",
      });
    } catch {
      setPrepareError("Network error while setting up that folder. Try again.");
    } finally {
      setPreparingId(null);
    }
  };

  /**
   * The paste-an-id escape hatch — now the LAST resort rather than the first.
   *
   * In share-and-scan: whenever a scan has come back empty. That is the dead
   * end there. An admin who believes they shared correctly — wrong account, a
   * Workspace that silently dropped the grant, a drive someone else owns —
   * sees "waiting" indefinitely and has nothing else to try, and the scan
   * cannot tell that case from one where they simply have not finished yet.
   * So the field appears beside the wait rather than being held back for a
   * failure that never arrives.
   *
   * Otherwise: only when NEITHER route can serve them — no Picker keys, or a
   * Picker that failed, AND a district on the shared platform account where
   * the scan is refused. That pairing is the one case with nothing else left,
   * and it is why this field still exists at all.
   */
  const noRouteAvailable = !useScanFlow && (!canPick || preferScan);
  /**
   * Keyed on SELECTABLE candidates, not on the list being empty.
   *
   * A scan that returns only drives another district has claimed renders rows
   * that are all disabled, with the Picker button in the other branch — so an
   * empty-list test left that admin with nothing on screen they could act on
   * at all. What they need is the same escape hatch as a scan that found
   * nothing, because from where they are sitting it is the same situation.
   */
  const usableCandidates = scan.candidates.filter((c) => c.available).length;
  const showManual = useScanFlow
    ? scan.scanned && usableCandidates === 0
    : noRouteAvailable;

  // The point of the whole component: this fires on OPEN, not on pick, so the
  // district's service account is minted and its new key has propagated while
  // the admin is still in Google Drive making a Shared Drive.
  //
  // The address it returns IS the first step now. Under the Picker it was not
  // — the share happened automatically on the folder they picked, and putting
  // a service account in front of people who never needed to think about one
  // only invited questions. Share-and-scan inverts that: the address is the
  // thing the admin pastes into Drive, and everything downstream waits on
  // them having done it. Minting early is what lets it be on screen at all.
  //
  // A failure is still not surfaced. A district that could not be given its
  // own account gets `supported: false` from the scan and falls back to the
  // Picker, which is a different path rather than an error to report.
  useEffect(() => {
    if (!open) return;
    let alive = true;
    // Reset per open: a district that failed to get an account on a previous
    // attempt must be allowed to mint one on the next, rather than being held
    // on the Picker by a stale `false` for as long as this stays mounted.
    setAccountDedicated(null);
    // Start every open on the Picker again. A failure from a previous attempt
    // — a Google session that had expired, a blip fetching the token — should
    // not pin the district to the long route forever.
    setPreferScan(false);
    setPickerError(null);
    fetch(`${prefix}/api/admin/drive/setup/account`, { method: "POST" })
      .then((r) => (r.ok ? r.json() : null))
      .then((body) => {
        if (!alive) return;
        if (body?.email) setShareAddress(body.email);
        // A body that never arrived, or one reporting no dedicated account,
        // both mean the same thing to the flow: this district is on the
        // shared platform account, the scan will refuse it, and the Picker
        // is the route that still works for them.
        setAccountDedicated(body?.dedicated === true);
      })
      .catch(() => {
        // Best-effort by contract — minting is not something a district
        // superuser can act on, so the failure is a change of route, not an
        // error to report.
        if (alive) setAccountDedicated(false);
      });
    return () => {
      alive = false;
    };
  }, [open, prefix]);

  const setup = useDriveFolderSetup({
    active: !!target,
    target,
    prefix,
    onSaved: useCallback((folderId: string) => onSaved(folderId), [onSaved]),
  });
  // What the checklist actually shows: `setup` paced so it never reveals more
  // rows checked than it has held on screen for a beat — see the hook's
  // header for why the run itself is untouched by this, only its reveal.
  /**
   * Does this folder get the explainer?
   *
   * Keyed on the route that produced it, via the same flag that decides how
   * much work is left: a `preShared` folder came from share-and-scan, where
   * the grant is already done and the run is one PUT and one write test — too
   * short for a video to cover rather than pad. A Picker folder still has all
   * three steps ahead of it, which is the gap the video was written for.
   */
  const showVideo = !!target && !target.preShared;
  const displaySetup = useStagedReveal(setup, (!showVideo || videoEnded) && !!target);

  const commitManual = () => {
    const id = extractDriveFolderId(manualDraft);
    if (!id) return;
    setPickerError(null);
    setTarget({
      folderId: id,
      folderName: null,
      // In the scan flow, access comes from the district's own share, so the
      // grant step has nothing to grant with — the admin never opened this
      // folder in a Picker, which is the only thing that would give their
      // `drive.file` token a say over it. Attempting it anyway is not merely
      // wasted: on a populated folder it returns `not-empty` and stops the
      // run with advice ("create a new, empty folder") that is exactly wrong
      // for a district whose service account reaches the folder already.
      //
      // "assumed", never "scanned": this field only appears once a scan has
      // come back EMPTY, so the folder being reachable is precisely what has
      // NOT been established. A pasted id they have not actually shared then
      // fails honestly and immediately at the save step, which is the one
      // that names the address to add — rather than being retried through the
      // settle delays that positive evidence would have earned.
      preShared: useScanFlow ? "assumed" : undefined,
    });
  };

  return (
    <Dialog
      open={open}
      modal={!pickerOpen}
      onOpenChange={(v) => {
        if (!v) onClose();
      }}
    >
      {/* max-h + overflow-y-auto: the base DialogContent has neither (it
          overflow-hides with no cap), which was fine for three text rows but
          isn't once a square video is stacked above them — a short viewport
          would otherwise clip it with no way to scroll. Same pattern as
          private-note-ai-modal.tsx. */}
      <DialogContent
        className="max-w-lg max-h-[90dvh] overflow-y-auto p-6"
        showCloseButton
        // modal={false} above leaves Radix's dismiss-on-outside-interaction
        // armed, and the Picker is outside this Content node — so without
        // this, a click into the Picker (or its own load-time focus) closed
        // this dialog out from under it. Same pattern as the composer's
        // hasHandRolledOverlay guard.
        onInteractOutside={(e) => {
          if (pickerOpen) e.preventDefault();
        }}
        onEscapeKeyDown={(e) => {
          if (pickerOpen) e.preventDefault();
        }}
      >
        <DialogTitle
          className="font-semibold tracking-tight mb-1"
          style={{ fontFamily: "var(--font-display)", fontSize: "1.125rem", color: "var(--text)" }}
        >
          {/* setup.title would already say "You're all set" or "We hit a snag"
              the instant the real run settles, whether or not the video is
              still playing or the checklist has revealed that far —
              displaySetup.title stays "Setting up your Drive folder" until
              the reveal itself has reached the real outcome, so the title
              never spoils what the rows are still counting down to. */}
          {!target
            ? "Connect Google Drive"
            : showVideo && !videoEnded
              ? "Setting up your Drive folder"
              : displaySetup.title}
        </DialogTitle>

        {target ? (
          <>
            {target.folderName && (
              <p className="mb-4 truncate" style={{ color: "var(--text-muted)", fontSize: "0.875rem" }}>
                {target.folderName}
              </p>
            )}
            {showVideo && !videoEnded ? (
              <DriveConnectVideo onEnded={() => setVideoEnded(true)} />
            ) : (
              <>
                <DriveFolderSetupSteps
                  state={displaySetup}
                  target={target}
                  onClose={onClose}
                  hideResultLink
                />
                {displaySetup.error && (
                  // Gated on the REVEALED error, not setup.error directly —
                  // otherwise this could appear before the checklist has
                  // actually shown the row it explains.
                  //
                  // The way out of a folder that cannot work — a populated
                  // one, above all, where the fix is a different folder and
                  // "Try again" on the same one never becomes right.
                  <button
                    type="button"
                    onClick={() => setTarget(null)}
                    className="mt-3 font-medium underline transition-opacity hover:opacity-70"
                    style={{ color: "var(--text-muted)", fontSize: "0.8125rem" }}
                  >
                    Choose a different folder
                  </button>
                )}
              </>
            )}
          </>
        ) : (
          <>
            <p className="mb-4" style={{ color: "var(--text-muted)", fontSize: "0.9375rem", lineHeight: 1.5 }}>
              Follow the steps below to keep copies of your agendas, files, and minutes in a
              Google Shared Drive your district owns.
            </p>

            {useScanFlow ? (
              <>
                {/* Why they are here rather than on the Picker. Without this
                    an admin who just watched the Picker fail is handed a
                    different set of instructions with no explanation. */}
                {pickerError && (
                  <p
                    className="mb-3 rounded-lg px-3 py-2"
                    style={{
                      background: "var(--surface)",
                      border: "1px solid var(--border-light)",
                      color: "var(--text-muted)",
                      fontSize: "0.8125rem",
                      lineHeight: 1.5,
                    }}
                  >
                    {pickerError} Here&rsquo;s another way to connect &mdash; it works without
                    a Google sign-in.
                  </p>
                )}
                {/* No "create an empty folder" step: once BoardDrive is a
                    member of the drive it makes its own Agendas folder, which
                    is the whole reason that instruction could be dropped. */}
                <ol
                  className="list-decimal list-outside pl-5 space-y-2 mb-4"
                  style={{ color: "var(--text)", fontSize: "0.9375rem", lineHeight: 1.5 }}
                >
                  <li>
                    In Google Drive, open or create a Shared Drive for your district.{" "}
                    <a
                      href={sharedDrivesUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="underline"
                      style={{ color: "var(--primary-600)" }}
                    >
                      Open Shared drives →
                    </a>
                  </li>
                  <li>
                    Click <strong>Manage members</strong> and add the address below as a{" "}
                    <strong>Content manager</strong>.
                  </li>
                  <li>Come back here — we&rsquo;ll spot it automatically.</li>
                </ol>

                <div
                  className="flex items-center gap-2 rounded-lg px-3 py-2.5 mb-4"
                  style={{ border: "1px solid var(--border)", background: "var(--surface)" }}
                >
                  <code
                    className="flex-1 min-w-0 truncate"
                    style={{ color: "var(--text)", fontSize: "0.875rem" }}
                  >
                    {shareAddress ?? "Preparing your address…"}
                  </code>
                  <button
                    type="button"
                    onClick={copyAddress}
                    disabled={!shareAddress}
                    className="px-3 py-1.5 rounded-md font-semibold shrink-0 disabled:opacity-40"
                    style={{
                      background: "var(--primary-900)",
                      color: "white",
                      fontSize: "0.875rem",
                    }}
                  >
                    {addressCopied ? "Copied" : "Copy"}
                  </button>
                </div>

                {prepareError && (
                  <p className="mb-3" style={{ color: "var(--danger)", fontSize: "0.875rem" }}>
                    {prepareError}
                  </p>
                )}
                {scan.error && (
                  <p className="mb-3" style={{ color: "var(--danger)", fontSize: "0.875rem" }}>
                    {scan.error}
                  </p>
                )}

                {scan.candidates.length > 0 ? (
                  <div className="space-y-2">
                    <p
                      className="font-medium"
                      style={{ color: "var(--text-muted)", fontSize: "0.8125rem" }}
                    >
                      Shared with BoardDrive
                    </p>
                    {scan.candidates.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => chooseCandidate(c)}
                        disabled={!c.available || preparingId !== null}
                        className="w-full flex items-center gap-3 rounded-xl px-4 py-3 text-left transition-all hover:opacity-90 disabled:opacity-50"
                        style={{
                          border: "1px solid var(--border)",
                          background: "var(--surface)",
                          color: "var(--text)",
                          fontSize: "0.9375rem",
                        }}
                      >
                        <GoogleDriveIcon className="w-5 h-5 shrink-0" />
                        <span className="flex-1 min-w-0">
                          <span className="block truncate font-medium">{c.name}</span>
                          <span
                            className="block truncate"
                            style={{ color: "var(--text-muted)", fontSize: "0.8125rem" }}
                          >
                            {!c.available
                              ? "Already connected to another district"
                              : c.kind === "drive"
                                ? "Shared drive"
                                : "Folder"}
                          </span>
                        </span>
                        <span className="shrink-0 inline-flex items-center gap-1.5 font-semibold" style={{ fontSize: "0.8125rem" }}>
                          {preparingId === c.id && <Loader2 className="size-3.5 animate-spin" aria-hidden />}
                          {preparingId === c.id ? "Setting up…" : c.available ? "Use this" : ""}
                        </span>
                      </button>
                    ))}
                  </div>
                ) : (
                  // Not an error state and deliberately not a spinner alone:
                  // nothing is wrong yet, the admin simply has not finished the
                  // step they are in another tab doing.
                  <p
                    className="rounded-xl px-4 py-3"
                    style={{
                      border: "1px dashed var(--border)",
                      color: "var(--text-muted)",
                      fontSize: "0.875rem",
                    }}
                  >
                    {accountDedicated === null
                      ? "Setting up this district's Google account…"
                      : scan.scanned
                        ? "Waiting for your share… this page updates on its own."
                        : "Checking Google Drive…"}
                  </p>
                )}

                {/* The way back. `preferScan` is set by a Picker failure, and
                    a failure is not always permanent — a token fetch that 500s
                    once, an expired Google session refreshed in another tab.
                    Without this the primary route stays hidden until the whole
                    dialog is closed and reopened, which is a lot to expect
                    someone to guess. Only offered when the Picker could serve
                    at all, and only once the admin chose or fell into this
                    route rather than starting here for want of keys. */}
                {preferScan && canPick && (
                  <button
                    type="button"
                    onClick={() => {
                      setPreferScan(false);
                      setPickerError(null);
                    }}
                    className="mt-4 w-full text-center font-medium underline transition-opacity hover:opacity-70"
                    style={{ color: "var(--text-muted)", fontSize: "0.8125rem" }}
                  >
                    Try choosing a folder in Google Drive instead
                  </button>
                )}
              </>
            ) : (
              <>
                {/* The Picker path — the primary route. One action against a
                    folder browser people already recognise, which is the whole
                    reason it stayed in front of the more capable mechanism. */}
                <ol
                  className="list-decimal list-outside pl-5 space-y-2 mb-4"
                  style={{ color: "var(--text)", fontSize: "0.9375rem", lineHeight: 1.5 }}
                >
                  <li>
                    In Google Drive, create a Shared Drive called{" "}
                    <strong>&ldquo;BoardDrive.&rdquo;</strong>{" "}
                    <a
                      href={sharedDrivesUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="underline"
                      style={{ color: "var(--primary-600)" }}
                    >
                      Open Shared drives →
                    </a>
                  </li>
                  <li>
                    Inside it, create a <strong>new, empty</strong> folder named{" "}
                    <strong>Agendas</strong>.
                  </li>
                  <li>Choose that folder below.</li>
                </ol>

                {/* A picker failure normally routes straight to share-and-scan
                    (handlePickerError), so this only renders in the corner
                    where that route is refused too — a district on the shared
                    platform account — and the paste field below is all that is
                    left. There the message is the only explanation they get. */}
                {pickerError && (
                  <p className="mb-3" style={{ color: "var(--danger)", fontSize: "0.875rem" }}>
                    {pickerError}
                  </p>
                )}

                {canPick && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        // Warm the player while they browse folders. This is
                        // the first moment the route is settled, and a pick is
                        // seconds away at best — by the time one lands the
                        // chunk has arrived. Failure is handled where it
                        // renders, so this deliberately ignores its result.
                        void import("@/components/drive-connect-video").catch(() => {});
                        void picker.open();
                      }}
                      disabled={!picker.ready || picker.opening}
                      className="w-full flex items-center justify-center gap-3 rounded-xl px-6 py-5 font-semibold transition-all hover:opacity-90 disabled:opacity-50"
                      style={{
                        border: "2px dashed var(--border)",
                        background: "var(--surface)",
                        color: "var(--primary-900)",
                        fontSize: "0.9375rem",
                      }}
                    >
                      {picker.opening ? <Loader2 className="w-6 h-6 animate-spin" aria-hidden /> : <GoogleDriveIcon className="w-6 h-6" />}
                      {picker.opening ? "Opening Google Drive…" : picker.ready ? "Choose folder in Google Drive" : "Loading Drive…"}
                    </button>

                    {/* An admin who knows the Picker will not work for them —
                        signed in by magic link, or in a browser with the wrong
                        Google account — should not have to make it fail first
                        to be shown the other route. Deliberately quiet: it is
                        the longer way round, offered rather than advertised. */}
                    {scanUsable && (
                      <button
                        type="button"
                        onClick={() => setPreferScan(true)}
                        className="mt-3 w-full text-center font-medium underline transition-opacity hover:opacity-70"
                        style={{ color: "var(--text-muted)", fontSize: "0.8125rem" }}
                      >
                        Can&rsquo;t use the picker? Connect by sharing a drive instead
                      </button>
                    )}
                  </>
                )}
              </>
            )}

            {/* See `showManual` for when this appears in each flow. Still not
                offered as a peer of the primary route in either one — the
                folder field on this page dropped the same disclosure, because
                an id pasted by hand is a fallback, not an alternative worth
                advertising. */}
            {showManual && (
              <div
                className={useScanFlow || canPick ? "mt-4 pt-4" : "mt-1"}
                style={
                  useScanFlow || canPick
                    ? { borderTop: "1px solid var(--border-light)" }
                    : undefined
                }
              >
                <label
                  className="block font-medium mb-1.5"
                  style={{ color: "var(--text-muted)", fontSize: "0.875rem" }}
                >
                  {useScanFlow || canPick
                    ? "Or paste the folder's ID or Drive URL"
                    : "Folder ID or Drive URL"}
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={manualDraft}
                    onChange={(e) => setManualDraft(e.target.value)}
                    placeholder="https://drive.google.com/drive/folders/..."
                    className="flex-1 min-w-0 rounded-lg px-4 py-3 transition-colors"
                    style={{
                      border: "1px solid var(--border)",
                      background: "var(--surface)",
                      color: "var(--text)",
                      fontSize: "1rem",
                    }}
                  />
                  <button
                    type="button"
                    onClick={commitManual}
                    disabled={!extractDriveFolderId(manualDraft)}
                    className="px-4 py-2 rounded-lg font-semibold shrink-0 disabled:opacity-40"
                    style={{ background: "var(--primary-900)", color: "white", fontSize: "0.875rem" }}
                  >
                    Connect
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
