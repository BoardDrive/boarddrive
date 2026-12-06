import { describe, expect, it } from "vitest";
import {
  HOSTED_STORAGE_WARN_BYTES,
  HOSTED_STORAGE_WATCH_BYTES,
  hostedStorageLevel,
} from "./usage";

describe("hostedStorageLevel", () => {
  it("is ok below 5 GiB", () => {
    expect(hostedStorageLevel(0)).toBe("ok");
    expect(hostedStorageLevel(HOSTED_STORAGE_WARN_BYTES - 1)).toBe("ok");
  });

  it("warns from 5 GiB up to 20 GiB", () => {
    expect(hostedStorageLevel(HOSTED_STORAGE_WARN_BYTES)).toBe("warn");
    expect(hostedStorageLevel(HOSTED_STORAGE_WATCH_BYTES - 1)).toBe("warn");
  });

  it("watches at 20 GiB and above, without being a hard cap", () => {
    expect(hostedStorageLevel(HOSTED_STORAGE_WATCH_BYTES)).toBe("watch");
    expect(hostedStorageLevel(HOSTED_STORAGE_WATCH_BYTES * 2)).toBe("watch");
  });
});
