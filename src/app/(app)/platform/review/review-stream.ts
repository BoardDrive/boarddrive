/** Pure helpers for the review page: reading the event stream and the answer. */

export interface ReviewStep {
  name: string;
  input: string;
  /** null while running. */
  ok: boolean | null;
}

export interface SseEvent {
  event: string;
  data: Record<string, unknown>;
}

/**
 * Parse every complete Server-Sent Event in `buffer`; the incomplete tail is
 * returned as `rest` for the next chunk. A malformed event is skipped.
 */
export function parseSseChunk(buffer: string): { events: SseEvent[]; rest: string } {
  const parts = buffer.split("\n\n");
  const rest = parts.pop() ?? "";
  const events: SseEvent[] = [];
  for (const part of parts) {
    let event = "message";
    const data: string[] = [];
    for (const line of part.split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
    }
    if (data.length === 0) continue;
    try {
      const parsed = JSON.parse(data.join("\n"));
      if (parsed && typeof parsed === "object") events.push({ event, data: parsed });
    } catch {
      // skip a malformed event
    }
  }
  return { events, rest };
}

/** Split an answer into prose and fenced code blocks (``` … ```). */
export function splitFences(text: string): { code: boolean; text: string }[] {
  const out: { code: boolean; text: string }[] = [];
  const re = /```[^\n]*\n([\s\S]*?)```/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const before = text.slice(last, m.index).trim();
    if (before) out.push({ code: false, text: before });
    out.push({ code: true, text: m[1].replace(/\n$/, "") });
    last = m.index + m[0].length;
  }
  const tail = text.slice(last).trim();
  if (tail) out.push({ code: false, text: tail });
  return out;
}
