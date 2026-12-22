// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renameProjectAction } from "../../actions";
import { RenameProjectForm } from "./forms";

vi.mock("../../actions", () => ({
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
