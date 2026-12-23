import { expect, it, vi } from "vitest";
import { knownDevice, rememberDevice } from "./known-device";

vi.stubEnv("BETTER_AUTH_SECRET", "s".repeat(40));

it("keeps one id per account, for the last ten accounts", () => {
  const first = rememberDevice(null, "Anna@example.org");
  const id = knownDevice(first, ` ${"anna@example.org".toUpperCase()} `);
  expect(id).toMatch(/^[\w-]{22}$/);
  expect(knownDevice(first, "ben@example.org")).toBeNull();
  const both = rememberDevice(first, "ben@example.org");
  expect(knownDevice(both, "anna@example.org")).toBe(id);
  expect(knownDevice(both, "ben@example.org")).not.toBe(id);
  const again = rememberDevice(both, "anna@example.org");
  expect(knownDevice(again, "anna@example.org")).toBe(id);
  const fresh = rememberDevice(both, "anna@example.org", { fresh: true });
  expect(knownDevice(fresh, "anna@example.org")).not.toBe(id);

  let value = first;
  for (let n = 0; n < 10; n++) value = rememberDevice(value, `${n}@b.test`);
  expect(value.split("~")).toHaveLength(10);
  expect(knownDevice(value, "anna@example.org")).toBeNull();
});

it("knows nobody without a value or with a wrong one", () => {
  for (const value of [null, undefined, false, "", "~", "a.b"] as const) {
    expect(knownDevice(value, "anna@example.org")).toBeNull();
  }
});
