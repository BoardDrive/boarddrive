import { describe, expect, it, vi } from "vitest";
import { installSafeConsole, sanitizeLogArg, scrubNumbers, summarizeQueryError } from "./log-safe";

// What drizzle-orm 0.45 throws: the message itself carries the bound values.
function drizzleError(query: string, params: unknown[], cause?: unknown) {
  const e = new Error(`Failed query: ${query}\nparams: ${params}`) as Error & {
    query: string;
    params: unknown[];
    cause?: unknown;
  };
  e.name = "DrizzleQueryError";
  e.query = query;
  e.params = params;
  if (cause) e.cause = cause;
  return e;
}

const pgDuplicate = Object.assign(new Error('duplicate key value violates unique constraint "users_email_key"'), {
  code: "23505",
  severity: "ERROR",
  table: "users",
  constraint: "users_email_key",
  detail: "Key (email)=(ellery.marcus@example.org) already exists.",
});

describe("summarizeQueryError", () => {
  const err = drizzleError(
    'insert into "help_questions" ("question", "asked_by") values ($1, $2)',
    ["Why was Ellery Marcus suspended?", "jane@district.org"],
    pgDuplicate
  );

  it("keeps the SQL and the driver's diagnosis", () => {
    const s = summarizeQueryError(err);
    expect(s).toContain('insert into "help_questions"');
    expect(s).toContain("2 parameters withheld");
    expect(s).toContain("code=23505");
    expect(s).toContain("constraint=users_email_key");
    expect(s).toContain("table=users");
  });

  it("carries none of the values, from the params or from the driver's detail", () => {
    const s = summarizeQueryError(err);
    for (const secret of ["Ellery", "Marcus", "jane@district.org", "ellery.marcus@example.org", "suspended"]) {
      expect(s).not.toContain(secret);
    }
  });

  it("handles a query with no params and no cause", () => {
    expect(summarizeQueryError(drizzleError("select 1", []))).toContain("0 parameters withheld");
  });

  it("flattens a multi-line query to one line and caps its length", () => {
    const s = summarizeQueryError(drizzleError(`select\n  a,\n  b from ${"t".repeat(500)}`, []));
    expect(s).not.toContain("\n");
    expect(s.length).toBeLessThan(400);
  });
});

describe("sanitizeLogArg", () => {
  it("replaces only query errors", () => {
    const plain = new Error("something else broke");
    expect(sanitizeLogArg(plain)).toBe(plain);
    expect(sanitizeLogArg("text")).toBe("text");
    expect(sanitizeLogArg({ a: 1 })).toEqual({ a: 1 });
    expect(sanitizeLogArg(null)).toBeNull();
    expect(typeof sanitizeLogArg(drizzleError("select 1", []))).toBe("string");
  });

  it("does not mistake an Error that merely has a `query` field", () => {
    const e = Object.assign(new Error("x"), { query: "hello" }); // no `params`
    expect(sanitizeLogArg(e)).toBe(e);
  });
});

describe("installSafeConsole", () => {
  it("filters error and warn, passes everything else through, and installs once", () => {
    const calls: unknown[][] = [];
    const fake = { error: (...a: unknown[]) => void calls.push(["error", ...a]), warn: (...a: unknown[]) => void calls.push(["warn", ...a]) };
    installSafeConsole(fake as unknown as Console);
    installSafeConsole(fake as unknown as Console);

    const q = drizzleError('update "users" set "name" = $1', ["Priya Natarajan"]);
    fake.error("[/api/x] failed:", q, { id: 7 });
    fake.warn("note", "plain");

    expect(calls).toHaveLength(2); // one call each: a second install did not double-wrap
    expect(calls[0][0]).toBe("error");
    expect(calls[0][1]).toBe("[/api/x] failed:");
    expect(String(calls[0][2])).toContain("1 parameter withheld");
    expect(String(calls[0][2])).not.toContain("Priya");
    expect(calls[0][3]).toEqual({ id: 7 });
    expect(calls[1]).toEqual(["warn", "note", "plain"]);
  });

  it("works against the real console", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    installSafeConsole();
    console.error("x", drizzleError("select 1", ["secret"]));
    const printed = spy.mock.calls.flat().map(String).join(" ");
    expect(printed).not.toContain("secret");
    spy.mockRestore();
  });
});

describe("scrubNumbers", () => {
  it("masks phone-number-like runs and leaves the rest", () => {
    expect(scrubNumbers("The 'To' number +15551234567 is not a valid phone number")).toBe(
      "The 'To' number [number] is not a valid phone number"
    );
    expect(scrubNumbers("call (555) 123-4567 failed, code 21211")).toBe("call [number] failed, code 21211");
  });

  it("leaves short numbers such as error codes alone", () => {
    expect(scrubNumbers("Twilio error 21211 (status 400)")).toBe("Twilio error 21211 (status 400)");
  });
});
