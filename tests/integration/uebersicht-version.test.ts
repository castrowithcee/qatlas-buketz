import { randomUUID } from "node:crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { requestRelease } from "@/lib/link-previews/fetcher-client";
import { checkForRelease, readNewRelease } from "@/lib/releases";
import { compose, psql, startWorker } from "./stack";

// The daily check for a new version against the real database. The worker of the stack is stopped, so
// that it takes no turn, and the fetcher is replaced: nothing asks GitHub. Who sees the overview, which
// holds the notice, is tested in uebersicht-instanz.test.ts.
vi.mock("@/lib/db", async () => import("./psql-db"));
vi.mock("@/lib/link-previews/fetcher-client", () => ({
  requestRelease: vi.fn(),
}));

const fetched = vi.mocked(requestRelease);
const setting = "key = 'release_check.enabled'";
const enable = (enabled: boolean) =>
  psql(
    "postgres",
    `INSERT INTO app.instance_setting (key, value) VALUES ('release_check.enabled', '${enabled}')
      ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
  );
const nextDay = () =>
  psql(
    "postgres",
    "UPDATE app.release_check SET attempted_on = attempted_on - 1",
  );

beforeAll(() => {
  process.env.APP_VERSION = "1.0.0";
  compose(["stop", "worker"]);
});
beforeEach(() => {
  psql("postgres", `DELETE FROM app.instance_setting WHERE ${setting}`);
  psql(
    "postgres",
    `UPDATE app.release_check SET due_minute = 0, attempted_on = NULL, version = NULL, notes = NULL,
      checked_at = NULL`,
  );
  fetched.mockReset();
  fetched.mockResolvedValue({
    tag: "v1.1.0",
    body: "- New",
  });
});
afterAll(async () => {
  psql("postgres", `DELETE FROM app.instance_setting WHERE ${setting}`);
  // As taken for today, so that the worker asks nobody after this.
  psql(
    "postgres",
    `UPDATE app.release_check SET attempted_on = (now() AT TIME ZONE 'UTC')::date, version = NULL,
      notes = NULL, checked_at = NULL`,
  );
  await startWorker();
});

describe("the daily check for a new version", () => {
  it("asks at most once a day and keeps the answer through a failure", async () => {
    await checkForRelease();
    await checkForRelease();
    expect(fetched).toHaveBeenCalledTimes(1);
    expect(await readNewRelease()).toMatchObject({
      version: "1.1.0",
      notes: ["New"],
    });
    nextDay();
    fetched.mockResolvedValue(null);
    await checkForRelease();
    await checkForRelease();
    expect(fetched).toHaveBeenCalledTimes(2);
    expect(await readNewRelease()).toMatchObject({ version: "1.1.0" });
  });

  it("asks nothing and tells nothing while turned off, and asks the same day once on", async () => {
    enable(false);
    await checkForRelease();
    expect(fetched).not.toHaveBeenCalled();
    enable(true);
    await checkForRelease();
    expect(fetched).toHaveBeenCalledTimes(1);
    enable(false);
    expect(await readNewRelease()).toBeNull();
  });

  it("waits for the time of day of the instance", async () => {
    // In the last minute of the day in UTC none is left to wait for.
    const left = Number(
      psql(
        "postgres",
        "SELECT ceil(86400 - extract(epoch FROM (now() AT TIME ZONE 'UTC')::time))",
      ),
    );
    if (left <= 90) {
      await new Promise((resolve) => setTimeout(resolve, left * 1000));
    }
    psql(
      "postgres",
      `UPDATE app.release_check SET due_minute = LEAST(1439,
        extract(hour FROM now() AT TIME ZONE 'UTC') * 60 + extract(minute FROM now() AT TIME ZONE 'UTC') + 60)`,
    );
    await checkForRelease();
    expect(fetched).not.toHaveBeenCalled();
  });

  it("leaves writing to the worker alone", () => {
    expect(() =>
      psql("buketz_app", "UPDATE app.release_check SET version = '9.9.9'"),
    ).toThrow(/permission denied/);
    for (const call of [
      "app.claim_release_check()",
      "app.store_release('9.9.9', '')",
    ]) {
      expect(() =>
        psql(
          "buketz_app",
          `BEGIN; SELECT set_config('buketz.acting_account', '${randomUUID()}', true); SELECT ${call}; COMMIT;`,
        ),
      ).toThrow(/only the worker/);
    }
  });
});
