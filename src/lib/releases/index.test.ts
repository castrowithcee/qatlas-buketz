import { beforeEach, describe, expect, it, vi } from "vitest";
import { query } from "@/lib/db";
import { getInstanceSetting } from "@/lib/instance-settings";
import { requestRelease } from "@/lib/link-previews/fetcher-client";
import { checkForRelease, readNewRelease } from ".";

vi.mock("@/lib/db", () => ({ query: vi.fn() }));
vi.mock("@/lib/instance-settings", () => ({ getInstanceSetting: vi.fn() }));
vi.mock("@/lib/link-previews/fetcher-client", () => ({
  requestRelease: vi.fn(),
}));
vi.mock("@/lib/log", () => ({ log: vi.fn() }));

const rows = (...found: object[]) => ({ rows: found }) as never;

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getInstanceSetting).mockResolvedValue(true);
  vi.mocked(query).mockResolvedValue(rows({ claimed: true }));
  process.env.APP_VERSION = "1.0.0";
});

describe("the daily check", () => {
  it("asks nobody while turned off or when today is taken", async () => {
    vi.mocked(getInstanceSetting).mockResolvedValue(false);
    await checkForRelease();
    expect(query).not.toHaveBeenCalled();
    vi.mocked(getInstanceSetting).mockResolvedValue(true);
    vi.mocked(query).mockResolvedValue(rows({ claimed: false }));
    await checkForRelease();
    expect(requestRelease).not.toHaveBeenCalled();
  });

  it("stores what it read and nothing after a failure", async () => {
    vi.mocked(requestRelease).mockResolvedValue(null);
    await checkForRelease();
    expect(query).toHaveBeenCalledTimes(1);
    vi.mocked(requestRelease).mockResolvedValue({ tag: "v1.1.0", body: "" });
    await checkForRelease();
    expect(query).toHaveBeenLastCalledWith("SELECT app.store_release($1, $2)", [
      "1.1.0",
      "",
    ]);
  });
});

describe("the notice", () => {
  const stored = {
    version: "1.1.0",
    notes: "a\nb",
    checkedAt: new Date("2027-01-01T00:00:00Z"),
  };

  it("tells of a newer version alone, and of none while turned off", async () => {
    vi.mocked(query).mockResolvedValue(rows(stored));
    expect(await readNewRelease()).toEqual({
      version: "1.1.0",
      notes: ["a", "b"],
      checkedAt: "2027-01-01T00:00:00.000Z",
    });
    for (const running of ["1.1.0", "dev"]) {
      process.env.APP_VERSION = running;
      expect(await readNewRelease(), running).toBeNull();
    }
    process.env.APP_VERSION = "1.0.0";
    vi.mocked(getInstanceSetting).mockResolvedValue(false);
    expect(await readNewRelease()).toBeNull();
  });
});
