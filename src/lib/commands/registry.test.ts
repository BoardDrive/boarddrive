import { describe, expect, it } from "vitest";
import { COMMANDS, commandsForRole, roleMayPropose } from "./registry";
import { COMMAND_IDS, isCommandId } from "./types";
import type { Role } from "@/lib/types";

/**
 * The registry is the panel's allow-list. These tests are about the two ways
 * it could quietly stop being one: a role gaining a command it should not have,
 * and a role that appears in no list falling through to "everything".
 */

describe("registry shape", () => {
  it("covers every declared command id exactly once", () => {
    expect(COMMANDS.map((c) => c.id).sort()).toEqual([...COMMAND_IDS].sort());
  });

  it("gives every command phrasings for the model to match on", () => {
    // These are what keep a request phrased in the district's words off
    // "unknown" — the same role `phrasings` plays in the help corpus.
    for (const command of COMMANDS) {
      expect(command.phrasings.length, command.id).toBeGreaterThanOrEqual(3);
    }
  });

  it("does not let two commands claim the same phrasing", () => {
    // A sentence that means two verbs means the registry is wrong, not the
    // model. Mirrors the uniqueness rule on HelpTopic phrasings.
    const seen = new Map<string, string>();
    for (const command of COMMANDS) {
      for (const phrasing of command.phrasings) {
        const key = phrasing.trim().toLowerCase();
        expect(seen.has(key), `${key} claimed by ${seen.get(key)} and ${command.id}`).toBe(
          false
        );
        seen.set(key, command.id);
      }
    }
  });

  it("gives every command a non-empty role list", () => {
    // An empty list would be harmless; a missing one would be a command nobody
    // can run, which is a silent feature outage rather than a visible error.
    for (const command of COMMANDS) {
      expect(command.roles.length, command.id).toBeGreaterThan(0);
    }
  });
});

describe("commandsForRole", () => {
  it("gives a superuser everything", () => {
    expect(commandsForRole("SUPERUSER")).toHaveLength(COMMANDS.length);
  });

  it("limits STAFF to adding items", () => {
    // Mirrors the routes: POST /api/meetings is SUPERUSER-only, while item
    // creation admits STAFF for public sections.
    expect(commandsForRole("STAFF").map((c) => c.id)).toEqual(["add_item"]);
  });

  it("gives read-only roles nothing", () => {
    for (const role of ["READER", "PUBLIC", "BOARD_MEMBER", "BOARD_PRESIDENT"] as Role[]) {
      expect(commandsForRole(role), role).toEqual([]);
    }
  });

  it("fails closed on an absent role", () => {
    expect(commandsForRole(null)).toEqual([]);
    expect(commandsForRole(undefined)).toEqual([]);
  });
});

describe("roleMayPropose", () => {
  it("refuses a command the role's list omits", () => {
    expect(roleMayPropose("STAFF", "create_meeting")).toBe(false);
    expect(roleMayPropose("STAFF", "add_section")).toBe(false);
    expect(roleMayPropose("STAFF", "add_item")).toBe(true);
  });

  it("refuses everything for a role with no entry", () => {
    for (const id of COMMAND_IDS) {
      expect(roleMayPropose("READER", id), id).toBe(false);
      expect(roleMayPropose(null, id), id).toBe(false);
    }
  });
});

describe("isCommandId", () => {
  it("accepts only the declared ids", () => {
    expect(isCommandId("add_item")).toBe(true);
    expect(isCommandId("delete_meeting")).toBe(false);
    expect(isCommandId("")).toBe(false);
    expect(isCommandId(null)).toBe(false);
    expect(isCommandId({ toString: () => "add_item" })).toBe(false);
  });
});
