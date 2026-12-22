// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { saveTaskAction } from "./actions";
import { TaskForm } from "./task-form";
import type { Control, Values } from "./values";

vi.mock("./actions", () => ({ saveTaskAction: vi.fn(async () => null) }));
afterEach(cleanup);

const controls: Control[] = [
  { name: "title", label: "Titel", kind: "line" },
  {
    name: "status",
    label: "Status",
    kind: "choice",
    required: true,
    choices: [
      { id: "open", name: "Offen" },
      { id: "done", name: "Erledigt" },
    ],
  },
];

const values = (title: string, status: string): Values => ({
  title: [title],
  status: [status],
});

const form = (version: number, shown: Values) => (
  <TaskForm
    workspaceId="w"
    projectId="p"
    taskId="t"
    version={version}
    controls={controls}
    values={shown}
    timeZones={[]}
  />
);

const title = () => screen.getByLabelText<HTMLInputElement>("Titel");
const status = () => screen.getByLabelText<HTMLSelectElement>("Status");
const hidden = (name: string) =>
  document.querySelector<HTMLInputElement>(`input[name="${name}"]`)!.value;

describe("TaskForm while the page is refreshed", () => {
  it("follows the task as long as nothing is entered, keeping the focus", () => {
    const view = render(form(1, values("Alt", "open")));
    status().focus();
    view.rerender(form(2, values("Neu", "done")));
    expect(title().value).toBe("Neu");
    expect(status().value).toBe("done");
    expect(document.activeElement).toBe(status());
    expect(hidden("version")).toBe("2");
  });

  it("keeps an input with the version it rests on, so that saving reports the conflict", async () => {
    const view = render(form(1, values("Alt", "open")));
    fireEvent.change(title(), { target: { value: "Mein Entwurf" } });
    view.rerender(form(2, values("Fremd", "done")));

    expect(title().value).toBe("Mein Entwurf");
    expect(status().value).toBe("open");
    expect(hidden("version")).toBe("1");

    await act(async () => fireEvent.submit(title().form!));
    const sent = vi.mocked(saveTaskAction).mock.calls[0]![1];
    expect(sent.get("version")).toBe("1");
    expect(sent.get("status")).toBe("open");
    expect(JSON.parse(String(sent.get("base")))).toEqual(values("Alt", "open"));
  });
});
