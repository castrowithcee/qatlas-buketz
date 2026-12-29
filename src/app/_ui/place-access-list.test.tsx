// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlaceGroup } from "@/lib/groups";
import type { PlaceMember } from "@/lib/places";
import {
  addAccessAction,
  removeAccessAction,
  saveRoleAction,
} from "./place-access-actions";
import { finderOf, pickPerson, WithPeople } from "./people-test";
import { AccessList, AddAccess, AddAgent } from "./place-access-list";
import { groupEntry, memberEntry, responsibleText } from "./place-access-text";
import { dropUnsent } from "./use-save";
import { selectOf } from "@/app/_ui/select-test";

vi.mock("./place-access-actions", () => ({
  addAccessAction: vi.fn(),
  removeAccessAction: vi.fn(),
  saveRoleAction: vi.fn(),
}));

const place = { kind: "project" as const, id: "p" };
const roles = [
  { id: "viewer", name: "Leser", permissions: ["project.view"] },
  {
    id: "editor",
    name: "Bearbeiter",
    permissions: ["project.view", "project.edit"],
  },
  {
    id: "manager",
    name: "Verwalter",
    permissions: ["project.view", "project.edit", "project.manage"],
  },
];
const nameOf = (id: string) => roles.find((role) => role.id === id)!.name;
const member = (
  userId: string,
  ownRoleId: string | null,
  group?: string,
): PlaceMember => ({
  userId,
  name: userId,
  email: null,
  roleId: ownRoleId ?? "editor",
  roleName: nameOf(ownRoleId ?? "editor"),
  ownRoleId,
  groups: group
    ? [
        {
          id: "g",
          name: group,
          roleId: "editor",
          roleName: "Bearbeiter",
          leads: userId === "Cleo",
        },
      ]
    : [],
  external: false,
  agent: false,
});
const team: PlaceGroup = {
  id: "g",
  name: "Team",
  memberCount: 3,
  roleId: "editor",
  roleName: "Bearbeiter",
  responsible: true,
  version: 7,
};

const show = (canManage: boolean) =>
  render(
    <AccessList
      accountId="a"
      place={place}
      readAt={1}
      canManage={canManage}
      entries={[
        groupEntry("project", team, roles),
        ...[
          member("Anna", "manager"),
          member("Ben", "viewer", "Team"),
          member("Cleo", null, "Team"),
        ].map((one) => memberEntry("project", one, roles, "Anna")),
      ]}
    />,
  );
const role = (name: string) =>
  selectOf(screen.getByLabelText(`Rolle von ${name}`));
const choose = (name: string, value: string) =>
  act(async () => fireEvent.change(role(name), { target: { value } }));
const press = (name: string) =>
  act(async () => fireEvent.click(screen.getByRole("button", { name })));
const saving = vi.mocked(saveRoleAction);

beforeEach(() => {
  saving.mockReset();
  saving.mockImplementation(async (_, form) => ({
    status: "saved",
    value: String(form.get("roleId")),
    version: 2,
  }));
});
afterEach(() => {
  cleanup();
  dropUnsent();
});

describe("the list of who has access", () => {
  it("shows groups and people with where their role comes from, and changes nothing for a reader", () => {
    show(false);
    const rows = screen.getAllByRole("listitem").map((row) => row.textContent);
    expect(rows[0]).toContain("3 Personen");
    expect(rows[0]).toContain("Verantwortlich");
    expect(rows[1]).toContain("Das bist du");
    expect(rows[2]).toContain("Über Gruppe „Team“: Bearbeiter");
    expect(rows[2]).toContain("Insgesamt gilt: Leser");
    expect(rows[3]).toContain("Leitet die verantwortliche Gruppe");
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("offers controls for a role of its own only", () => {
    show(true);
    expect(screen.getAllByRole("combobox")).toHaveLength(3);
    expect(screen.queryByLabelText("Rolle von Cleo")).toBeNull();
  });

  it("saves a stronger role at once and asks before a weaker one", async () => {
    show(true);
    await choose("Ben", "editor");
    expect(Object.fromEntries(saving.mock.calls[0]![1])).toEqual({
      projectId: "p",
      userId: "Ben",
      roleId: "editor",
      base: "viewer",
    });
    await choose("Team", "viewer");
    expect(screen.getByRole("dialog").textContent).toContain(
      "alle 3 Mitglieder",
    );
    expect(role("Team").value).toBe("editor");
    expect(saving).toHaveBeenCalledTimes(1);
    await press("Rolle ändern");
    expect(Object.fromEntries(saving.mock.calls[1]![1])).toMatchObject({
      groupId: "g",
      roleId: "viewer",
      base: "editor",
    });
  });

  it("says why the last manager keeps the role", async () => {
    saving.mockResolvedValue({
      status: "refused",
      message: "Die letzte Person, die hier verwalten darf, behält ihre Rolle.",
      entered: "viewer",
    });
    show(true);
    await choose("Anna", "viewer");
    await press("Rolle ändern");
    expect(screen.getByRole("alert").textContent).toContain("letzte Person");
    await press("Verwerfen");
    expect(role("Anna").value).toBe("manager");
  });

  it("names what follows before it takes access away", async () => {
    vi.mocked(removeAccessAction).mockResolvedValue({
      tone: "info",
      message: "Zugriff entzogen.",
    });
    show(true);
    await press("Ben den Zugriff entziehen");
    expect(screen.getByRole("dialog").textContent).toContain(
      "Über „Team“ bleibt der Zugriff",
    );
    await press("Abbrechen");
    expect(removeAccessAction).not.toHaveBeenCalled();
    await press("Team den Zugriff entziehen");
    expect(screen.getByRole("dialog").textContent).toContain(
      "nicht mehr verantwortlich",
    );
    await press("Zugriff entziehen");
    const sent = vi.mocked(removeAccessAction).mock.calls[0]![1];
    expect(Object.fromEntries(sent)).toEqual({
      projectId: "p",
      groupId: "g",
      version: "7",
    });
    expect(document.activeElement!.textContent).toBe("Zugriff entzogen.");
  });
});

describe("adding a person or group", () => {
  const adding = vi.mocked(addAccessAction);
  const show = (groups: { id: string; name: string }[]) =>
    render(
      <WithPeople find={finderOf([{ id: "anna", name: "Anna" }])}>
        <AddAccess place={place} groups={groups} />
      </WithPeople>,
    );
  const add = () =>
    screen.getByRole("button", { name: "Person oder Gruppe hinzufügen" });

  it("shows who gets access before it gives it, and keeps the role after a refusal", async () => {
    const candidate = {
      kind: "group" as const,
      id: "g",
      message: "2 Personen erhalten Zugriff, davon 1 extern.",
      roles,
      roleId: "viewer",
    };
    adding
      .mockResolvedValueOnce({ candidate })
      .mockResolvedValueOnce({
        notice: { tone: "error", message: "Abgelehnt." },
        candidate: { ...candidate, roleId: "editor" },
      })
      .mockResolvedValueOnce({
        notice: { tone: "info", message: "Gruppe hinzugefügt." },
      });
    show([{ id: "g", name: "Team" }]);
    await pickPerson(add(), "Team");
    expect(Object.fromEntries(adding.mock.calls[0]![1])).toEqual({
      projectId: "p",
      who: "group:g",
    });
    expect(screen.getByText(/davon 1 extern/)).toBeTruthy();
    const select = () => selectOf(screen.getByLabelText("Rolle"));
    fireEvent.change(select(), { target: { value: "editor" } });
    await press("Zugriff bestätigen");
    expect(screen.getByRole("alert").textContent).toContain("Abgelehnt.");
    expect(select().value).toBe("editor");
    await press("Zugriff bestätigen");
    expect(Object.fromEntries(adding.mock.calls[2]![1])).toEqual({
      projectId: "p",
      groupId: "g",
      roleId: "editor",
    });
    expect(screen.queryByLabelText("Rolle")).toBeNull();
    expect(screen.getByText("Gruppe hinzugefügt.")).toBeTruthy();
  });

  it("asks for a person by the id, and for an unknown address as it is", async () => {
    adding.mockReset().mockResolvedValue({
      notice: { tone: "error", message: "Kein Mitglied." },
      entered: "a@example.org",
    });
    show([]);
    await pickPerson(add(), "Anna", "ann");
    await pickPerson(add(), "a@example.org", "a@example.org");
    expect(adding.mock.calls.map(([, form]) => form.get("who"))).toEqual([
      "anna",
      "a@example.org",
    ]);
    expect(screen.getByRole("alert").textContent).toBe("Kein Mitglied.");
  });

  it("is a field for an address without a script", async () => {
    adding.mockReset().mockResolvedValue({
      notice: { tone: "error", message: "Kein Mitglied." },
      entered: "a@example.org",
    });
    show([]);
    const input = screen.getByRole<HTMLInputElement>("textbox");
    fireEvent.change(input, { target: { value: "a@example.org" } });
    await press("Hinzufügen");
    expect(input.value).toBe("a@example.org");
  });
});

it("says what a responsible group means", () => {
  expect(responsibleText(null, [])).toContain("Ohne Gruppe");
  expect(responsibleText(team, [])).toContain("Noch leitet sie niemand");
  expect(responsibleText(team, ["Cleo", "Dora"])).toBe(
    "Die Leitung der Gruppe, Cleo, Dora, darf hier alles verwalten.",
  );
});

describe("an agent of the workspace", () => {
  it("is marked as one and loses its tasks with the role", () => {
    const entry = memberEntry(
      "project",
      { ...member("Martina", "editor"), agent: true },
      roles,
      "me",
    );
    expect(entry.agent).toBe(true);
    expect(entry.details).toEqual(["Agent des Workspace"]);
    expect(entry.removing).toBe(
      "Martina verliert den Zugriff auf dieses Projekt. Aus dessen Aufgaben wird er ausgetragen.",
    );
  });

  it("is picked from a list and sent like a person", async () => {
    vi.mocked(addAccessAction).mockResolvedValue({
      notice: { tone: "info", message: "Agent hinzugefügt." },
    });
    render(
      <AddAgent
        place={place}
        agents={[{ accountId: "a1", name: "Martina" }]}
        roles={roles}
      />,
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Agent hinzufügen" }));
    });
    const form = vi.mocked(addAccessAction).mock.calls.at(-1)![1];
    expect(Object.fromEntries(form)).toEqual({
      projectId: "p",
      agent: "1",
      userId: "a1",
      roleId: "viewer",
    });
    expect(screen.getByText("Agent hinzugefügt.")).toBeTruthy();
  });

  it("offers no form when every agent has a role already", () => {
    render(<AddAgent place={place} agents={[]} roles={roles} />);
    expect(screen.queryByRole("button")).toBeNull();
  });
});
