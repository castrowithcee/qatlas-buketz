// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PublicChangeNote } from "./public-change-note";
import {
  loadPublicationAction,
  previewPublicationAction,
  publishAction,
} from "./public-share-actions";
import { PublicShareSection } from "./public-share-section";

vi.mock("./public-share-actions", () => ({
  endPublicShareAction: vi.fn(),
  loadPublicationAction: vi.fn(),
  previewPublicationAction: vi.fn(),
  publishAction: vi.fn(),
  setSearchableAction: vi.fn(),
}));

vi.mock("./public-bases", () => ({
  PublicBases: ({ pageId }: { pageId: string }) => <p>Bases von {pageId}</p>,
}));

afterEach(cleanup);

const closed = { share: null, inherited: null, refused: null };
const answer = { tone: "info" as const, message: "" };

async function show(state: object) {
  vi.mocked(loadPublicationAction).mockResolvedValue({
    ...answer,
    state: { ...closed, ...state },
  });
  await act(async () => {
    render(<PublicShareSection target={{ kind: "page", id: "p" }} />);
  });
}
const press = (name: string) =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });

describe("the public link in the sheet of a page", () => {
  it("asks with the numbers before it publishes, then shows the link", async () => {
    await show({});
    vi.mocked(previewPublicationAction).mockResolvedValue({
      ...answer,
      preview: { pages: 3, files: 1 },
    });
    vi.mocked(publishAction).mockResolvedValue({
      ...answer,
      state: {
        ...closed,
        share: {
          id: "s",
          version: 1,
          url: "https://buketz.test/s/abc",
          searchable: false,
        },
      },
    });
    await press("Veröffentlichen");
    expect(publishAction).not.toHaveBeenCalled();
    screen.getByText(
      "Jeder mit dem Link liest diese Seite und 2 Unterseiten, dazu 1 Datei, auch ohne Konto. Neue Unterseiten kommen automatisch dazu.",
    );
    await press("Veröffentlichen");
    screen.getByText("https://buketz.test/s/abc");
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Öffentlichen Link kopieren" }),
    );
  });

  it("says what makes it public besides, without a button", async () => {
    await show({ inherited: { kind: "teamspace", title: "Hilfe" } });
    screen.getByText("Öffentlich über den Teamspace Hilfe");
    screen.getByText("Bases von p");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("says nothing of bases while the page is not public", async () => {
    await show({});
    expect(screen.queryByText("Bases von p")).toBeNull();
  });

  it("is left out in a personal area", async () => {
    await show({ refused: "personal_area" });
    expect(screen.queryByText("Öffentlicher Link")).toBeNull();
  });
});

describe("the note in a preview", () => {
  it("names what becomes public and what a link loses", () => {
    render(<PublicChangeNote ending={2} hidden={false} opened />);
    screen.getByText("Wird öffentlich lesbar, auch ohne Konto");
    screen.getByText("2 öffentliche Freigaben enden dadurch.");
    screen.getByText("Der öffentliche Link zeigt es dann nicht mehr.");
  });
});
