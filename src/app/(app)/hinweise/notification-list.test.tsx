// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { changedHere } from "@/app/_ui/unread";
import type { Notification } from "@/lib/notifications";
import {
  markAllReadAction,
  markReadAction,
  markUnreadAction,
  removeAction,
} from "./actions";
import { checkPageReviewAction } from "@/app/_ui/page-review-actions";
import { toItem as withZone } from "./data";
import { byDay, dayLabel, NotificationList } from "./notification-list";

vi.mock("@/app/_ui/page-review-actions", () => ({
  checkPageReviewAction: vi.fn(),
}));
vi.mock("./actions", () => ({
  markAllReadAction: vi.fn(async () => true),
  markReadAction: vi.fn(async () => true),
  markUnreadAction: vi.fn(async () => true),
  removeAction: vi.fn(async () => true),
  restoreNotificationAction: vi.fn(async () => true),
  olderNotificationsAction: vi.fn(),
}));
vi.mock("@/app/_ui/watch-actions", () => ({}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/hinweise",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/lib/accounts/time-zone", () => ({}));

beforeAll(() => {
  HTMLElement.prototype.hidePopover ??= () => {};
  // The number of unread ones is asked for.
  vi.stubGlobal("fetch", async () => new Response(null, { status: 500 }));
});
afterEach(() => {
  cleanup();
  changedHere.clear();
});

const toItem = (item: Notification) => withZone(item, "Europe/Berlin");
const list = (items: ReturnType<typeof toItem>[]) => ({
  items,
  next: null,
  today: "2027-01-02",
});
const link = () => screen.getByRole("link", { name: /Dach|Plan/ });
const menuItem = (name: string) =>
  screen.getByRole("menuitem", { name, hidden: true });

const mention: Notification = {
  id: "n1",
  event: "mention",
  events: ["mention"],
  count: 1,
  actor: { type: "agent", tokenName: "Bot", account: { id: "a", name: "Ada" } },
  workspaceId: "w",
  projectId: "p",
  projectName: "Haus",
  teamspaceId: null,
  personalId: null,
  taskId: "t",
  taskTitle: "Dach",
  taskShortId: "WEB-1",
  pageId: null,
  pageTitle: null,
  baseEntryId: null,
  baseEntryName: null,
  baseTableId: null,
  baseId: null,
  baseName: null,
  commentId: "c",
  blockId: null,
  deadlines: null,
  inspection: null,
  workspace: null,
  domain: null,
  publicApp: null,
  workspaceAgent: null,
  apiToken: null,
  review: null,
  alert: null,
  chat: null,
  createdOn: "2027-01-01",
  createdAt: "2027-01-01T00:00:00.000Z",
  readAt: null,
};
const item = toItem(mention);
const bundle: Notification = {
  ...mention,
  id: "n2",
  event: "comment",
  events: ["status", "comment"],
  count: 21,
  commentId: null,
  deadlines: null,
};

describe("NotificationList", () => {
  it("says that there is nothing", () => {
    render(<NotificationList accountId="me" first={list([])} />);
    expect(screen.getByText(/Noch keine Hinweise/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Alle gelesen" })).toHaveProperty(
      "disabled",
      true,
    );
  });

  it("links to the comment and marks all up to the newest shown", async () => {
    render(<NotificationList accountId="me" first={list([item])} />);
    expect(link().getAttribute("href")).toBe(item.href);
    expect(link().textContent).toContain("Agent ‚Bot‘ für Ada");
    expect(link().textContent).toContain("ungelesen");
    expect(screen.getByRole("heading", { name: "Gestern" })).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Alle gelesen" }));
    });
    expect(markAllReadAction).toHaveBeenCalledWith("n1");
    expect(link().textContent).not.toContain("ungelesen");
  });

  it("tells of several events in one and marks it as read when opened", async () => {
    render(<NotificationList accountId="me" first={list([toItem(bundle)])} />);
    expect(link().textContent).toContain(
      "Status geändert, Neuer Kommentar (21 Ereignisse): „Dach“",
    );
    await act(async () => {
      fireEvent.click(link());
    });
    expect(markReadAction).toHaveBeenCalledWith("n2");
    expect(changedHere.get("n2")).toBe("read");
  });

  it("shows only the day without the right to know who and when", () => {
    const hidden = toItem({ ...bundle, actor: null, createdAt: null });
    expect(hidden).toMatchObject({ dateTime: "2027-01-01", clock: null });
    render(<NotificationList accountId="me" first={list([hidden])} />);
    expect(link().textContent).not.toContain("Ada");
  });

  it("shows only unread ones in that filter and removes one", async () => {
    render(
      <NotificationList
        accountId="me"
        unreadOnly
        first={list([item, { ...toItem(bundle), read: true }])}
      />,
    );
    expect(screen.queryByText(/21 Ereignisse/)).toBeNull();
    await act(async () => {
      fireEvent.click(menuItem("Entfernen"));
    });
    expect(removeAction).toHaveBeenCalledWith("n1");
    expect(screen.getByText(/Alles gelesen\./)).toBeTruthy();
  });

  it("marks one as read and as unread again", async () => {
    render(<NotificationList accountId="me" first={list([item])} />);
    await act(async () => {
      fireEvent.click(menuItem("Als gelesen markieren"));
    });
    expect(markReadAction).toHaveBeenCalledWith("n1");
    await act(async () => {
      fireEvent.click(menuItem("Als ungelesen markieren"));
    });
    expect(markUnreadAction).toHaveBeenCalledWith("n1");
    expect(link().textContent).toContain("ungelesen");
  });

  it("puts the days in order", () => {
    const days = byDay([
      { day: "2027-01-01", id: 1 },
      { day: "2027-01-02", id: 2 },
      { day: "2027-01-01", id: 3 },
    ]);
    expect(
      days.map(([day, items]) => [day, items.map(({ id }) => id)]),
    ).toEqual([
      ["2027-01-02", [2]],
      ["2027-01-01", [1, 3]],
    ]);
    expect(dayLabel("2027-01-02", "2027-01-02")).toBe("Heute");
    expect(dayLabel("2026-12-28", "2027-01-02")).toContain("2026");
  });

  it("leads to where somebody is mentioned in a description or on a page", () => {
    const inText = { ...mention, commentId: null };
    expect(toItem(inText)).toMatchObject({
      href: "/workspaces/w/projekte/p/aufgaben/t#beschreibung",
      text: "hat dich in „Dach“ erwähnt",
      readOnOpen: true,
    });
    const page = {
      ...inText,
      taskId: null,
      taskTitle: null,
      taskShortId: null,
      pageId: "x",
      pageTitle: "Plan",
      blockId: "abc",
      actor: null,
    };
    expect(toItem(page)).toMatchObject({
      href: "/workspaces/w/projekte/p/dokumentation/x#block-abc",
      text: "Du wurdest in „Plan“ erwähnt",
    });
  });

  it("leads to the project or the page", () => {
    const place = { ...bundle, taskId: null, taskTitle: null };
    expect(toItem(place)).toMatchObject({
      href: "/workspaces/w/projekte/p",
      text: "Aufgaben im Projekt „Haus“: Status geändert, Neuer Kommentar (21 Ereignisse)",
    });
    const page = {
      ...place,
      projectId: null,
      teamspaceId: "s",
      pageId: "x",
      pageTitle: "Plan",
    };
    expect(toItem(page)).toMatchObject({
      href: "/workspaces/w/wissen/s/seiten/x",
      text: expect.stringContaining("„Plan“"),
    });
  });
});

describe("a page that is due", () => {
  const due = {
    ...item,
    review: { pageId: "p1", dueOn: "2027-01-01", days: 30 },
  };
  const button = () => screen.queryByRole("button", { name: "Jetzt geprüft" });

  it("is checked with one click and counts as read then", async () => {
    vi.mocked(checkPageReviewAction).mockResolvedValue({
      status: "done",
      review: {
        version: 2,
        days: 30,
        dueOn: "2027-02-01",
        isDue: false,
        responsible: { id: "me", name: "Ada", hasAccess: true },
      },
    });
    render(<NotificationList accountId="me" first={list([due])} />);
    await act(async () => {
      fireEvent.click(button()!);
    });
    expect(checkPageReviewAction).toHaveBeenCalledWith({
      pageId: "p1",
      base: { dueOn: "2027-01-01" },
      dueOn: undefined,
    });
    expect(button()).toBeNull();
    expect(link().textContent).not.toContain("ungelesen");
  });

  it("asks for the next day after one that somebody named", async () => {
    render(
      <NotificationList
        accountId="me"
        first={list([{ ...due, review: { ...due.review, days: null } }])}
      />,
    );
    await act(async () => {
      fireEvent.click(button()!);
    });
    expect(
      screen.getByRole("button", { name: "Nie mehr prüfen", hidden: true }),
    ).toBeTruthy();
    expect(checkPageReviewAction).not.toHaveBeenCalled();
  });
});
