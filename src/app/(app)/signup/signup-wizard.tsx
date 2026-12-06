"use client";

/**
 * The signup wizard: Google → district name → web address → first meeting.
 *
 * Four screens, in that order, for a reason. Google comes first because the
 * verified email is what decides whether this district may sign up at all —
 * asking for a district name before knowing that would mean throwing the
 * answer away. The web address comes before the meeting date because it is the
 * only permanent decision here and deserves its own screen. The meeting date
 * comes last because it is the one thing a secretary already knows off the top
 * of their head, and it means the district lands on a real agenda rather than
 * an empty dashboard.
 *
 * Provisioning (POST /api/signup) starts the moment the web address is
 * chosen — it needs only the name and address — and runs while the person
 * fills in their meeting, so the up-to-a-minute it takes mostly disappears.
 * The meeting step has no Back for that reason: the address is already being
 * built. Continue then waits for provisioning if it is still going, and
 * POST /api/signup/finish creates the meeting and mints a one-time handoff
 * that signs them in without a second trip through Google
 * (src/lib/signup/handoff.ts). They land on their dashboard.
 * If the handoff fails, a "confirm" screen falls back to Google sign-in.
 *
 * Everything this component believes about the user comes from
 * /api/signup/session, never from the URL: the email is in a signed httpOnly
 * cookie the browser cannot read, and whether a domain is taken is a
 * control-DB fact.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { signIn } from "next-auth/react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import MeetingCalendar from "./meeting-calendar";
import BoardDriveFlatMark from "@/components/boarddrive-flat-mark";
import { timeTo12h } from "@/lib/meeting-time";
import { SIGNUP_HANDOFF_PROVIDER } from "@/lib/signup/handoff-provider";
import { Loader2 } from "lucide-react";

type SessionState =
  | { status: "loading" }
  | { status: "anonymous" }
  | {
      status: "not-org-email";
      email: string;
      domain: string;
      reason: string;
      message: string;
      retryable: boolean;
    }
  | { status: "domain-pending"; email: string; domain: string }
  | {
      status: "domain-taken";
      email: string;
      domain: string;
      district: { name: string | null; slug: string | null };
    }
  | { status: "ready"; email: string; name: string | null; domain: string }
  /** The session endpoint did not answer with a state this build understands. */
  | { status: "unavailable" };

/**
 * States this build knows how to render.
 *
 * Checked against the response rather than trusted, because every branch below
 * is an equality test on `status`: a body this list does not contain matches
 * nothing, renders nothing, and the page goes blank with no error anywhere.
 * That is exactly what an error body (`{ error: "..." }` from a 404, a 429 off
 * the proxy's rate limiter, a 500 on a bad day) used to do here.
 */
const KNOWN_STATUSES = new Set([
  "anonymous",
  "not-org-email",
  "domain-pending",
  "domain-taken",
  "ready",
]);

type Step = "district" | "address" | "meeting" | "confirm" | "provisioning";

const CUSTOM = "__custom__";

/** Errors the Google round trip can bounce back with, in plain language. */
const OAUTH_ERRORS: Record<string, string> = {
  "google-cancelled": "Sign-in was cancelled. Try again when you're ready.",
  "google-state": "That sign-in link expired. Start again.",
  "google-failed": "Google sign-in didn't complete. Try again.",
  "google-unconfigured": "Google sign-in isn't available right now.",
};

export default function SignupWizard() {
  const params = useSearchParams();
  const oauthError = params.get("error");

  const [session, setSession] = useState<SessionState>({ status: "loading" });
  const [step, setStep] = useState<Step>("district");

  const [districtName, setDistrictName] = useState("");
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [choice, setChoice] = useState<string>("");
  const [custom, setCustom] = useState("");
  const [customVerdict, setCustomVerdict] = useState<{
    slug: string;
    available: boolean;
    error: string | null;
  } | null>(null);
  const [meetingDate, setMeetingDate] = useState("");
  // Both are also stored as the district's defaults for every LATER meeting
  // (defaultMeetingTime / defaultLocation), which is why they are worth asking
  // for rather than letting the route fall back. The old fallback location,
  // "Meeting Room", went out on the published agenda — a public meeting notice.
  // 19:00 matches the route's own DEFAULT_MEETING_TIME, kept as a prefill so
  // the common case is still one click.
  const [meetingTime24, setMeetingTime24] = useState("19:00");
  const [meetingLocation, setMeetingLocation] = useState("");
  // Provisioning in flight (or finished): started when the address is chosen,
  // awaited when the meeting step continues. Resolves to the slug, or null
  // when it failed — the failure itself is surfaced as soon as it happens.
  const provisioning = useRef<Promise<string | null> | null>(null);
  // Where the Google fallback lands, set only when the handoff could not be used.
  const [dashboard, setDashboard] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notified, setNotified] = useState<"idle" | "sending" | "sent" | "failed">("idle");
  const [contacted, setContacted] = useState<"idle" | "sending" | "sent" | "failed">("idle");
  const [contactNote, setContactNote] = useState("");

  useEffect(() => {
    let cancelled = false;
    fetch("/api/signup/session")
      .then(async (r) => {
        // A non-2xx still has a JSON body, and that body has no `status` — so
        // it must not become the session. Fall through to "unavailable".
        if (!r.ok) {
          // Tagged so the reason survives into a browser console: the visitor
          // gets one human sentence, whoever is debugging gets the status.
          console.error("[/signup] session lookup failed:", r.status);
          return null;
        }
        return (await r.json()) as unknown;
      })
      .then((data) => {
        if (cancelled) return;
        const status =
          data && typeof data === "object"
            ? (data as { status?: unknown }).status
            : undefined;
        if (typeof status === "string" && KNOWN_STATUSES.has(status)) {
          setSession(data as SessionState);
        } else {
          setSession({ status: "unavailable" });
        }
      })
      .catch(() => {
        if (!cancelled) setSession({ status: "unavailable" });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const fetchSuggestions = useCallback(
    async (name: string, customSlug?: string) => {
      const res = await fetch("/api/signup/slugs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ districtName: name, custom: customSlug ?? "" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? "Something went wrong.");
      return data as {
        suggestions: string[];
        custom: { slug: string; available: boolean; error: string | null } | null;
      };
    },
    []
  );

  async function submitDistrictName() {
    const name = districtName.trim();
    if (!name) {
      setError("Enter your organization's name.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const data = await fetchSuggestions(name);
      setSuggestions(data.suggestions);
      setChoice(data.suggestions[0] ?? CUSTOM);
      setStep("address");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  }

  // Check a typed address a beat after typing stops, rather than per keystroke.
  useEffect(() => {
    if (choice !== CUSTOM || !custom.trim()) {
      setCustomVerdict(null);
      return;
    }
    const handle = setTimeout(async () => {
      try {
        const data = await fetchSuggestions(districtName.trim(), custom.trim());
        setCustomVerdict(data.custom);
      } catch {
        setCustomVerdict(null);
      }
    }, 400);
    return () => clearTimeout(handle);
  }, [choice, custom, districtName, fetchSuggestions]);

  const chosenSlug = choice === CUSTOM ? customVerdict?.slug ?? "" : choice;
  const addressReady =
    choice !== CUSTOM ? Boolean(choice) : Boolean(customVerdict?.available);

  function startProvisioning() {
    setError(null);
    setStep("meeting");
    provisioning.current = (async () => {
      try {
        const res = await fetch("/api/signup", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ districtName: districtName.trim(), slug: chosenSlug }),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok) throw new Error(data?.error ?? "Something went wrong.");
        return data.slug as string;
      } catch (err) {
        // Most failures are about the address (taken a moment ago, a domain
        // already signing up), so send them back to it. What they typed on
        // the meeting step stays in state.
        provisioning.current = null;
        setError(err instanceof Error ? err.message : "Something went wrong.");
        setStep("address");
        return null;
      }
    })();
  }

  async function finish() {
    const pending = provisioning.current;
    if (!pending) return;
    setBusy(true);
    setError(null);
    setStep("provisioning");
    try {
      const slug = await pending;
      if (!slug) return; // already reported, and back on the address step

      const res = await fetch("/api/signup/finish", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          meetingDate,
          // The route stores these verbatim, so send the 12-hour shape the
          // rest of the app parses — see @/lib/meeting-time.
          meetingTime: timeTo12h(meetingTime24),
          meetingLocation: meetingLocation.trim(),
        }),
      });
      const data = await res.json().catch(() => null);
      if (res.status === 400) {
        setError(data?.error ?? "Check the meeting details.");
        setStep("meeting");
        return;
      }
      if (!res.ok || !data?.handoff) {
        // The district exists; only the shortcut failed. Google sign-in still
        // lands them there (bd-login-tenant was set by provisioning).
        setDashboard(data?.dashboard ?? `/${slug}/dashboard`);
        setStep("confirm");
        return;
      }

      const signedIn = await signIn(SIGNUP_HANDOFF_PROVIDER, { redirect: false }).catch(
        () => null
      );
      if (!signedIn || signedIn.error) {
        setDashboard(data.dashboard);
        setStep("confirm");
        return;
      }
      // Full load: the session cookie just changed.
      window.location.href = data.dashboard;
    } catch (err) {
      setDashboard(`/${chosenSlug}/dashboard`);
      setError(err instanceof Error ? err.message : "Something went wrong.");
      setStep("confirm");
    } finally {
      setBusy(false);
    }
  }

  async function finishSignIn() {
    if (!dashboard) return;
    setBusy(true);
    setError(null);
    try {
      // The fallback when the handoff could not be used. bd-login-tenant is
      // set, so the ordinary Google sign-in path lands them in their own
      // district. Narrowed rather than asserted:
      // finishSignIn() is only reachable from the "ready" screens, but
      // nothing in the type system says so, and a wrong login_hint would
      // preselect somebody else's account.
      const loginHint = session.status === "ready" ? session.email : undefined;
      await signIn(
        "google",
        { redirectTo: dashboard },
        loginHint ? { login_hint: loginHint } : undefined
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  }

  async function requestManualSetup() {
    setContacted("sending");
    try {
      const res = await fetch("/api/signup/contact", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ districtName: districtName.trim(), note: contactNote.trim() }),
      });
      const data = await res.json();
      setContacted(res.ok && data?.sent ? "sent" : "failed");
    } catch {
      setContacted("failed");
    }
  }

  async function askForInvite() {
    setNotified("sending");
    try {
      const res = await fetch("/api/signup/notify", { method: "POST" });
      const data = await res.json();
      setNotified(res.ok && data?.sent ? "sent" : "failed");
    } catch {
      setNotified("failed");
    }
  }

  // Which of the three numbered steps the eyebrow should show. Only the "ready"
  // path is numbered — the blocked states are not stops on the way anywhere.
  const stepMeta: Record<Step, { eyebrow: string; title: React.ReactNode }> = {
    district: {
      eyebrow: "Step 01 / 03",
      title: (
        <>
          What&rsquo;s your <span className="su-accent">organization</span> called?
        </>
      ),
    },
    address: {
      eyebrow: "Step 02 / 03",
      title: (
        <>
          Pick your <span className="su-accent">web address</span>.
        </>
      ),
    },
    meeting: {
      eyebrow: "Step 03 / 03",
      title: (
        <>
          Tell us about your <span className="su-accent">next meeting</span>&hellip;
        </>
      ),
    },
    confirm: {
      eyebrow: "Almost there",
      title: (
        <>
          One more step to <span className="su-accent">finish</span>.
        </>
      ),
    },
    provisioning: { eyebrow: "Setting up", title: <>Finishing your organization.</> },
  };

  return (
    <>
      <nav className="su-nav">
        <Link className="su-logo" href="/">
          <BoardDriveFlatMark className="h-[22px] w-auto" />
          <span>BoardDrive</span>
        </Link>
      </nav>

      <div className="su-page">
        {/* The meeting step puts the calendar beside its two fields, which
            needs more than the 30rem the one-question steps are sized to. */}
        <div className={`su-shell su-fade${step === "meeting" ? " su-shell-wide" : ""}`}>
          {session.status === "loading" && (
            <>
              <p className="su-eyebrow">One moment</p>
              <h1 className="su-title">Getting things ready.</h1>
            </>
          )}

          {session.status === "unavailable" && (
            <>
              <p className="su-eyebrow">Something went wrong</p>
              <h1 className="su-title">
                We couldn&rsquo;t <span className="su-accent">start your trial</span>.
              </h1>
              <p className="su-lede">
                That is on us, not on you. Try again in a moment — or email{" "}
                <a href="mailto:hello@boarddrive.com" style={{ color: "var(--primary-700)" }}>
                  hello@boarddrive.com
                </a>{" "}
                and we&rsquo;ll set your organization up by hand.
              </p>
              <button
                type="button"
                className="su-btn su-btn-primary su-btn-block"
                onClick={() => window.location.reload()}
              >
                Try again
              </button>
            </>
          )}

          {session.status === "anonymous" && (
            <>
              <h1 className="su-title">
                Start your <span className="su-accent">free trial</span>.
              </h1>
              <p className="su-lede">Set your organization up in a minute.</p>

              {oauthError && OAUTH_ERRORS[oauthError] && (
                <div className="su-notice su-notice-bad">{OAUTH_ERRORS[oauthError]}</div>
              )}

              {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- an OAuth redirect route, not a page; the rule mistakes it for the /{slug} page in src/app/[tenant]. */}
              <a className="su-btn su-btn-primary su-btn-block" href="/api/signup/google/start">
                <GoogleMark />
                Continue with Google
              </a>
            </>
          )}

          {session.status === "not-org-email" && (
            <>
              <p className="su-eyebrow">Organization email needed</p>
              <h1 className="su-title">
                We need your <span className="su-accent">organization</span> address.
              </h1>
              <div className="su-notice su-notice-bad">{session.message}</div>

              {session.retryable ? (
                <button
                  type="button"
                  className="su-btn su-btn-primary su-btn-block"
                  onClick={() => window.location.reload()}
                >
                  Try again
                </button>
              ) : (
                <>
                  {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- an OAuth redirect route, not a page; the rule mistakes it for the /{slug} page in src/app/[tenant]. */}
                  <a className="su-btn su-btn-primary su-btn-block" href="/api/signup/google/start">
                    <GoogleMark />
                    Use my organization account
                  </a>

                  {/* The gate is fail-closed, so some of the people who land
                      here are real districts on mail we didn't recognise. They
                      get a way through that ends with a person, not a
                      provisioned database. */}
                  {contacted === "sent" ? (
                    <p className="su-hint su-divider">
                      Thanks — we&rsquo;ve got your details and we&rsquo;ll be in touch at{" "}
                      {session.email}.
                    </p>
                  ) : contacted === "failed" ? (
                    <p className="su-hint su-divider">
                      We couldn&rsquo;t send that just now. Email us at{" "}
                      <a href="mailto:hello@boarddrive.com" style={{ color: "var(--su-accent)" }}>
                        hello@boarddrive.com
                      </a>{" "}
                      and we&rsquo;ll set your organization up.
                    </p>
                  ) : (
                    <div className="su-card su-divider">
                      <p className="su-hint" style={{ marginTop: 0, marginBottom: "1.25rem" }}>
                        This <em>is</em> your organization address? Tell us and we&rsquo;ll set
                        you up by hand.
                      </p>
                      <label className="su-label" htmlFor="su-contact-district">
                        Organization name
                      </label>
                      <input
                        id="su-contact-district"
                        className="su-input"
                        value={districtName}
                        onChange={(e) => setDistrictName(e.target.value)}
                        placeholder="Your organization&rsquo;s name"
                      />
                      <label className="su-label" htmlFor="su-contact-note" style={{ marginTop: "1.25rem" }}>
                        Anything else <span style={{ textTransform: "none" }}>(optional)</span>
                      </label>
                      <textarea
                        id="su-contact-note"
                        className="su-input"
                        rows={3}
                        value={contactNote}
                        onChange={(e) => setContactNote(e.target.value)}
                      />
                      <button
                        type="button"
                        className="su-btn su-btn-ghost su-btn-block"
                        style={{ marginTop: "1.25rem" }}
                        onClick={requestManualSetup}
                        disabled={contacted === "sending" || !districtName.trim()}
                      >
                        {contacted === "sending" && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
                        {contacted === "sending" ? "Sending…" : "Ask us to set it up"}
                      </button>
                    </div>
                  )}
                </>
              )}
            </>
          )}

          {session.status === "domain-pending" && (
            <>
              <p className="su-eyebrow">Already in progress</p>
              <h1 className="su-title">Someone beat you to it.</h1>
              <div className="su-notice">
                Someone at <strong>{session.domain}</strong> is signing your organization up
                right now. Give it a few minutes, then try again.
              </div>
            </>
          )}

          {session.status === "domain-taken" && (
            <>
              <p className="su-eyebrow">Already registered</p>
              <h1 className="su-title">
                <span className="su-accent">{session.district.name ?? "Your organization"}</span>{" "}
                is already here.
              </h1>
              <div className="su-notice">
                Organizations get one account, so everyone works on the same agendas.
              </div>

              {notified === "sent" ? (
                <p className="su-hint">
                  We&rsquo;ve asked them to add you. You&rsquo;ll get an email once they do.
                </p>
              ) : notified === "failed" ? (
                <p className="su-hint">
                  We couldn&rsquo;t reach them automatically — ask whoever set up
                  BoardDrive at your organization to add you from Settings &rarr; Users.
                </p>
              ) : (
                <button
                  type="button"
                  className="su-btn su-btn-primary su-btn-block"
                  onClick={askForInvite}
                  disabled={notified === "sending"}
                >
                  {notified === "sending" && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
                  {notified === "sending" ? "Asking…" : "Ask them to add me"}
                </button>
              )}

              {session.district.slug && (
                <a
                  className="su-btn su-btn-ghost su-btn-block"
                  style={{ marginTop: "0.75rem" }}
                  href={`/${session.district.slug}/login`}
                >
                  I already have access
                </a>
              )}
            </>
          )}

          {session.status === "ready" && (
            <>
              <p className="su-eyebrow">{stepMeta[step].eyebrow}</p>
              <h1 className="su-title">{stepMeta[step].title}</h1>

              {error && <div className="su-notice su-notice-bad">{error}</div>}

              {step === "district" && (
                <div className="su-card">
                  <label className="su-label" htmlFor="su-district">
                    Organization name
                  </label>
                  <input
                    id="su-district"
                    autoFocus
                    className="su-input"
                    value={districtName}
                    onChange={(e) => setDistrictName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") submitDistrictName();
                    }}
                    placeholder="Your organization&rsquo;s name"
                  />
                  <div className="su-actions">
                    <button
                      type="button"
                      className="su-btn su-btn-primary"
                      onClick={submitDistrictName}
                      disabled={busy}
                    >
                      {busy && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
                      {busy ? "Checking…" : "Continue"}
                    </button>
                  </div>
                </div>
              )}

              {step === "address" && (
                <div className="su-card">
                  <p className="su-hint" style={{ marginTop: 0, marginBottom: "1.25rem" }}>
                    This is permanent — it&rsquo;s in every agenda link your organization
                    hands out.
                  </p>
                  <div className="su-options" role="radiogroup" aria-label="Web address">
                    {suggestions.map((slug) => (
                      <button
                        key={slug}
                        type="button"
                        role="radio"
                        aria-checked={choice === slug}
                        className="su-option"
                        onClick={() => setChoice(slug)}
                      >
                        <span className="su-option-mark" aria-hidden="true" />
                        <span>
                          <span className="su-option-host">boarddrive.com/</span>
                          <span className="su-option-slug">{slug}</span>
                        </span>
                      </button>
                    ))}
                    <button
                      type="button"
                      role="radio"
                      aria-checked={choice === CUSTOM}
                      className="su-option"
                      onClick={() => setChoice(CUSTOM)}
                    >
                      <span className="su-option-mark" aria-hidden="true" />
                      <span>Choose my own</span>
                    </button>
                  </div>

                  {choice === CUSTOM && (
                    <div style={{ marginTop: "1.25rem" }}>
                      <label className="su-label" htmlFor="su-custom">
                        Your web address
                      </label>
                      <input
                        id="su-custom"
                        autoFocus
                        className="su-input"
                        value={custom}
                        onChange={(e) => setCustom(e.target.value)}
                        placeholder="hp115"
                      />
                      {customVerdict?.error && (
                        <p className="su-hint su-hint-bad">{customVerdict.error}</p>
                      )}
                      {customVerdict?.available && (
                        <p className="su-hint su-hint-ok">
                          boarddrive.com/{customVerdict.slug} is available.
                        </p>
                      )}
                    </div>
                  )}

                  <div className="su-actions">
                    <button type="button" className="su-back" onClick={() => setStep("district")}>
                      Back
                    </button>
                    <button
                      type="button"
                      className="su-btn su-btn-primary"
                      onClick={startProvisioning}
                      disabled={!addressReady}
                    >
                      Continue
                    </button>
                  </div>
                </div>
              )}

              {step === "meeting" && (
                <div className="su-card">
                  <p className="su-hint" style={{ marginTop: 0, marginBottom: "1.25rem" }}>
                    We&rsquo;ll set that meeting up for you so you can start on the
                    agenda straight away. The time and location become the defaults
                    for your later meetings. Everything here is editable any time.
                  </p>
                  <div className="su-meeting-grid">
                    <MeetingCalendar
                      value={meetingDate}
                      onChange={setMeetingDate}
                      label="Next board meeting"
                    />
                    {/* Locked until a date is chosen: the date is the step's
                        question, and the fields below describe that meeting.
                        A disabled <fieldset> disables every control inside it
                        with no per-field wiring. */}
                    <fieldset
                      className="su-meeting-fields"
                      disabled={!meetingDate}
                      aria-describedby={meetingDate ? undefined : "su-meeting-locked"}
                    >
                      {!meetingDate && (
                        <p id="su-meeting-locked" className="su-meeting-locked">
                          Pick a date on the calendar first.
                        </p>
                      )}
                      <div>
                        <label className="su-label" htmlFor="su-meeting-time">
                          Start time
                        </label>
                        <input
                          id="su-meeting-time"
                          type="time"
                          className="su-input"
                          value={meetingTime24}
                          onChange={(e) => setMeetingTime24(e.target.value)}
                        />
                      </div>
                      <div>
                        <label className="su-label" htmlFor="su-meeting-location">
                          Location
                        </label>
                        <input
                          id="su-meeting-location"
                          className="su-input"
                          value={meetingLocation}
                          onChange={(e) => setMeetingLocation(e.target.value)}
                          placeholder="e.g. Board Room, 450 Main St"
                        />
                      </div>
                    </fieldset>
                  </div>

                  {/* No Back: the address is already being built. */}
                  <div className="su-actions">
                    <button
                      type="button"
                      className="su-btn su-btn-primary"
                      onClick={finish}
                      disabled={
                        !meetingDate || !meetingTime24 || !meetingLocation.trim() || busy
                      }
                    >
                      Continue
                    </button>
                  </div>
                </div>
              )}

              {/* Reached only after /api/signup has already created the
                  district — there is no "Back" from here, since provisioning
                  cannot be undone by re-showing an earlier step. */}
              {step === "confirm" && (
                <div className="su-card">
                  <p className="su-hint" style={{ marginTop: 0 }}>
                    <strong>{districtName}</strong> is set up. Last step: confirm{" "}
                    <strong>{session.status === "ready" ? session.email : "your email"}</strong>{" "}
                    with Google, then you&rsquo;ll land in your new organization.
                  </p>
                  <div className="su-actions">
                    <button
                      type="button"
                      className="su-btn su-btn-primary su-btn-block"
                      onClick={finishSignIn}
                      disabled={busy}
                    >
                      {busy && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
                      {busy ? "Starting…" : "Continue to Google"}
                    </button>
                  </div>
                </div>
              )}

              {step === "provisioning" && (
                <div className="su-card su-working">
                  <div className="su-working-num" aria-hidden="true">
                    {districtName.slice(0, 1).toUpperCase() || "—"}
                  </div>
                  <div className="su-bar" aria-hidden="true">
                    <span />
                  </div>
                  <p style={{ fontSize: "0.9375rem" }}>Setting up {districtName}…</p>
                  <p className="su-hint">
                    We&rsquo;re finishing your organization&rsquo;s own database and your first
                    agenda. This can take up to a minute — please don&rsquo;t close this tab.
                  </p>
                </div>
              )}
            </>
          )}

          {session.status === "anonymous" && (
            <p className="su-foot">Organization email required</p>
          )}

          <p className="su-foot">
            By creating an account you agree to our{" "}
            <a href="https://www.boarddrive.com/terms" target="_blank" rel="noopener">Terms of Service</a>{" "}
            and{" "}
            <a href="https://www.boarddrive.com/privacy" target="_blank" rel="noopener">Privacy Policy</a>.
            BoardDrive is provided by Efficient Schools Group LLC.
          </p>
        </div>
      </div>
    </>
  );
}

function GoogleMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
      <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 01-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z" />
      <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
      <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
      <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
    </svg>
  );
}
