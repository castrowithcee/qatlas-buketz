// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { markAllReadAction } from "./actions";
import type { NotificationItem } from "./data";
import { NotificationList } from "./notification-list";

vi.mock("./actions", () => ({
  markAllReadAction: vi.fn(async () => true),
  olderNotificationsAction: vi.fn(),
}));

afterEach(cleanup);

const item: NotificationItem = {
  id: "n1",
  actor: { type: "agent", tokenName: "Bot", account: { id: "a", name: "Ada" } },
  taskTitle: "Dach",
  createdAt: "2027-01-01T00:00:00.000Z",
  time: "1.1.27",
  href: "/t?kommentar=c",
  read: false,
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
});
