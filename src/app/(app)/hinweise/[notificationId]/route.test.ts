import { beforeEach, expect, it, vi } from "vitest";
import { GET } from "./route";

const { getNotification, markNotificationRead } = vi.hoisted(() => ({
  getNotification: vi.fn(),
  markNotificationRead: vi.fn(),
}));
vi.mock("@/lib/auth/access", () => ({
  getSessionActor: async () => ({ accountId: "a" }),
}));
vi.mock("@/lib/notifications", () => ({
  getNotification,
  markNotificationRead,
}));

const open = (headers: Record<string, string> = {}) =>
  GET(new Request("http://app.test/hinweise/n", { headers }), {
    params: Promise.resolve({ notificationId: "n" }),
  });
const item = {
  id: "n",
  workspaceId: "w",
  projectId: "p",
  taskId: "t",
  pageId: null,
  commentId: null,
};

beforeEach(() => {
  vi.resetAllMocks();
  getNotification.mockResolvedValue(item);
});

it("marks the notification as read and leads to its task", async () => {
  const response = await open();
  expect(response.status).toBe(303);
  expect(response.headers.get("location")).toBe(
    "/workspaces/w/projekte/p/aufgaben/t",
  );
  expect(markNotificationRead).toHaveBeenCalledWith({ accountId: "a" }, "n");
});

it("leads to a token, which belongs to no workspace", async () => {
  getNotification.mockResolvedValue({
    ...item,
    ...{ workspaceId: null, projectId: null, taskId: null },
    apiToken: {
      id: "k",
      name: "Laptop",
      expiresAt: "2027-01-05T15:00:00Z",
      workspaceAgent: null,
    },
  });
  expect((await open()).headers.get("location")).toBe("/konto/tokens#token-k");
  expect(markNotificationRead).toHaveBeenCalledWith({ accountId: "a" }, "n");
});

it("leaves a mention to its comment", async () => {
  getNotification.mockResolvedValue({ ...item, commentId: "c" });
  expect((await open()).headers.get("location")).toBe(
    "/workspaces/w/projekte/p/aufgaben/t?kommentar=c&hinweis=n",
  );
  expect(markNotificationRead).not.toHaveBeenCalled();
});

it("leaves a mention at an entry of a base to its comment as well", async () => {
  getNotification.mockResolvedValue({
    ...item,
    projectId: null,
    taskId: null,
    commentId: "c",
    baseEntryId: "e",
    baseTableId: "t",
    baseId: "b",
  });
  expect((await open()).headers.get("location")).toBe(
    "/workspaces/w/bases/b/tabellen/t?eintrag=e&kommentar=c&hinweis=n",
  );
  expect(markNotificationRead).not.toHaveBeenCalled();
});

it("leads to the list without a notification of the account", async () => {
  getNotification.mockResolvedValue(null);
  expect((await open()).headers.get("location")).toBe("/hinweise");
  expect(markNotificationRead).not.toHaveBeenCalled();
});

it("marks nothing for a page that is only loaded ahead", async () => {
  for (const [name, value] of [
    ["sec-purpose", "prefetch;prerender"],
    ["purpose", "prefetch"],
    ["next-router-prefetch", "1"],
  ] as const) {
    expect((await open({ [name]: value })).status).toBe(503);
  }
  expect(markNotificationRead).not.toHaveBeenCalled();
});
