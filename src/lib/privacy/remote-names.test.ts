import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fetchRemotePeople } from "./remote-names";

const TEXT = "Student Oluwaseun Adeyemi was referred.";

function respond(status: number, body: unknown) {
  return vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status }));
}

describe("fetchRemotePeople", () => {
  beforeEach(() => {
    vi.stubEnv("PII_NER_URL", "https://pii-ner.example.up.railway.app");
    vi.stubEnv("PII_NER_TOKEN", "t".repeat(40));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("returns the service's spans and sends the bearer token", async () => {
    const fetchMock = respond(200, { people: [{ start: 8, end: 25 }] });
    vi.stubGlobal("fetch", fetchMock);

    const spans = await fetchRemotePeople(TEXT);

    expect(spans).toEqual([{ start: 8, end: 25 }]);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://pii-ner.example.up.railway.app/v1/people");
    expect(init.headers.Authorization).toBe(`Bearer ${"t".repeat(40)}`);
  });

  it("makes no call when unconfigured", async () => {
    vi.stubEnv("PII_NER_URL", "");
    const fetchMock = respond(200, { people: [] });
    vi.stubGlobal("fetch", fetchMock);

    expect(await fetchRemotePeople(TEXT)).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses to send text over plain http to a remote host", async () => {
    vi.stubEnv("PII_NER_URL", "http://pii-ner.example.com");
    const fetchMock = respond(200, { people: [] });
    vi.stubGlobal("fetch", fetchMock);

    expect(await fetchRemotePeople(TEXT)).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("allows http on loopback for local development", async () => {
    vi.stubEnv("PII_NER_URL", "http://localhost:8080");
    const fetchMock = respond(200, { people: [] });
    vi.stubGlobal("fetch", fetchMock);

    await fetchRemotePeople(TEXT);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it.each([
    ["an error status", () => respond(500, { error: "inference failed" })],
    ["a malformed body", () => respond(200, { nope: true })],
    ["a network failure", () => vi.fn().mockRejectedValue(new TypeError("fetch failed"))],
  ])("falls back to [] on %s", async (_label, make) => {
    vi.stubGlobal("fetch", make());
    expect(await fetchRemotePeople(TEXT)).toEqual([]);
  });

  it("never logs the text it was given", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("fetch failed")));
    await fetchRemotePeople(TEXT);
    const logged = [...vi.mocked(console.warn).mock.calls, ...vi.mocked(console.error).mock.calls]
      .flat()
      .join(" ");
    expect(logged).not.toMatch(/Oluwaseun|Adeyemi/);
  });

  it("drops spans that do not fit the text", async () => {
    vi.stubGlobal(
      "fetch",
      respond(200, {
        people: [
          { start: 8, end: 25 },
          { start: 5, end: 5 },
          { start: 30, end: 999 },
          { start: -1, end: 4 },
          { start: "8", end: 25 },
        ],
      })
    );
    expect(await fetchRemotePeople(TEXT)).toEqual([{ start: 8, end: 25 }]);
  });
});
