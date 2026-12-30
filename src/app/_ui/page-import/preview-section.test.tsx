// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  listPagePreview,
  type PageImport,
  type PagePreviewItem,
} from "@/lib/import/pages";
import { PreviewSection } from "./preview-section";

vi.mock("@/lib/import/pages", () => ({ listPagePreview: vi.fn() }));
vi.mock("@/lib/pages", () => ({ getPageView: vi.fn() }));
vi.mock("./forms", () => ({
  ExecuteForm: ({
    rows,
  }: {
    rows: { number: number; depth: number; children: React.ReactNode }[];
  }) => (
    <ul>
      {rows.map((row) => (
        <li key={row.number} data-depth={row.depth}>
          {row.children}
        </li>
      ))}
    </ul>
  ),
}));
afterEach(cleanup);

const item = (number: number, parent: number | null): PagePreviewItem =>
  ({
    number,
    kind: "page",
    path: `00000000-0000-0000-0000-00000000000${number}`,
    parent,
    title: `Seite ${number}`,
    sourceLabels: [],
    labels: null,
    droppedFields:
      number === 1
        ? [
            { name: "Von", reason: "person", options: [] },
            { name: "Status", reason: "no_option", options: ["Alt", "Neu"] },
          ]
        : [],
    outcome: "new",
    changes: [],
    changedInBuketz: null,
    isUnfilled: false,
    openLinks:
      number === 1
        ? [{ line: 3, text: "", kind: "page", reason: "outside" }]
        : [],
    openLinkCount: number === 1 ? 1 : 0,
    notes: [],
    noteCount: 0,
    error: null,
    blockedBy: null,
  }) as unknown as PagePreviewItem;

const outcomes = { new: 3, same: 0, different: 0, invalid: 0, trashed: 0 };

describe("the preview of an archive of pages", () => {
  it("counts blocks, hides the ids and indents by the parent", async () => {
    vi.mocked(listPagePreview).mockResolvedValue({
      status: "ok",
      items: [item(1, null), item(2, 1), item(3, 2)],
      next: null,
      version: 2,
    } as never);
    const job = {
      id: "i1",
      format: "buketz-page",
      skipped: null,
      summary: {
        pages: outcomes,
        files: outcomes,
        hiddenLinks: 2,
        issueLinks: 0,
      },
    } as unknown as PageImport;
    const { container } = render(
      await PreviewSection({
        actor: {} as never,
        job,
        at: { path: "/x", place: { kind: "teamspace", id: "t" } } as never,
        labels: [],
        canOverwrite: true,
        isArchived: false,
        filter: "alle",
        after: null,
      }),
    );
    expect(container.textContent).not.toContain("00000000-0000");
    expect(
      [...container.querySelectorAll("[data-depth]")].map((row) =>
        row.getAttribute("data-depth"),
      ),
    ).toEqual(["0", "1", "2"]);
    expect(screen.getByText(/^Baustein 3, Seite: /)).toBeTruthy();
    expect(screen.getByText("Davon beim Export verborgen")).toBeTruthy();
    expect(
      screen.getByText("Feld „Von“: Personen stehen nicht im Archiv."),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Feld „Status“: Diese Optionen gibt es hier nicht: Alt, Neu.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("Davon zu Aufgaben")).toBeNull();
  });
});
