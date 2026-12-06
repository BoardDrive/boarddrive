import {
  githubReviewConfig,
  listRepoDirectory,
  readRepoFile,
  repoFileHistory,
  searchRepoCode,
  type ToolAnswer,
} from "./github";
import { listDistrictsTool, rowCountTool, runSqlTool, topQueriesTool } from "./db-tools";

/**
 * The platform review tool's tools: what the model may call, as definitions it
 * reads and handlers the server runs. Every one is a read. What run_sql can
 * see of district data is the column list in src/lib/db/reviewer-grants.ts. The chat loop (step
 * 3) sends `REVIEW_TOOL_DEFINITIONS` with each request and passes each call to
 * `runReviewTool`, which answers errors as values so a failed call becomes
 * something the model can read and recover from, never a thrown request.
 *
 * Adding a tool: it must be read-only, and anything district-specific must go
 * through `runSqlTool`'s role or a fixed query that returns no row content (see
 * db-tools.ts). The test asserts every definition has a handler and the reverse.
 */

type JsonSchema = Record<string, unknown>;

interface ReviewTool {
  name: string;
  description: string;
  parameters: JsonSchema;
  run: (args: Record<string, unknown>) => Promise<ToolAnswer>;
}

const district = {
  type: "string",
  description: "The district's id or slug, from list_districts.",
};
const ref = {
  type: "string",
  description:
    "Optional branch, tag or commit. Defaults to the commit this deployment runs.",
};

const TOOLS: ReviewTool[] = [
  {
    name: "list_districts",
    description:
      "List the districts on this deployment: id, slug, name, status, plan, and " +
      "whether each one's database schema is current with this deployment.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    run: () => listDistrictsTool(),
  },
  {
    name: "run_sql",
    description:
      "Run ONE read-only SQL statement against a district's database, as a " +
      "restricted role. The system catalogs (pg_catalog, information_schema, " +
      "pg_class, pg_indexes, pg_settings…) are readable, and so are specific " +
      "columns: people and activity (users.name/email/role/last_seen_at, " +
      "login_history, usage tables) and meeting metadata (meetings.title/date/" +
      "status/location, and the ids, order and status of sections, items, " +
      "attachments and minutes). List them with information_schema.column_privileges " +
      "WHERE grantee = 'bd_reviewer'. Name columns explicitly: SELECT * and any " +
      "other column are refused with 'permission denied'. EXPLAIN works on " +
      "statements the role could run. Results are capped at 200 rows; statements " +
      "time out after 5 seconds.",
    parameters: {
      type: "object",
      properties: { district, sql: { type: "string", description: "One SQL statement." } },
      required: ["district", "sql"],
      additionalProperties: false,
    },
    run: (a) => runSqlTool({ district: a.district, sql: a.sql }),
  },
  {
    name: "top_queries",
    description:
      "The 20 statements that have used the most total execution time in a " +
      "district's database (pg_stat_statements), normalized, with calls, total " +
      "and mean milliseconds, and rows.",
    parameters: {
      type: "object",
      properties: { district },
      required: ["district"],
      additionalProperties: false,
    },
    run: (a) => topQueriesTool({ district: a.district }),
  },
  {
    name: "row_count",
    description:
      "Exact row count of one table in a district's public schema. Returns the " +
      "number only. Prefer pg_class.reltuples via run_sql when an estimate will do.",
    parameters: {
      type: "object",
      properties: { district, table: { type: "string", description: "Table name." } },
      required: ["district", "table"],
      additionalProperties: false,
    },
    run: (a) => rowCountTool({ district: a.district, table: a.table }),
  },
  {
    name: "read_file",
    description:
      "Read a file from the product's GitHub repository. CLAUDE.md at the root " +
      "describes the architecture and conventions; read it first for anything " +
      "non-trivial. src/lib/db/schema.ts is the tenant schema.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Repository-relative path, e.g. src/lib/db/schema.ts" },
        ref,
      },
      required: ["path"],
      additionalProperties: false,
    },
    run: async (a) => readRepoFile(await githubReviewConfig(), { path: a.path, ref: a.ref }),
  },
  {
    name: "list_directory",
    description: "List a directory in the product's GitHub repository. Omit path for the root.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Repository-relative directory path." },
        ref,
      },
      additionalProperties: false,
    },
    run: async (a) => listRepoDirectory(await githubReviewConfig(), { path: a.path, ref: a.ref }),
  },
  {
    name: "search_code",
    description:
      "Search the product's code (GitHub code search syntax, e.g. " +
      "'pg_stat_statements language:TypeScript'). Default branch only.",
    parameters: {
      type: "object",
      properties: { query: { type: "string" } },
      required: ["query"],
      additionalProperties: false,
    },
    run: async (a) => searchRepoCode(await githubReviewConfig(), { query: a.query }),
  },
  {
    name: "file_history",
    description: "Recent commits touching a path: short sha, date and subject line.",
    parameters: {
      type: "object",
      properties: { path: { type: "string" }, ref },
      required: ["path"],
      additionalProperties: false,
    },
    run: async (a) => repoFileHistory(await githubReviewConfig(), { path: a.path, ref: a.ref }),
  },
];

const BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

/** Tool definitions in the OpenAI-compatible shape the Gateway client takes. */
export const REVIEW_TOOL_DEFINITIONS = TOOLS.map((t) => ({
  type: "function" as const,
  function: { name: t.name, description: t.description, parameters: t.parameters },
}));

export const REVIEW_TOOL_NAMES: readonly string[] = TOOLS.map((t) => t.name);

/**
 * Run one tool call. `rawArgs` is the model's JSON argument string. Every
 * failure — unknown tool, bad JSON, a thrown error — comes back as `{ error }`.
 */
export async function runReviewTool(name: string, rawArgs: string): Promise<ToolAnswer> {
  const tool = BY_NAME.get(name);
  if (!tool) return { error: `Unknown tool ${name}` };
  let args: unknown;
  try {
    args = rawArgs?.trim() ? JSON.parse(rawArgs) : {};
  } catch {
    return { error: "Arguments were not valid JSON" };
  }
  if (typeof args !== "object" || args === null || Array.isArray(args)) {
    return { error: "Arguments must be a JSON object" };
  }
  try {
    return await tool.run(args as Record<string, unknown>);
  } catch (err) {
    console.error(`[review-tools] ${name} failed:`, err);
    return { error: err instanceof Error ? err.message : String(err) };
  }
}
