// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { addMemberAction, changeRoleAction } from "./actions";
import { AddMemberForm, ChangeRoleForm } from "./member-forms";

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

const roles = [
  { id: "member", name: "Mitglied" },
  { id: "admin", name: "Admin" },
];
const select = () => screen.getByRole<HTMLSelectElement>("combobox");
const input = (name: RegExp) =>
  screen.getByRole<HTMLInputElement>("textbox", { name });

it("keeps the chosen role after a refusal", async () => {
  vi.mocked(changeRoleAction).mockResolvedValue({
    tone: "error",
    message: "Die letzte Person bleibt Mitglied.",
    enteredRole: "member",
  });
  render(
    <ChangeRoleForm workspaceId="w" userId="u" roleId="admin" roles={roles} />,
  );
  fireEvent.change(select(), { target: { value: "member" } });
  await act(async () => fireEvent.click(screen.getByRole("button")));
  expect(screen.getByRole("alert")).toBeTruthy();
  expect(select().value).toBe("member");
});

it("keeps what was entered for a new member after a refusal only", async () => {
  const entered = { email: "a@example.org", name: "Anna", roleId: "admin" };
  vi.mocked(addMemberAction).mockResolvedValueOnce({
    tone: "error",
    message: "Die Person ist schon Mitglied.",
    entered,
  });
  render(<AddMemberForm workspaceId="w" roles={roles} />);
  const shown = () => ({
    email: input(/E-Mail/).value,
    name: input(/Name/).value,
    roleId: select().value,
  });
  fireEvent.change(input(/E-Mail/), { target: { value: entered.email } });
  fireEvent.change(input(/Name/), { target: { value: entered.name } });
  fireEvent.change(select(), { target: { value: entered.roleId } });
  const send = () =>
    act(async () => fireEvent.click(screen.getByRole("button")));
  await send();
  expect(shown()).toEqual(entered);

  vi.mocked(addMemberAction).mockResolvedValueOnce({
    tone: "info",
    message: "Einladung verschickt.",
  });
  await send();
  const sent = vi.mocked(addMemberAction).mock.calls[1]![1];
  expect(Object.fromEntries(sent)).toEqual({ workspaceId: "w", ...entered });
  expect(shown()).toEqual({ email: "", name: "", roleId: "member" });
});
