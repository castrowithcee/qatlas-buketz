// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  changeHistoryAccessAction,
  changeResponsibleGroupAction,
  changeRoleAction,
  changeSharingAction,
  createProjectAction,
  renameProjectAction,
} from "../../actions";
import { CreateProjectForm } from "../../project-forms";
import {
  ChangeRoleForm,
  HistoryAccessForm,
  RenameProjectForm,
  ResponsibleGroupForm,
  SharingForm,
} from "./forms";

vi.mock("../../actions", () => ({
  changeHistoryAccessAction: vi.fn(async () => null),
  changeResponsibleGroupAction: vi.fn(async () => null),
  changeRoleAction: vi.fn(async () => null),
  changeSharingAction: vi.fn(async () => null),
  createProjectAction: vi.fn(async () => null),
  renameProjectAction: vi.fn(async () => null),
}));
afterEach(cleanup);

const form = (version: number, name: string) => (
  <RenameProjectForm projectId="p" version={version} name={name} />
);
const input = () => screen.getByLabelText<HTMLInputElement>("Name");
const version = () =>
  document.querySelector<HTMLInputElement>('input[name="version"]')!.value;

describe("RenameProjectForm while the page is refreshed", () => {
  it("follows the project as long as nothing is entered, keeping the focus", () => {
    const view = render(form(1, "Alt"));
    input().focus();
    view.rerender(form(2, "Neu"));
    expect(input().value).toBe("Neu");
    expect(version()).toBe("2");
    expect(document.activeElement).toBe(input());
  });

  it("keeps an input with the version it rests on, so that saving reports the conflict", async () => {
    const view = render(form(1, "Alt"));
    fireEvent.change(input(), { target: { value: "Mein Entwurf" } });
    view.rerender(form(2, "Fremd"));
    expect(input().value).toBe("Mein Entwurf");

    await act(async () => fireEvent.submit(input().form!));
    const sent = vi.mocked(renameProjectAction).mock.calls[0]![1];
    expect(sent.get("version")).toBe("1");
    expect(sent.get("name")).toBe("Mein Entwurf");
  });
});

describe("a refused form", () => {
  const refused = { tone: "error", message: "Abgelehnt." } as const;
  const send = (element: HTMLInputElement | HTMLSelectElement) =>
    act(async () => fireEvent.submit(element.form!));

  it("keeps the name and saves it on the current version next time", async () => {
    vi.mocked(renameProjectAction)
      .mockClear()
      .mockResolvedValue({ ...refused, entered: "Mein Name" });
    const view = render(form(1, "Alt"));
    fireEvent.change(input(), { target: { value: "Mein Name" } });
    // The answer to a conflict brings the current state of the page along.
    vi.mocked(renameProjectAction).mockImplementationOnce(async () => {
      view.rerender(form(2, "Fremd"));
      return { ...refused, entered: "Mein Name" };
    });
    await send(input());
    expect(input().value).toBe("Mein Name");

    await send(input());
    const sent = vi.mocked(renameProjectAction).mock.calls[1]![1];
    expect(sent.get("name")).toBe("Mein Name");
    expect(sent.get("version")).toBe("2");
  });

  it("keeps the chosen sharing", async () => {
    vi.mocked(changeSharingAction).mockResolvedValue({
      ...refused,
      entered: "managers",
    });
    render(<SharingForm projectId="p" version={1} sharing="editors" />);
    const select = screen.getByRole<HTMLSelectElement>("combobox");
    fireEvent.change(select, { target: { value: "managers" } });
    await send(select);
    expect(select.value).toBe("managers");
    fireEvent.change(select, { target: { value: "editors" } });
    expect(select.value).toBe("editors");
  });

  it("keeps the chosen access to the history and sends it", async () => {
    vi.mocked(changeHistoryAccessAction).mockResolvedValue({
      ...refused,
      entered: "managers",
    });
    render(
      <HistoryAccessForm projectId="p" version={3} historyAccess="editors" />,
    );
    const select = screen.getByLabelText<HTMLSelectElement>(
      "Wer Verlauf und frühere Fassungen sieht",
    );
    fireEvent.change(select, { target: { value: "managers" } });
    await send(select);
    expect(select.value).toBe("managers");
    const sent = vi.mocked(changeHistoryAccessAction).mock.calls[0]![1];
    expect(sent.get("historyAccess")).toBe("managers");
    expect(sent.get("version")).toBe("3");
  });

  it("keeps the chosen role", async () => {
    vi.mocked(changeRoleAction).mockResolvedValue({
      ...refused,
      enteredRole: "viewer",
    });
    render(
      <ChangeRoleForm
        projectId="p"
        userId="u"
        roleId="manager"
        roles={[
          { id: "viewer", name: "Betrachter" },
          { id: "manager", name: "Verwalter" },
        ]}
      />,
    );
    const select = screen.getByRole<HTMLSelectElement>("combobox");
    fireEvent.change(select, { target: { value: "viewer" } });
    await send(select);
    expect(select.value).toBe("viewer");
  });

  it("keeps the name of a new project", async () => {
    vi.mocked(createProjectAction).mockResolvedValue({
      ...refused,
      entered: "Neues Projekt",
    });
    render(<CreateProjectForm workspaceId="w" />);
    fireEvent.change(input(), { target: { value: "Neues Projekt" } });
    await send(input());
    expect(input().value).toBe("Neues Projekt");
  });
});

describe("the responsible group", () => {
  const select = (label: string) =>
    screen.getByLabelText<HTMLSelectElement>(label);
  const submit = (element: HTMLSelectElement) =>
    act(async () => fireEvent.submit(element.form!));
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

  it("names who gets access and keeps group and role after a refusal", async () => {
    vi.mocked(createProjectAction).mockResolvedValue({
      tone: "error",
      message: "Abgelehnt.",
      entered: "Neu",
      enteredGroup: "g",
      enteredRole: "editor",
    });
    render(<CreateProjectForm workspaceId="w" choice={choice} />);
    const group = select("Verantwortliche Gruppe (optional)");
    expect(group.options[1]!.textContent).toBe(
      "Team: 3 Mitglieder, davon 1 extern",
    );
    expect(select("Rolle der Gruppe im Projekt").value).toBe("viewer");
    fireEvent.change(group, { target: { value: "g" } });
    fireEvent.change(select("Rolle der Gruppe im Projekt"), {
      target: { value: "editor" },
    });
    await submit(group);
    expect(group.value).toBe("g");
    expect(select("Rolle der Gruppe im Projekt").value).toBe("editor");
  });

  it("offers no choice without a group of one's own", () => {
    render(
      <CreateProjectForm workspaceId="w" choice={{ ...choice, groups: [] }} />,
    );
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("keeps the choice after a conflict and sends the new version next", async () => {
    const form = (version: number) => (
      <ResponsibleGroupForm
        projectId="p"
        version={version}
        groupId=""
        groups={choice.groups}
      />
    );
    const answer = {
      tone: "error",
      message: "Das Projekt wurde inzwischen geändert.",
      entered: "g",
    } as const;
    const view = render(form(1));
    vi.mocked(changeResponsibleGroupAction)
      .mockImplementationOnce(async () => {
        view.rerender(form(2));
        return answer;
      })
      .mockResolvedValueOnce(answer);
    const group = select("Verantwortliche Gruppe");
    fireEvent.change(group, { target: { value: "g" } });
    await submit(group);
    expect(group.value).toBe("g");
    await submit(group);
    const sent = vi.mocked(changeResponsibleGroupAction).mock.calls[1]![1];
    expect(sent.get("responsibleGroupId")).toBe("g");
    expect(sent.get("version")).toBe("2");
  });
});
