import { describe, expect, it } from "vitest";
import { accountListPath, readAccountQuery } from "./query";

const id = "00000000-0000-0000-0000-000000000001";

describe("the address of the account list", () => {
  it("keeps valid values", () => {
    const query = readAccountQuery({
      suche: " Anna ",
      status: "gesperrt",
      nach: id,
      name: "anna",
    });
    expect(query).toEqual({
      search: "Anna",
      status: "gesperrt",
      after: { id, name: "anna" },
    });
    expect(readAccountQuery(paramsOf(accountListPath(query)))).toEqual(query);
  });

  it("ignores invalid values", () => {
    for (const params of [
      { status: "toString", nach: "1", name: "a" },
      { status: ["aktiv", "gesperrt"], nach: id },
      { suche: "a\0", nach: id, name: "a\0" },
    ]) {
      expect(readAccountQuery(params)).toEqual({
        search: "",
        status: null,
        after: null,
      });
    }
  });
});

const paramsOf = (path: string) =>
  Object.fromEntries(new URL(path, "http://x").searchParams);
