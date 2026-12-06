/**
 * public/sw.js is a self-removing worker: the app no longer uses a service
 * worker, and this version takes the old one out of every browser that
 * re-checks /sw.js. Runs the real file in a sandbox with stubbed globals.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";

type Handler = (event: unknown) => void;

function loadWorker() {
  const handlers = new Map<string, Handler>();
  const deleted: string[] = [];
  let unregistered = false;
  let skipped = false;
  const self = {
    addEventListener: (type: string, fn: Handler) => handlers.set(type, fn),
    skipWaiting: () => {
      skipped = true;
      return Promise.resolve();
    },
    registration: {
      unregister: async () => {
        unregistered = true;
        return true;
      },
    },
  };
  const caches = {
    keys: async () => ["bd-boot-v5", "bd-attachments-v2"],
    delete: async (k: string) => {
      deleted.push(k);
      return true;
    },
  };
  const code = readFileSync(path.join(process.cwd(), "public/sw.js"), "utf8");
  vm.runInNewContext(code, { self, caches, Promise });
  return {
    handlers,
    deleted,
    unregistered: () => unregistered,
    skipped: () => skipped,
  };
}

describe("public/sw.js removes itself", () => {
  it("intercepts nothing: no fetch or message handler", () => {
    const { handlers } = loadWorker();
    expect(handlers.has("fetch")).toBe(false);
    expect(handlers.has("message")).toBe(false);
  });

  it("takes over at once, then deletes every cache and unregisters", async () => {
    const w = loadWorker();
    w.handlers.get("install")!({});
    expect(w.skipped()).toBe(true);

    let done: Promise<unknown> = Promise.resolve();
    w.handlers.get("activate")!({ waitUntil: (p: Promise<unknown>) => (done = p) });
    await done;
    expect(w.deleted.sort()).toEqual(["bd-attachments-v2", "bd-boot-v5"]);
    expect(w.unregistered()).toBe(true);
  });
});

describe("nothing in the app registers a service worker", () => {
  it("has no navigator.serviceWorker.register call under src/", async () => {
    const { execSync } = await import("node:child_process");
    const hits = execSync(
      "grep -rln --exclude='*.test.ts' 'serviceWorker.register(' src || true",
      { cwd: process.cwd(), encoding: "utf8" },
    ).trim();
    expect(hits).toBe("");
  });
});
