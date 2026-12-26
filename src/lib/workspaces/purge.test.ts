import { beforeEach, expect, it, vi } from "vitest";

// What the worker does around app.purge_workspace. What that deletes is covered by the integration tests.
let steps: Record<string, number> = {};
const query = vi.fn(async (text: string, values: unknown[] = []) => {
  if (text.includes("workspaces_to_purge")) {
    return { rows: Object.keys(steps).map((id) => ({ id })) };
  }
  if (!text.includes("app.purge_workspace(")) return { rows: [] };
  const id = values[0] as string;
  if (id === "broken") throw new Error("the database says no");
  return { rows: [{ more: --steps[id]! > 0 }] };
});
vi.mock("@/lib/db", () => ({ query }));
const { purgeWorkspaces } = await import("./purge");

const asked = (text: string) =>
  query.mock.calls.filter(([statement]) => statement.includes(text)).length;

beforeEach(() => {
  query.mockClear();
  steps = { first: 3, second: 2 };
});

it("goes on until nothing is left, and then has the files deleted", async () => {
  await purgeWorkspaces(() => false);
  expect(steps).toEqual({ first: 0, second: 0 });
  expect(query.mock.calls.at(-1)![1]).toEqual(["files.cleanup"]);
});

it("deletes the others when one cannot be deleted, and fails then", async () => {
  steps = { broken: 1, second: 2 };
  await expect(purgeWorkspaces(() => false)).rejects.toThrow(
    "the database says no",
  );
  expect(steps.second).toBe(0);
});

it("ends with the step at which the worker stops", async () => {
  await purgeWorkspaces(() => asked("app.purge_workspace(") >= 2);
  expect(steps).toEqual({ first: 1, second: 2 });
});

it("leaves the files alone without a workspace to delete", async () => {
  steps = {};
  await purgeWorkspaces(() => false);
  expect(query).toHaveBeenCalledOnce();
});
