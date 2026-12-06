import { describe, expect, it } from "vitest";
import {
  MCP_TOOLS,
  McpToolError,
  likePattern,
  matchesAfterRedaction,
  parseId,
  parseLimit,
  readableStatuses,
  shapePublicItem,
} from "./tools";
import { MCP_CONNECTOR_ROLES, canUseMcpConnector } from "@/lib/permissions";

describe("connector audience", () => {
  it("is the board and the admins who run the meeting, not staff or readers", () => {
    expect([...MCP_CONNECTOR_ROLES].sort()).toEqual(["ADMIN", "BOARD_MEMBER", "BOARD_PRESIDENT", "SUPERUSER"]);
    expect(canUseMcpConnector("STAFF")).toBe(false);
    expect(canUseMcpConnector("READER")).toBe(false);
    expect(canUseMcpConnector("PLATFORM_ADMIN")).toBe(false);
    expect(canUseMcpConnector(null)).toBe(false);
  });
});

describe("readableStatuses", () => {
  it("follows the app's own meeting gate", () => {
    expect(readableStatuses("BOARD_MEMBER", "PRESIDENT")).toEqual(["PUBLISHED"]);
    expect(readableStatuses("BOARD_MEMBER", "BOARD")).toEqual(["PUBLISHED", "REVIEW"]);
    expect(readableStatuses("BOARD_PRESIDENT", "PRESIDENT")).toEqual(["PUBLISHED", "REVIEW"]);
    expect(readableStatuses("SUPERUSER", "PRESIDENT")).toEqual(["PUBLISHED", "REVIEW", "DRAFT"]);
    expect(readableStatuses("ADMIN", "PRESIDENT")).toEqual(["PUBLISHED", "REVIEW", "DRAFT"]);
  });

  it("never gives a board role a draft, and never serves ARCHIVED", () => {
    for (const audience of ["PRESIDENT", "BOARD"] as const) {
      expect(readableStatuses("BOARD_MEMBER", audience)).not.toContain("DRAFT");
      expect(readableStatuses("BOARD_PRESIDENT", audience)).not.toContain("DRAFT");
      expect(readableStatuses("SUPERUSER", audience)).not.toContain("ARCHIVED");
    }
  });
});

describe("argument parsing", () => {
  it("bounds limit", () => {
    expect(parseLimit(undefined)).toBe(10);
    expect(parseLimit(3)).toBe(3);
    expect(parseLimit(500)).toBe(25);
    expect(() => parseLimit(0)).toThrow(McpToolError);
    expect(() => parseLimit("many")).toThrow(McpToolError);
  });

  it("accepts only UUIDs as ids", () => {
    expect(parseId("0F8B5F8E-1C2D-4E3F-9A0B-123456789ABC", "id")).toBe("0f8b5f8e-1c2d-4e3f-9a0b-123456789abc");
    expect(() => parseId("1; drop table", "id")).toThrow(McpToolError);
    expect(() => parseId(42, "id")).toThrow(McpToolError);
  });

  it("matches LIKE wildcards literally", () => {
    expect(likePattern("50%_off")).toBe("%50\\%\\_off%");
  });
});

describe("matchesAfterRedaction", () => {
  it("drops a hit whose matching words were redacted", () => {
    const results = [{ title: "Expulsion of [NAME]" }, { title: "Smith Field turf" }];
    expect(matchesAfterRedaction(results, "smith")).toEqual([{ title: "Smith Field turf" }]);
  });
});

describe("shapePublicItem", () => {
  it("carries only public fields and drops empty ones", () => {
    const out = shapePublicItem({
      id: "i1",
      meeting: { id: "m1", title: "Regular Meeting", date: "2026-10-20", status: "DRAFT" },
      section: "Action Items",
      title: "Bus contract",
      description: "",
      recommendedAction: "Approve",
      attachments: ["contract.pdf"],
    });
    expect(out).toEqual({
      id: "i1",
      title: "Bus contract",
      meeting: { id: "m1", title: "Regular Meeting", date: "2026-10-20", status: "DRAFT" },
      section: "Action Items",
      recommendedAction: "Approve",
      attachments: [{ name: "contract.pdf" }],
    });
  });
});

describe("MCP_TOOLS", () => {
  it("are all read-only and closed to unknown arguments", () => {
    for (const tool of MCP_TOOLS) {
      expect(tool.name).toMatch(/^(list|get|search)_/);
      expect(tool.inputSchema.additionalProperties).toBe(false);
    }
  });
});
