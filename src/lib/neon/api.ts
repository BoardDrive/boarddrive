/**
 * Minimal Neon Admin API client for tenant provisioning.
 *
 * Each tenant gets its own Neon project, created in the org identified by
 * NEON_ORG_ID using an org API key (NEON_API_KEY). The control DB stays on
 * the Vercel-integrated project; this client only manages tenant projects.
 *
 * Intentionally plain fetch (a handful of endpoints) — no @neondatabase/api-client dep.
 * API reference: https://api-docs.neon.tech
 */

const NEON_API_BASE = "https://console.neon.tech/api/v2";

// Database/role names Neon assigns to new projects by default.
const DEFAULT_DATABASE = "neondb";
const DEFAULT_ROLE = "neondb_owner";

const OPERATION_POLL_INTERVAL_MS = 2_000;
const OPERATION_POLL_TIMEOUT_MS = 90_000;

/**
 * Compute sizing for a new tenant project.
 *
 * Neon bills compute by CU-hours actually consumed, so the MAX is close to free:
 * a ceiling the workload never reaches costs nothing, and when it is reached the
 * alternative was queueing on a single vCPU. It exists for the CPU-heavy paths —
 * pgvector similarity search over policy_chunks, board packet and summary PDF
 * generation — not for ordinary page loads.
 *
 * The MIN is deliberately NOT lowered to Neon's 0.25 floor, even though that
 * would shave the idle bill. Neon scales shared_buffers with compute size: 1 CU
 * gives 128 MB, and a district's database is well under that (~73 MB after a
 * year of use), so the whole working set is served from memory. Dropping to
 * 0.25 CU shrinks the cache below the data and trades a small saving for disk
 * reads on every query.
 *
 * suspend_timeout_seconds is left unset (Neon's default, currently 5 minutes).
 * Raising it means paying to keep a compute alive precisely while nothing is
 * using it — a real cost, unlike the ceiling above.
 */
const TENANT_ENDPOINT_SETTINGS = {
  autoscaling_limit_min_cu: 1,
  autoscaling_limit_max_cu: 4,
} as const;

export interface NeonBackupScheduleEntry {
  frequency: "daily" | "weekly" | "monthly";
  /** Hour of day, 0-23, UTC. */
  hour: number;
  /** Day of week (1-7, Mon-Sun) for weekly; day of month (1-31) for monthly. */
  day?: number;
  /** 3600 (1 hour) to 3024000 (35 days). Neon's own maximum is 35 days. */
  retention_seconds?: number;
}

/**
 * Automatic snapshot schedule applied to every new tenant project.
 *
 * A district's database IS the district's public record — agendas, minutes,
 * the motions they voted on — so provisioning should not hand back a database
 * whose only recovery story is Neon's instant-restore window (a day by
 * default). Neon's scheduled snapshots are the cheap fix: they are taken by
 * Neon, land in the tenant's own project, and cost storage rather than a job
 * this app has to run.
 *
 * 07:00 UTC is ~2 a.m. Eastern / 11 p.m. Pacific the night before — off-hours
 * for every US district, and long past the evening board meeting whose minutes
 * are the day's actual change. 14 days is Neon's own default retention for a
 * daily schedule; the ceiling is 35.
 *
 * Neon applies schedules per BRANCH and only to root branches, so this targets
 * the project's default branch.
 */
const TENANT_BACKUP_SCHEDULE: NeonBackupScheduleEntry[] = [
  { frequency: "daily", hour: 7, retention_seconds: 14 * 24 * 60 * 60 },
];

/**
 * Region for a new tenant project, in Neon's `<provider>-<region>` form.
 *
 * NEON_REGION wins when set. Otherwise this follows the CONTROL database rather
 * than letting Neon pick, because the two are used together on every single
 * request: the control DB resolves the tenant, then the tenant DB answers the
 * query. Split them across regions and every request pays a cross-region hop on
 * a path where the query itself is ~1 ms. That is how the first tenant project
 * ended up in us-east-2 while the control DB and the Vercel functions sit in
 * us-east-1 — nobody chose it, the region was simply never sent.
 *
 * Returns undefined if the region can't be determined, which preserves the
 * previous behaviour (omit region_id, let Neon choose) rather than guessing.
 */
export function tenantRegionId(): string | undefined {
  const explicit = process.env.NEON_REGION?.trim();
  if (explicit) return explicit;

  const controlUrl = process.env.DATABASE_URL;
  if (!controlUrl) return undefined;
  let host: string;
  try {
    host = new URL(controlUrl).hostname;
  } catch {
    return undefined;
  }
  // ep-cool-sky-a1b2c3d4.c-7.us-east-1.aws.neon.tech -> aws-us-east-1
  // (a -pooler suffix on the first label does not affect the later ones)
  //
  // The label immediately before the provider IS the region, so position does
  // the work rather than a pattern — Neon writes AWS regions as us-east-1 and
  // Azure's as eastus2, and a regex tight enough for one rejects the other.
  // Requiring a neon.tech host is what keeps that positional read honest.
  if (!host.endsWith(".neon.tech")) return undefined;
  const parts = host.split(".");
  const providerIdx = parts.findIndex((p) => p === "aws" || p === "azure" || p === "gcp");
  if (providerIdx < 1) return undefined;
  const region = parts[providerIdx - 1];
  if (!/^[a-z0-9-]+$/.test(region)) return undefined;
  return `${parts[providerIdx]}-${region}`;
}

/**
 * True when NEON_API_KEY is in the environment. Synchronous, so it does not
 * see a key a platform admin saved in the app; single-project paths that
 * accept that one ask `neonApiKeyAvailable()` instead.
 */
export function neonApiConfigured(): boolean {
  return !!process.env.NEON_API_KEY;
}

/**
 * The Neon API key: NEON_API_KEY, else the `neonApiKey` platform setting.
 *
 * The environment wins so a deployment configured the usual way is never
 * steered by a stored row. The setting is how a self-hosted install gets a
 * key without Vercel's environment screen and a redeploy: the platform admin
 * pastes it into "Set up file storage" (`attach-hosted-storage.ts`).
 */
async function resolveApiKey(): Promise<string | null> {
  const fromEnv = process.env.NEON_API_KEY?.trim();
  if (fromEnv) return fromEnv;
  const { getPlatformSetting } = await import("@/lib/settings");
  return (await getPlatformSetting("neonApiKey"))?.trim() || null;
}

export async function neonApiKeyAvailable(): Promise<boolean> {
  return !!(await resolveApiKey());
}

/**
 * A Neon API call that hands back non-2xx responses instead of throwing, for
 * the few endpoints whose error body is an answer rather than a failure — the
 * branch storage endpoint's 404 carries a machine-readable `reason`.
 *
 * `key` tries a key that has not been saved yet (a pasted one being checked).
 */
export async function neonRequest(path: string, init?: RequestInit, key?: string): Promise<Response> {
  const apiKey = key ?? (await resolveApiKey());
  if (!apiKey) throw new Error("NEON_API_KEY is not set");
  return fetch(`${NEON_API_BASE}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      Accept: "application/json",
      ...init?.headers,
    },
  });
}

/**
 * The compute endpoint id in a Neon connection string:
 * `ep-cool-sky-a1b2c3d4-pooler.c-7.us-east-1.aws.neon.tech` → `ep-cool-sky-a1b2c3d4`.
 * Null for anything that is not a Neon host.
 */
export function neonEndpointIdFromUrl(url: string | undefined): string | null {
  if (!url) return null;
  let host: string;
  try {
    host = new URL(url.trim()).hostname;
  } catch {
    return null;
  }
  if (!host.endsWith(".neon.tech")) return null;
  const first = host.split(".")[0].replace(/-pooler$/, "");
  return /^ep-[a-z0-9-]+$/.test(first) ? first : null;
}

const PROJECT_SEARCH_LIMIT = 50;

/**
 * Which Neon project owns a compute endpoint, as far as `key` can see — the
 * project id a self-hosted install would otherwise have to copy out of the
 * Neon console.
 *
 * Neon has no endpoint → project lookup, so this lists the projects the key
 * can reach (its own account's, then each organization it belongs to — a
 * Vercel Marketplace project lives in a Vercel-managed organization) and asks
 * each for that endpoint. Kinds of key differ in which of those lists they may
 * read, so a refused list is skipped, not fatal. Null when no visible project
 * has it; throws only when the key itself is refused.
 */
export async function findProjectByEndpoint(endpointId: string, key?: string): Promise<string | null> {
  const ids: string[] = [];
  const add = (projects: { id?: string }[] | undefined) => {
    for (const p of projects ?? []) if (p.id && !ids.includes(p.id)) ids.push(p.id);
  };
  const list = async (path: string): Promise<Response | null> => {
    const res = await neonRequest(path, undefined, key);
    if (res.status === 401) throw new Error("Neon did not accept this API key.");
    return res.ok ? res : null;
  };

  const own = await list(`/projects?limit=${PROJECT_SEARCH_LIMIT}`);
  if (own) add(((await own.json()) as { projects?: { id?: string }[] }).projects);
  const orgs = await list("/users/me/organizations");
  if (orgs) {
    const body = (await orgs.json()) as { organizations?: { id?: string }[] };
    for (const org of body.organizations ?? []) {
      if (!org.id) continue;
      const res = await list(`/projects?limit=${PROJECT_SEARCH_LIMIT}&org_id=${encodeURIComponent(org.id)}`);
      if (res) add(((await res.json()) as { projects?: { id?: string }[] }).projects);
    }
  }

  for (const projectId of ids) {
    const res = await neonRequest(
      `/projects/${encodeURIComponent(projectId)}/endpoints/${encodeURIComponent(endpointId)}`,
      undefined,
      key
    );
    if (res.ok) return projectId;
  }
  return null;
}

export async function neonFetch(path: string, init?: RequestInit): Promise<Response> {
  const res = await neonRequest(path, init);
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Neon API ${init?.method ?? "GET"} ${path} failed (${res.status}): ${body.slice(0, 500)}`);
  }
  return res;
}

interface NeonOperation {
  id: string;
  status: string; // "scheduling" | "running" | "finished" | "failed" | ...
  action: string;
}

async function waitForOperations(projectId: string, operations: NeonOperation[]): Promise<void> {
  const deadline = Date.now() + OPERATION_POLL_TIMEOUT_MS;
  for (const op of operations) {
    let status = op.status;
    while (status !== "finished") {
      if (status === "failed" || status === "error" || status === "cancelled") {
        throw new Error(`Neon operation ${op.action} (${op.id}) on project ${projectId} ${status}`);
      }
      if (Date.now() > deadline) {
        throw new Error(`Timed out waiting for Neon operation ${op.action} (${op.id}) on project ${projectId}`);
      }
      await new Promise((r) => setTimeout(r, OPERATION_POLL_INTERVAL_MS));
      const res = await neonFetch(`/projects/${projectId}/operations/${op.id}`);
      const data = (await res.json()) as { operation: NeonOperation };
      status = data.operation.status;
    }
  }
}

/**
 * Create a Neon project for a tenant and wait until it is ready.
 * Returns the project id and the direct (non-pooled) connection URI.
 */
export async function createNeonProject(name: string): Promise<{
  projectId: string;
  connectionUri: string;
  /** Default (root) branch — the branch snapshots and schedules attach to. */
  branchId: string | null;
}> {
  const regionId = tenantRegionId();
  const body: Record<string, unknown> = {
    project: {
      name,
      ...(process.env.NEON_ORG_ID ? { org_id: process.env.NEON_ORG_ID } : {}),
      ...(regionId ? { region_id: regionId } : {}),
      pg_version: 17,
      // Without this Neon applies its own defaults, which is how the first
      // tenant project landed pinned at min=max=1 CU with no headroom.
      default_endpoint_settings: { ...TENANT_ENDPOINT_SETTINGS },
    },
  };
  let res: Response;
  try {
    res = await neonFetch(`/projects`, { method: "POST", body: JSON.stringify(body) });
  } catch (err) {
    // Vercel-managed Neon orgs accept org API keys but BLOCK project creation
    // through the Neon API (projects must come from the Vercel integration).
    // Tenant projects therefore need a NATIVE Neon org.
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("managed by Vercel")) {
      throw new Error(
        "NEON_ORG_ID points at a Vercel-managed organization, which does not allow " +
          "creating projects through the Neon API. Tenant databases need a NATIVE " +
          "Neon org: create one at console.neon.tech, generate an org API key there, " +
          "and set NEON_API_KEY + NEON_ORG_ID to it. (The control DB can stay on the " +
          "Vercel-integrated project — only tenant projects live in the native org.)"
      );
    }
    throw err;
  }
  const data = (await res.json()) as {
    project: { id: string };
    branch?: { id: string };
    connection_uris?: { connection_uri: string }[];
    operations?: NeonOperation[];
  };
  const projectId = data.project.id;
  try {
    await waitForOperations(projectId, data.operations ?? []);
  } catch (err) {
    // Don't leave a half-created project behind if it never became ready.
    await deleteNeonProject(projectId).catch((cleanupErr) =>
      console.error("[neon-api] cleanup of failed project creation failed:", cleanupErr)
    );
    throw err;
  }
  // Automatic backups. Deliberately after the project is ready and deliberately
  // non-fatal: the district's database exists and works without a schedule, and
  // the endpoint is a Neon beta that a free/Agent org answers with a 4xx. A
  // provisioning run must not die at the last step over a snapshot policy —
  // `POST /api/admin/tenants/[tenantId]/backup-schedule` re-applies it.
  const branchId = await configureTenantBackups(projectId, data.branch?.id);

  const connectionUri = data.connection_uris?.[0]?.connection_uri;
  if (!connectionUri) {
    return { projectId, branchId, connectionUri: await getProjectConnectionUri(projectId) };
  }
  return { projectId, connectionUri, branchId };
}

/**
 * The project's default (root) branch. Backup schedules only apply to root
 * branches, and project creation already tells us which one it made — this is
 * the fallback for when that field is absent (or for an existing project).
 */
export async function getDefaultBranchId(projectId: string): Promise<string | null> {
  const res = await neonFetch(`/projects/${projectId}/branches`);
  const data = (await res.json()) as { branches?: { id: string; default?: boolean }[] };
  const branches = data.branches ?? [];
  return branches.find((b) => b.default)?.id ?? branches[0]?.id ?? null;
}

/**
 * Write a branch's snapshot schedule. Pass an empty array to turn scheduled
 * snapshots off. Beta endpoint; paid Neon plans only.
 */
export async function setBackupSchedule(
  projectId: string,
  branchId: string,
  schedule: NeonBackupScheduleEntry[] = TENANT_BACKUP_SCHEDULE
): Promise<void> {
  await neonFetch(`/projects/${projectId}/branches/${branchId}/backup_schedule`, {
    method: "PUT",
    body: JSON.stringify({ schedule }),
  });
}

/** Read back a branch's snapshot schedule, so callers can show what is set. */
export async function getBackupSchedule(
  projectId: string,
  branchId: string
): Promise<NeonBackupScheduleEntry[]> {
  const res = await neonFetch(`/projects/${projectId}/branches/${branchId}/backup_schedule`);
  const data = (await res.json()) as { schedule?: NeonBackupScheduleEntry[] };
  return data.schedule ?? [];
}

/**
 * Apply TENANT_BACKUP_SCHEDULE to a tenant project's root branch.
 *
 * Never throws: every caller is provisioning or repairing a district, and a
 * missing snapshot policy is not a reason to fail either. Returns the branch
 * id it targeted (null when even that could not be resolved) so a caller can
 * tell "no branch" from "schedule refused" in the logs.
 */
export async function configureTenantBackups(
  projectId: string,
  knownBranchId?: string
): Promise<string | null> {
  let branchId = knownBranchId ?? null;
  try {
    if (!branchId) branchId = await getDefaultBranchId(projectId);
    if (!branchId) {
      console.error(`[neon-api] no default branch found for project ${projectId}; backups not scheduled`);
      return null;
    }
    await setBackupSchedule(projectId, branchId);
  } catch (err) {
    console.error(
      `[neon-api] could not set the backup schedule on project ${projectId}` +
        " (scheduled snapshots are a Neon beta and need a paid plan):",
      err
    );
  }
  return branchId;
}

export async function deleteNeonProject(projectId: string): Promise<void> {
  await neonFetch(`/projects/${projectId}`, { method: "DELETE" });
}

/**
 * Re-fetch a project's connection URI from the Neon API. Used when the
 * stored encrypted URI is missing or TENANT_DB_CRED_KEY was rotated/lost.
 */
export async function getProjectConnectionUri(
  projectId: string,
  opts?: { databaseName?: string; roleName?: string }
): Promise<string> {
  const params = new URLSearchParams({
    database_name: opts?.databaseName ?? DEFAULT_DATABASE,
    role_name: opts?.roleName ?? DEFAULT_ROLE,
  });
  const res = await neonFetch(`/projects/${projectId}/connection_uri?${params}`);
  const data = (await res.json()) as { uri: string };
  return data.uri;
}

/** True when both credentials the consumption API needs are configured. */
export function neonConsumptionConfigured(): boolean {
  return neonApiConfigured() && !!process.env.NEON_ORG_ID;
}

/** The eight metrics `/consumption_history/v2/projects` can report, all requested every call. */
const CONSUMPTION_METRICS = [
  "compute_unit_seconds",
  "root_branch_bytes_month",
  "child_branch_bytes_month",
  "instant_restore_bytes_month",
  "snapshot_storage_bytes_month",
  "public_network_transfer_bytes",
  "private_network_transfer_bytes",
  "extra_branches_month",
] as const;

export interface ConsumptionMetricPoint {
  metric_name: string;
  value: number;
}

export interface ConsumptionTimeframe {
  timeframe_start: string;
  timeframe_end: string;
  metrics: ConsumptionMetricPoint[];
}

export interface ConsumptionPeriod {
  period_id: string;
  /** Neon plan the project was on during this period: "launch" | "scale" | "agent" | ... */
  period_plan: string;
  period_start: string;
  consumption: ConsumptionTimeframe[];
}

export interface ProjectConsumption {
  project_id: string;
  periods: ConsumptionPeriod[];
}

const CONSUMPTION_PAGE_LIMIT = 100;
/** Guards against an unbounded loop if the API ever stops advancing the cursor. */
const MAX_CONSUMPTION_PAGES = 50;

/**
 * Fetch invoice-aligned consumption metrics for every project in NEON_ORG_ID
 * (the native org tenant projects live in — see createNeonProject above), for
 * one date range at daily granularity.
 *
 * No `project_ids` filter: the native org holds tenant projects only (the
 * control DB stays on the separate Vercel-integrated project), so "every
 * project in the org" already is "every tenant".
 */
export async function fetchProjectConsumption(
  from: string,
  to: string
): Promise<ProjectConsumption[]> {
  const orgId = process.env.NEON_ORG_ID;
  if (!orgId) throw new Error("NEON_ORG_ID is not set");

  const results: ProjectConsumption[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_CONSUMPTION_PAGES; page++) {
    const params = new URLSearchParams({
      org_id: orgId,
      from,
      to,
      granularity: "daily",
      metrics: CONSUMPTION_METRICS.join(","),
      limit: String(CONSUMPTION_PAGE_LIMIT),
    });
    if (cursor) params.set("cursor", cursor);
    const res = await neonFetch(`/consumption_history/v2/projects?${params}`);
    const data = (await res.json()) as {
      projects: ProjectConsumption[];
      pagination?: { cursor?: string };
    };
    results.push(...data.projects);
    if (data.projects.length < CONSUMPTION_PAGE_LIMIT) break;
    const nextCursor = data.pagination?.cursor;
    if (!nextCursor) break;
    cursor = nextCursor;
  }
  return results;
}
