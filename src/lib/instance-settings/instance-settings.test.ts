import { beforeEach, describe, expect, it, vi } from "vitest";
import { query, withActingAccount } from "@/lib/db";
import {
  changeInstanceSetting,
  getInstanceSetting,
  readInstanceSetting,
} from "./index";

vi.mock("@/lib/db", () => ({ query: vi.fn(), withActingAccount: vi.fn() }));

const KEY = "webhooks.allowed_networks";
const actor = { accountId: "00000000-0000-4000-8000-000000000001" };
const stored = (...rows: object[]) =>
  vi.mocked(query).mockResolvedValue({ rows } as never);

beforeEach(() => vi.resetAllMocks());

describe("a setting of the instance", () => {
  it("counts as preset without a row or with a value that does not fit", async () => {
    stored();
    expect(await readInstanceSetting(KEY)).toEqual({
      value: [],
      version: null,
    });
    for (const value of ["10.0.0.0/8", ["0.0.0.0/0"], { net: 1 }]) {
      stored({ value, version: "v" });
      expect(await getInstanceSetting(KEY)).toEqual([]);
    }
    stored({ value: ["10.0.0.0/8"], version: "v" });
    expect(await getInstanceSetting(KEY)).toEqual(["10.0.0.0/8"]);
  });

  it("never takes a limit of the trash that does not fit for a short one", async () => {
    for (const value of [0, -1, 1.5, "365", null, 36_501]) {
      stored({ value, version: "v" });
      expect(await getInstanceSetting("trash.max_days")).toBe("unlimited");
    }
    stored({ value: 365, version: "v" });
    expect(await getInstanceSetting("trash.max_days")).toBe(365);
  });

  it("limits the streams as preset when a number does not fit", async () => {
    const preset = { account: 30, token: 10 };
    for (const value of [{ account: 0, token: 10 }, { account: 30 }, 5]) {
      stored({ value, version: "v" });
      expect(await getInstanceSetting("sync.stream_limits")).toEqual(preset);
    }
    stored({ value: { account: 5, token: 1 }, version: "v" });
    expect(await getInstanceSetting("sync.stream_limits")).toEqual({
      account: 5,
      token: 1,
    });
  });

  it("counts with the preset limits when one of them does not fit", async () => {
    const preset = {
      requests: 600,
      changes: 6000,
      concurrent: 50,
      search: 120,
      exports: 30,
      appRequests: 1200,
    };
    for (const value of [
      { ...preset, requests: 1 },
      { ...preset, concurrent: 1001 },
      { requests: 700 },
      { ...preset, perHour: 1 },
    ]) {
      stored({ value, version: "v" });
      expect(await getInstanceSetting("api.limits")).toEqual(preset);
    }
    stored({ value: { ...preset, search: 10 }, version: "v" });
    expect(await getInstanceSetting("api.limits")).toEqual({
      ...preset,
      search: 10,
    });
  });

  it("is checked before it is stored, and stored normalized", async () => {
    expect(
      await changeInstanceSetting(actor, KEY, ["nein"], null),
    ).toMatchObject({ status: "invalid" });
    expect(withActingAccount).not.toHaveBeenCalled();

    const sql = vi.fn().mockResolvedValue({
      rows: [{ result: { status: "changed" } }],
    });
    vi.mocked(withActingAccount).mockImplementation((_actor, run) =>
      run({ query: sql } as never),
    );
    expect(
      await changeInstanceSetting(actor, KEY, ["10.1.2.3/8", ""], "v"),
    ).toEqual({ status: "changed" });
    // The first call tells the log what counted without a stored value.
    expect(sql.mock.calls.map(([, values]) => values)).toEqual([
      ["[]"],
      [KEY, '["10.0.0.0/8"]', "v", null],
    ]);

    vi.mocked(withActingAccount).mockRejectedValue({ code: "42501" });
    expect(await changeInstanceSetting(actor, KEY, [], null)).toEqual({
      status: "forbidden",
    });
  });
});
