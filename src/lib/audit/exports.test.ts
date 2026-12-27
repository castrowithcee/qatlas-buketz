import { beforeEach, expect, it, vi } from "vitest";

const query = vi.fn<(text: string, values: unknown[]) => Promise<unknown>>();
const withTransaction = vi.fn((fn: (client: object) => Promise<unknown>) =>
  fn({ query }),
);
vi.mock("@/lib/db", () => ({ withTransaction }));
const { auditExport } = await import("./exports");

const id = "0b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10";
const exported = { of: "base_archive", id } as const;
beforeEach(() => {
  query.mockReset().mockResolvedValue({ rows: [{ allowed: true }] });
});

it("asks for the account and the token in one transaction, which a read-only token does not close", async () => {
  await expect(
    auditExport({ accountId: id, tokenId: id }, exported),
  ).resolves.toBe(true);
  expect(withTransaction).toHaveBeenCalledOnce();
  expect(query.mock.calls).toEqual([
    [expect.any(String), ["buketz.acting_account", id]],
    [expect.any(String), ["buketz.acting_token", id]],
    ["SELECT app.audit_export($1, $2) AS allowed", ["base_archive", id]],
  ]);
});

it("tells that the actor may not", async () => {
  query.mockResolvedValue({ rows: [{ allowed: false }] });
  await expect(auditExport({ accountId: id }, exported)).resolves.toBe(false);
});

it("fails with the database", async () => {
  query.mockRejectedValue(new Error("gone"));
  await expect(auditExport({ accountId: id }, exported)).rejects.toThrow(
    "gone",
  );
});
