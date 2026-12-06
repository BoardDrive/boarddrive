import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The per-person call limits are counted from that person's recent
 * phone_calls rows. A burst of concurrent requests must not all read the same
 * rows and all dial. The fake database below has one real property of
 * Postgres that matters here: a transaction-scoped advisory lock serializes
 * transactions taking the same key until each commits.
 */
type Row = { id: string; kind: string; status: string; createdAt: Date; connectedAt: Date | null };
let rows: Row[] = [];
let nextId = 0;
const locks = new Map<string, Promise<void>>();

function fakeOps() {
  return {
    /** Takes the advisory lock; resolves to its release. */
    execute: async (): Promise<() => void> => {
      // Every lock in this test is the same person's key.
      const held = locks.get("k");
      let release!: () => void;
      const mine = new Promise<void>((r) => (release = r));
      locks.set("k", (held ?? Promise.resolve()).then(() => mine));
      if (held) await held;
      return release;
    },
    query: {
      phoneCalls: {
        findMany: async () => {
          // A real round trip: the snapshot is taken when the query runs and
          // arrives later, so sibling requests can interleave in between.
          const snapshot = rows.map((r) => ({ ...r }));
          await new Promise((r) => setTimeout(r, 5));
          return snapshot;
        },
      },
    },
    insert: () => ({
      values: (v: { kind: string; status: string }) => ({
        returning: async () => {
          const row = { id: `call-${++nextId}`, kind: v.kind, status: v.status, createdAt: new Date(), connectedAt: null };
          rows.push(row);
          return [{ id: row.id }];
        },
      }),
    }),
    update: () => ({ set: () => ({ where: async () => undefined }) }),
    // Only ever called to take back the row this request just reserved.
    delete: () => ({ where: async () => void rows.pop() }),
  };
}

const db = {
  ...fakeOps(),
  transaction: async <T>(fn: (tx: ReturnType<typeof fakeOps>) => Promise<T>): Promise<T> => {
    // Postgres releases a transaction-scoped lock at commit or rollback.
    let unlock: (() => void) | undefined;
    const tx = fakeOps();
    const execute = tx.execute;
    tx.execute = async () => (unlock = await execute());
    try {
      return await fn(tx);
    } finally {
      unlock?.();
    }
  },
};

const placeTwilioCall = vi.fn(async () => "CA-test");
let capacity: "ok" | "full" | "unreachable" = "ok";

vi.mock("@/lib/db/tenant-db", () => ({ getTenantDb: async () => db }));
vi.mock("./server", () => ({
  getTwilioConfig: async () => ({}),
  getBridgeConfig: async () => ({}),
  bridgeHasCapacity: async () => capacity,
}));
vi.mock("./twilio", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./twilio")>()),
  placeTwilioCall: () => placeTwilioCall(),
}));
vi.mock("./call-token", () => ({ signCallToken: () => "token" }));
vi.mock("@/lib/ai-quota", () => ({ consumeAiQuota: async () => ({ allowed: true, limit: 100 }) }));
vi.mock("@/lib/features-server", () => ({ featureEnabled: async () => true }));
vi.mock("@/lib/feature-allowlist", () => ({ featureEnabledForUser: async () => true }));
vi.mock("@/lib/settings", () => ({ getPlatformSetting: async () => null, getTenantSetting: async () => null }));

const { placeBriefingCall } = await import("./place-call");

const args = {
  tenantId: "t1",
  userId: "u1",
  meetingId: "m1",
  phone: "+15555550100",
  rememberPhone: false,
  origin: "https://example.test",
};

beforeEach(() => {
  rows = [];
  nextId = 0;
  locks.clear();
  capacity = "ok";
  placeTwilioCall.mockClear();
});

describe("placeCall per-person limits", () => {
  it("dials once when one person sends a burst of concurrent requests", async () => {
    const results = await Promise.all(Array.from({ length: 10 }, () => placeBriefingCall(args)));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok && r.status === 409)).toHaveLength(9);
    expect(placeTwilioCall).toHaveBeenCalledTimes(1);
  });

  it("does not count a request refused for bridge capacity", async () => {
    capacity = "full";
    const refused = await placeBriefingCall(args);
    expect(refused).toMatchObject({ ok: false, status: 503 });
    expect(rows).toHaveLength(0);
    expect(placeTwilioCall).not.toHaveBeenCalled();
  });
});
