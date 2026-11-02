import { afterEach, describe, expect, it, vi } from "vitest";
import { appVersion } from "./version";

describe("appVersion", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("returns APP_VERSION", () => {
    vi.stubEnv("APP_VERSION", "0.1.0");
    expect(appVersion()).toBe("0.1.0");
  });

  it("falls back to dev when unset or blank", () => {
    vi.stubEnv("APP_VERSION", "");
    expect(appVersion()).toBe("dev");
    vi.stubEnv("APP_VERSION", "  ");
    expect(appVersion()).toBe("dev");
  });
});
