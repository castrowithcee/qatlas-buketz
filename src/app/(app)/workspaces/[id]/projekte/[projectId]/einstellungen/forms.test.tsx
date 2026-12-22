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
  changeRoleAction,
  changeSharingAction,
  createProjectAction,
  renameProjectAction,
} from "../../actions";
import { CreateProjectForm } from "../../project-forms";
import { ChangeRoleForm, RenameProjectForm, SharingForm } from "./forms";

vi.mock("../../actions", () => ({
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
