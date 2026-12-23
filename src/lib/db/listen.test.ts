import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const clients: FakeClient[] = [];
let reachable = true;
class FakeClient extends EventEmitter {
  queries: string[] = [];
  constructor() {
    super();
    clients.push(this);
  }
  connect = async () => {
    if (!reachable) throw new Error("unreachable");
  };
  query = async (text: string) => void this.queries.push(text);
  end = vi.fn(async () => {});
  escapeIdentifier = (name: string) => `"${name}"`;
}
vi.mock("pg", () => ({ Client: FakeClient, Pool: class {} }));
const log = vi.fn();
vi.mock("@/lib/log", () => ({ log, errorFields: () => ({}) }));
const { listen } = await import("./listen");

beforeEach(() => {
  vi.useFakeTimers();
  for (const name of ["HOST", "NAME", "USER", "PASSWORD"]) {
    vi.stubEnv(`DB_${name}`, "x");
  }
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("listen", () => {
  it("reconnects until it is stopped and reports every connect", async () => {
    const on = { notify: vi.fn(), connect: vi.fn() };
    const stop = listen(["channel", "other"], on);
    await vi.advanceTimersByTimeAsync(0);
    expect(clients[0]!.queries).toEqual(['LISTEN "channel"; LISTEN "other"']);
    expect(on.connect).toHaveBeenCalledTimes(1);
    clients[0]!.emit("notification", { payload: "id", channel: "other" });
    expect(on.notify).toHaveBeenCalledWith("id", "other");

    reachable = false;
    clients[0]!.emit("error", new Error("lost"));
    clients[0]!.emit("end");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(on.connect).toHaveBeenCalledTimes(1);
    expect(clients.length).toBeGreaterThan(2);
    // Once per loss, not per attempt.
    expect(log).toHaveBeenCalledOnce();

    reachable = true;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(on.connect).toHaveBeenCalledTimes(2);

    stop();
    const count = clients.length;
    expect(clients.at(-1)!.end).toHaveBeenCalledOnce();
    clients.at(-1)!.emit("end");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(clients).toHaveLength(count);
  });
});
