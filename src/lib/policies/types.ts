/**
 * Client-facing shapes for the policy library, shared by the Policies page
 * (which reads the list to decide what to tell the user) and the Settings →
 * Policies page (which manages it).
 *
 * Types only, plus one pure formatter — safe to import from client components.
 */

export type PolicyDocumentStatus = "PENDING" | "PROCESSING" | "READY" | "ERROR";

/**
 * The job a document does for a targeted review beyond being searchable —
 * mirrors `policyDocumentRoleEnum` in the tenant schema. At most one document
 * may hold each role.
 */
export type PolicyDocumentRole = "TEACHER_CONTRACT" | "LEARNING_PLAN";

/** Every assignable role, in the order the Library admin panel offers them. */
export const POLICY_DOCUMENT_ROLES: PolicyDocumentRole[] = [
  "TEACHER_CONTRACT",
  "LEARNING_PLAN",
];

/** What a superuser sees for each role, and what it's for. */
export const POLICY_DOCUMENT_ROLE_LABELS: Record<PolicyDocumentRole, string> = {
  TEACHER_CONTRACT: "Teacher contract",
  LEARNING_PLAN: "Learning goals",
};

export const POLICY_DOCUMENT_ROLE_HINTS: Record<PolicyDocumentRole, string> = {
  TEACHER_CONTRACT: "Grounds the targeted Contract review on this document.",
  LEARNING_PLAN:
    "Strategic plan, school improvement plan, portrait of a graduate — grounds the targeted Learning review's alignment flags on this document.",
};

/** One row of GET /api/policies/documents. */
export interface PolicyDocument {
  id: string;
  title: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  totalPages: number | null;
  status: PolicyDocumentStatus;
  errorMessage: string | null;
  chunkCount: number;
  indexedAt: string | null;
  createdAt: string;
  role: PolicyDocumentRole | null;
}

/**
 * What one answer cost, for display under it — the same provenance line the
 * command panel shows, for the same reason: a district weighing whether to let
 * their office lean on this should see the model and the price where they are
 * using it. Absent on answers saved before this was recorded, and on any call
 * whose model is unpriced in `@/lib/ai-pricing`, which shows nothing rather
 * than a guess.
 */
export interface PolicyAnswerMeta {
  /** Gateway model id, e.g. "anthropic/claude-haiku-4.5". */
  model: string;
  /** Wall time of the model call, start to returned text. */
  durationMs: number;
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number | null;
}

/** Statuses that mean indexing is still in flight — callers poll while any exist. */
export const IN_FLIGHT_STATUSES: PolicyDocumentStatus[] = ["PENDING", "PROCESSING"];

export function formatFileSize(bytes: number): string {
  if (!bytes) return "";
  const mb = bytes / (1024 * 1024);
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`;
}
