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
  changeGroupAction,
  changeGroupLeadAction,
  deleteGroupAction,
} from "./actions";
import {
  ChangeGroupForm,
  DeleteGroupButton,
  GroupLeadForm,
} from "./group-forms";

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

it("deletes only after the confirmation and shows the refusal", async () => {
  vi.mocked(deleteGroupAction).mockResolvedValue({
    tone: "error",
    message: "Die Gruppe lässt sich nicht löschen.",
  });
  render(
    <DeleteGroupButton workspaceId="w" groupId="g" version={3} name="A" />,
  );
  await click("Gruppe löschen");
  expect(deleteGroupAction).not.toHaveBeenCalled();
  await click("Löschen");
  const sent = vi.mocked(deleteGroupAction).mock.calls[0]![1];
  expect(sent.get("version")).toBe("3");
  expect(screen.getByRole("alert").textContent).toContain("nicht löschen");
});

it("gives and ends the lead, naming the member", async () => {
  vi.mocked(changeGroupLeadAction).mockResolvedValue({
    tone: "info",
    message: "Leitung gegeben.",
  });
  const form = (lead: boolean) => (
    <GroupLeadForm
      workspaceId="w"
      groupId="g"
      userId="u"
      name="Anna"
      lead={lead}
    />
  );
  const { rerender } = render(form(false));
  await click(/Leitung geben ?: Anna/);
  rerender(form(true));
  await click(/Leitung beenden ?: Anna/);
  const sent = vi
    .mocked(changeGroupLeadAction)
    .mock.calls.map(([, data]) => data.get("lead"));
  expect(sent).toEqual(["true", "false"]);
  expect(screen.getByRole("status").textContent).toBe("Leitung gegeben.");
});
