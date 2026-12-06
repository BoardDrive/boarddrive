import { describe, it, expect } from "vitest";
import { toDirectUri } from "./run-drizzle-migrations";

describe("toDirectUri", () => {
  it("strips -pooler from a Neon host so the lock keeps its session", () => {
    expect(toDirectUri("postgresql://u:p@ep-cool-1-pooler.us-east-2.aws.neon.tech/db?sslmode=require")).toBe(
      "postgresql://u:p@ep-cool-1.us-east-2.aws.neon.tech/db?sslmode=require"
    );
  });

  it("leaves a direct Neon host and non-Neon URIs alone", () => {
    const direct = "postgresql://u:p@ep-cool-1.us-east-2.aws.neon.tech/db?sslmode=require";
    expect(toDirectUri(direct)).toBe(direct);
    expect(toDirectUri("postgresql://u:p@localhost:5432/db")).toBe("postgresql://u:p@localhost:5432/db");
  });
});
