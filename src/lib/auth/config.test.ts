import { describe, expect, it } from "vitest";
import { readAuthEnv } from "@/lib/auth/config";

const secret = "x".repeat(32);

describe("readAuthEnv", () => {
  it("reads the public origin and the secret", () => {
    const env = readAuthEnv({
      PUBLIC_URL: "https://buketz.example",
      BETTER_AUTH_SECRET: secret,
    });
    expect(env.publicUrl.origin).toBe("https://buketz.example");
    expect(env.secret).toBe(secret);
  });

  it("rejects a missing or malformed address", () => {
    expect(() => readAuthEnv({ BETTER_AUTH_SECRET: secret })).toThrow(
      "PUBLIC_URL",
    );
    expect(() =>
      readAuthEnv({ PUBLIC_URL: "buketz", BETTER_AUTH_SECRET: secret }),
    ).toThrow("PUBLIC_URL");
    expect(() =>
      readAuthEnv({
        PUBLIC_URL: "https://buketz.example/app",
        BETTER_AUTH_SECRET: secret,
      }),
    ).toThrow("path");
  });

  it("rejects a missing or short secret", () => {
    expect(() => readAuthEnv({ PUBLIC_URL: "http://localhost" })).toThrow(
      "BETTER_AUTH_SECRET",
    );
    expect(() =>
      readAuthEnv({
        PUBLIC_URL: "http://localhost",
        BETTER_AUTH_SECRET: "short",
      }),
    ).toThrow("32");
  });
});
