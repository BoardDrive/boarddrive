import { describe, expect, it } from "vitest";
import { normalizeServerUrl, serviceAuthorized } from "./config";

describe("normalizeServerUrl", () => {
  it("keeps the https origin", () => {
    expect(normalizeServerUrl("https://mcp.example.com/mcp")).toBe("https://mcp.example.com");
  });
  it("allows http only for localhost", () => {
    expect(normalizeServerUrl("http://localhost:8080")).toBe("http://localhost:8080");
    expect(normalizeServerUrl("http://mcp.example.com")).toBeNull();
  });
  it("refuses junk", () => {
    expect(normalizeServerUrl("")).toBeNull();
    expect(normalizeServerUrl("not a url")).toBeNull();
    expect(normalizeServerUrl("javascript:alert(1)")).toBeNull();
  });
});

describe("serviceAuthorized", () => {
  const req = (auth?: string) =>
    new Request("https://app.test/api/webhooks/mcp/tools", auth ? { headers: { authorization: auth } } : undefined);

  it("accepts the shared secret", () => {
    expect(serviceAuthorized(req("Bearer s3cret"), "s3cret")).toBe(true);
  });
  it("refuses anything else", () => {
    expect(serviceAuthorized(req(), "s3cret")).toBe(false);
    expect(serviceAuthorized(req("Bearer nope"), "s3cret")).toBe(false);
    expect(serviceAuthorized(req("s3cret"), "s3cret")).toBe(false);
    expect(serviceAuthorized(req("Bearer "), "s3cret")).toBe(false);
  });
});
