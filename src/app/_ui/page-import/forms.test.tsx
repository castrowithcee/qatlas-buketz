// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { executeAction, mappingAction } from "./actions";
import { ExecuteForm, MappingForm } from "./forms";
import { selectOf } from "@/app/_ui/select-test";

vi.mock("./actions", () => ({
  discardAction: vi.fn(),
  executeAction: vi.fn(async () => null),
  mappingAction: vi.fn(async () => ({
    tone: "error",
    message: "Jemand hat den Import inzwischen geändert.",
  })),
  retryAction: vi.fn(),
}));

const job = {
  workspaceId: "w",
  place: { kind: "teamspace" as const, id: "t" },
  importId: "i1",
  version: 4,
  path: "/x",
};
const rows = [
  { number: 1, title: "Alt", different: true, depth: 0, children: "Alt" },
  { number: 2, title: "Neu", different: false, depth: 1, children: "Neu" },
];
const sent = (action: typeof executeAction | typeof mappingAction) =>
  vi.mocked(action).mock.calls.at(-1)![1];
const press = async (name: string) =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe("the execution form", () => {
  it("sends the chosen entries, also from other pages", async () => {
    const form = (
      <ExecuteForm
        {...job}
        rows={rows}
        canOverwrite
        different={3}
        isArchived={false}
      />
    );
    const view = render(form);
    fireEvent.click(screen.getByLabelText(/Alt: Überschreiben/));
    // Another page of the preview: the choice stays.
    view.rerender(
      <ExecuteForm
        {...job}
        rows={[rows[1]!]}
        canOverwrite
        different={3}
        isArchived={false}
      />,
    );
    await press("Import starten");
    expect(sent(executeAction).getAll("chosen")).toEqual(["1"]);
    expect(sent(executeAction).get("placeId")).toBe("t");
  });

  it("offers overwriting only with the right, and nothing on an archived place", async () => {
    const view = render(
      <ExecuteForm
        {...job}
        rows={rows}
        canOverwrite={false}
        different={1}
        isArchived={false}
      />,
    );
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.getByText(/wer diesen Ort\s+verwaltet/)).toBeTruthy();
    view.rerender(
      <ExecuteForm
        {...job}
        rows={rows}
        canOverwrite
        different={1}
        isArchived
      />,
    );
    expect(screen.queryByRole("button", { name: "Import starten" })).toBeNull();
  });
});

describe("the mapping form", () => {
  it("keeps what was chosen through a refusal", async () => {
    render(
      <MappingForm
        {...job}
        types={[{ source: "Idee", target: null, decided: false, pages: 2 }]}
        pageTypes={[{ id: "a", name: "Notiz" }]}
        defaultType={null}
        parent={null}
        keepOriginals={false}
        isArchive={false}
      />,
    );
    const type = selectOf(screen.getByLabelText("Typ „Idee“"));
    fireEvent.change(type, { target: { value: "a" } });
    await press("Zuordnung speichern");
    expect(sent(mappingAction).get("intent")).toBe("save");
    expect(sent(mappingAction).get("target.0")).toBe("a");
    expect(screen.getByRole("alert").textContent).toContain("geändert");
    expect(type.value).toBe("a");
  });

  it("offers to keep no Markdown files for an archive of pages", () => {
    render(
      <MappingForm
        {...job}
        types={[]}
        pageTypes={[]}
        defaultType={null}
        parent={null}
        keepOriginals={false}
        isArchive
      />,
    );
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.getByText("Oberseite wählen")).toBeTruthy();
  });
});
