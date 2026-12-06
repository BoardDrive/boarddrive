import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/api-auth";
import { readJson } from "@/lib/api-helpers";
import { getPlatformSetting } from "@/lib/settings";
import { getControlDb } from "@/lib/db/control";
import { platformReviewLog } from "@/lib/db/control-schema";
import { parseRepo } from "@/lib/review/github";
import { checkTurns } from "@/lib/review/turns";
import { reviewModel, runReviewChat } from "@/ee";

/**
 * The platform review chat (/platform/review).
 *
 * Gated like the other operator tools (the MCP connector, feature-request
 * calls): PLATFORM_ADMIN plus the platform setting `reviewToolEnabled`, not a
 * `requireFeature` capability, because it belongs to no district and is not
 * sold. It is not gated on any district's AI switch (decided 2026-11-13); what
 * reaches the model is metadata and code, by the tools' construction.
 *
 * GET answers the page's setup state. POST runs one question through the tool
 * loop and streams Server-Sent Events: `tool` and `tool_result` as each call
 * runs, then `answer` (or `error`). Every tool call writes a
 * `platform_review_log` row before the stream moves on.
 */

export const maxDuration = 300;

const TAG = "[/api/platform/review]";

async function enabled(): Promise<boolean> {
  return (await getPlatformSetting("reviewToolEnabled")) === "true";
}

export async function GET() {
  const result = await requireRole("PLATFORM_ADMIN");
  if ("response" in result) return result.response;

  const [on, token, repo, model] = await Promise.all([
    enabled(),
    getPlatformSetting("reviewGithubToken"),
    getPlatformSetting("reviewGithubRepo"),
    reviewModel(),
  ]);
  return NextResponse.json({
    enabled: on,
    githubConfigured: !!token && !!parseRepo(repo),
    repo: parseRepo(repo),
    model,
    deployedCommit: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 12) ?? null,
  });
}

export async function POST(request: NextRequest) {
  const result = await requireRole("PLATFORM_ADMIN");
  if ("response" in result) return result.response;
  const { user } = result;

  if (!(await enabled())) {
    return NextResponse.json(
      { error: "The review tool is off. Turn it on in Platform Settings → Review." },
      { status: 403 }
    );
  }

  const bodyResult = await readJson(request);
  if ("response" in bodyResult) return bodyResult.response;
  const checked = checkTurns(bodyResult.body);
  if (!checked.ok) return NextResponse.json({ error: checked.error }, { status: 400 });

  const encoder = new TextEncoder();
  const control = getControlDb();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let open = true;
      const send = (event: string, data: unknown) => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          open = false;
        }
      };

      try {
        await runReviewChat(checked.turns, {
          signal: request.signal,
          onEvent: (e) => send(e.type, e),
          onToolCall: async (r) => {
            // The audit row is written before the loop continues; a failed
            // insert stops the run rather than leaving a call unrecorded.
            await control.insert(platformReviewLog).values({
              actorEmail: user.email,
              tool: r.tool,
              district: r.district,
              input: r.input || null,
              ok: r.ok,
              resultBytes: r.resultBytes,
            });
          },
        });
      } catch (err) {
        if (!request.signal.aborted) {
          console.error(`${TAG} failed:`, err);
          send("error", {
            error: err instanceof Error ? err.message : "The review failed. Please try again.",
          });
        }
      } finally {
        try {
          controller.close();
        } catch {
          // already closed by a client hang-up
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}
