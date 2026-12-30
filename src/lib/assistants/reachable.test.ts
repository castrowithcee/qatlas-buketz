import { describe, expect, it, vi } from "vitest";
import { reachOf } from "./reachable";

const answering = (...addresses: string[]) =>
  vi.fn(async () => addresses.map((address) => ({ address })));
const reach = async (url: string, resolve = answering("93.184.215.14")) =>
  (await reachOf(new URL(url), resolve)).status;

describe("whether an assistant can get to the instance", () => {
  it.each([
    "http://qatlas-one.example",
    "https://qatlas-one.example:8443",
    "https://localhost",
    "https://qatlas-one.localhost",
    "https://qatlas-one",
    "https://qatlas-one.local",
    "https://qatlas-one.internal.",
    "https://qatlas-one.lan",
    "https://qatlas-one.home.arpa",
    "https://qatlas-one.test",
    "https://127.0.0.1",
    "https://192.168.1.5",
    "https://[::1]",
    "https://[fd00::1]",
  ])("is certainly not for %s, without looking anything up", async (url) => {
    const resolve = answering("93.184.215.14");
    expect(await reach(url, resolve)).toBe("no");
    expect(resolve).not.toHaveBeenCalled();
  });

  it("is for a public name or address", async () => {
    expect(await reach("https://qatlas-one.example")).toBe("yes");
    expect(await reach("https://qatlas-one.example:443")).toBe("yes");
    expect(await reach("https://93.184.215.14")).toBe("yes");
    expect(await reach("https://[2a00:1450::1]")).toBe("yes");
  });

  it("is doubtful for a name that leads only into private networks from here", async () => {
    const url = "https://qatlas-one.example";
    expect(await reach(url, answering("10.0.0.2", "fd00::2"))).toBe("doubtful");
    expect(await reach(url, answering("10.0.0.2", "93.184.215.14"))).toBe(
      "yes",
    );
  });

  it("says nothing when the name cannot be looked up in time", async () => {
    const url = "https://qatlas-one.example";
    expect(
      await reach(
        url,
        vi.fn(async () => Promise.reject(new Error())),
      ),
    ).toBe("yes");
    vi.useFakeTimers();
    const slow = reach(
      url,
      vi.fn(() => new Promise<never>(() => {})),
    );
    await vi.advanceTimersByTimeAsync(2000);
    expect(await slow).toBe("yes");
    vi.useRealTimers();
  });
});
