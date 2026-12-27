import { describe, expect, it } from "vitest";
import { logQuery, readLogState } from "@/app/_ui/log/address";
import { LOG_FILTERS, logInput } from "./query";

const read = (query: string) => {
  const params = new URLSearchParams(query);
  return readLogState(
    Object.fromEntries(
      [...params.keys()].map((key) => [key, params.getAll(key)]),
    ),
    LOG_FILTERS,
  );
};
const person = "0b6a1c9e-3f0d-4a7e-9d55-1f6c2a8b4e10";

describe("the address of the log of the instance", () => {
  it("keeps the addresses with a kind and days", () => {
    const state = read("art=locked&von=2027-01-01&bis=2027-02-28");
    expect(logInput(state, "2027-03-01T12:00:00Z", "UTC")).toEqual({
      search: "",
      person: [],
      groups: [],
      actions: ["locked"],
      from: "2027-01-01",
      to: "2027-02-28",
    });
    expect(logQuery(state)).toBe("?art=locked&von=2027-01-01&bis=2027-02-28");
  });

  it("takes groups and people and ignores what is none", () => {
    const state = read(
      `art=settings&art=toString&person=${person}&person=abc&suche=netz`,
    );
    expect(logInput(state, "2027-03-01T12:00:00Z", "UTC")).toMatchObject({
      search: "netz",
      person: [person],
      groups: ["settings"],
      actions: [],
    });
  });
});
