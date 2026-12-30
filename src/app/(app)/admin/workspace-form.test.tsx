// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { readWorkspaceSet } from "@/app/_ui/workspace-set-choice";
import { createWorkspaceAction } from "./actions";
import { WorkspaceForm } from "./workspace-form";

vi.mock("./actions", () => ({ createWorkspaceAction: vi.fn() }));

afterEach(cleanup);

const isChosen = (name: RegExp) =>
  screen.getByRole<HTMLInputElement>("radio", { name }).checked;

it("begins empty unless somebody chooses, and keeps the choice of a refused form", async () => {
  const sent: (string | null)[] = [];
  vi.mocked(createWorkspaceAction).mockImplementation(async (_, form) => {
    const set = readWorkspaceSet(form);
    sent.push(set);
    return sent.length === 1
      ? { tone: "error", message: "Kein Konto", set }
      : { tone: "info", message: "Angelegt" };
  });
  render(<WorkspaceForm />);
  expect(isChosen(/^Leer/)).toBe(true);
  fireEvent.click(screen.getByRole("radio", { name: /^Team/ }));
  const form = screen.getByRole("button", { name: "Workspace anlegen" });
  fireEvent.submit(form.closest("form")!);
  await screen.findByText("Kein Konto");
  await waitFor(() => expect(isChosen(/^Team/)).toBe(true));
  fireEvent.submit(form.closest("form")!);
  await screen.findByText("Angelegt");
  await waitFor(() => expect(isChosen(/^Leer/)).toBe(true));
  expect(sent).toEqual(["team", "team"]);
});

it("takes an unknown choice for none", () => {
  const form = new FormData();
  expect(readWorkspaceSet(form)).toBeNull();
  form.set("begin", "everything");
  expect(readWorkspaceSet(form)).toBeNull();
});
