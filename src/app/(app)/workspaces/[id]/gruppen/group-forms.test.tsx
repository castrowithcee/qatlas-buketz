// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { changeGroupAction, deleteGroupAction } from "./actions";
import { ChangeGroupForm, DeleteGroupSheet } from "./group-forms";

vi.mock("./actions", () => ({
  addGroupMemberAction: vi.fn(),
  changeGroupAction: vi.fn(),
  changeGroupLeadAction: vi.fn(),
  createGroupAction: vi.fn(),
  deleteGroupAction: vi.fn(),
  removeGroupMemberAction: vi.fn(),
}));

afterEach(cleanup);

const click = (name: string | RegExp) =>
  act(async () => fireEvent.click(screen.getByRole("button", { name })));

it("keeps what was entered after a refusal and takes the new version", async () => {
  vi.mocked(changeGroupAction).mockResolvedValue({
    tone: "error",
    message: "Die Gruppe wurde inzwischen geändert.",
    entered: { name: "Neu", description: "", version: 2 },
  });
  const form = (version: number) => (
    <ChangeGroupForm
      workspaceId="w"
      groupId="g"
      version={version}
      name="Alt"
      description=""
    />
  );
  const { rerender, container } = render(form(1));
  const name = () =>
    screen.getByRole<HTMLInputElement>("textbox", { name: "Name" });
  fireEvent.input(name(), { target: { value: "Neu" } });
  await click("Speichern");
  rerender(form(2));
  expect(name().value).toBe("Neu");
  expect(
    container.querySelector<HTMLInputElement>('input[name="version"]')!.value,
  ).toBe("2");
});

it("deletes on the confirmation and shows the refusal", async () => {
  vi.mocked(deleteGroupAction).mockResolvedValue({
    tone: "error",
    message: "Die Gruppe lässt sich nicht löschen.",
  });
  render(
    <DeleteGroupSheet
      workspaceId="w"
      groupId="g"
      version={3}
      name="A"
      onClose={() => {}}
    />,
  );
  expect(deleteGroupAction).not.toHaveBeenCalled();
  await click("Löschen");
  const sent = vi.mocked(deleteGroupAction).mock.calls[0]![1];
  expect(sent.get("version")).toBe("3");
  expect(screen.getByRole("alert").textContent).toContain("nicht löschen");
});
