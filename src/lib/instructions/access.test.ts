import type { PoolClient } from "pg";
import { expect, it, vi } from "vitest";

const id = "0b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10";
vi.mock("@/lib/db", () => ({ withActingAccount: vi.fn() }));
const { changeDenied, versionsDenied } = await import("./access");

/** Allows everything that is asked, so that only the rules of the operations are left. */
const client = {
  query: async () => ({ rows: [{ allowed: true }] }),
} as unknown as PoolClient;
const agent = { accountId: id, tokenId: id };

it("lets no token write, whatever its account may do", async () => {
  for (const kind of ["workspace", "project", "agent"] as const) {
    const target = { kind, id };
    expect(await changeDenied(client, agent, target)).toBe("forbidden");
  }
});

it("shows a token the versions of a project alone", async () => {
  const denied = (kind: "workspace" | "project" | "agent") =>
    versionsDenied(client, agent, { kind, id });
  expect(await denied("workspace")).toBe("forbidden");
  expect(await denied("agent")).toBe("forbidden");
  expect(await denied("project")).toBeNull();
});

it("knows nothing by an id that is none", async () => {
  expect(
    await changeDenied(client, agent, { kind: "workspace", id: "x" }),
  ).toBe("not_found");
});
