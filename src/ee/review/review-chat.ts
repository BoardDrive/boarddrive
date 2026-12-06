import type OpenAI from "openai";
import { REVIEW_TOOL_DEFINITIONS, runReviewTool } from "@/lib/review/tools";
import type { ToolAnswer } from "@/lib/review/github";
import type { ReviewTurn } from "@/lib/review/turns";

export type { ReviewTurn };
import { gatewayOptions, getClient, getModels } from "../ai/gateway";

/**
 * The platform review chat: a platform admin asks about a district's database
 * or the code, and a model answers by calling the read-only tools in
 * src/lib/review/tools.ts.
 *
 * One request runs the whole loop on the server: call the model with the tool
 * definitions, run whatever tools it asks for, hand back the results, repeat
 * until it answers or MAX_STEPS is reached. Every model call goes through the
 * Gateway with `gatewayOptions`, so it carries zero data retention and no
 * training like every other call in the product. What reaches the model is
 * schema, statistics, counts and source code: the tools return no row of
 * district data (see db-tools.ts and src/lib/db/reviewer.ts).
 *
 * Deliberately not gated on a district's AI switch (decided 2026-11-13): the
 * reviewer is the platform operator looking at metadata, not a district
 * feature. `getClient()` is called without a tenant for that reason.
 */

/** Model round trips per question. Each may call several tools. */
export const MAX_STEPS = 15;

/** A tool result longer than this is cut before the model reads it. */
const MAX_TOOL_RESULT_CHARS = 60_000;

const MAX_OUTPUT_TOKENS = 8_000;

const SYSTEM_PROMPT = `You help the operator of BoardDrive, a multi-district school board agenda product, review its databases and code. The operator is a platform admin and the product's developer.

What you can see:
- Each district has its own Postgres database. run_sql runs ONE statement as a restricted role. The system catalogs are readable (tables, columns, indexes, constraints, sizes, pg_class.reltuples estimates, pg_settings). Of the data, only specific columns are readable: people and activity (users' id, name, email, role, last_seen_at; login_history; tour, help-video and AI usage; phone call and connector metadata; jobs status) and meeting metadata (meetings' title, date, time, location, status; the ids, order, status and privacy flags of sections, agenda items, attachments and minutes). Find the exact list with: SELECT table_name, column_name FROM information_schema.column_privileges WHERE grantee = 'bd_reviewer'. Name the columns you read: SELECT * is refused on every table, and so is any other column (agenda item titles and text, minutes, transcripts, attachment names, phone numbers, credentials). That is deliberate: closed-session content and student names must not reach you. Do not try to work around it, and never claim to have seen content you could not read.
- top_queries gives the most expensive normalized statements; row_count gives an exact count.
- The source code, through read_file, list_directory, search_code and file_history. CLAUDE.md at the repository root describes the architecture and conventions; read it before answering anything that depends on how the product is built.

How to work:
- Start with list_districts when you need a district id.
- Prefer evidence over guesses: check the schema and the code before concluding.
- You cannot change anything. Where a fix is needed, describe it precisely (the file, the change, the migration) so the operator can make it.
- Cite what you looked at: file paths (with line numbers when you have them), table and index names, and the queries you ran.
- Be direct and brief. Lead with the answer. Say plainly when you could not verify something.`;

export type ReviewEvent =
  | { type: "tool"; name: string; input: string }
  | { type: "tool_result"; name: string; ok: boolean }
  | { type: "answer"; text: string; steps: number };

export interface ToolCallRecord {
  tool: string;
  district: string | null;
  input: string;
  ok: boolean;
  resultBytes: number;
}

/** What a tool was asked, for the progress line and the audit log. */
export function describeToolInput(args: Record<string, unknown>): {
  district: string | null;
  input: string;
} {
  const district = typeof args.district === "string" ? args.district.slice(0, 100) : null;
  const input = [args.sql, args.path, args.query, args.table]
    .filter((v): v is string => typeof v === "string")
    .join(" ")
    .slice(0, 4_000);
  return { district, input };
}

/** Serialize a tool answer for the model, cut to MAX_TOOL_RESULT_CHARS. */
export function toolResultText(answer: ToolAnswer): string {
  const text = JSON.stringify(answer);
  if (text.length <= MAX_TOOL_RESULT_CHARS) return text;
  return `${text.slice(0, MAX_TOOL_RESULT_CHARS)}… [cut: the result was ${text.length} characters]`;
}

function parseArgs(raw: string): Record<string, unknown> {
  try {
    const v = JSON.parse(raw || "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

export async function reviewModel(): Promise<string> {
  return (await getModels()).model;
}

export async function runReviewChat(
  turns: ReviewTurn[],
  hooks: {
    onEvent: (e: ReviewEvent) => void;
    /** Called once per tool call, after it ran; the route writes the audit row. */
    onToolCall: (r: ToolCallRecord) => Promise<void>;
    signal?: AbortSignal;
  }
): Promise<{ text: string; steps: number }> {
  const client = await getClient();
  const model = await reviewModel();

  const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
    { role: "system", content: SYSTEM_PROMPT },
    ...turns.map((t) => ({ role: t.role, content: t.content })),
  ];

  for (let step = 1; step <= MAX_STEPS; step++) {
    const isLast = step === MAX_STEPS;
    const response = await client.chat.completions.create(
      {
        model,
        max_tokens: MAX_OUTPUT_TOKENS,
        messages,
        // On the last step, no tools: the model has to answer with what it has.
        ...(isLast ? {} : { tools: REVIEW_TOOL_DEFINITIONS }),
        ...(await gatewayOptions("platform-review", model)),
      } as OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming,
      { signal: hooks.signal }
    );
    const message = response.choices[0]?.message;
    const calls = (message?.tool_calls ?? []).filter((c) => c.type === "function");

    if (!message || calls.length === 0) {
      const text = message?.content?.trim() || "I could not produce an answer.";
      hooks.onEvent({ type: "answer", text, steps: step });
      return { text, steps: step };
    }

    messages.push({
      role: "assistant",
      content: message.content ?? null,
      tool_calls: calls,
    });

    for (const call of calls) {
      const name = call.function.name;
      const args = parseArgs(call.function.arguments);
      const { district, input } = describeToolInput(args);
      hooks.onEvent({ type: "tool", name, input: [district, input].filter(Boolean).join(" · ") });

      const answer = await runReviewTool(name, call.function.arguments);
      const ok = !("error" in answer) && (answer as { ok?: unknown }).ok !== false;
      const text = toolResultText(answer);
      await hooks.onToolCall({ tool: name, district, input, ok, resultBytes: text.length });
      hooks.onEvent({ type: "tool_result", name, ok });

      messages.push({ role: "tool", tool_call_id: call.id, content: text });
    }
  }
  // Unreachable: the last step offers no tools, so it always answers.
  return { text: "", steps: MAX_STEPS };
}
