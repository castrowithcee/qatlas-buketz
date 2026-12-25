import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getDomainLink = vi.fn();
vi.mock("./domain-serving", () => ({ getDomainLink }));
vi.stubEnv("PUBLIC_URL", "https://buketz.example.org:8443");
vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
const { getKnownDomainLink, readForeignHost } =
  await import("./domain-request");

describe("the domain that a request asks for", () => {
  const of = (host?: string, forwarded?: string) =>
    readForeignHost(
      new Headers({
        ...(host !== undefined && { host }),
        ...(forwarded !== undefined && { "x-forwarded-host": forwarded }),
      }),
    );

  it("is none for the instance and for names from inside", () => {
    for (const host of [
      undefined,
      "",
      "buketz.example.org",
      "BUKETZ.example.org.:443",
      "app",
      "app:3000",
      "localhost.",
      "127.0.0.1:3000",
      "127.1",
      "203.0.113.7",
      "[2001:db8::1]:3000",
    ]) {
      expect(of(host), host).toBeNull();
      expect(of("app:3000", host), host).toBeNull();
    }
  });

  it("is every other name, as it is stored", () => {
    for (const [host, domain] of [
      ["Docs.Kunde.test.:8080", "docs.kunde.test"],
      ["größe.test", "xn--gre-6ka8i.test"],
      ["old.example.org", "old.example.org"],
      ["a.buketz.example.org", "a.buketz.example.org"],
    ] as const) {
      // A browser sends Punycode, and headers take nothing beyond Latin-1.
      expect(of(host), host).toBe(domain);
      expect(of("buketz.example.org", host), host).toBe(domain);
      expect(of(host, "buketz.example.org"), host).toBe(domain);
    }
  });

  it("is an impossible one for several names and what is none", () => {
    for (const [host, forwarded] of [
      ["a.test", "b.test"],
      ["app", "a.test, b.test"],
      ["*.test", undefined],
      ["a.test/x", undefined],
      [["buketz.example.org", "a.test"].join("@"), undefined],
      ["buketz.example.org:x", undefined],
      ["1.2.3.4.5", undefined],
      ["buketz.example.org", "a b.test"],
    ] as const) {
      expect(of(host, forwarded), `${host} ${forwarded}`).toBe("");
    }
  });
});

describe("the link of a domain", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["performance"] });
    getDomainLink.mockReset().mockResolvedValue(null);
  });
  afterEach(() => void vi.useRealTimers());

  it("is asked for once in a few seconds", async () => {
    const both = [getKnownDomainLink("a.test"), getKnownDomainLink("a.test")];
    expect(await Promise.all(both)).toEqual([null, null]);
    expect(getDomainLink).toHaveBeenCalledTimes(1);
    getDomainLink.mockResolvedValue("link");
    vi.advanceTimersByTime(5_001);
    expect(await getKnownDomainLink("a.test")).toBe("link");
  });

  it("is asked for again after an error", async () => {
    getDomainLink.mockRejectedValueOnce(new Error("away"));
    await expect(getKnownDomainLink("b.test")).rejects.toThrow("away");
    getDomainLink.mockResolvedValue("link");
    expect(await getKnownDomainLink("b.test")).toBe("link");
  });

  it("does not fill the memory", async () => {
    await getKnownDomainLink("first.test");
    for (let i = 0; i < 1_000; i++) await getKnownDomainLink(`${i}.test`);
    getDomainLink.mockClear();
    await getKnownDomainLink("999.test");
    expect(getDomainLink).not.toHaveBeenCalled();
    await getKnownDomainLink("first.test");
    expect(getDomainLink).toHaveBeenCalledTimes(1);
  });
});
