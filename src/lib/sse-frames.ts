"use client";

/**
 * Read a server-sent-event body, yielding one frame per `\n\n`-delimited block.
 *
 * Hand-rolled rather than `EventSource` because that API is GET-only and both
 * callers POST, and because a frame that fails to parse should be skipped
 * rather than taking down the run.
 *
 * Shared by the agenda quality review (`ai-review-context.tsx`) and the minutes
 * review (`use-minutes-review.ts`). It was the former's private helper until
 * the latter needed the identical loop — and a second copy of a parser this
 * fiddly is exactly the kind of thing that drifts on the first bug fix.
 */
export interface SseFrame {
  event: string;
  data: unknown;
}

export async function* readSseFrames(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<SseFrame> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let split = buffer.indexOf("\n\n");
    while (split >= 0) {
      const block = buffer.slice(0, split);
      buffer = buffer.slice(split + 2);
      split = buffer.indexOf("\n\n");

      let event = "message";
      const dataLines: string[] = [];
      for (const line of block.split("\n")) {
        const clean = line.endsWith("\r") ? line.slice(0, -1) : line;
        if (clean.startsWith("event:")) event = clean.slice(6).trim();
        else if (clean.startsWith("data:")) dataLines.push(clean.slice(5).trimStart());
      }
      if (dataLines.length === 0) continue;
      try {
        yield { event, data: JSON.parse(dataLines.join("\n")) };
      } catch {
        // Malformed frame — drop it and keep reading.
      }
    }
  }
}
