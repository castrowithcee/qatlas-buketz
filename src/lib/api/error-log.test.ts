import { describe, expect, it, vi } from "vitest";

const getStore = vi.fn();
vi.mock("next/dist/server/app-render/work-async-storage.external", () => ({
  workAsyncStorage: { getStore },
}));

const { routePattern } = await import("./error-log");

describe("routePattern", () => {
  it("writes the parameters of the route file in braces", () => {
    getStore.mockReturnValue({ route: "/api/v1/projects/[projectId]/tasks" });
    expect(routePattern()).toBe("/api/v1/projects/{projectId}/tasks");
    getStore.mockReturnValue({ route: "/api/v1/[[...path]]" });
    expect(routePattern()).toBe("/api/v1/{path}");
    getStore.mockReturnValue(undefined);
    expect(routePattern()).toBe("unknown");
  });
});
