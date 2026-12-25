import { expect, it, vi } from "vitest";
import { allPages } from "@/lib/export/json";

const ID = "00000000-0000-4000-8000-000000000001";
const run = (_actor: unknown, fn: (client: unknown) => unknown) =>
  fn({ query: async () => ({ rows: [{ entry: ID }] }) });
vi.mock("@/lib/db", () => ({
  withActingAccount: run,
  withSharedTransaction: run,
}));

const { withInspection } = await import("./access");
const { Copying } = await import("./copy");
const actor = { accountId: ID };
const table = { kind: "base_table" as const, id: ID };
/** The second page is not there any more. */
const endsMeanwhile = () =>
  Array.fromAsync(
    allPages(async (after: number | null) =>
      after === null ? { items: [1], next: 1 } : null,
    ),
  );

it("is not open any more when it ends while a list is read", async () => {
  expect(await withInspection(actor, ID, table, endsMeanwhile)).toEqual({
    status: "not_open",
  });
  await expect(
    new Copying(actor, ID, { kind: "base", id: ID }).read(table, endsMeanwhile),
  ).rejects.toMatchObject({ name: "Refused", status: "not_open" });
});

it("hides no other error", async () => {
  await expect(
    withInspection(actor, ID, table, async () => {
      throw new Error("kaputt");
    }),
  ).rejects.toThrow("kaputt");
});
