import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchLinkPreview } from "./job";

const enabled = vi.hoisted(() => ({ value: true }));
const deleted = vi.hoisted(() => ({ value: false }));
vi.mock("@/lib/instance-settings", () => ({
  getInstanceSetting: async () => enabled.value,
}));

const statements: { text: string; values?: unknown[] }[] = [];
vi.mock("@/lib/db", () => {
  const query = async (text: string, values?: unknown[]) => {
    statements.push({ text, values });
    return {
      rows: [{ url: "https://example.org/", deleted: deleted.value }],
      rowCount: 1,
    };
  };
  return {
    query,
    withTransaction: (fn: (client: unknown) => unknown) => fn({ query }),
  };
});
vi.mock("./fetcher-client", () => ({
  requestPreview: async () => ({ kind: "retry" }),
}));

const id = "00000000-0000-4000-8000-000000000000";
const given = () =>
  statements.filter(({ text }) => text.includes("SET pending = false"));

describe("fetchLinkPreview", () => {
  beforeEach(() => {
    statements.splice(0);
    enabled.value = true;
    deleted.value = false;
  });

  it("ends the load without asking the fetcher while turned off", async () => {
    enabled.value = false;
    // The mocked fetcher would ask for another attempt.
    await fetchLinkPreview({ id }, false);
    expect(given().map(({ values }) => values)).toEqual([[id, "disabled"]]);
  });

  it("asks for nothing of a deleted workspace", async () => {
    deleted.value = true;
    await fetchLinkPreview({ id }, false);
    expect(given().map(({ values }) => values)).toEqual([[id, "fetch-failed"]]);
  });

  it("leaves the preview loading while the job is tried again", async () => {
    await expect(fetchLinkPreview({ id }, false)).rejects.toThrow();
    expect(given()).toEqual([]);
  });

  it("ends the load after the last attempt", async () => {
    await expect(fetchLinkPreview({ id }, true)).rejects.toThrow();
    expect(given().map(({ values }) => values)).toEqual([[id, "fetch-failed"]]);
  });
});
