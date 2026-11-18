import { beforeEach, describe, expect, it, vi } from "vitest";

const ACCOUNT = "0b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10";
const calls: { text: string; values: unknown[] }[] = [];
let rows: unknown[] = [];
vi.mock("@/lib/db", () => ({
  withActingAccount: async (_actor: unknown, fn: (c: unknown) => unknown) =>
    fn({
      query: async (text: string, values: unknown[]) => {
        calls.push({ text, values });
        return { rows };
      },
    }),
}));
vi.mock("@/lib/auth/access", () => ({
  checkInstanceAdmin: vi.fn(),
  getSessionFor: vi.fn(),
}));

const { listWorkspacesPage } = await import("@/lib/workspaces");

const row = (n: number) => ({
  id: `00000000-0000-4000-8000-00000000000${n}`,
  name: `W${n}`,
  sortName: `w${n}`,
  canManageMembers: n === 1,
});

beforeEach(() => {
  calls.length = 0;
});

describe("listWorkspacesPage", () => {
  it("asks for one row more than the limit and returns the cursor only if there is one", async () => {
    rows = [row(1), row(2), row(3)];
    const page = await listWorkspacesPage(
      { accountId: ACCOUNT },
      { limit: 2, after: null },
    );
    expect(calls[0]!.values).toEqual([ACCOUNT, null, null, 3]);
    expect(page.items.map((w) => w.name)).toEqual(["W1", "W2"]);
    expect(page.items[0]).toEqual({
      id: row(1).id,
      name: "W1",
      canManageMembers: true,
    });
    expect(page.next).toEqual({ name: "w2", id: row(2).id });
  });

  it("has no cursor on the last page and passes the cursor on as the keyset start", async () => {
    rows = [row(3)];
    const page = await listWorkspacesPage(
      { accountId: ACCOUNT },
      { limit: 2, after: { name: "w2", id: row(2).id } },
    );
    expect(page.next).toBeNull();
    expect(calls[0]!.values).toEqual([ACCOUNT, "w2", row(2).id, 3]);
    expect(calls[0]!.text).toContain("workspace_member");
  });
});
