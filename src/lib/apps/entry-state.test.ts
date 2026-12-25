import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { isStateOf, stateOf, type ToldValues } from "./entry-state";

let state: string;
beforeEach(() => {
  vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
  state = stateOf(place, "e", fields, values);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

const place = { appId: "a", pageId: "p", blockId: "b" };
const fields = ["amount", "kind", "tags", "empty"];
const option = (id: string, name = id) => ({ id, name, color: "red" });
const values: ToldValues = {
  amount: 10,
  kind: option("k1"),
  tags: [option("t1"), option("t2")],
};
const fits = (now: ToldValues, asked = fields) =>
  isStateOf(state, place, "e", asked, now);

it("fits as long as nobody changes what is asked for", () => {
  expect(fits(values)).toBe(true);
  expect(fits({ ...values, kind: option("k1", "Anders") })).toBe(true);
  for (const [field, value] of [
    ["amount", 11],
    ["amount", "10"],
    ["kind", option("k2")],
    ["tags", [option("t2"), option("t1")]],
    ["empty", "voll"],
  ] as const) {
    const now = { ...values, [field]: value } as ToldValues;
    expect(fits(now, [field]), field).toBe(false);
    expect(
      fits(
        now,
        fields.filter((id) => id !== field),
      ),
    ).toBe(true);
  }
});

it("is of one entry in one place, and tells nothing of a field that is not in it", () => {
  expect(isStateOf(state, place, "f", ["amount"], values)).toBe(false);
  for (const other of [{ appId: "x" }, { pageId: "x" }, { blockId: null }]) {
    expect(
      isStateOf(state, { ...place, ...other }, "e", ["amount"], values),
    ).toBe(false);
  }
  expect(fits(values, ["secret"])).toBe(false);
  expect(isStateOf("", place, "e", ["amount"], values)).toBe(false);
  expect(stateOf(place, "e", fields, { ...values, secret: "x" })).toBe(state);
});
