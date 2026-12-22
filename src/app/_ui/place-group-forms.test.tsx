// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  addPlaceGroupAction,
  changePlaceGroupAction,
  preparePlaceGroupAction,
} from "./place-group-actions";
import { AddPlaceGroupForms, PlaceGroupRoleForm } from "./place-group-forms";

vi.mock("./place-group-actions", () => ({
  preparePlaceGroupAction: vi.fn(),
  addPlaceGroupAction: vi.fn(),
  changePlaceGroupAction: vi.fn(),
  removePlaceGroupAction: vi.fn(),
}));

afterEach(cleanup);

const roles = [
  { id: "viewer", name: "Leser" },
  { id: "editor", name: "Bearbeiter" },
];
const click = (name: string | RegExp) =>
  act(async () => fireEvent.click(screen.getByRole("button", { name })));

it("asks for confirmation before a group gets access", async () => {
  vi.mocked(preparePlaceGroupAction).mockResolvedValue({
    tone: "confirm",
    message: "2 Personen erhalten Zugriff, davon 1 extern.",
    groupId: "g",
    roles,
  });
  vi.mocked(addPlaceGroupAction).mockResolvedValue({
    tone: "info",
    message: "Gruppe hinzugefügt.",
  });
  const forms = (candidates: { id: string; name: string }[]) => (
    <AddPlaceGroupForms
      place={{ projectId: "p" }}
      roleLabel="Rolle der Gruppe"
      candidates={candidates}
    />
  );
  const { rerender } = render(forms([{ id: "g", name: "Marketing" }]));
  fireEvent.change(screen.getByRole("combobox", { name: "Gruppe" }), {
    target: { value: "g" },
  });
  await click("Prüfen");
  expect(screen.getByText(/davon 1 extern/)).toBeTruthy();
  expect(addPlaceGroupAction).not.toHaveBeenCalled();
  await click("Zugriff bestätigen");
  const sent = vi.mocked(addPlaceGroupAction).mock.calls[0]![1];
  expect(Object.fromEntries(sent)).toEqual({
    projectId: "p",
    groupId: "g",
    roleId: "viewer",
  });
  // The group is no candidate any more.
  rerender(forms([]));
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.getByText("Gruppe hinzugefügt.")).toBeTruthy();
});

it("shows the stored role and version after a conflict", async () => {
  vi.mocked(changePlaceGroupAction).mockResolvedValue({
    tone: "error",
    message: "Die Rolle der Gruppe wurde inzwischen geändert.",
  });
  const form = (roleId: string, version: number) => (
    <PlaceGroupRoleForm
      place={{ teamspaceId: "t" }}
      group={{ id: "g", name: "Marketing", roleId, version }}
      roles={roles}
    />
  );
  const { rerender, container } = render(form("viewer", 1));
  const select = () => screen.getByRole<HTMLSelectElement>("combobox");
  fireEvent.change(select(), { target: { value: "editor" } });
  await click(/Ändern/);
  rerender(form("viewer", 2));
  expect(screen.getByRole("alert").textContent).toContain("inzwischen");
  expect(select().value).toBe("viewer");
  expect(
    container.querySelector<HTMLInputElement>('input[name="version"]')!.value,
  ).toBe("2");
});
