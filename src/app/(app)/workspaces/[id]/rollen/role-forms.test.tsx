// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Role } from "@/lib/roles";
import { changeRoleAction, deleteRoleAction } from "./actions";
import { DeleteRoleSheet, RoleForm } from "./role-forms";
import { toggled } from "./text";
import { selectOf } from "@/app/_ui/select-test";

vi.mock("./actions", () => ({
  changeRoleAction: vi.fn(),
  createRoleAction: vi.fn(),
  deleteRoleAction: vi.fn(),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const role = (change: Partial<Role> = {}): Role => ({
  id: "r",
  level: "place",
  name: "Prüfung",
  permissions: ["project.view"],
  predefined: false,
  usage: { members: 0, groups: 0, invitations: 0 },
  version: 1,
  canChange: true,
  ...change,
});
const click = (name: string) =>
  act(async () => fireEvent.click(screen.getByRole("button", { name })));
const box = (name: string) =>
  screen.getByRole<HTMLInputElement>("checkbox", { name });
const tick = (name: string) => act(async () => fireEvent.click(box(name)));
const form = (shown: Role) => (
  <RoleForm workspaceId="w" role={shown} grantable={["project.view"]} />
);

it("keeps the bundles of a role of a place valid", () => {
  expect(toggled(["project.view"], "project.edit", true)).toEqual([
    "project.view",
    "project.edit",
    "project.comment",
  ]);
  const all = toggled(["project.view"], "project.manage", true);
  expect(all).toHaveLength(5);
  expect(toggled(all, "project.comment", false)).toEqual([
    "project.view",
    "project.history",
  ]);
});

it("ticks what a permission includes and locks what is not held", async () => {
  render(
    <RoleForm
      workspaceId="w"
      role={role()}
      grantable={["project.view", "project.comment", "project.edit"]}
    />,
  );
  expect(box("Ansehen").disabled).toBe(true);
  expect(box("Verwalten").disabled).toBe(true);
  expect(
    screen.getAllByText("Dieses Recht hast du selbst nicht."),
  ).toHaveLength(2);
  await tick("Bearbeiten");
  expect(box("Kommentieren").checked).toBe(true);
});

it("names who is affected before a permission is taken", async () => {
  vi.mocked(changeRoleAction).mockResolvedValue({
    tone: "info",
    message: "Gespeichert.",
  });
  render(
    <RoleForm
      workspaceId="w"
      role={role({
        level: "workspace",
        permissions: ["groups.manage"],
        usage: { members: 2, groups: 0, invitations: 1 },
      })}
      grantable={["groups.manage"]}
    />,
  );
  await tick("Gruppen verwalten");
  await click("Speichern");
  expect(changeRoleAction).not.toHaveBeenCalled();
  expect(
    screen.getByText(/2 Personen, 1 offene Einladung/).textContent,
  ).toContain("Gruppen verwalten");
  await click("Rechte entziehen");
  const sent = vi.mocked(changeRoleAction).mock.calls[0]![1];
  expect(sent.getAll("permission")).toEqual([]);
});

it("keeps what was entered after a conflict and takes the new version", async () => {
  vi.mocked(changeRoleAction).mockResolvedValue({
    tone: "error",
    message: "Die Rolle wurde inzwischen geändert.",
    version: 2,
  });
  const { rerender, container } = render(form(role()));
  const name = () =>
    screen.getByRole<HTMLInputElement>("textbox", { name: "Name" });
  fireEvent.change(name(), { target: { value: "Neu" } });
  await click("Speichern");
  rerender(form(role({ name: "Anders", version: 2 })));
  expect(screen.getByRole("alert").textContent).toContain("inzwischen");
  expect(name().value).toBe("Neu");
  expect(
    container.querySelector<HTMLInputElement>('input[name="version"]')!.value,
  ).toBe("2");
});

it("changes nothing of a predefined role", () => {
  render(form(role({ predefined: true, canChange: false })));
  expect(screen.queryByRole("button", { name: "Speichern" })).toBeNull();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(box("Bearbeiten").disabled).toBe(true);
});

it("asks for a replacement of the same level that may be given", async () => {
  vi.mocked(deleteRoleAction).mockResolvedValue({
    tone: "error",
    message: "Diese Ersatzrolle darfst du nicht allen geben.",
  });
  const own = role({
    level: "workspace",
    permissions: [],
    usage: { members: 1, groups: 0, invitations: 2 },
  });
  const other = (id: string, change: Partial<Role>) =>
    role({ level: "workspace", permissions: [], id, name: id, ...change });
  render(
    <DeleteRoleSheet
      workspaceId="w"
      role={own}
      roles={[
        own,
        other("Gast", {}),
        other("Admin", { permissions: ["members.manage"] }),
        other("Leser", { level: "place" }),
      ]}
      grantable={[]}
      onClose={() => {}}
    />,
  );
  expect(screen.getByText(/1 Person, 2 offene Einladungen/)).toBeDefined();
  const select = selectOf(
    screen.getByRole("combobox", {
      name: "Ersatzrolle",
    }),
  );
  expect([...select.options].map((option) => option.text)).toEqual([
    "Bitte wählen",
    "Gast",
  ]);
  fireEvent.change(select, { target: { value: "Gast" } });
  await click("Löschen");
  const sent = vi.mocked(deleteRoleAction).mock.calls[0]![1];
  expect(sent.get("replacementId")).toBe("Gast");
  expect(screen.getByRole("alert").textContent).toContain("Ersatzrolle");
});
