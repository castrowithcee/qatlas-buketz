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
import { loadDomainAction } from "./public-domain-actions";
import {
  endPublicShareAction,
  loadPublicationAction,
  previewPublicationAction,
  publishAction,
} from "./public-share-actions";
import { PublicShareSection } from "./public-share-section";
import { selectOf } from "@/app/_ui/select-test";

vi.mock("./public-share-actions", () => ({
  endPublicShareAction: vi.fn(),
  loadPublicationAction: vi.fn(),
  previewPublicationAction: vi.fn(),
  publishAction: vi.fn(),
  setSearchableAction: vi.fn(),
}));

vi.mock("./public-domain-actions", () => ({
  checkDomainAction: vi.fn(),
  loadDomainAction: vi.fn(),
  removeDomainAction: vi.fn(),
  setDomainAction: vi.fn(),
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
          url: "https://qatlas-one.test/s/abc",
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
    screen.getByText("https://qatlas-one.test/s/abc");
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

describe("the sheet of a public teamspace with its own domain", () => {
  const share = {
    id: "s",
    version: 1,
    url: "https://qatlas-one.test/s/abc",
    searchable: false,
  };
  async function showSpace() {
    vi.mocked(loadPublicationAction).mockResolvedValue({
      ...answer,
      state: { ...closed, share },
    });
    vi.mocked(loadDomainAction).mockResolvedValue({
      ...answer,
      domain: {
        hostname: "hilfe.firma.test",
        record: { name: "_qatlas-one.hilfe.firma.test", value: "v" },
        state: "verified",
        verifiedAt: null,
        lostAt: null,
        servedUntil: null,
        checkedAt: null,
      },
    });
    await act(async () => {
      render(<PublicShareSection target={{ kind: "teamspace", id: "t" }} />);
    });
  }

  it("offers its address first and keeps the link", async () => {
    await showSpace();
    screen.getByText("https://hilfe.firma.test/");
    fireEvent.change(selectOf(screen.getByLabelText("Adresse")), {
      target: { value: "instance" },
    });
    screen.getByText("https://qatlas-one.test/s/abc");
  });

  it("names the domain before the share ends", async () => {
    await showSpace();
    await press("Freigabe beenden");
    expect(endPublicShareAction).not.toHaveBeenCalled();
    screen.getByText(/Auch unter hilfe\.firma\.test ist dann/);
  });

  it("asks before the share ends while the domain is not known", async () => {
    vi.mocked(loadPublicationAction).mockResolvedValue({
      ...answer,
      state: { ...closed, share },
    });
    vi.mocked(loadDomainAction).mockReturnValue(new Promise(() => {}));
    await act(async () => {
      render(<PublicShareSection target={{ kind: "teamspace", id: "t" }} />);
    });
    await press("Freigabe beenden");
    expect(endPublicShareAction).not.toHaveBeenCalled();
    screen.getByText(/Ist eine eigene Domain eingetragen/);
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
