import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signCallToken, verifyCallToken, CALL_TOKEN_TTL_SECONDS } from "./call-token";
import {
  computeTwilioSignature,
  connectStreamTwiml,
  normalizePhoneNumber,
  validateTwilioSignature,
  answeredByMachine,
  hangUpTwilioCall,
  placeTwilioCall,
} from "./twilio";
import {
  buildBriefingAgenda,
  buildBriefingInstructions,
  buildBriefingSessionConfig,
  findAgendaItem,
  runBriefingTool,
  END_CALL_TOOL,
} from "./briefing";

describe("call token", () => {
  const original = process.env.AUTH_SECRET;
  beforeEach(() => {
    process.env.AUTH_SECRET = "test-secret";
  });
  afterEach(() => {
    process.env.AUTH_SECRET = original;
  });

  it("round-trips its claims", () => {
    const now = Date.UTC(2026, 8, 28);
    const token = signCallToken({ callId: "c1", tenantId: "t1" }, now);
    expect(verifyCallToken(token, now)).toEqual({
      callId: "c1",
      tenantId: "t1",
      exp: now / 1000 + CALL_TOKEN_TTL_SECONDS,
    });
  });

  it("rejects an expired token", () => {
    const now = Date.UTC(2026, 8, 28);
    const token = signCallToken({ callId: "c1", tenantId: "t1" }, now);
    expect(verifyCallToken(token, now + CALL_TOKEN_TTL_SECONDS * 1000)).toBeNull();
  });

  it("rejects a token whose claims were edited", () => {
    const token = signCallToken({ callId: "c1", tenantId: "t1" });
    const [, sig] = token.split(".");
    const forged = Buffer.from(
      JSON.stringify({ callId: "c1", tenantId: "t2", exp: 9_999_999_999 })
    ).toString("base64url");
    expect(verifyCallToken(`${forged}.${sig}`)).toBeNull();
  });

  it("rejects a token signed with another secret", () => {
    const token = signCallToken({ callId: "c1", tenantId: "t1" });
    process.env.AUTH_SECRET = "other-secret";
    expect(verifyCallToken(token)).toBeNull();
  });

  it("rejects junk", () => {
    expect(verifyCallToken(undefined)).toBeNull();
    expect(verifyCallToken("")).toBeNull();
    expect(verifyCallToken("a.b.c")).toBeNull();
    expect(verifyCallToken("not-a-token")).toBeNull();
  });
});

describe("normalizePhoneNumber", () => {
  it("reads North American numbers without a country code", () => {
    expect(normalizePhoneNumber("(630) 555-1234")).toBe("+16305551234");
    expect(normalizePhoneNumber("1-630-555-1234")).toBe("+16305551234");
  });
  it("keeps an explicit international number", () => {
    expect(normalizePhoneNumber("+44 20 7946 0958")).toBe("+442079460958");
  });
  it("rejects anything else", () => {
    expect(normalizePhoneNumber("555-1234")).toBeNull();
    expect(normalizePhoneNumber("+0123")).toBeNull();
    expect(normalizePhoneNumber(6305551234)).toBeNull();
  });
});

describe("Twilio signature", () => {
  // Twilio's published example: https://www.twilio.com/docs/usage/security
  const authToken = "12345";
  const url = "https://mycompany.com/myapp.php?foo=1&bar=2";
  const params = {
    CallSid: "CA1234567890ABCDE",
    Caller: "+12349013030",
    Digits: "1234",
    From: "+12349013030",
    To: "+18005551212",
  };

  it("matches Twilio's documented example", () => {
    expect(computeTwilioSignature(authToken, url, params)).toBe("0/KCTR6DLpKmkAf8muzZqo1nDgQ=");
  });

  it("accepts the right signature and refuses a tampered request", () => {
    const sig = computeTwilioSignature(authToken, url, params);
    expect(validateTwilioSignature(authToken, url, params, sig)).toBe(true);
    expect(validateTwilioSignature(authToken, url, { ...params, To: "+18005550000" }, sig)).toBe(false);
    expect(validateTwilioSignature(authToken, url, params, null)).toBe(false);
  });
});

describe("placeTwilioCall", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("runs answering-machine detection asynchronously, so pickup is not held silent", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ sid: "CA1" }), { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);
    const sid = await placeTwilioCall(
      { accountSid: "AC1", authToken: "t", fromNumber: "+18475550100" },
      {
        to: "+16305551234",
        twimlUrl: "https://x/twiml",
        statusCallbackUrl: "https://x/status",
        amdCallbackUrl: "https://x/amd",
      }
    );
    expect(sid).toBe("CA1");
    const body = (fetchMock.mock.calls[0] as unknown as [string, { body: URLSearchParams }])[1].body;
    expect(body.get("MachineDetection")).toBe("Enable");
    expect(body.get("AsyncAmd")).toBe("true");
    expect(body.get("AsyncAmdStatusCallback")).toBe("https://x/amd");
    expect(body.getAll("StatusCallbackEvent")).toEqual(["initiated", "ringing", "answered", "completed"]);
  });
});

describe("hangUpTwilioCall", () => {
  afterEach(() => vi.unstubAllGlobals());
  const config = { accountSid: "AC1", authToken: "t", fromNumber: "+18475550100" };
  const sent = (fetchMock: ReturnType<typeof vi.fn>) =>
    (fetchMock.mock.calls as unknown as [string, { body: URLSearchParams }][]).map(([, init]) =>
      init.body.get("Status")
    );

  it("hangs up an answered call with completed", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ status: "completed" })));
    vi.stubGlobal("fetch", fetchMock);
    expect(await hangUpTwilioCall(config, "CA1", true)).toBe("completed");
    expect(sent(fetchMock)).toEqual(["completed"]);
  });

  it("cancels a ringing call, and hangs up after all when it had already been answered", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: "in-progress" })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: "completed" })));
    vi.stubGlobal("fetch", fetchMock);
    expect(await hangUpTwilioCall(config, "CA1", false)).toBe("completed");
    expect(sent(fetchMock)).toEqual(["canceled", "completed"]);
  });

  it("falls back when Twilio refuses the first update", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ message: "not in progress" }), { status: 400 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: "canceled" })));
    vi.stubGlobal("fetch", fetchMock);
    expect(await hangUpTwilioCall(config, "CA1", true)).toBe("canceled");
    expect(sent(fetchMock)).toEqual(["completed", "canceled"]);
  });
});

describe("TwiML", () => {
  it("passes the token as a stream parameter and escapes it", () => {
    const xml = connectStreamTwiml("wss://bridge.example.com/twilio", "a&b");
    expect(xml).toContain('<Stream url="wss://bridge.example.com/twilio">');
    expect(xml).toContain('<Parameter name="token" value="a&amp;b"/>');
  });

  it("names the app that placed the call, escaped, only when given one", () => {
    const xml = connectStreamTwiml("wss://bridge.example.com/twilio", "tok", "https://boarddrive.com");
    expect(xml).toContain('<Parameter name="app" value="https://boarddrive.com"/>');
    expect(connectStreamTwiml("wss://bridge.example.com/twilio", "tok")).not.toContain('name="app"');
  });

  it("treats every machine answer as voicemail", () => {
    expect(answeredByMachine("machine_end_beep")).toBe(true);
    expect(answeredByMachine("fax")).toBe(true);
    expect(answeredByMachine("human")).toBe(false);
    expect(answeredByMachine("unknown")).toBe(false);
    expect(answeredByMachine(null)).toBe(false);
  });
});

describe("briefing agenda", () => {
  const meeting = { title: "Regular Meeting", status: "PUBLISHED", date: "2026-10-06", time: "7:00 PM", location: "Board Room" };
  const sections = [
    { id: "s1", title: "1. Opening" },
    { id: "s3", title: "3. Finance" },
  ];
  const items = [
    {
      id: "i1",
      sectionId: "s1",
      title: "A. Roll Call",
      description: "",
      recommendedAction: "",
      aiSummary: null,
      itemSummary: null,
    },
    {
      id: "i2",
      sectionId: "s3",
      title: "A. Transportation Contract",
      description: "<p>Renew the <strong>bus</strong> contract with Acme Transit for $1.2M.</p>",
      recommendedAction: "<p>Approve the contract.</p>",
      aiSummary: "<p>Vendor was <em>late</em> twice last year.</p>",
      itemSummary: "Renews busing for three years at $1.2M.",
    },
  ];
  const attachments = [
    {
      id: "a1",
      agendaItemId: "i2",
      fileName: "contract.pdf",
      mimeType: "application/pdf",
      driveFileId: null,
      storageKey: "k",
      description: "<p>Signed <b>Acme</b> contract</p>",
      isPrivate: false,
      aiConsent: true,
      aiSummary: "Three-year term.",
    },
    {
      id: "a2",
      agendaItemId: "i2",
      fileName: "old.pdf",
      mimeType: "application/pdf",
      driveFileId: null,
      storageKey: "k",
      description: null,
      isPrivate: false,
      aiConsent: false,
      aiSummary: "should never appear",
    },
    {
      id: "a3",
      agendaItemId: "i2",
      fileName: "bids.pdf",
      mimeType: "application/pdf",
      driveFileId: null,
      storageKey: "k",
      description: "Bid tabulation from three vendors",
      isPrivate: true,
      aiConsent: true,
      aiSummary: "Acme was lowest by $40K.",
    },
  ];
  const agenda = buildBriefingAgenda(meeting, sections, items, attachments, {
    includeBoardSummary: true,
  });

  it("numbers items the way the agenda does", () => {
    expect(agenda.sections[1].items[0].ref).toBe("3-A");
    expect(agenda.sections[1].items[0].title).toBe("Transportation Contract");
    expect(agenda.sections[1].items[0].description).toBe(
      "Renew the bus contract with Acme Transit for $1.2M."
    );
  });

  it("never passes on a summary without AI consent", () => {
    expect(agenda.sections[1].items[0].attachments).toEqual([
      {
        id: "a1",
        fileName: "contract.pdf",
        description: "Signed Acme contract",
        summary: "Three-year term.",
        boardOnly: false,
        searchable: true,
      },
      { id: "a2", fileName: "old.pdf", description: null, summary: null, boardOnly: false, searchable: false },
      {
        id: "a3",
        fileName: "bids.pdf",
        description: "Bid tabulation from three vendors",
        summary: "Acme was lowest by $40K.",
        boardOnly: true,
        searchable: true,
      },
    ]);
  });

  it("includes private attachments, flagged board-only, with descriptions", () => {
    const item = JSON.parse(runBriefingTool(agenda, "get_agenda_item", '{"item":"3-A"}'));
    expect(item.attachments).toEqual([
      { file: "contract.pdf", searchable: true, description: "Signed Acme contract", summary: "Three-year term." },
      { file: "old.pdf", summary: "(no summary available; the document itself is in the board packet)" },
      {
        file: "bids.pdf",
        boardOnly: true,
        searchable: true,
        description: "Bid tabulation from three vendors",
        summary: "Acme was lowest by $40K.",
      },
    ]);
    const search = JSON.parse(runBriefingTool(agenda, "search_agenda", '{"query":"tabulation"}'));
    expect(search.matches).toEqual([{ item: "3-A", title: "Transportation Contract" }]);
  });

  it("includes the Private note and board summary as plain text", () => {
    const item = JSON.parse(runBriefingTool(agenda, "get_agenda_item", '{"item":"3-A"}'));
    expect(item.privateNote).toBe("Vendor was late twice last year.");
    expect(item.boardSummary).toBe("Renews busing for three years at $1.2M.");
    // An item with neither carries no empty fields for the model to read out.
    const rollCall = JSON.parse(runBriefingTool(agenda, "get_agenda_item", '{"item":"1-A"}'));
    expect("privateNote" in rollCall).toBe(false);
    expect("boardSummary" in rollCall).toBe(false);
    // Search reaches them too.
    const search = JSON.parse(runBriefingTool(agenda, "search_agenda", '{"query":"late"}'));
    expect(search.matches).toEqual([{ item: "3-A", title: "Transportation Contract" }]);
  });

  it("leaves the board summary out when this caller may not see it", () => {
    const hidden = buildBriefingAgenda(meeting, sections, items, attachments, {
      includeBoardSummary: false,
    });
    expect(hidden.sections[1].items[0].boardSummary).toBeNull();
    expect(hidden.sections[1].items[0].privateNote).toBe("Vendor was late twice last year.");
  });

  it("finds an item however the number is spoken", () => {
    expect(findAgendaItem(agenda, "3a")?.ref).toBe("3-A");
    expect(findAgendaItem(agenda, "item 3.A")?.ref).toBe("3-A");
    expect(findAgendaItem(agenda, "the transportation contract")?.ref).toBe("3-A");
    expect(findAgendaItem(agenda, "cafeteria")).toBeNull();
  });

  it("runs tools and survives bad model input", () => {
    const item = JSON.parse(runBriefingTool(agenda, "get_agenda_item", '{"item":"3-A"}'));
    expect(item.recommendedAction).toBe("Approve the contract.");
    const search = JSON.parse(runBriefingTool(agenda, "search_agenda", '{"query":"Acme"}'));
    expect(search.matches).toEqual([{ item: "3-A", title: "Transportation Contract" }]);
    expect(JSON.parse(runBriefingTool(agenda, "get_agenda_item", "{nope")).error).toBeTruthy();
    expect(JSON.parse(runBriefingTool(agenda, "delete_meeting", "{}")).error).toBeTruthy();
    expect(JSON.parse(runBriefingTool(agenda, END_CALL_TOOL, ""))).toEqual({ ok: true });
  });

  it("puts only the outline in the instructions, not item detail", () => {
    const instructions = buildBriefingInstructions({
      agenda,
      districtName: "Westside",
      callerFirstName: "Pat",
      today: "2026-10-01",
    });
    expect(instructions).toContain("3-A: Transportation Contract");
    expect(instructions).not.toContain("Acme Transit");
    expect(instructions).not.toContain("late twice");
    expect(instructions).toContain("Never tell them what other board members think");
    expect(instructions).toContain("prepare for the meeting");
  });

  it("tells the agent when the agenda is not published yet", () => {
    const base = { districtName: "Westside", callerFirstName: "Pat", today: "2026-10-01" };
    const published = buildBriefingInstructions({ ...base, agenda });
    expect(published).not.toContain("may change before it is published");
    const draft = buildBriefingInstructions({ ...base, agenda: { ...agenda, status: "DRAFT" } });
    expect(draft).toContain("still a draft and may change before it is published");
    const review = buildBriefingInstructions({ ...base, agenda: { ...agenda, status: "REVIEW" } });
    expect(review).toContain("not yet published and may change");
  });

  it("describes a past meeting as past, and says it has no outcomes", () => {
    const instructions = buildBriefingInstructions({
      agenda,
      districtName: "Westside",
      callerFirstName: "Pat",
      today: "2026-10-20",
    });
    expect(instructions).toContain("already took place");
    expect(instructions).toContain("not the minutes, votes, or what was said");
    expect(instructions).not.toContain("prepare for the meeting");
  });

  it("leaves the zero-retention flags out of the start frame", () => {
    // They are pinned on the client secret instead; the Gateway rejects them here.
    const config = buildBriefingSessionConfig({ instructions: "x", voice: null });
    expect("providerOptions" in config).toBe(false);
    expect("voice" in config).toBe(false);
  });
});
