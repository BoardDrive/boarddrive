import { describe, it, expect } from "vitest";
import { readSseFrames, type SseFrame } from "@/lib/sse-frames";

/** A body that delivers exactly these chunks, in order, one per read(). */
function streamOf(chunks: Array<string | Uint8Array>): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(typeof c === "string" ? encoder.encode(c) : c);
      controller.close();
    },
  });
}

async function collect(chunks: Array<string | Uint8Array>): Promise<SseFrame[]> {
  const frames: SseFrame[] = [];
  for await (const frame of readSseFrames(streamOf(chunks))) frames.push(frame);
  return frames;
}

describe("readSseFrames", () => {
  it("reads named events and parses their JSON data", async () => {
    const frames = await collect([
      'event: progress\ndata: {"step":1}\n\nevent: done\ndata: {"ok":true}\n\n',
    ]);
    expect(frames).toEqual([
      { event: "progress", data: { step: 1 } },
      { event: "done", data: { ok: true } },
    ]);
  });

  it("defaults the event name to 'message' when a frame names none", async () => {
    expect(await collect(['data: "hello"\n\n'])).toEqual([{ event: "message", data: "hello" }]);
  });

  it("reassembles a frame split across chunks, including mid-delimiter", async () => {
    const frames = await collect(["event: fin", 'ding\ndata: {"id"', ":7}\n", '\nevent: x\ndata: 1\n\n']);
    expect(frames).toEqual([
      { event: "finding", data: { id: 7 } },
      { event: "x", data: 1 },
    ]);
  });

  it("decodes a multibyte character split across two chunks", async () => {
    const bytes = new TextEncoder().encode('data: "café — ok"\n\n');
    // Cut inside the two-byte "é" (0xC3 0xA9).
    const cut = bytes.indexOf(0xc3) + 1;
    const frames = await collect([bytes.slice(0, cut), bytes.slice(cut)]);
    expect(frames).toEqual([{ event: "message", data: "café — ok" }]);
  });

  it("joins multiple data lines with a newline before parsing", async () => {
    const frames = await collect(['data: {"a":\ndata: [1,\ndata: 2]}\n\n']);
    expect(frames).toEqual([{ event: "message", data: { a: [1, 2] } }]);
  });

  it("strips a trailing CR from each line", async () => {
    const frames = await collect(['event: done\r\ndata: {"n":2}\r\n\n']);
    expect(frames).toEqual([{ event: "done", data: { n: 2 } }]);
  });

  it("accepts fields with no space after the colon", async () => {
    expect(await collect(["event:tick\ndata:3\n\n"])).toEqual([{ event: "tick", data: 3 }]);
  });

  it("skips frames with no data line (comments, bare events, keep-alives)", async () => {
    const frames = await collect([": keep-alive\n\nevent: ping\n\n", "data: 5\n\n"]);
    expect(frames).toEqual([{ event: "message", data: 5 }]);
  });

  it("drops a malformed frame and keeps reading", async () => {
    const frames = await collect(['event: bad\ndata: {not json\n\nevent: good\ndata: {"ok":1}\n\n']);
    expect(frames).toEqual([{ event: "good", data: { ok: 1 } }]);
  });

  it("does not yield a trailing block that never got its blank-line terminator", async () => {
    expect(await collect(['data: 1\n\ndata: {"partial":tr'])).toEqual([{ event: "message", data: 1 }]);
    expect(await collect(["data: 2\n"])).toEqual([]);
  });

  it("ignores unknown fields such as id and retry", async () => {
    const frames = await collect(['id: 42\nretry: 1000\nevent: e\ndata: "v"\n\n']);
    expect(frames).toEqual([{ event: "e", data: "v" }]);
  });

  it("yields nothing for an empty body", async () => {
    expect(await collect([])).toEqual([]);
  });
});
