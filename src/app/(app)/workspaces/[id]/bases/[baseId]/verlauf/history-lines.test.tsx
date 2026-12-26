// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BaseHistoryLine } from "@/lib/bases";
import { HistoryLines } from "./history-lines";
import { lineText } from "./text";

const actions = vi.hoisted(() => ({
  lineChangesAction: vi.fn(),
  olderLinesAction: vi.fn(),
  previewUndoAction: vi.fn(),
  undoAction: vi.fn(),
  undoStandAction: vi.fn(),
  wholeChangeAction: vi.fn(),
}));
vi.mock("./actions", () => actions);

afterEach(cleanup);

const field = (id: string, name: string) => ({
  id,
  name,
  type: "number" as const,
  deleted: false,
});
const line: BaseHistoryLine = {
  id: "line",
  kind: "edit",
  actor: {
    type: "agent",
    tokenName: "Lagerabgleich",
    account: { id: "a", name: "Anna" },
    tokenId: "t",
    automation: null,
    withoutAccount: false,
  },
  tables: [{ id: "table", name: "Waren" }],
  startedAt: "2026-07-01T08:00:00.000Z",
  endedAt: "2026-07-01T08:05:00.000Z",
  created: 0,
  changed: 340,
  deleted: 0,
  restored: 0,
  operations: 1,
  fields: [field("stock", "Bestand"), field("price", "Preis")],
  conversion: null,
  undoneBy: [],
};

const show = (one: BaseHistoryLine, canUndo = true) =>
  render(
    <HistoryLines
      workspaceId="w"
      baseId="b"
      canUndo={canUndo}
      first={{ items: [one], next: null }}
      filter={{}}
      now="2026-07-01T12:00:00.000Z"
    />,
  );

describe("the lines of the history of a base", () => {
  it("say who did what with how many entries", () => {
    show(line);
    expect(screen.getByRole("listitem").textContent).toContain(
      "Agent ‚Lagerabgleich‘ für Anna hat 340 Einträge geändert: Bestand, Preis",
    );
    expect(lineText({ ...line, kind: "import", created: 2, changed: 1 })).toBe(
      "hat 2 Einträge importiert und 1 geändert: Bestand, Preis",
    );
  });

  it("load the single changes on the first opening and keep them", async () => {
    actions.lineChangesAction.mockResolvedValue({
      items: [
        {
          operationId: "op",
          entry: { id: "e", tableId: "table", name: "Kiste", deleted: false },
          kind: "changed",
          at: line.endedAt,
          changes: [
            {
              field: field("stock", "Bestand"),
              before: { value: 1, type: "number", names: null, cutFrom: null },
              after: null,
            },
          ],
        },
      ],
      next: null,
    });
    show(line);
    const toggle = screen.getByRole("button", {
      name: "Einzelheiten zeigen",
    });
    fireEvent.click(toggle);
    await screen.findByRole("link", { name: "Kiste" });
    fireEvent.click(toggle);
    fireEvent.click(toggle);
    expect(actions.lineChangesAction).toHaveBeenCalledTimes(1);
  });

  it("offer no way back for a conversion and say why", async () => {
    show({
      ...line,
      kind: "conversion",
      conversion: { fieldId: "stock", from: "text", to: "number" },
    });
    await waitFor(() =>
      expect(screen.getByText(/lässt sich nicht zurücknehmen/)).toBeDefined(),
    );
    expect(screen.queryByRole("button", { name: "Zurücknehmen" })).toBeNull();
    cleanup();
    show(line, false);
    expect(screen.queryByRole("button", { name: "Zurücknehmen" })).toBeNull();
  });
});
