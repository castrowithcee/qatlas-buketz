import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const findDomain = vi.fn();
vi.mock("./domain-serving", () => ({ findDomain }));
vi.stubEnv("PUBLIC_URL", "https://buketz.example.org:8443");
vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
const { readRequestDomain } = await import("./domain-request");

const of = (host?: string, forwarded?: string) =>
  readRequestDomain(
    new Headers({
      ...(host !== undefined && { host }),
      ...(forwarded !== undefined && { "x-forwarded-host": forwarded }),
    }),
  );
const served = async (name: string) => ({ name, link: `link of ${name}` });

describe("the domain that a request asks for", () => {
  beforeEach(() => void findDomain.mockReset());

  it("is never the instance, a name from inside or what is no name", async () => {
    findDomain.mockImplementation(served);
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
      "my_app.internal",
      "*.test",
      "a.test/x",
      ["buketz.example.org", "a.test"].join("@"),
      "a.test:x",
      "a b.test",
    ]) {
      expect(await of(host), host).toBeNull();
      expect(await of("app:3000", host), host).toBeNull();
    }
    expect(findDomain).not.toHaveBeenCalled();
  });

  it("is one that was confirmed, however it is written and in either header", async () => {
    findDomain.mockImplementation(async (name) =>
      name === "app.internal.test" ? null : served(name),
    );
    for (const [host, name] of [
      ["Docs.Kunde.test.:8080", "docs.kunde.test"],
      // A browser sends Punycode, and headers take nothing beyond Latin-1.
      ["größe.test", "xn--gre-6ka8i.test"],
    ] as const) {
      const domain = await served(name);
      expect(await of(host), host).toEqual(domain);
      expect(await of("buketz.example.org", host), host).toEqual(domain);
      expect(await of(host, "buketz.example.org"), host).toEqual(domain);
      expect(await of("app.internal.test", host), host).toEqual(domain);
      expect(await of(host, `app, ${host}`), host).toEqual(domain);
    }
  });

  it("is none for a name that never was one, and serves nothing for two", async () => {
    findDomain.mockImplementation(async (name) =>
      name.startsWith("fremd") ? null : served(name),
    );
    expect(await of("fremd.test")).toBeNull();
    expect(await of("fremd.test", "fremd2.test")).toBeNull();
    expect((await of("a.test", "b.test"))!.link).toBeNull();
  });

  it("asks for a few names at most", async () => {
    findDomain.mockResolvedValue(null);
    const many = Array.from({ length: 50 }, (_, i) => `viele${i}.test`);
    expect(await of("erste.test", many.join(","))).toBeNull();
    expect(findDomain).toHaveBeenCalledTimes(4);
    expect(findDomain).toHaveBeenCalledWith("erste.test");
  });
});

describe("what is known of a name", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["performance"] });
    findDomain.mockReset().mockResolvedValue(null);
  });
  afterEach(() => void vi.useRealTimers());

  it("is asked for once in a few seconds", async () => {
    expect(await Promise.all([of("c.test"), of("c.test")])).toEqual([
      null,
      null,
    ]);
    expect(findDomain).toHaveBeenCalledTimes(1);
    findDomain.mockImplementation(served);
    vi.advanceTimersByTime(5_001);
    expect(await of("c.test")).toEqual(await served("c.test"));
  });

  it("is asked for again after an error", async () => {
    findDomain.mockRejectedValueOnce(new Error("away"));
    await expect(of("d.test")).rejects.toThrow("away");
    findDomain.mockImplementation(served);
    expect(await of("d.test")).toEqual(await served("d.test"));
  });

  it("does not fill the memory", async () => {
    await of("first.test");
    for (let i = 0; i < 1_000; i++) await of(`n${i}.test`);
    findDomain.mockClear();
    await of("n999.test");
    expect(findDomain).not.toHaveBeenCalled();
    await of("first.test");
    expect(findDomain).toHaveBeenCalledTimes(1);
  });
});
