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

it("keeps the chosen group after a refused check", async () => {
  vi.mocked(preparePlaceGroupAction).mockResolvedValue({
    tone: "error",
    message: "Diese Gruppe gibt es hier nicht mehr.",
    enteredGroup: "g",
  });
  render(
    <AddPlaceGroupForms
      place={{ projectId: "p" }}
      roleLabel="Rolle der Gruppe"
      candidates={[{ id: "g", name: "Marketing" }]}
    />,
  );
  const select = screen.getByRole<HTMLSelectElement>("combobox");
  fireEvent.change(select, { target: { value: "g" } });
  await click("Prüfen");
  expect(screen.getByRole("alert")).toBeTruthy();
  expect(select.value).toBe("g");
});

it("keeps the chosen role after a refused addition, but not for the next group", async () => {
  vi.mocked(preparePlaceGroupAction).mockImplementation(async (_, sent) => ({
    tone: "confirm",
    message: "2 Personen erhalten Zugriff.",
    groupId: String(sent.get("groupId")),
    roles,
  }));
  vi.mocked(addPlaceGroupAction).mockResolvedValue({
    tone: "error",
    message: "Dafür fehlt dir die Berechtigung.",
    enteredRole: "editor",
  });
  render(
    <AddPlaceGroupForms
      place={{ projectId: "p" }}
      roleLabel="Rolle der Gruppe"
      candidates={[
        { id: "g", name: "Marketing" },
        { id: "h", name: "Vertrieb" },
      ]}
    />,
  );
  const select = (name: string) =>
    screen.getByRole<HTMLSelectElement>("combobox", { name });
  const check = async (value: string) => {
    fireEvent.change(select("Gruppe"), { target: { value } });
    await click("Prüfen");
  };
  await check("g");
  fireEvent.change(select("Rolle der Gruppe"), { target: { value: "editor" } });
  await click("Zugriff bestätigen");
  expect(select("Rolle der Gruppe").value).toBe("editor");
  await check("h");
  expect(select("Rolle der Gruppe").value).toBe("viewer");
});

it("keeps the chosen role after a conflict and the version its message names", async () => {
  vi.mocked(changePlaceGroupAction).mockResolvedValue({
    tone: "error",
    message: "Die Rolle der Gruppe wurde inzwischen geändert.",
    enteredRole: "editor",
    version: 2,
  });
  const form = (roleId: string, version: number) => (
    <PlaceGroupRoleForm
      place={{ teamspaceId: "t" }}
      group={{ id: "g", name: "Marketing", roleId, version }}
      roles={[...roles, { id: "manager", name: "Verwalter" }]}
    />
  );
  const { rerender, container } = render(form("viewer", 1));
  const select = () => screen.getByRole<HTMLSelectElement>("combobox");
  fireEvent.change(select(), { target: { value: "editor" } });
  await click(/Ändern/);
  rerender(form("manager", 2));
  expect(screen.getByRole("alert").textContent).toContain("inzwischen");
  expect(select().value).toBe("editor");
  const version = () =>
    container.querySelector<HTMLInputElement>('input[name="version"]')!.value;
  expect(version()).toBe("2");
  // Another change the message does not name still has to be a conflict.
  rerender(form("viewer", 3));
  fireEvent.change(select(), { target: { value: "manager" } });
  expect(version()).toBe("2");
});
