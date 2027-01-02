// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createProjectAction } from "./actions";
import { CreateProjectForm } from "./project-forms";
import { selectOf } from "@/app/_ui/select-test";

vi.mock("./actions", () => ({ createProjectAction: vi.fn() }));
afterEach(cleanup);

const input = (label: string) => screen.getByLabelText<HTMLInputElement>(label);
const send = () => act(async () => fireEvent.submit(input("Name").form!));
const choice = {
  groups: [
    {
      id: "g",
      name: "Team",
      description: "",
      memberCount: 3,
      externalCount: 1,
    },
  ],
  roles: [
    { id: "viewer", name: "Leser" },
    { id: "editor", name: "Bearbeiter" },
  ],
};

describe("a new project", () => {
  it("names who gets access and keeps name, group and role after a refusal", async () => {
    vi.mocked(createProjectAction).mockResolvedValue({
      tone: "error",
      message: "Abgelehnt.",
      entered: "Neu",
      enteredGroup: "g",
      enteredRole: "editor",
    });
    render(<CreateProjectForm workspaceId="w" choice={choice} />);
    const group = selectOf(input("Verantwortliche Gruppe (optional)"));
    expect(group.options[1]!.textContent).toBe(
      "Team: 3 Mitglieder, davon 1 extern",
    );
    const role = selectOf(input("Rolle der Gruppe im Projekt"));
    expect(role.value).toBe("viewer");
    fireEvent.change(input("Name"), { target: { value: "Neu" } });
    fireEvent.change(group, { target: { value: "g" } });
    fireEvent.change(role, { target: { value: "editor" } });
    await send();
    expect(input("Name").value).toBe("Neu");
    expect(group.value).toBe("g");
    expect(role.value).toBe("editor");
  });

  it("offers no choice without a group of one's own", () => {
    render(
      <CreateProjectForm workspaceId="w" choice={{ ...choice, groups: [] }} />,
    );
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("offers the lists only where there are several, the default one first", async () => {
    const lists = {
      statuses: [
        { id: "s1", name: "Standard" },
        { id: "s2", name: "Sales" },
      ],
      "task-types": [{ id: "t1", name: "Standard" }],
    };
    vi.mocked(createProjectAction).mockResolvedValue({
      tone: "error",
      message: "Abgelehnt.",
      entered: "Neu",
      enteredLists: { statuses: "s2", "task-types": "" },
    });
    render(<CreateProjectForm workspaceId="w" lists={lists} />);
    expect(screen.getAllByRole("combobox")).toHaveLength(1);
    const list = selectOf(input("Statusliste"));
    expect(list.value).toBe("s1");
    fireEvent.change(list, { target: { value: "s2" } });
    await send();
    expect(list.value).toBe("s2");
  });
});
