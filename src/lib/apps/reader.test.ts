import { describe, expect, it, vi } from "vitest";
import { readApp, WITHOUT_ACCOUNT, withReader } from "./reader";

const db = vi.hoisted(() => ({
  withActingAccount: vi.fn((_actor, fn) => fn("of an account")),
  readPublic: vi.fn((fn) => fn("of everybody")),
}));
vi.mock("@/lib/db", () => ({ withActingAccount: db.withActingAccount }));
vi.mock("@/lib/shares/public-access", () => ({ readPublic: db.readPublic }));

const call = (eyes: Parameters<typeof readApp>[3]) =>
  readApp("app.app_entries", ["$1", "$2"], ["app", "page"], eyes);

describe("reading an app", () => {
  it("asks the function that judges for whoever reads", () => {
    const values = ["app", "page"];
    expect(call(undefined)).toEqual({ call: "app.app_entries($1,$2)", values });
    expect(call(WITHOUT_ACCOUNT)).toEqual({
      call: "app.app_entries_public($1,$2)",
      values,
    });
    expect(call("somebody")).toEqual({
      call: "app.app_entries_as($1,$2,$3)",
      values: [...values, "somebody"],
    });
  });

  it("without an account never acts for one, also when a person is named", async () => {
    const seen = await withReader(
      WITHOUT_ACCOUNT,
      "somebody",
      async (client, eyes) => ({ client, eyes }),
    );
    expect(seen).toEqual({ client: "of everybody", eyes: WITHOUT_ACCOUNT });
    expect(db.withActingAccount).not.toHaveBeenCalled();
    const own = await withReader(
      { accountId: "me" },
      undefined,
      async (client, eyes) => ({ client, eyes }),
    );
    expect(own).toEqual({ client: "of an account", eyes: undefined });
  });
});
