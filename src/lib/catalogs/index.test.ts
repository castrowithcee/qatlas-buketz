import { expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";

const query = vi.fn();
vi.mock("@/lib/db", () => ({
  withActingAccount: (_actor: Actor, run: (client: object) => unknown) =>
    run({ query }),
}));
vi.mock("@/lib/permissions", () => ({
  clientWorkspaceAdministrationDenied: () => Promise.resolve(null),
}));

const { getWorkspaceCatalogs } = await import("./index");

const actor: Actor = { accountId: "a" };
const workspaceId = "3f0e8a52-6d0b-4c55-9a53-0d2a5f1f7c11";

it("reads the catalogs of a workspace", async () => {
  query.mockImplementation((text: string) =>
    Promise.resolve({
      rows: text.startsWith("SELECT name") ? [{ name: "Alpha" }] : [],
    }),
  );
  await expect(getWorkspaceCatalogs(actor, workspaceId)).resolves.toMatchObject(
    { workspaceName: "Alpha", denied: null },
  );
});

it("answers null when the workspace is gone after the access check", async () => {
  query.mockResolvedValue({ rows: [] });
  await expect(getWorkspaceCatalogs(actor, workspaceId)).resolves.toBeNull();
});
