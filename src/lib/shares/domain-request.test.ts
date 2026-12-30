import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getDomainLink = vi.fn();
const listDomainNames = vi.fn();
vi.mock("./domain-serving", () => ({ getDomainLink, listDomainNames }));
const log = vi.hoisted(() => vi.fn());
vi.mock("@/lib/log", () => ({ log, errorFields: () => ({}) }));
vi.stubEnv("PUBLIC_URL", "https://qatlas-one.example.org:8443");
vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));

let request: typeof import("./domain-request");
beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ["performance"] });
  getDomainLink.mockReset().mockResolvedValue(null);
  listDomainNames
    .mockReset()
    .mockResolvedValue(new Set(["docs.kunde.test", "xn--gre-6ka8i.test"]));
  request = await import("./domain-request");
});
afterEach(() => void vi.useRealTimers());

describe("the domain that a request asks for", () => {
  const of = (host?: string, forwarded?: string) =>
    request.readRequestDomain(
      new Headers({
        ...(host !== undefined && { host }),
        ...(forwarded !== undefined && { "x-forwarded-host": forwarded }),
      }),
    );

  it("is never the instance, a name from inside or what is no name", async () => {
    for (const host of [
      undefined,
      "",
      "qatlas-one.example.org",
      "QATLAS-ONE.example.org.:443",
      "app",
      "app:3000",
      "localhost.",
      "127.0.0.1:3000",
      "127.1",
      "203.0.113.7",
      "[2001:db8::1]:3000",
      "my_app.internal",
      "*.kunde.test",
      "docs.kunde.test/x",
      ["qatlas-one.example.org", "docs.kunde.test"].join("@"),
      "docs.kunde.test:x",
      "a docs.kunde.test",
    ]) {
      expect(await of(host), host).toBeNull();
      expect(await of("app:3000", host), host).toBeNull();
    }
    expect(listDomainNames).not.toHaveBeenCalled();
  });

  it("is one that was confirmed, however it is written and in either header", async () => {
    const many = Array.from({ length: 50 }, (_, i) => `fremd${i}.test`);
    for (const [host, domain] of [
      ["Docs.Kunde.test.:8080", "docs.kunde.test"],
      // A browser sends Punycode, and headers take nothing beyond Latin-1.
      ["größe.test", "xn--gre-6ka8i.test"],
    ] as const) {
      expect(await of(host), host).toBe(domain);
      expect(await of("qatlas-one.example.org", host), host).toBe(domain);
      expect(await of(host, "qatlas-one.example.org"), host).toBe(domain);
      expect(await of("qatlas-one.internal.test", host), host).toBe(domain);
      expect(await of("app", [...many, host].join(", ")), host).toBe(domain);
    }
    expect(await of("docs.kunde.test", "größe.test")).toBe("");
  });

  it("is none for a name that never was one, at no cost", async () => {
    for (let i = 0; i < 100; i++) {
      expect(await of(`fremd${i}.test`, `a${i}.test, b${i}.test`)).toBeNull();
    }
    expect(listDomainNames).toHaveBeenCalledTimes(1);
  });

  it("knows a new one after a few seconds", async () => {
    expect(await of("neu.test")).toBeNull();
    listDomainNames.mockResolvedValue(new Set(["neu.test"]));
    vi.advanceTimersByTime(5_001);
    expect(await Promise.all([of("neu.test"), of("neu.test")])).toEqual([
      "neu.test",
      "neu.test",
    ]);
    expect(listDomainNames).toHaveBeenCalledTimes(2);
  });

  it("goes by what was known last when there is no answer", async () => {
    listDomainNames.mockRejectedValueOnce(new Error("away"));
    await expect(of("docs.kunde.test")).rejects.toThrow("away");
    expect(await of("docs.kunde.test")).toBe("docs.kunde.test");
    listDomainNames.mockRejectedValue(new Error("away"));
    vi.advanceTimersByTime(5_001);
    expect(await of("docs.kunde.test")).toBe("docs.kunde.test");
    expect(await of("fremd.test")).toBeNull();
    expect(listDomainNames).toHaveBeenCalledTimes(3);
  });
});

describe("the link of a domain", () => {
  const link = (domain: string) => request.getKnownDomainLink(domain);

  it("is asked for once in a few seconds", async () => {
    expect(await Promise.all([link("a.test"), link("a.test")])).toEqual([
      null,
      null,
    ]);
    expect(getDomainLink).toHaveBeenCalledTimes(1);
    getDomainLink.mockResolvedValue("link");
    vi.advanceTimersByTime(5_001);
    expect(await link("a.test")).toBe("link");
  });

  it("is asked for again after an error", async () => {
    getDomainLink.mockRejectedValueOnce(new Error("away"));
    await expect(link("b.test")).rejects.toThrow("away");
    getDomainLink.mockResolvedValue("link");
    expect(await link("b.test")).toBe("link");
  });

  it("does not fill the memory", async () => {
    await link("first.test");
    for (let i = 0; i < 1_000; i++) await link(`${i}.test`);
    getDomainLink.mockClear();
    await link("999.test");
    expect(getDomainLink).not.toHaveBeenCalled();
    await link("first.test");
    expect(getDomainLink).toHaveBeenCalledTimes(1);
  });
});
