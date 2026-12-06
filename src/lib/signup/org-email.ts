/**
 * Is this address an organisation's, or a person's?
 *
 * A free trial provisions a real database, and the domain claim in
 * `tenant_domains` binds a district to one email domain forever. Both of those
 * assume the address IDENTIFIES an organisation. A personal mailbox identifies
 * nobody: `sam@gmail.com` cannot be told apart from any other district's
 * secretary, so claiming gmail.com for the first one through would lock out
 * every district in the country, and refusing to claim it would let one person
 * mint districts all afternoon.
 *
 * So signup requires a district address, and decides that with two signals in
 * order of strength:
 *
 *   1. Google's `hd` claim. Present ONLY for Google Workspace accounts, set by
 *      Google from the domain that actually owns the account, and unforgeable
 *      here because the id_token came from Google's own token endpoint. A
 *      consumer @gmail.com account never carries it. This is the real gate.
 *
 *   2. Failing that, the domain's MX records. A district on Microsoft 365, on
 *      a mail filter like Proofpoint, or running its own mail server has no
 *      `hd` and is exactly who the hosted-storage work was aimed at — refusing
 *      them outright would be the wrong trade. So the fallback asks whether
 *      the domain receives mail at a business provider, and refuses when it
 *      does not.
 *
 * ## What this does not do
 *
 * Signal 2 is a heuristic and is not airtight. A free provider nobody has
 * heard of, with its own MX and not on the list below, reads as a business
 * domain. That residual gap is bounded rather than closed, and deliberately:
 * the domain claim means one such address yields one district, not many, and
 * the FREE fleet ceiling caps the total. Tightening this to "Workspace only"
 * is a one-line change (drop the MX branch) if the gap ever bites.
 *
 * Everything here fails CLOSED. A DNS timeout is "we could not tell", not
 * "probably fine" — the cost of a wrong "yes" is a provisioned Neon project
 * and a permanently claimed domain; the cost of a wrong "no" is one person
 * clicking a contact link.
 */
import { resolveMx } from "dns/promises";
import { isPersonalEmailDomain } from "./domain";

/** Cap on the MX lookup. Signup is interactive; DNS is not always. */
const MX_TIMEOUT_MS = 3_000;

/**
 * Mail hosts that serve CONSUMER mailboxes, checked before anything else.
 *
 * Note how specific these are. Consumer Gmail delivers to
 * `gmail-smtp-in.l.google.com`, while a Google Workspace domain delivers to
 * `aspmx.l.google.com` / `smtp.google.com` — same company, different service,
 * and the difference is exactly the one that matters here. Matching on
 * "google" would have refused every Workspace district.
 */
const CONSUMER_MX_SUFFIXES: readonly string[] = [
  "gmail-smtp-in.l.google.com",
  "mx.yandex.net",
  "mx.yandex.ru",
  "mail.protonmail.ch",
  "protonmail.ch",
  "mx.zoho.com", // consumer Zoho Mail; Zoho Workplace domains use the same MX
  "mx.mail.ru",
  "mxs.mail.ru",
  "mx.gmx.net",
  "mx00.mail.com",
  "mx.aol.com",
  "mailstore1.secureserver.net", // GoDaddy consumer forwarding
];

/**
 * Mail providers a district plausibly runs on.
 *
 * An allowlist rather than "anything that isn't consumer", because the whole
 * point of signal 2 is to be a POSITIVE signal. The self-hosted case is
 * handled separately below — a domain whose MX sits inside the domain itself
 * is running its own mail, which is an organisation by construction.
 */
const BUSINESS_MX_SUFFIXES: readonly string[] = [
  // Google Workspace
  "aspmx.l.google.com",
  "googlemail.com",
  "smtp.google.com",
  // Microsoft 365 / Exchange Online
  "mail.protection.outlook.com",
  "olc.protection.outlook.com",
  "mail.eo.outlook.com",
  // Mail security gateways districts commonly sit behind
  "pphosted.com", // Proofpoint
  "ppe-hosted.com",
  "mimecast.com",
  "barracudanetworks.com",
  "iphmx.com", // Cisco Secure Email
  "sophos.com",
  "trendmicro.com",
  "messagelabs.com", // Broadcom/Symantec
  "securence.com",
  "emailsrvr.com", // Rackspace
  "zixmail.net",
  // Regional K-12 hosts
  "k12.com",
  "amazonses.com",
];

export type OrgEmailVerdict =
  | { allowed: true; signal: "workspace" | "business-mx" | "self-hosted" }
  | { allowed: false; reason: OrgEmailRefusal };

export type OrgEmailRefusal =
  /** A known consumer provider. */
  | "personal-domain"
  /** MX points at a consumer mailbox service. */
  | "consumer-mx"
  /** The domain receives no mail at all. */
  | "no-mx"
  /** DNS did not answer in time — retryable, unlike the others. */
  | "dns-unavailable"
  /** Mail exists, but nothing says this is an organisation. */
  | "unrecognised";

function matchesSuffix(host: string, suffixes: readonly string[]): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  return suffixes.some((s) => h === s || h.endsWith(`.${s}`));
}

/** True when the domain's own mail servers live inside the domain. */
function selfHosted(host: string, domain: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  return h === domain || h.endsWith(`.${domain}`);
}

async function lookupMx(domain: string): Promise<string[] | null> {
  try {
    const records = await Promise.race([
      resolveMx(domain),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("mx-timeout")), MX_TIMEOUT_MS)
      ),
    ]);
    return records.map((r) => r.exchange).filter(Boolean);
  } catch (err) {
    const code = (err as { code?: string })?.code;
    // ENOTFOUND / ENODATA are real answers: this domain receives no mail.
    if (code === "ENOTFOUND" || code === "ENODATA") return [];
    console.error(`[signup/org-email] MX lookup failed for ${domain}:`, err);
    return null;
  }
}

/**
 * Decide whether an address may start a trial.
 *
 * `hd` is Google's hosted-domain claim from the id_token, or null. Pass it
 * through from the OAuth exchange — never from anything a client sent.
 */
export async function classifyOrgEmail(
  domain: string,
  hd: string | null
): Promise<OrgEmailVerdict> {
  // Checked first and unconditionally: a consumer provider is refused even in
  // the impossible case that it presented an `hd`.
  if (isPersonalEmailDomain(domain)) {
    return { allowed: false, reason: "personal-domain" };
  }

  // Signal 1. Google sets this only for Workspace accounts, so its presence is
  // the assertion that a domain owner administers this mailbox.
  if (hd && !isPersonalEmailDomain(hd.toLowerCase())) {
    return { allowed: true, signal: "workspace" };
  }

  // Signal 2.
  const hosts = await lookupMx(domain);
  if (hosts === null) return { allowed: false, reason: "dns-unavailable" };
  if (hosts.length === 0) return { allowed: false, reason: "no-mx" };

  // Consumer first: a vanity domain pointed at consumer Gmail is one person's
  // mail, whatever the domain looks like.
  if (hosts.some((h) => matchesSuffix(h, CONSUMER_MX_SUFFIXES))) {
    return { allowed: false, reason: "consumer-mx" };
  }
  if (hosts.some((h) => matchesSuffix(h, BUSINESS_MX_SUFFIXES))) {
    return { allowed: true, signal: "business-mx" };
  }
  if (hosts.every((h) => selfHosted(h, domain))) {
    return { allowed: true, signal: "self-hosted" };
  }

  return { allowed: false, reason: "unrecognised" };
}

/**
 * What to tell someone we refused.
 *
 * Each says what would work, because the reader is far more often a district
 * on unusual mail infrastructure than someone gaming the trial.
 */
export function refusalMessage(reason: OrgEmailRefusal): string {
  switch (reason) {
    case "personal-domain":
      return "That's a personal email address. Start your trial with your organization account — the one ending in your organization's own domain.";
    case "consumer-mx":
      return "That address is on a personal mail service. Start your trial with your organization account instead.";
    case "no-mx":
      return "That domain doesn't receive email, so we can't tell which organization it belongs to.";
    case "dns-unavailable":
      return "We couldn't check your organization's email domain just now. Try again in a moment.";
    case "unrecognised":
      return "We couldn't confirm that address belongs to a school district or public agency.";
  }
}
