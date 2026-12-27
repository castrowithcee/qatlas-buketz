import { describe, expect, it } from "vitest";
import { accountListPath, readAccountQuery, STATUS_PARAMS } from "./query";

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
      text: "Anna",
      status: "gesperrt",
      after: { id, name: "anna" },
    });
    expect(readAccountQuery(paramsOf(accountListPath(query)))).toEqual(query);
  });

  it("keeps the addresses with a status and knows the guests", () => {
    for (const status of ["aktiv", "gaeste", "gesperrt", "geloescht"]) {
      expect(readAccountQuery({ status }).status).toBe(status);
    }
    // No value of the list, so it shows everything, as it always did.
    expect(readAccountQuery({ status: "active" }).status).toBeNull();
  });

  it("lists the guests that are not locked, as the overview counts them", () => {
    expect(STATUS_PARAMS.gaeste).toEqual({ status: "active", guests: true });
  });

  it("ignores invalid values", () => {
    for (const params of [
      { status: "toString", nach: "1", name: "a" },
      { status: ["aktiv", "gesperrt"], nach: id },
      { suche: "a\0", nach: id, name: "a\0" },
    ]) {
      expect(readAccountQuery(params)).toEqual({
        text: "",
        status: null,
        after: null,
      });
    }
  });
});

const paramsOf = (path: string) =>
  Object.fromEntries(new URL(path, "http://x").searchParams);
