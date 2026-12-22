// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { changeRoleAction } from "./actions";
import { ChangeRoleForm } from "./member-forms";

vi.mock("./actions", () => ({
  addMemberAction: vi.fn(),
  changeRoleAction: vi.fn(),
  removeMemberAction: vi.fn(),
}));

afterEach(cleanup);

it("shows the new role after the change", async () => {
  vi.mocked(changeRoleAction).mockResolvedValue({
    tone: "info",
    message: "Rolle geändert.",
  });
  const form = (roleId: string) => (
    <ChangeRoleForm
      workspaceId="w"
      userId="u"
      roleId={roleId}
      roles={[
        { id: "member", name: "Mitglied" },
        { id: "owner", name: "Owner" },
      ]}
    />
  );
  const { rerender } = render(form("member"));
  const select = () => screen.getByRole<HTMLSelectElement>("combobox");
  fireEvent.change(select(), { target: { value: "owner" } });
  await act(async () => fireEvent.click(screen.getByRole("button")));
  rerender(form("owner"));
  expect(screen.getByText("Rolle geändert.")).toBeTruthy();
  expect(select().value).toBe("owner");
});
