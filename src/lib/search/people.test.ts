import { expect, it, vi } from "vitest";
import type { SearchFilter } from "./index";
import { searchPeople } from "./people";

const asked = vi.hoisted(() => vi.fn(async () => ({ rows: [] })));
vi.mock("@/lib/db", () => ({
  withActingAccount: (_actor: unknown, fn: (client: object) => unknown) =>
    fn({ query: asked }),
}));

const id = "00000000-0000-4000-8000-000000000001";
const isAsked = async (text: string, filter: SearchFilter = {}) => {
  asked.mockClear();
  await searchPeople(
    { accountId: id },
    { text, filter, limit: 3, counts: true },
  );
  return asked.mock.calls.length > 0;
};

it("looks for people only with plain words and filters that mean something for them", async () => {
  expect(await isAsked("")).toBe(true);
  expect(await isAsked("Anna-Lena O’Brien")).toBe(true);
  expect(
    await isAsked("anna", { workspace: [id], place: [id], archived: false }),
  ).toBe(true);
  for (const text of [
    "!anna",
    "a | b",
    '"anna"',
    '"anna',
    "=anna",
    "contains:n",
    "?",
    "a".repeat(201),
  ]) {
    expect(await isAsked(text), text).toBe(false);
  }
  for (const filter of [
    { deleted: true },
    { archived: true },
    { shared: true },
    { person: [id] },
    { from: "2026-01-01" },
  ]) {
    expect(await isAsked("anna", filter), JSON.stringify(filter)).toBe(false);
  }
});
