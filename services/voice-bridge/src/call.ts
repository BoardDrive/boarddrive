/**
 * One phone call: a Twilio Media Stream on one side, an AI Gateway realtime
 * session on the other.
 *
 * Lifecycle
 *   1. Twilio connects and sends `start` with the call token as a custom
 *      parameter. Nothing talks to the Gateway before this, which is what keeps
 *      the session's 30-second first-message window from being spent ringing.
 *   2. The app trades the token for a short-lived Gateway credential and the
 *      session config (single use — a replayed token gets a 409).
 *   3. The bridge opens the realtime socket, sends `session-update`, then asks
 *      for the opening line.
 *   4. Audio flows both ways; tool calls go to the app and back.
 *   5. It ends when the caller hangs up, the model calls end_call, the hard
 *      time limit hits, or either socket drops. Closing the Twilio socket ends
 *      the <Connect>, and with no TwiML after it Twilio hangs up.
 *
 * Nothing said on the call is logged or stored — not transcripts, not tool
 * arguments. Logs carry the stream SID, event types, tool names and timings
 * only — enough to tell a doubled reply from a barge-in after the fact.
 */
import WebSocket from "ws";
import { getGatewayRealtimeProtocols } from "@ai-sdk/gateway";
import {
  audioFormat,
  modelToPhone,
  phonePayloadMs,
  phoneToModel,
  type GatewayAudioMode,
} from "./audio";
import { fetchSession, runTool, type AppClientConfig, type SessionPayload } from "./app-client";
import { chooseAppUrl } from "./app-origins";
import { GREETING, HoldSound, PULSE_QUIET_MS } from "./hold-sound";

export interface CallOptions {
  /** The default app. */
  app: AppClientConfig;
  /** Other app origins a call may name (see app-origins.ts). The default is always allowed. */
  allowedAppOrigins?: ReadonlySet<string>;
  audioMode: GatewayAudioMode;
  onEnd: () => void;
  /** The recorded opening line (raw 8 kHz μ-law). Defaults to assets/greeting.ulaw; null plays none. */
  greeting?: Buffer | null;
  /**
   * How long a connection may stay silent before it is dropped. Twilio sends
   * `start` the moment a stream opens, so a socket that has said nothing after
   * this long is not a call — and it holds one of the bridge's few call slots
   * (and the app's /capacity answer) until it goes.
   */
  startTimeoutMs?: number;
}

type TwilioMessage =
  | { event: "connected" }
  | { event: "start"; start: { streamSid: string; customParameters?: Record<string, string> } }
  | { event: "media"; media: { payload: string } }
  | { event: "mark"; mark: { name: string } }
  | { event: "stop" }
  | { event: "dtmf" };

/** The normalized server events this bridge acts on (@ai-sdk/provider RealtimeModelV4ServerEvent). */
type GatewayEvent =
  | { type: "session-created" | "session-updated" }
  | { type: "response-created"; responseId: string }
  | { type: "response-done"; responseId: string; status?: string }
  | { type: "audio-delta"; itemId: string; delta: string }
  | { type: "audio-chunk"; delta: string }
  | { type: "speech-started" | "speech-stopped" }
  | { type: "function-call-arguments-done"; callId: string; name: string; arguments: string }
  | { type: "error"; message: string; code?: string }
  | { type: "session-closed"; reason: string }
  | { type: string };

const HANGUP_MARK = "hangup";
/** Default for CallOptions.startTimeoutMs. */
export const START_TIMEOUT_MS = 5_000;

/** Grace for the goodbye to finish playing before the line is dropped anyway. */
const HANGUP_GRACE_MS = 10_000;
/** Slack on the estimate of when the agent's audio finishes playing, so a pulse never clips its last syllable. */
const AUDIO_END_MARGIN_MS = 150;

/**
 * Appended to the session instructions when the recorded opening line has
 * played — for a briefing. Other call kinds send their own `greetingNote`.
 */
const GREETING_NOTE =
  "A recorded voice has already said hello and asked the caller to hold while you loaded the agenda. Do not say hello again or re-introduce yourself: open with their name and the meeting, then ask what they would like.";

/** Runtime shape check for the fields onTwilioMessage dereferences. */
export function isTwilioMessage(msg: unknown): msg is TwilioMessage {
  if (!msg || typeof msg !== "object") return false;
  const m = msg as Record<string, unknown>;
  const obj = (v: unknown) => !!v && typeof v === "object";
  switch (m.event) {
    case "start":
      return obj(m.start) && typeof (m.start as Record<string, unknown>).streamSid === "string";
    case "media":
      return obj(m.media) && typeof (m.media as Record<string, unknown>).payload === "string";
    case "mark":
      return obj(m.mark) && typeof (m.mark as Record<string, unknown>).name === "string";
    case "stop":
      return true;
    default:
      return false;
  }
}

export class Call {
  private streamSid: string | null = null;
  private token: string | null = null;
  /** The app this call talks to: the default, or the allowlisted one that placed it. */
  private app: AppClientConfig;
  private session: SessionPayload | null = null;
  private gateway: WebSocket | null = null;
  private ready = false;
  /** When Twilio's stream started; the timing log measures from here. */
  private startedAt = 0;
  private firstAudioLogged = false;
  private opened = false;
  private ended = false;
  /**
   * Where the model's reply stands. "requested" covers the round trip between
   * our response-create and the Gateway's response-created: treating that gap
   * as idle is what let two tool results each start a reply, and the caller
   * heard the same answer twice.
   */
  private response: "idle" | "requested" | "active" = "idle";
  private responseWanted = false;
  /** Tool calls sent to the app whose output has not come back yet. */
  private pendingTools = new Set<string>();
  /** Server VAD says the caller is talking; it will start the next reply itself. */
  private callerSpeaking = false;
  private hangupRequested = false;
  private timers: NodeJS.Timeout[] = [];

  // Hold sound: the recorded opening line, then a soft pulse whenever the agent
  // is busy and nobody is talking. See hold-sound.ts.
  private readonly hold: HoldSound;
  /** No agent audio yet: the session is still starting up. */
  private startupHold = true;
  /** The caller finished a turn, or we asked for a reply, and no agent audio has come yet. */
  private waitingForReply = false;
  /** When the agent's audio already sent to Twilio is expected to finish playing. */
  private modelAudioEndsAt = 0;
  /** Session instructions, including any note about the recorded opening line. */
  private instructions = "";
  private greetingPlayed = false;

  // Barge-in bookkeeping: how much of the current assistant item was sent to
  // Twilio, and how much Twilio has confirmed playing (via echoed marks).
  private currentItemId: string | null = null;
  private sentMs = 0;
  private playedMs = 0;
  private markSeq = 0;

  constructor(
    private readonly twilio: WebSocket,
    private readonly options: CallOptions
  ) {
    this.app = options.app;
    this.hold = new HoldSound({
      send: (audio) => this.sendTwilio({ event: "media", media: { payload: audio.toString("base64") } }),
      clear: () => this.sendTwilio({ event: "clear" }),
      busyUntil: () => this.modelAudioEndsAt + AUDIO_END_MARGIN_MS,
    });
    this.timers.push(
      setTimeout(() => {
        if (!this.streamSid) this.end("no start message");
      }, options.startTimeoutMs ?? START_TIMEOUT_MS)
    );
    twilio.on("message", (data) => this.onTwilioMessage(data));
    twilio.on("close", () => this.end("twilio closed"));
    twilio.on("error", (err) => {
      console.error("[voice-bridge] twilio socket error:", err.message);
      this.end("twilio error");
    });
  }

  private log(message: string) {
    console.log(`[voice-bridge] ${this.streamSid ?? "(no stream)"} ${message}`);
  }

  // ── Twilio side ───────────────────────────────────────────────────────────

  private onTwilioMessage(data: WebSocket.RawData) {
    let msg: TwilioMessage;
    try {
      msg = JSON.parse(data.toString()) as TwilioMessage;
    } catch {
      return;
    }
    // The socket is reachable without credentials, so a frame is untrusted
    // input: `null` or `{"event":"start"}` must not throw out of this listener
    // and take the process (and every live call) down.
    if (!isTwilioMessage(msg)) return;
    switch (msg.event) {
      case "start":
        this.startedAt = Date.now();
        this.streamSid = msg.start.streamSid;
        this.token = msg.start.customParameters?.token ?? null;
        this.chooseApp(msg.start.customParameters?.app);
        const greeting = this.options.greeting === undefined ? GREETING : this.options.greeting;
        if (greeting && this.token) {
          this.greetingPlayed = true;
          this.hold.playGreeting(greeting);
        }
        this.refreshHold();
        void this.connect();
        break;
      case "media":
        // Anything the caller says before the model is ready is dropped; the
        // model speaks first anyway.
        if (this.ready) {
          this.sendGateway({
            type: "input-audio-append",
            audio: phoneToModel(msg.media.payload, this.options.audioMode),
          });
        }
        break;
      case "mark":
        this.onMark(msg.mark.name);
        break;
      case "stop":
        this.end("caller hung up");
        break;
    }
  }

  private chooseApp(requested: string | undefined) {
    const allowed = this.options.allowedAppOrigins ?? new Set<string>();
    const { appUrl, rejected } = chooseAppUrl(requested, allowed, this.options.app.appUrl);
    this.app = { ...this.options.app, appUrl };
    if (rejected) this.log(`app ${rejected} is not on the allowlist, using the default`);
  }

  private sendTwilio(message: Record<string, unknown>) {
    if (this.twilio.readyState === WebSocket.OPEN && this.streamSid) {
      this.twilio.send(JSON.stringify({ ...message, streamSid: this.streamSid }));
    }
  }

  private onMark(name: string) {
    if (name === HANGUP_MARK) {
      this.end("goodbye played");
      return;
    }
    const [itemId, ms] = name.split("@");
    if (itemId === this.currentItemId) this.playedMs = Number(ms) || this.playedMs;
  }

  // ── Gateway side ──────────────────────────────────────────────────────────

  private async connect() {
    if (!this.token) {
      this.log("start without a token");
      this.end("no token");
      return;
    }
    try {
      this.session = await fetchSession(this.app, this.token);
    } catch (err) {
      this.log(`session refused: ${err instanceof Error ? err.message : err}`);
      this.end("session refused");
      return;
    }
    if (this.ended) return;
    this.log(`session fetched +${Date.now() - this.startedAt}ms`);

    const { url, token } = this.session.gateway;
    const ws = new WebSocket(url, getGatewayRealtimeProtocols(token));
    this.gateway = ws;
    ws.on("open", () => this.onGatewayOpen());
    ws.on("message", (data) => this.onGatewayMessage(data));
    ws.on("close", (code) => this.end(`gateway closed (${code})`));
    ws.on("error", (err) => {
      this.log(`gateway socket error: ${err.message}`);
      this.end("gateway error");
    });
  }

  private sendGateway(event: Record<string, unknown>) {
    if (this.gateway?.readyState === WebSocket.OPEN) {
      this.gateway.send(JSON.stringify(event));
    }
  }

  private onGatewayOpen() {
    const session = this.session!;
    const format = audioFormat(this.options.audioMode);
    const base = typeof session.session.instructions === "string" ? session.session.instructions : "";
    const note = typeof session.greetingNote === "string" && session.greetingNote ? session.greetingNote : GREETING_NOTE;
    this.instructions = this.greetingPlayed ? `${base}\n\n${note}` : base;
    this.sendGateway({
      type: "session-update",
      config: { ...session.session, instructions: this.instructions, inputAudioFormat: format, outputAudioFormat: format },
    });
    // Straight on to the opening line, without waiting for `session-updated`:
    // events on one socket are applied in order, so the config above is in
    // place before this response starts. Waiting for the acknowledgement —
    // with a 2-second fallback when it never came — sat in the silence
    // between the caller's "hello" and the agent's first word.
    this.start();
    this.timers.push(
      setTimeout(() => this.wrapUp(), session.wrapUpAfterSeconds * 1000),
      setTimeout(() => this.end("time limit"), session.hangUpAfterSeconds * 1000)
    );
    this.log(`connected to ${session.gateway.model} +${Date.now() - this.startedAt}ms`);
  }

  /**
   * Once the session config is in: start listening and let the model open.
   * The session instructions already say how to open the call.
   */
  private start() {
    if (this.opened || this.ended) return;
    this.opened = true;
    this.ready = true;
    this.respond("greeting");
  }

  /**
   * Ask for a spoken response now, or as soon as it is safe to.
   *
   * One reply per turn: not while one is requested or playing, not while any
   * tool from this turn is still out (the model looks up several items at once
   * and would otherwise answer on the first result, then again on the next),
   * and not while the caller is talking (server VAD replies when they stop,
   * with every tool output already in the conversation).
   *
   * Never with per-response `instructions`: on realtime APIs those replace the
   * session instructions for that turn, which would drop the content and
   * open-meetings rules exactly when the model is speaking.
   */
  private respond(reason: string) {
    if (this.response !== "idle" || this.pendingTools.size > 0) {
      this.responseWanted = true;
      return;
    }
    if (this.callerSpeaking) {
      this.responseWanted = false;
      return;
    }
    this.responseWanted = false;
    this.response = "requested";
    this.waitingForReply = true;
    this.log(`response requested (${reason})`);
    this.sendGateway({ type: "response-create" });
    this.refreshHold();
  }

  /**
   * Pulse while the agent is busy and nobody is talking: starting up, looking
   * something up, or composing a reply. Not while the caller is talking (their
   * turn), not while the agent speaks (HoldSound waits it out), and not after
   * the agent has finished and the ball is in the caller's court.
   */
  private refreshHold() {
    // Cut anything of ours still queued when the call is over or the caller
    // starts talking; otherwise just stop pulsing and let what is queued finish
    // (the agent's goodbye, say).
    if (this.ended || this.callerSpeaking) {
      this.hold.stop();
      return;
    }
    const busy = this.startupHold || this.waitingForReply || this.pendingTools.size > 0;
    if (busy && !this.hangupRequested) this.hold.start(this.startupHold ? 0 : PULSE_QUIET_MS);
    else this.hold.release();
  }

  /**
   * Near the time limit, append the wrap-up notice to the session
   * instructions. No forced response: the model works it into its next turn
   * instead of talking over the caller.
   */
  private wrapUp() {
    const session = this.session!;
    const format = audioFormat(this.options.audioMode);
    this.sendGateway({
      type: "session-update",
      config: {
        ...session.session,
        instructions: `${this.instructions}\n\nTIME NOTICE: ${session.wrapUpInstructions}`,
        inputAudioFormat: format,
        outputAudioFormat: format,
      },
    });
  }

  private onGatewayMessage(data: WebSocket.RawData) {
    let parsed: GatewayEvent | GatewayEvent[];
    try {
      parsed = JSON.parse(data.toString());
    } catch {
      return;
    }
    for (const event of Array.isArray(parsed) ? parsed : [parsed]) this.onGatewayEvent(event);
  }

  private onGatewayEvent(event: GatewayEvent) {
    switch (event.type) {
      case "session-updated":
        this.start();
        break;
      case "response-created":
        this.response = "active";
        this.log(`response ${(event as { responseId: string }).responseId} started`);
        break;
      case "response-done": {
        const e = event as { responseId: string; status?: string };
        this.response = "idle";
        this.startupHold = false;
        this.waitingForReply = false;
        this.refreshHold();
        this.log(`response ${e.responseId} done${e.status ? ` (${e.status})` : ""}`);
        if (this.hangupRequested) {
          // Twilio echoes this mark once everything queued before it has played.
          this.sendTwilio({ event: "mark", mark: { name: HANGUP_MARK } });
        } else if (this.responseWanted) {
          this.respond("queued");
        }
        break;
      }
      case "audio-delta":
      case "audio-chunk": {
        const e = event as { itemId?: string; delta: string };
        const payload = modelToPhone(e.delta, this.options.audioMode);
        if (!this.firstAudioLogged) {
          this.firstAudioLogged = true;
          this.log(`first audio +${Date.now() - this.startedAt}ms`);
        }
        if (e.itemId && e.itemId !== this.currentItemId) {
          this.currentItemId = e.itemId;
          this.sentMs = 0;
          this.playedMs = 0;
        }
        // First audio of the reply: the wait is over. A pulse of ours still
        // queued is cut; the greeting, if still playing, is not, and the
        // agent's audio plays behind it.
        this.startupHold = false;
        this.waitingForReply = false;
        this.hold.interrupt();
        this.sendTwilio({ event: "media", media: { payload } });
        const payloadMs = phonePayloadMs(payload);
        this.modelAudioEndsAt = Math.max(Date.now(), this.modelAudioEndsAt, this.hold.greetingEndsAt) + payloadMs;
        this.refreshHold();
        this.sentMs += payloadMs;
        if (this.currentItemId && ++this.markSeq % 5 === 0) {
          this.sendTwilio({
            event: "mark",
            mark: { name: `${this.currentItemId}@${Math.round(this.sentMs)}` },
          });
        }
        break;
      }
      case "speech-started":
        this.callerSpeaking = true;
        this.waitingForReply = false;
        this.onBargeIn();
        this.refreshHold();
        break;
      case "speech-stopped":
        // Server VAD starts the reply to what they said; a follow-up we had
        // queued would answer the same turn a second time.
        this.callerSpeaking = false;
        this.responseWanted = false;
        // Their turn is over; the reply is on its way. Pulse if it is slow.
        this.waitingForReply = true;
        this.refreshHold();
        break;
      case "function-call-arguments-done":
        void this.onFunctionCall(event as Extract<GatewayEvent, { type: "function-call-arguments-done" }>);
        break;
      case "error": {
        const e = event as { message: string; code?: string };
        this.log(`gateway error ${e.code ?? ""}: ${e.message}`);
        break;
      }
      case "session-closed":
        this.end("gateway session closed");
        break;
    }
  }

  /**
   * The caller started talking over the model. Drop whatever audio Twilio has
   * queued, and tell the model how much of its answer was actually heard so
   * its memory of the conversation matches the caller's.
   */
  private onBargeIn() {
    if (this.hangupRequested || !this.currentItemId || this.sentMs <= this.playedMs) return;
    this.log(`barge-in at ${Math.round(this.playedMs)}ms of ${Math.round(this.sentMs)}ms`);
    this.sendTwilio({ event: "clear" });
    this.modelAudioEndsAt = Date.now();
    this.sendGateway({
      type: "conversation-item-truncate",
      itemId: this.currentItemId,
      contentIndex: 0,
      audioEndMs: Math.round(this.playedMs),
    });
    this.sentMs = this.playedMs;
  }

  private async onFunctionCall(event: { callId: string; name: string; arguments: string }) {
    const session = this.session!;
    if (event.name === session.endCallTool) {
      this.hangupRequested = true;
      this.refreshHold();
      this.sendGateway({
        type: "conversation-item-create",
        item: { type: "function-call-output", callId: event.callId, name: event.name, output: '{"ok":true}' },
      });
      if (this.response === "idle") this.sendTwilio({ event: "mark", mark: { name: HANGUP_MARK } });
      this.timers.push(setTimeout(() => this.end("hangup grace elapsed"), HANGUP_GRACE_MS));
      return;
    }

    this.pendingTools.add(event.callId);
    this.refreshHold();
    const started = Date.now();
    // runTool never throws: a failed lookup comes back as an output to say.
    const output = await runTool(this.app, this.token!, event.name, event.arguments);
    this.pendingTools.delete(event.callId);
    if (this.ended) return;
    this.log(`tool ${event.name} ${Date.now() - started}ms (${this.pendingTools.size} still out)`);
    this.sendGateway({
      type: "conversation-item-create",
      item: { type: "function-call-output", callId: event.callId, name: event.name, output },
    });
    this.respond(`after ${event.name}`);
    this.refreshHold();
  }

  // ── Teardown ──────────────────────────────────────────────────────────────

  end(reason: string) {
    if (this.ended) return;
    this.ended = true;
    this.log(`ended: ${reason}`);
    for (const t of this.timers) clearTimeout(t);
    this.hold.stop();
    if (this.gateway && this.gateway.readyState <= WebSocket.OPEN) {
      this.sendGateway({ type: "session-close" });
      this.gateway.close();
    }
    if (this.twilio.readyState <= WebSocket.OPEN) this.twilio.close();
    this.options.onEnd();
  }
}
