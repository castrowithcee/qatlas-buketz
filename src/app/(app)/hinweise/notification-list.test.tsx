// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readHere } from "@/app/_ui/unread";
import type { Notification } from "@/lib/notifications";
import { markAllReadAction, markReadAction } from "./actions";
import { toItem } from "./data";
import { NotificationList } from "./notification-list";

vi.mock("./actions", () => ({
  markAllReadAction: vi.fn(async () => true),
  markReadAction: vi.fn(async () => true),
  olderNotificationsAction: vi.fn(),
}));

afterEach(cleanup);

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
  pageId: null,
  pageTitle: null,
  commentId: "c",
  blockId: null,
  deadlines: null,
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
    render(<NotificationList first={{ items: [], next: null }} />);
    expect(screen.getByText(/Noch keine Hinweise/)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("links to the comment and marks all up to the newest shown", async () => {
    render(<NotificationList first={{ items: [item], next: null }} />);
    const link = screen.getByRole("link");
    expect(link.getAttribute("href")).toBe(item.href);
    expect(link.textContent).toContain("Agent ‚Bot‘ für Ada");
    expect(screen.getByText("Ungelesen")).toBeTruthy();
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Alle als gelesen markieren" }),
      );
    });
    expect(markAllReadAction).toHaveBeenCalledWith("n1");
    expect(screen.queryByText("Ungelesen")).toBeNull();
  });

  it("tells of several events in one and marks it as read when opened", async () => {
    render(
      <NotificationList first={{ items: [toItem(bundle)], next: null }} />,
    );
    const link = screen.getByRole("link");
    expect(link.textContent).toContain(
      "Status geändert, Neuer Kommentar (21 Ereignisse): „Dach“",
    );
    await act(async () => {
      fireEvent.click(link);
    });
    expect(markReadAction).toHaveBeenCalledWith("n2");
    expect(readHere.has("n2")).toBe(true);
  });

  it("shows only the day without the right to know who and when", () => {
    const hidden = toItem({ ...bundle, actor: null, createdAt: null });
    expect(hidden).toMatchObject({ dateTime: "2027-01-01", time: "01.01.27" });
    render(<NotificationList first={{ items: [hidden], next: null }} />);
    expect(screen.getByRole("link").textContent).not.toContain("Ada");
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
