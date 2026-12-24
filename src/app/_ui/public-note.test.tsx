// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { listPagePreview, type PageImport } from "@/lib/import/pages";
import { getPageView } from "@/lib/pages";
import { NewPageForm } from "./page-form";
import { PreviewSection } from "./page-import/preview-section";
import { PublicMarksProvider } from "./public-mark";

vi.mock("./page-actions", () => ({ createPageAction: vi.fn() }));
vi.mock("@/lib/import/pages", () => ({ listPagePreview: vi.fn() }));
vi.mock("@/lib/pages", () => ({ getPageView: vi.fn() }));
vi.mock("./page-import/forms", () => ({ ExecuteForm: () => null }));
afterEach(cleanup);

const marks = { teamspaces: [], pages: ["open"] };

it("warns in the form for a new page below a public one, and only there", () => {
  const form = (ancestorIds: string[]) => (
    <PublicMarksProvider marks={marks}>
      <NewPageForm
        workspaceId="w"
        place={{ kind: "teamspace", id: "t" }}
        parentId={ancestorIds.at(-1) ?? null}
        ancestorIds={ancestorIds}
        types={[]}
      />
    </PublicMarksProvider>
  );
  const { rerender } = render(form([]));
  expect(screen.queryByText("Diese Seite wird öffentlich lesbar")).toBeNull();
  rerender(form(["open", "below"]));
  screen.getByText("Diese Seite wird öffentlich lesbar");
});

it("warns in the preview of an import below a public page", async () => {
  const counts = { new: 1, same: 0, different: 0, invalid: 0, trashed: 0 };
  vi.mocked(listPagePreview).mockResolvedValue({
    status: "ok",
    items: [],
    next: null,
    version: 1,
  } as never);
  vi.mocked(getPageView).mockResolvedValue({
    id: "open",
    ancestors: [],
  } as never);
  const job = {
    id: "i",
    parentId: "open",
    skipped: null,
    summary: { pages: counts, files: counts },
  } as unknown as PageImport;
  render(
    <PublicMarksProvider marks={marks}>
      {await PreviewSection({
        actor: {} as never,
        job,
        at: { path: "/x", place: { kind: "teamspace", id: "t" } } as never,
        pageTypes: [],
        canOverwrite: false,
        isArchived: false,
        filter: "alle",
        after: null,
      })}
    </PublicMarksProvider>,
  );
  screen.getByText("Die importierten Seiten werden öffentlich lesbar");
});
