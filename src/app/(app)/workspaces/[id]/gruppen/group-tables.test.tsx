// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { changeGroupLeadAction, removeGroupMemberAction } from "./actions";
import { GroupMemberTable, GroupTable } from "./group-tables";

vi.mock("./actions", () => ({
  addGroupMemberAction: vi.fn(),
  changeGroupAction: vi.fn(),
  changeGroupLeadAction: vi.fn(),
  createGroupAction: vi.fn(),
  deleteGroupAction: vi.fn(),
  removeGroupMemberAction: vi.fn(),
}));

// The test environment has no popovers.
HTMLElement.prototype.hidePopover ??= () => {};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const members = (canManage: boolean, lead: boolean) =>
  render(
    <GroupMemberTable
      workspaceId="w"
      groupId="g"
      accountId="a"
      canManage={canManage}
      members={[{ id: "u", name: "Ben", email: null, external: false, lead }]}
    />,
  );
const click = (role: "button" | "menuitem", name: string) =>
  act(async () =>
    fireEvent.click(screen.getByRole(role, { name, hidden: true })),
  );

it("gives the lead at once", async () => {
  members(true, false);
  await click("menuitem", "Leitung geben");
  const sent = vi.mocked(changeGroupLeadAction).mock.calls[0]![1];
  expect(sent.get("lead")).toBe("true");
});

it("asks before ending the lead", async () => {
  members(true, true);
  await click("menuitem", "Leitung beenden…");
  expect(changeGroupLeadAction).not.toHaveBeenCalled();
  await click("button", "Leitung beenden");
  const sent = vi.mocked(changeGroupLeadAction).mock.calls[0]![1];
  expect(sent.get("lead")).toBe("false");
});

it("asks before removing from the group", async () => {
  members(true, false);
  await click("menuitem", "Aus der Gruppe entfernen…");
  expect(removeGroupMemberAction).not.toHaveBeenCalled();
  await click("button", "Entfernen");
  expect(removeGroupMemberAction).toHaveBeenCalledTimes(1);
});

it("shows readers the tables without menus", () => {
  members(false, true);
  render(
    <GroupTable
      workspaceId="w"
      canManage={false}
      groups={[
        {
          id: "g",
          name: "Team",
          description: "",
          version: 1,
          leads: ["Ben"],
          members: 1,
          places: 2,
          href: "/g",
        },
      ]}
    />,
  );
  expect(screen.queryByRole("menuitem", { hidden: true })).toBeNull();
  expect(screen.getByRole("table", { name: "Gruppen" })).toBeTruthy();
});
